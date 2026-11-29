/**
 * [INPUT]: 依赖 serde 序列化；依赖 enhance::{EnhanceOptions, EnhanceReport} 作为说话人的美化处方与每次录音的实测结果
 * [OUTPUT]: 导出 Project、Take、Track、TrackKind、VoiceClip、PartSource、Clip、Word、Span、PauseRule、Marker、Placement、CoverCopy、CoverCopyOption、HighlightClip 等节目数据模型与 MUTE_DB、db_to_gain
 * [POS]: podcast-core 的节目文件（project.json）结构真相。三个概念各管一件事：
 *        Take = 一次录音或导入的人声文件，带文稿与降噪结果，原始录音永不改写；
 *        Track = 时间线上的一行，带名字、音量、静音与美化处方；任何一行都能同时放录音片段与音乐片段（TrackKind 只是新建时的默认用途）；
 *        VoiceClip = 一段 Take 放在某行上的位置。人声片段的 start 是录音时间（session 秒），剪辑表在它之上统一涟漪；
 *        音乐 Clip 的 start 是成片时间（output 秒）。两者不同，不要混用。
 *        人声可在同一行接着录：一行里按时间排着多个 VoiceClip
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */use serde::{Deserialize, Serialize};

use crate::enhance::{EnhanceOptions, EnhanceReport};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub start: f64,
    pub end: f64,
}

impl Span {
    pub fn new(start: f64, end: f64) -> Self {
        Self { start, end }
    }

    pub fn len(&self) -> f64 {
        (self.end - self.start).max(0.0)
    }

    pub fn is_empty(&self) -> bool {
        self.end <= self.start
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind {
    #[default]
    Voice,
    Music,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub deleted: bool,
    pub filler: Option<String>,
}

/// 人声片段用哪一版声音
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartSource {
    /// 跟随这一行的「成片用处理后 / 原声」设置
    #[default]
    Auto,
    /// 这一段用原声（比如处理过度的地方）
    Original,
    /// 这一段用处理后的声音
    Enhanced,
}

/// 一次录音或导入的人声文件。文稿与降噪结果跟着文件走，不跟着行走
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Take {
    pub id: String,
    /// 录音时的音源名，比如「主持人」
    pub name: String,
    pub asset: String,
    pub enhanced_asset: Option<String>,
    /// 降噪后、整形前的中间结果。原声减去它 = 被拿掉的声音
    pub repaired_asset: Option<String>,
    pub enhance_report: Option<EnhanceReport>,
    pub duration: f64,
    /// 逐字文稿，时间是文件内秒数
    pub words: Vec<Word>,
    pub language: Option<String>,
}

impl Take {
    /// 播放原声时补的增益（dB），让原声与处理后同响度。没有处理结果时为 0
    pub fn original_trim_db(&self) -> f32 {
        if self.enhanced_asset.is_none() {
            return 0.0;
        }
        self.enhance_report
            .as_ref()
            .map_or(0.0, |report| report.original_trim_db)
    }
}

/// 一段 Take 放在某一行上。start 是录音时间（session 秒），source_in/out 是文件内秒数
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceClip {
    pub id: String,
    pub take: String,
    pub start: f64,
    pub source_in: f64,
    pub source_out: f64,
    pub gain_db: f32,
    pub fade_in: f64,
    pub fade_out: f64,
    pub source: PartSource,
    pub muted: bool,
}

impl Default for VoiceClip {
    fn default() -> Self {
        Self {
            id: String::new(),
            take: String::new(),
            start: 0.0,
            source_in: 0.0,
            source_out: 0.0,
            gain_db: 0.0,
            fade_in: 0.0,
            fade_out: 0.0,
            source: PartSource::Auto,
            muted: false,
        }
    }
}

impl VoiceClip {
    pub fn length(&self) -> f64 {
        (self.source_out - self.source_in).max(0.0)
    }

    pub fn length_at(&self, speed: f64) -> f64 {
        self.length() / speed.max(0.25)
    }

    pub fn end(&self) -> f64 {
        self.start + self.length()
    }

    pub fn end_at(&self, speed: f64) -> f64 {
        self.start + self.length_at(speed)
    }

    /// 文件内时间 → 录音时间的平移量：session = source + shift
    pub fn shift(&self) -> f64 {
        self.start - self.source_in
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Clip {
    pub id: String,
    pub name: String,
    pub asset: String,
    pub asset_duration: f64,
    pub source_in: f64,
    pub source_out: f64,
    /// Seconds on the edited (output) timeline.
    pub start: f64,
    pub gain_db: f32,
    pub fade_in: f64,
    pub fade_out: f64,
    pub muted: bool,
}

impl Default for Clip {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            asset: String::new(),
            asset_duration: 0.0,
            source_in: 0.0,
            source_out: 0.0,
            start: 0.0,
            gain_db: 0.0,
            fade_in: 1.0,
            fade_out: 2.0,
            muted: false,
        }
    }
}

impl Clip {
    pub fn length(&self) -> f64 {
        (self.source_out - self.source_in).max(0.0)
    }

    pub fn length_at(&self, speed: f64) -> f64 {
        self.length() / speed.max(0.25)
    }

    pub fn end_at(&self, speed: f64) -> f64 {
        self.start + self.length_at(speed)
    }
}

fn default_speed() -> f32 {
    1.0
}

/// 时间线上的一行。录音片段放 voice_clips，音乐片段放 clips，两者可以同在一行
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub color: Option<String>,
    pub gain_db: f32,
    pub muted: bool,
    pub locked: bool,
    /// 整轨非破坏性播放/导出倍速（0.5–2.0），默认 1.0；原文件与文稿时间戳不变
    #[serde(default = "default_speed")]
    pub speed: f32,
    /// 这位说话人的美化处方（力度、音色等），这一行的所有录音共用
    pub enhance: EnhanceOptions,
    /// 成片默认用处理后的声音；单个片段可用 PartSource 改
    pub use_enhanced: bool,
    pub voice_clips: Vec<VoiceClip>,
    pub clips: Vec<Clip>,
    pub duck: bool,
    pub duck_db: f32,
}

impl Default for Track {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            kind: TrackKind::Voice,
            color: None,
            gain_db: 0.0,
            muted: false,
            locked: false,
            speed: 1.0,
            enhance: EnhanceOptions::default(),
            use_enhanced: false,
            voice_clips: Vec::new(),
            clips: Vec::new(),
            duck: true,
            duck_db: -14.0,
        }
    }
}

