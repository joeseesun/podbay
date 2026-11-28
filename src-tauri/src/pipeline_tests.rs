//! End-to-end check of the editing pipeline on a recorded conversation:
//! import, transcribe, remove crosstalk, cut fillers and long pauses,
//! enhance, mix with music and export. Uses the same functions the commands
//! run, without the window.
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use podcast_core::bleed::{self, Source};
use podcast_core::energy::EnergyEnvelope;
use podcast_core::enhance::{self, EnhanceOptions};
use podcast_core::ffmpeg;
use podcast_core::fillers::DEFAULT_FILLERS;
use podcast_core::mixer::Mixer;
use podcast_core::model::{Clip, Take, Track, TrackKind};
use podcast_core::prompter::spoken;
use podcast_core::timeline;
use podcast_core::wav::AudioAsset;

use crate::asr::whisper;
use crate::commands::remark_fillers;
use crate::media::{self, ExportOptions};
use crate::store;

fn similarity(expected: &str, heard: &str) -> f64 {
    let a = spoken(expected);
    let b = spoken(heard);
    let mut previous = vec![0usize; b.len() + 1];
    for &x in &a {
        let mut row = vec![0usize; b.len() + 1];
        for (j, &y) in b.iter().enumerate() {
            row[j + 1] = if x == y {
                previous[j] + 1
            } else {
                previous[j + 1].max(row[j])
            };
        }
        previous = row;
    }
    previous[b.len()] as f64 / a.len().max(1) as f64
}

fn transcribe(model: &Path, ffmpeg_path: &Path, file: &Path) -> Vec<podcast_core::model::Word> {
    let samples = ffmpeg::decode_f32(ffmpeg_path, file, whisper::RATE).unwrap();
    let (words, _) = whisper::transcribe(
        model,
        &samples,
        whisper::Options {
            language: "zh",
            hints: &[],
            verbatim: true,
        },
        |_| {},
        &AtomicBool::new(false),
    )
    .unwrap();
    words
}

fn text_of(words: &[podcast_core::model::Word]) -> String {
    words.iter().map(|word| word.text.as_str()).collect()
}

