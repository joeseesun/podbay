use serde::{Deserialize, Serialize};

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
    pub solo: bool,
    pub asset: Option<String>,
    pub enhanced_asset: Option<String>,
    pub use_enhanced: bool,
    /// Where the asset starts on the recording (session) timeline.
    pub offset: f64,
    pub duration: f64,
    pub words: Vec<Word>,
    pub language: Option<String>,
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
            pan: 0.0,
            muted: false,
            solo: false,
            asset: None,
            enhanced_asset: None,
            use_enhanced: false,
            offset: 0.0,
            duration: 0.0,
            words: Vec::new(),
            language: None,
            clips: Vec::new(),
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
