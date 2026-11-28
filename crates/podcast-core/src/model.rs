/**
 * [INPUT]: 依赖 serde 序列化；依赖 enhance::{EnhanceOptions, EnhanceReport} 作为人声轨的美化处方与实测结果
 * [OUTPUT]: 导出 Project、Track、TrackKind、Word、Clip、VoicePart、PartSource、Span、PauseRule、Marker 等节目数据模型与 db_to_gain
 * [POS]: podcast-core 的节目文件（project.json）结构真相。字段一律 serde(default)，旧节目缺字段照常读入。
 *        人声轨同时记原声、成品、降噪中间结果三份素材名，原始录音永不改写。
 *        人声片段 VoicePart 是叠在剪辑表上的属性层（音量、淡入淡出、声音版本），拆分在前端完成
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use serde::{Deserialize, Serialize};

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
    /// 跟随整轨的「成片用处理后 / 原声」设置
    #[default]
    Auto,
    /// 这一段用原声（比如处理过度的地方）
    Original,
    /// 这一段用处理后的声音
    Enhanced,
}

/// 人声轨上的一个片段：拆分点之间的区间，挂着这一段自己的音量、淡入淡出与声音版本。
/// 片段是叠在剪辑表上的属性层：删字、剪选区仍由 Timeline 统一处理，多轨同步不受影响。
/// 时间用素材内秒数（不含 Track::offset），调对齐偏移时片段跟着素材走
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoicePart {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub gain_db: f32,
    pub fade_in: f64,
    pub fade_out: f64,
    pub source: PartSource,
}

impl Default for VoicePart {
    fn default() -> Self {
        Self {
            id: String::new(),
            start: 0.0,
            end: 0.0,
            gain_db: 0.0,
            fade_in: 0.0,
            fade_out: 0.0,
            source: PartSource::Auto,
        }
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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub color: Option<String>,
    pub gain_db: f32,
    pub pan: f32,
    pub muted: bool,
    /// 已废弃：界面不再提供独奏，混音器忽略它。只为旧节目读取兼容保留
    pub solo: bool,
    pub asset: Option<String>,
    pub enhanced_asset: Option<String>,
    pub use_enhanced: bool,
    /// 降噪后、整形前的中间结果。原声减去它 = 被拿掉的声音
    pub repaired_asset: Option<String>,
    /// 这条人声的美化处方（力度、音色等），随节目保存，可按说话人分别设置
    pub enhance: EnhanceOptions,
    /// 最近一次美化的实测结果；原声按其中的 original_trim_db 补偿到与成品同响度
    pub enhance_report: Option<EnhanceReport>,
    /// Where the asset starts on the recording (session) timeline.
    pub offset: f64,
    pub duration: f64,
    pub words: Vec<Word>,
    pub language: Option<String>,
    pub clips: Vec<Clip>,
    /// 人声片段，按 start 排序、首尾相接覆盖整段素材。为空 = 整轨一段、无片段设置
    pub parts: Vec<VoicePart>,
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
            pan: 0.0,
            muted: false,
            solo: false,
            asset: None,
            enhanced_asset: None,
            use_enhanced: false,
            repaired_asset: None,
            enhance: EnhanceOptions::default(),
            enhance_report: None,
            offset: 0.0,
            duration: 0.0,
            words: Vec::new(),
            language: None,
            clips: Vec::new(),
            parts: Vec::new(),
            duck: true,
            duck_db: -14.0,
        }
    }
}

impl Track {
    pub fn active_asset(&self) -> Option<&str> {
        if self.use_enhanced
            && let Some(enhanced) = &self.enhanced_asset
        {
            return Some(enhanced);
        }
        self.asset.as_deref()
    }

    /// 片段视图：没有拆分过时返回覆盖整段素材的一个默认片段
    pub fn voice_parts(&self) -> Vec<VoicePart> {
        if self.parts.is_empty() {
            vec![VoicePart {
                end: self.duration.max(0.0),
                ..VoicePart::default()
            }]
        } else {
            self.parts.clone()
        }
    }

    /// 播放原声时补的增益（dB），让原声与成品同响度。没有美化结果时为 0
    pub fn original_trim_db(&self) -> f32 {
        if self.enhanced_asset.is_none() {
            return 0.0;
        }
        self.enhance_report
            .as_ref()
            .map_or(0.0, |report| report.original_trim_db)
    }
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
    pub fn voice_tracks(&self) -> impl Iterator<Item = &Track> {
        self.tracks
            .iter()
            .filter(|track| track.kind == TrackKind::Voice && track.asset.is_some())
    }

    pub fn session_duration(&self) -> f64 {
        self.voice_tracks()
            .map(|track| track.offset + track.duration)
            .fold(0.0, f64::max)
    }
}

pub fn db_to_gain(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}