#[test]
#[ignore = "needs PODCAST_E2E fixture dir and WHISPER_MODEL"]
fn conversation_from_import_to_export() {
    let fixture = std::path::PathBuf::from(std::env::var("PODCAST_E2E").expect("PODCAST_E2E"));
    let model = std::path::PathBuf::from(std::env::var("WHISPER_MODEL").expect("WHISPER_MODEL"));
    let truth: serde_json::Value =
        serde_json::from_slice(&std::fs::read(fixture.join("truth.json")).unwrap()).unwrap();
    let said = |speaker: &str| -> String {
        truth["turns"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|turn| turn["speaker"] == speaker)
            .map(|turn| turn["text"].as_str().unwrap())
            .collect()
    };
    let ffmpeg_path = ffmpeg::find_ffmpeg().expect("ffmpeg");
    let root = std::env::temp_dir().join(format!("podcast-e2e-{}", store::new_id()));
    let (mut project, dir) = store::create(&root, "端到端", crate::show::DEFAULT_SHOW_ID).unwrap();
    let assets = store::assets_dir(&dir);
    let cancel = AtomicBool::new(false);

    // A field recorder file with one speaker per channel, split into tracks.
    let voices = media::import_voice(
        &ffmpeg_path,
        &fixture.join("both-stereo.wav"),
        &assets,
        true,
    )
    .unwrap();
    assert_eq!(voices.len(), 2);
    for (item, name) in voices.into_iter().zip(["主持人", "嘉宾"]) {
        assert!((item.duration - truth["duration"].as_f64().unwrap()).abs() < 0.05);
        let take = Take {
            id: store::new_id(),
            name: name.into(),
            asset: item.file,
            duration: item.duration,
            ..Take::default()
        };
        project.place_take(take, None, Some(0.0), &Track::voice_row(), &mut store::new_id);
    }
    let music = media::import_music(&ffmpeg_path, &fixture.join("music.mp3"), &assets).unwrap();
    project.tracks.push(Track {
        id: store::new_id(),
        name: "音乐".into(),
        kind: TrackKind::Music,
        gain_db: -6.0,
        clips: vec![Clip {
            id: store::new_id(),
            name: music.name,
            asset: music.file,
            asset_duration: music.duration,
            source_out: music.duration,
            ..Clip::default()
        }],
        ..Track::default()
    });

    let fillers: Vec<String> = DEFAULT_FILLERS
        .iter()
        .map(|word| (*word).to_string())
        .collect();
    for take in &mut project.takes {
        let mut words = transcribe(&model, &ffmpeg_path, &assets.join(&take.asset));
        remark_fillers(&mut words, &fillers);
        take.words = words;
    }

    if std::env::var("E2E_DEBUG").is_ok() {
        for take in &project.takes {
            for word in &take.words {
                println!(
                    "{} {:6.2}-{:6.2} {}",
                    take.name, word.start, word.end, word.text
                );
            }
        }
    }
    let open = |name: &str| Arc::new(AudioAsset::open(&assets.join(name)).unwrap());
    let voice_assets: Vec<Arc<AudioAsset>> =
        project.takes.iter().map(|take| open(&take.asset)).collect();
    let drops = {
        let sources: Vec<Source<'_>> = project
            .takes
            .iter()
            .zip(&voice_assets)
            .map(|(take, asset)| Source {
                words: &take.words,
                asset,
                offset: 0.0,
            })
            .collect();
        bleed::crosstalk(&sources, 6.0)
    };
    for (take, drops) in project.takes.iter_mut().zip(drops) {
        for index in drops.iter().rev() {
            take.words.remove(*index);
        }
    }
    let host = text_of(&project.takes[0].words);
    let guest = text_of(&project.takes[1].words);
    println!("host:  {host}\nguest: {guest}");
    let host_score = similarity(&said("host"), &host);
    let guest_score = similarity(&said("guest"), &guest);
    println!("recall host={host_score:.2} guest={guest_score:.2}");
    assert!(host_score > 0.85 && guest_score > 0.85);
    assert!(
        !host.contains("存款") && !guest.contains("欢迎收听"),
        "crosstalk left in"
    );
    let flagged: Vec<&str> = project
        .takes
        .iter()
        .flat_map(|take| &take.words)
        .filter(|word| word.filler.is_some())
        .map(|word| word.text.as_str())
        .collect();
    println!("fillers flagged: {flagged:?}");
    assert!(
        flagged.len() >= 3,
        "expected the 嗯/呃 hesitations to be flagged"
    );

    // What 精简 → 一键剪掉 and the long-pause rule do.
    for take in &mut project.takes {
        for word in &mut take.words {
            if word.filler.is_some() {
                word.deleted = true;
            }
        }
    }
    project.pause_rule.enabled = true;
    project.pause_rule.longer_than = 1.0;
    project.pause_rule.keep = 0.5;
    let energy = {
        let refs: Vec<(&AudioAsset, f64)> = voice_assets
            .iter()
            .map(|asset| (asset.as_ref(), 0.0))
            .collect();
        EnergyEnvelope::from_tracks(&refs, project.session_duration())
    };
    let cut = timeline::compute(&project, Some(&energy));
    let saved = cut.session_duration - cut.voice_duration;
    println!(
        "session {:.2}s → edited {:.2}s (saved {saved:.2}s, {} cuts)",
        cut.session_duration,
        cut.voice_duration,
        cut.removed.len()
    );
    assert!(saved > 4.0, "two long pauses alone should save over 4 s");

    for index in 0..2 {
        let source = project.takes[index].asset.clone();
        let file = format!("studio-{}.wav", store::new_id());
        enhance::enhance(
            &ffmpeg_path,
            &assets.join(&source),
            &assets.join(&file),
            None,
            &EnhanceOptions::default(),
            &mut |_, _| {},
            &cancel,
        )
        .unwrap();
        let before = AudioAsset::open(&assets.join(&source)).unwrap().duration();
        let after = AudioAsset::open(&assets.join(&file)).unwrap().duration();
        assert!(
            (before - after).abs() < 0.01,
            "enhance changed the length {before} → {after}"
        );
        project.takes[index].enhanced_asset = Some(file);
    }
    store::save(&dir, &project).unwrap();

    let lookup = |name: &str| AudioAsset::open(&assets.join(name)).ok().map(Arc::new);
    let mixer = Mixer::build(&project, &cut, &lookup);
    let output = dir.join("episode.mp3");
    media::export_audio(
        &ffmpeg_path,
        &mixer,
        &store::cache_dir(&dir),
        &ExportOptions {
            path: output.to_string_lossy().into_owned(),
            format: "mp3".into(),
            title: "端到端".into(),
            ..ExportOptions::default()
        },
        &mut |_, _| {},
        &cancel,
    )
    .unwrap();
    let exported = ffmpeg::decode_f32(&ffmpeg_path, &output, 16_000).unwrap();
    let length = exported.len() as f64 / 16_000.0;
    let loudness = ffmpeg::measure_loudness(&ffmpeg_path, &output, "")
        .unwrap()
        .unwrap();
    println!(
        "exported {length:.2}s (timeline {:.2}s), {loudness:.1} LUFS → {}",
        cut.output_duration,
        output.display()
    );
    assert!((length - cut.output_duration).abs() < 0.15);
    assert!((loudness + 16.0).abs() < 1.0);

    let heard = text_of(&transcribe(&model, &ffmpeg_path, &output));
    let expected: String = truth["turns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|turn| {
            turn["text"]
                .as_str()
                .unwrap()
                .replace("嗯，", "")
                .replace("呃，", "")
        })
        .collect();
    let recall = similarity(&expected, &heard);
    println!("after editing: {heard}\nrecall {recall:.2}");
    assert!(recall > 0.85, "content lost in editing");
    // A quiet filler glued to the next word at equal loudness has no energy
    // boundary to cut along, so one remnant can survive; the loud, separable
    // hesitations must all be gone.
    let surviving = heard.chars().filter(|c| matches!(c, '嗯' | '呃')).count();
    assert!(
        !heard.contains('呃') && surviving <= 1,
        "{surviving} hesitations survived the cut"
    );
    println!("project kept at {}", dir.display());
}