impl Track {
    /// 内置默认的人声行：用处理后的声音、默认处方。宿主没有用户设置时以它为模板
    pub fn voice_row() -> Track {
        Track { use_enhanced: true, ..Track::default() }
    }

    pub fn effective_speed(&self) -> f64 {
        f64::from(crate::speed::normalize_speed(self.speed))
    }

    /// 这一行人声内容的结束时间（录音时间）。「接着录」从这里开始
    pub fn voice_end(&self) -> f64 {
        let speed = self.effective_speed();
        self.voice_clips
            .iter()
            .map(|clip| clip.end_at(speed))
            .fold(0.0, f64::max)
    }
}

/// 一段人声放在哪：所在行、片段与录音文件
#[derive(Clone, Copy, Debug)]
pub struct Placement<'a> {
    pub track_index: usize,
    pub track: &'a Track,
    pub clip: &'a VoiceClip,
    pub take_index: usize,
    pub take: &'a Take,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PauseRule {
    pub enabled: bool,
    pub longer_than: f64,
    pub keep: f64,
}

impl Default for PauseRule {
    fn default() -> Self {
        Self {
            enabled: false,
            longer_than: 1.0,
            keep: 0.5,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MarkerKind {
    #[default]
    Chapter,
    Highlight,
    Todo,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Marker {
    pub id: String,
    /// Position on the recording (session) timeline in seconds.
    pub time: f64,
    pub label: String,
    pub kind: MarkerKind,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CoverCopyOption {
    pub title: String,
    pub subtitle: String,
    pub tag: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HighlightClip {
    pub title: String,
    pub start: f64,
    pub end: f64,
    pub quote: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CoverCopy {
    pub options: Vec<CoverCopyOption>,
    pub highlights: Vec<HighlightClip>,
    pub generated_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    /// 所有人声录音文件；时间线上的位置由 Track::voice_clips 决定
    pub takes: Vec<Take>,
    pub tracks: Vec<Track>,
    /// Ranges removed from every voice track, in session seconds.
    pub manual_cuts: Vec<Span>,
    pub pause_rule: PauseRule,
    pub master_gain_db: f32,
    pub show_notes: Option<String>,
    /// AI 基于逐字稿生成并持久化的封面文案候选与推荐高光切片
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_copy: Option<CoverCopy>,
    /// Teleprompter text read while recording.
    pub script: String,
    /// User-placed chapters, highlight bookmarks and edit TODOs.
    pub markers: Vec<Marker>,
    /// 所属节目（Show）的 id。旧数据没有这个字段，读入为空串，由宿主迁移到默认节目。
    pub show_id: String,
}

impl Default for Project {
    fn default() -> Self {
        Self {
            version: 1,
            id: String::new(),
            name: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
            takes: Vec::new(),
            tracks: Vec::new(),
            manual_cuts: Vec::new(),
            pause_rule: PauseRule::default(),
            master_gain_db: 0.0,
            show_notes: None,
            cover_copy: None,
            script: String::new(),
            markers: Vec::new(),
            show_id: String::new(),
        }
    }
}

impl Project {
    /// 有录音片段的行（空行和只有音乐的行不算：对齐、说话人数、流水线都只关心录了人声的行）
    pub fn voice_tracks(&self) -> impl Iterator<Item = &Track> {
        self.tracks
            .iter()
            .filter(|track| !track.voice_clips.is_empty())
    }

    pub fn take_index(&self, id: &str) -> Option<usize> {
        self.takes.iter().position(|take| take.id == id)
    }

    pub fn take(&self, id: &str) -> Option<&Take> {
        self.takes.iter().find(|take| take.id == id)
    }

    /// 所有人声片段与它们的录音文件，按行、行内顺序。找不到文件的片段跳过
    pub fn placements(&self) -> impl Iterator<Item = Placement<'_>> {
        self.tracks
            .iter()
            .enumerate()
            .flat_map(move |(track_index, track)| {
                track.voice_clips.iter().filter_map(move |clip| {
                    let take_index = self.take_index(&clip.take)?;
                    Some(Placement {
                        track_index,
                        track,
                        clip,
                        take_index,
                        take: &self.takes[take_index],
                    })
                })
            })
    }

    /// 录音文件所在的行（第一个用到它的片段所在行）
    pub fn take_track(&self, take_id: &str) -> Option<&Track> {
        self.voice_tracks()
            .find(|track| track.voice_clips.iter().any(|clip| clip.take == take_id))
    }

    /// 录音文件整体放在录音时间轴的哪里（第一个片段的平移量）。只拆分不挪动时，同一文件的片段平移量相同
    pub fn take_shift(&self, take_id: &str) -> Option<f64> {
        self.placements()
            .find(|placed| placed.take.id == take_id)
            .map(|placed| placed.clip.shift())
    }

    /// 时间线上用到的每个录音文件一次：文件、所在行、平移量（session = 文件内时间 + shift）。
    /// 能量包络、声纹、串音、拍手对齐都按「整个文件放在哪」计算
    pub fn placed_takes(&self) -> Vec<(&Take, &Track, f64)> {
        let mut seen = std::collections::HashSet::new();
        self.placements()
            .filter(|placed| seen.insert(placed.take.id.as_str()))
            .map(|placed| (placed.take, placed.track, placed.clip.shift()))
            .collect()
    }

    /// 把一段新录音放上时间线，返回所在行的 id。
    /// 行的选择：给定的人声行 → 同名的人声行（同一位说话人接着录）→ 新建一行（重名时加序号）。
    /// 新建的行从 `template` 拷贝处理设置（宿主按用户的「默认处理」给出）。`start` 为 None 时接在这一行已有内容之后。
    /// 新录音要被听到：它占的时间从手动剪切里扣掉。否则补录落进以前删片段留下的剪切区，有波形却放不出声
    pub fn place_take(
        &mut self,
        take: Take,
        track: Option<&str>,
        start: Option<f64>,
        template: &Track,
        new_id: &mut dyn FnMut() -> String,
    ) -> String {
        let index = track
            .and_then(|id| {
                self.tracks
                    .iter()
                    .position(|item| item.id == id)
            })
            .or_else(|| {
                self.tracks
                    .iter()
                    .position(|item| item.name == take.name)
            })
            .unwrap_or_else(|| {
                let name = self.unique_track_name(&take.name);
                self.tracks.push(Track {
                    id: new_id(),
                    name,
                    voice_clips: Vec::new(),
                    clips: Vec::new(),
                    ..template.clone()
                });
                self.tracks.len() - 1
            });
        let row = &mut self.tracks[index];
        let start = start.unwrap_or_else(|| row.voice_end()).max(0.0);
        let heard = Span::new(start, start + take.duration);
        row.voice_clips.push(VoiceClip {
            id: new_id(),
            take: take.id.clone(),
            start,
            source_out: take.duration,
            ..VoiceClip::default()
        });
        row.voice_clips.sort_by(|a, b| a.start.total_cmp(&b.start));
        let id = row.id.clone();
        self.takes.push(take);
        self.manual_cuts = subtract_span(&self.manual_cuts, heard);
        id
    }

    /// 行名去重：「主持人」已存在时返回「主持人 2」
    pub fn unique_track_name(&self, name: &str) -> String {
        let base = if name.trim().is_empty() { "人声" } else { name.trim() };
        let taken = |candidate: &str| self.tracks.iter().any(|track| track.name == candidate);
        if !taken(base) {
            return base.to_string();
        }
        (2..)
            .map(|n| format!("{base} {n}"))
            .find(|candidate| !taken(candidate))
            .unwrap_or_default()
    }

    pub fn session_duration(&self) -> f64 {
        self.placements()
            .map(|placed| placed.clip.end_at(placed.track.effective_speed()))
            .fold(0.0, f64::max)
    }
}

pub const MUTE_DB: f32 = -60.0;

pub fn db_to_gain(db: f32) -> f32 {
    if db <= MUTE_DB {
        0.0
    } else {
        10f32.powf(db / 20.0)
    }
}

/// 从一组区间里扣掉一段：跨过它的区间拆成两半，被它盖住的整段去掉
fn subtract_span(spans: &[Span], cut: Span) -> Vec<Span> {
    spans
        .iter()
        .flat_map(|span| {
            if span.end <= cut.start || span.start >= cut.end {
                return vec![*span];
            }
            [Span::new(span.start, cut.start), Span::new(cut.end, span.end)]
                .into_iter()
                .filter(|piece| piece.len() > 1e-6)
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn take(id: &str, name: &str, duration: f64) -> Take {
        Take {
            id: id.into(),
            name: name.into(),
            asset: format!("{id}.wav"),
            duration,
            ..Take::default()
        }
    }

    #[test]
    fn same_speaker_appends_on_the_same_row() {
        let mut project = Project::default();
        let mut seq = 0;
        let mut id = || {
            seq += 1;
            format!("id{seq}")
        };
        let first = project.place_take(take("a", "主持人", 10.0), None, None, &Track::voice_row(), &mut id);
        let second = project.place_take(take("b", "主持人", 5.0), None, None, &Track::voice_row(), &mut id);
        assert_eq!(first, second);
        assert_eq!(project.tracks.len(), 1);
        let clips = &project.tracks[0].voice_clips;
        assert_eq!(clips.len(), 2);
        assert!((clips[1].start - 10.0).abs() < 1e-9);
        assert!((project.session_duration() - 15.0).abs() < 1e-9);
        // 新说话人开新行；重名加序号
        project.place_take(take("c", "嘉宾", 3.0), None, Some(0.0), &Track::voice_row(), &mut id);
        assert_eq!(project.tracks.len(), 2);
        assert_eq!(project.unique_track_name("主持人"), "主持人 2");
    }

    #[test]
    fn new_take_is_heard_inside_old_cuts() {
        let mut project = Project::default();
        let mut seq = 0;
        let mut id = || {
            seq += 1;
            format!("id{seq}")
        };
        // 以前删片段留下 8–18 秒的剪切；补录 4 秒落在 10–14
        project.manual_cuts = vec![Span::new(0.0, 2.0), Span::new(8.0, 18.0)];
        project.place_take(take("a", "嘉宾", 4.0), None, Some(10.0), &Track::voice_row(), &mut id);
        assert_eq!(project.manual_cuts, vec![Span::new(0.0, 2.0), Span::new(8.0, 10.0), Span::new(14.0, 18.0)]);
    }

    #[test]
    fn db_to_gain_mutes_at_threshold_and_defaults_backward_compatible() {
        assert_eq!(db_to_gain(-60.0), 0.0);
        assert_eq!(db_to_gain(-65.0), 0.0);
        assert!((db_to_gain(0.0) - 1.0).abs() < 1e-6);

        let track: Track = serde_json::from_str(r#"{"id":"t1","name":"主持人","voiceClips":[{"id":"v1","take":"k1"}]}"#).unwrap();
        assert!(!track.locked);
        assert!(!track.voice_clips[0].muted);
        assert!((track.speed - 1.0).abs() < 1e-6);
    }
}
