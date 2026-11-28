/**
 * [INPUT]: 依赖 serde 序列化；依赖 enhance::{EnhanceOptions, EnhanceReport} 作为说话人的美化处方与每次录音的实测结果
 * [OUTPUT]: 导出 Project、Take、Track、TrackKind、VoiceClip、PartSource、Clip、Word、Span、PauseRule、Marker、Placement 等节目数据模型与 db_to_gain
 * [POS]: podcast-core 的节目文件（project.json）结构真相。三个概念各管一件事：
 *        Take = 一次录音或导入的人声文件，带文稿与降噪结果，原始录音永不改写；
 *        Track = 时间线上的一行（一位说话人或一条音乐轨），带名字、音量、静音与美化处方；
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
        }
    }
}

impl VoiceClip {
    pub fn length(&self) -> f64 {
        (self.source_out - self.source_in).max(0.0)
    }

    pub fn end(&self) -> f64 {
        self.start + self.length()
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
        }
    }
}

impl Clip {
    pub fn length(&self) -> f64 {
        (self.source_out - self.source_in).max(0.0)
    }
}

/// 时间线上的一行。人声行放 voice_clips，音乐行放 clips
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub color: Option<String>,
    pub gain_db: f32,
    pub muted: bool,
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
    /// 这一行人声内容的结束时间（录音时间）。「接着录」从这里开始
    pub fn voice_end(&self) -> f64 {
        self.voice_clips.iter().map(VoiceClip::end).fold(0.0, f64::max)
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
            script: String::new(),
            markers: Vec::new(),
            show_id: String::new(),
        }
    }
}

impl Project {
    /// 人声行（不管有没有内容）
    pub fn voice_tracks(&self) -> impl Iterator<Item = &Track> {
        self.tracks
            .iter()
            .filter(|track| track.kind == TrackKind::Voice)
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
            .filter(|(_, track)| track.kind == TrackKind::Voice)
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

    pub fn session_duration(&self) -> f64 {
        self.placements()
            .map(|placed| placed.clip.end())
            .fold(0.0, f64::max)
    }
}

pub fn db_to_gain(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}
