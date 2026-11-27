/**
 * [INPUT]: 依赖 podcast_core::model、media::import_music、state::AppState、store、tasks，以及打包进 resources/music/ 的 20 首内置 MP3 曲库
 * [OUTPUT]: 导出 BuiltinMusicTrack、BUILTIN_MUSIC_TRACKS 与 list_builtin_music、builtin_music_audio、add_builtin_music IPC 命令
 * [POS]: 内置配乐曲库服务端边界：防止路径穿越并兼容开发期源码目录与打包后 Contents/Resources/resources/music 目录
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::PathBuf;

use anyhow::{Context, bail};
use podcast_core::model::{Clip, Track, TrackKind};
use serde::Serialize;
use serde_json::json;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

use crate::commands::CmdResult;
use crate::state::AppState;
use crate::{media, store, tasks};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinMusicTrack {
    pub id: String,
    pub title: String,
    pub mood: String,
    pub mood_label: String,
    pub description: String,
    pub file: String,
}

struct MusicSpec {
    id: &'static str,
    title: &'static str,
    mood: &'static str,
    mood_label: &'static str,
    description: &'static str,
    file: &'static str,
}

const CATALOG: &[MusicSpec] = &[
    // 片头开场 (intro)
    MusicSpec {
        id: "friendly-welcome",
        title: "暖场欢迎 · Friendly Welcome",
        mood: "intro",
        mood_label: "片头开场",
        description: "明亮亲切，适合作为全期开场铺垫",
        file: "friendly-welcome.mp3",
    },
    MusicSpec {
        id: "building-momentum",
        title: "渐入佳境 · Building Momentum",
        mood: "intro",
        mood_label: "片头开场",
        description: "层层推进，适合干货分享或开场破冰",
        file: "building-momentum.mp3",
    },
    MusicSpec {
        id: "exploration-theme",
        title: "探索启程 · Exploration Theme",
        mood: "intro",
        mood_label: "片头开场",
        description: "带一点好奇与故事感，适合人物/行业对谈",
        file: "exploration-theme.mp3",
    },
    // 温和铺底 (bed)
    MusicSpec {
        id: "instrumental-bed",
        title: "轻量铺底 · Instrumental Bed",
        mood: "bed",
        mood_label: "温和铺底",
        description: "几乎不抢人声频段，垫在口播下最稳妥",
        file: "instrumental-bed.mp3",
    },
    MusicSpec {
        id: "focus-flow",
        title: "专注心流 · Focus Flow",
        mood: "bed",
        mood_label: "温和铺底",
        description: "干净克制，适合长段独白与知识讲解",
        file: "focus-flow.mp3",
    },
    MusicSpec {
        id: "lofi-study-calm-peaceful-chill-hop-fassounds",
        title: "静心阅读 · Study",
        mood: "bed",
        mood_label: "温和铺底",
        description: "松弛平和，读书/笔记/复盘类节目百搭",
        file: "lofi-study-calm-peaceful-chill-hop-fassounds.mp3",
    },
    MusicSpec {
        id: "lofi-smooth-pulsebox",
        title: "柔滑律动 · Smooth",
        mood: "bed",
        mood_label: "温和铺底",
        description: "顺滑温柔的低频律动，适合聊天过渡",
        file: "lofi-smooth-pulsebox.mp3",
    },
    // 深夜 Lo-fi (lofi)
    MusicSpec {
        id: "good-night-lofi-cozy-chill-fassounds",
        title: "晚安微醺 · Good Night",
        mood: "lofi",
        mood_label: "深夜 Lo-fi",
        description: "暖灯夜话质感，适合睡前与情感话题",
        file: "good-night-lofi-cozy-chill-fassounds.mp3",
    },
    MusicSpec {
        id: "raindrops-lofi-sleep-bluelike",
        title: "雨夜轻眠 · Raindrops",
        mood: "lofi",
        mood_label: "深夜 Lo-fi",
        description: "细腻舒缓，适合慢节奏思考与夜聊",
        file: "raindrops-lofi-sleep-bluelike.mp3",
    },
    MusicSpec {
        id: "cassette-retrositive",
        title: "复古磁带 · Cassette",
        mood: "lofi",
        mood_label: "深夜 Lo-fi",
        description: "温暖怀旧质感，适合书影音与文化闲谈",
        file: "cassette-retrositive.mp3",
    },
    MusicSpec {
        id: "lofi-cinematic-pulsebox",
        title: "电影氛围 · Cinematic",
        mood: "lofi",
        mood_label: "深夜 Lo-fi",
        description: "略带画面感，适合叙事转折与观点总结",
        file: "lofi-cinematic-pulsebox.mp3",
    },
    MusicSpec {
        id: "ambient-trap-empty-streets-dreamstate-openmindaudio",
        title: "空街漫步 · Empty Streets",
        mood: "lofi",
        mood_label: "深夜 Lo-fi",
        description: "清冷城市夜色氛围，存在感鲜明",
        file: "ambient-trap-empty-streets-dreamstate-openmindaudio.mp3",
    },
    // 节奏活力 (upbeat)
    MusicSpec {
        id: "consistent-groove",
        title: "轻快节拍 · Consistent Groove",
        mood: "upbeat",
        mood_label: "节奏活力",
        description: "稳健轻快，适合产品/科技/创业类话题",
        file: "consistent-groove.mp3",
    },
    MusicSpec {
        id: "coffee-house-bump",
        title: "咖啡馆节奏 · Coffee House",
        mood: "upbeat",
        mood_label: "节奏活力",
        description: "轻松随性，像在咖啡馆里的周末对谈",
        file: "coffee-house-bump.mp3",
    },
    MusicSpec {
        id: "sunday-mood-lofi-cafe-upbeat-bluelike",
        title: "周日午后 · Sunday Mood",
        mood: "upbeat",
        mood_label: "节奏活力",
        description: "明朗暖洋洋，适合生活方式与旅行记录",
        file: "sunday-mood-lofi-cafe-upbeat-bluelike.mp3",
    },
    MusicSpec {
        id: "lofi-beats-mirostar",
        title: "轻拍节律 · Lofi Beats",
        mood: "upbeat",
        mood_label: "节奏活力",
        description: "鼓点清爽，适合高密度信息串场",
        file: "lofi-beats-mirostar.mp3",
    },
    MusicSpec {
        id: "lofi-hip-hop-leberch",
        title: "街头嘻哈 · Hip Hop",
        mood: "upbeat",
        mood_label: "节奏活力",
        description: "更有弹性与年轻感，适合快问快答或片头",
        file: "lofi-hip-hop-leberch.mp3",
    },
    MusicSpec {
        id: "electron",
        title: "电子脉冲 · Electron",
        mood: "upbeat",
        mood_label: "节奏活力",
        description: "鲜明电子合成器底色，适合前沿科技主题",
        file: "electron.mp3",
    },
    // 钢琴收尾 (outro)
    MusicSpec {
        id: "instrumental-fade-out",
        title: "柔和收尾 · Fade Out",
        mood: "outro",
        mood_label: "钢琴收尾",
        description: "自然下沉收束，适合片尾感谢与结尾口播",
        file: "instrumental-fade-out.mp3",
    },
    MusicSpec {
        id: "beyond-piano-edit",
        title: "钢琴余韵 · Beyond Piano",
        mood: "outro",
        mood_label: "钢琴收尾",
        description: "干净独奏钢琴，给深聊留下安静余韵",
        file: "beyond-piano-edit.mp3",
    },
];

impl From<&MusicSpec> for BuiltinMusicTrack {
    fn from(spec: &MusicSpec) -> Self {
        Self {
            id: spec.id.to_string(),
            title: spec.title.to_string(),
            mood: spec.mood.to_string(),
            mood_label: spec.mood_label.to_string(),
            description: spec.description.to_string(),
            file: spec.file.to_string(),
        }
    }
}

fn find_spec(id: &str) -> anyhow::Result<&'static MusicSpec> {
    CATALOG
        .iter()
        .find(|item| item.id == id)
        .with_context(|| format!("找不到内置曲目: {id}"))
}

fn dev_music_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/music")
}

/// 先查打包后的应用资源目录，再回退到源码开发目录。
pub fn resolve_music_path(app: &AppHandle, id: &str) -> anyhow::Result<(BuiltinMusicTrack, PathBuf)> {
    let spec = find_spec(id)?;
    let bundled = app
        .path()
        .resolve(format!("resources/music/{}", spec.file), BaseDirectory::Resource)
        .ok()
        .filter(|path| path.is_file());
    let path = match bundled {
        Some(path) => path,
        None => {
            let fallback = dev_music_dir().join(spec.file);
            if !fallback.is_file() {
                bail!("内置曲库文件缺失: {}", spec.file);
            }
            fallback
        }
    };
    Ok((spec.into(), path))
}

#[tauri::command]
pub fn list_builtin_music() -> Vec<BuiltinMusicTrack> {
    CATALOG.iter().map(BuiltinMusicTrack::from).collect()
}

#[tauri::command(async)]
pub fn builtin_music_audio(app: AppHandle, id: String) -> CmdResult<tauri::ipc::Response> {
    (|| {
        let (_, path) = resolve_music_path(&app, &id)?;
        let bytes = std::fs::read(&path).with_context(|| format!("读取内置音乐失败: {}", path.display()))?;
        Ok(tauri::ipc::Response::new(bytes))
    })()
    .map_err(|err: anyhow::Error| err.to_string())
}

#[tauri::command]
pub fn add_builtin_music(
    app: AppHandle,
    project_id: String,
    id: String,
    at: Option<f64>,
    role: Option<String>,
    track_id: Option<String>,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let dir = state.project_dir(&project_id).map_err(|e| e.to_string())?;
    let ffmpeg_path = state.ffmpeg().map_err(|e| e.to_string())?;
    let (meta, source_path) = resolve_music_path(&app, &id).map_err(|e| e.to_string())?;
    let pid = project_id.clone();

    Ok(tasks::spawn_blocking(
        &app,
        "import",
        &project_id,
        track_id.clone(),
        move |ctx| {
            let assets = store::assets_dir(&dir);
            std::fs::create_dir_all(&assets)?;
            ctx.progress(0.25, &format!("解码配乐 {}", meta.title));
            let imported = media::import_music(&ffmpeg_path, &source_path, &assets)?;
            let state = ctx.app().state::<AppState>();
            let (added, view) = state.mutate(ctx.app(), &pid, |project| {
                let output_dur = podcast_core::timeline::compute(project, None).output_duration;
                let (start, fade_in, fade_out) = match role.as_deref() {
                    Some("intro") => (0.0, 0.4, 2.5),
                    Some("outro") => ((output_dur - 20.0).max(0.0), 2.0, 3.0),
                    _ => (at.unwrap_or(0.0).max(0.0), 1.0, 2.0),
                };
                let clip = Clip {
                    id: store::new_id(),
                    name: meta.title.clone(),
                    asset: imported.file,
                    asset_duration: imported.duration,
                    source_in: 0.0,
                    source_out: imported.duration,
                    start,
                    fade_in,
                    fade_out,
                    ..Clip::default()
                };
                let existing = track_id.as_ref().and_then(|target_id| {
                    project
                        .tracks
                        .iter_mut()
                        .find(|track| &track.id == target_id && track.kind == TrackKind::Music)
                });
                let added = match existing {
                    Some(track) => {
                        track.duck = true;
                        track.clips.push(clip);
                        track.id.clone()
                    }
                    None => {
                        let new_id = store::new_id();
                        project.tracks.push(Track {
                            id: new_id.clone(),
                            name: "背景音乐".into(),
                            kind: TrackKind::Music,
                            gain_db: -6.0,
                            duck: true,
                            duck_db: -14.0,
                            clips: vec![clip],
                            ..Track::default()
                        });
                        new_id
                    }
                };
                Ok(vec![added])
            })?;
            ctx.progress(1.0, "已加入背景音乐");
            Ok(json!({ "added": added, "view": view }))
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn catalog_has_twenty_unique_existing_tracks() {
        assert_eq!(CATALOG.len(), 20);
        let mut ids = HashSet::new();
        let dir = dev_music_dir();
        for spec in CATALOG {
            assert!(ids.insert(spec.id), "duplicate id: {}", spec.id);
            let path = dir.join(spec.file);
            assert!(path.is_file(), "missing bundled music file: {}", path.display());
        }
        assert!(find_spec("../Cargo.toml").is_err());
    }
}
