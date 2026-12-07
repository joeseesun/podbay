/**
 * [INPUT]: 依赖 clap derive 声明全局选项与全量二级子命令
 * [OUTPUT]: 导出 Cli、Command 及各子命令枚举与参数结构体
 * [POS]: podbay-cli 的命令行接口定义层，覆盖状态体检、播客、节目、导入对齐、录音、转写美化、流水线、AI 文案、导出与模型管理
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use clap::{Args, Parser, Subcommand};

const AFTER_HELP: &str = "\
Output is JSON when stdout is not a terminal, or with --json.

Exit codes:
  0  success
  1  internal error or task failed
  2  invalid arguments or output already exists without --force
  3  missing permission or dependency (FFmpeg, ASR model, LLM, Microphone)
  4  show, project, track, device, file, or active recording not found
  5  Podbay unavailable, disabled, busy, launch timeout, or version mismatch
  6  cancelled
  7  not authorized";

#[derive(Parser, Debug)]
#[command(
    name = "podbay",
    about = "Control 泊声 Podbay from the command line: manage shows & episodes, record, import, transcribe, enhance, run pipelines, generate AI notes, and export.",
    after_help = AFTER_HELP,
    disable_version_flag = true
)]
pub struct Cli {
    /// Force JSON output even on a terminal (pretty-printed there)
    #[arg(long, global = true)]
    pub json: bool,

    /// Per-request timeout in seconds (long tasks default to at least 600s)
    #[arg(long, global = true)]
    pub timeout: Option<u64>,

    /// Seconds to wait when auto-launching Podbay in the background
    #[arg(long, global = true, default_value_t = 15)]
    pub launch_timeout: u64,

    /// Fail instead of launching Podbay if it is not running
    #[arg(long, global = true)]
    pub no_launch: bool,

    #[command(subcommand)]
    pub command: Command,
}

#[derive(Subcommand, Debug)]
pub enum Command {
    /// Show Podbay readiness (FFmpeg, ASR, AI, recording, library counts)
    Status,
    /// Check CLI binary, PATH, app bundle, socket, and status without launching Podbay
    Doctor,
    /// Show CLI and Podbay app versions without launching Podbay
    Version,
    /// Manage podcast shows (播客)
    Show {
        #[command(subcommand)]
        action: ShowAction,
    },
    /// Manage episodes / projects (节目)
    #[command(alias = "ep")]
    Project {
        #[command(subcommand)]
        action: ProjectAction,
    },
    /// Import voice or music audio/video files into an episode
    Import(ImportArgs),
    /// Run clap cross-correlation alignment on multi-track voice recordings
    Align {
        /// Episode ID, exact/prefix name, or "latest"
        project: String,
    },
    /// List available audio input devices
    Devices,
    /// Record audio into an episode
    Record {
        #[command(subcommand)]
        action: RecordAction,
    },
    /// Transcribe voice tracks (local Qwen3-ASR / Whisper or configured cloud engine)
    Transcribe(TranscribeArgs),
    /// Enhance voice tracks with Voice Doctor (denoise, leveler, EQ, loudness)
    Enhance(EnhanceArgs),
    /// Re-run rule-based filler word detection on an episode
    Fillers {
        /// Episode ID, exact/prefix name, or "latest"
        project: String,
    },
    /// Control the one-click production pipeline (align → repair → transcribe → trim → package)
    Pipeline {
        #[command(subcommand)]
        action: PipelineAction,
    },
    /// Run AI review, Show Notes generation, or cover copy extraction
    Ai {
        #[command(subcommand)]
        action: AiAction,
    },
    /// Export mastered audio, transcripts/subtitles, or a full publish bundle
    Export {
        #[command(subcommand)]
        action: ExportAction,
    },
    /// List or download local ASR models
    Models {
        #[command(subcommand)]
        action: ModelsAction,
    },
}

#[derive(Subcommand, Debug)]
pub enum ShowAction {
    /// List all shows
    List,
    /// Create a new show and set it as current
    Create { name: String },
    /// Switch current show (by ID or name)
    Use { show: String },
    /// Rename a show
    Rename { show: String, name: String },
    /// Delete a show (default show cannot be deleted)
    Delete {
        show: String,
        /// Move its episodes to Trash instead of reassigning to default show
        #[arg(long)]
        trash_episodes: bool,
    },
}

#[derive(Subcommand, Debug)]
pub enum ProjectAction {
    /// List episodes (optionally filtered by show)
    List {
        /// Filter by show ID or name
        #[arg(long)]
        show: Option<String>,
    },
    /// Show detailed info for an episode
    Info { project: String },
    /// Create a new episode
    Create {
        name: String,
        /// Target show ID or name (defaults to current show)
        #[arg(long)]
        show: Option<String>,
    },
    /// Rename an episode
    Rename { project: String, name: String },
    /// Move an episode to another show
    Move {
        project: String,
        #[arg(long)]
        show: String,
    },
    /// Move an episode to Trash (recoverable for 30 days)
    Delete { project: String },
    /// Print the on-disk directory path of an episode
    Path { project: String },
}

#[derive(Args, Debug)]
pub struct ImportArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Audio or video file paths to import
    #[arg(required = true)]
    pub files: Vec<String>,
    /// Track kind: voice (default) or music
    #[arg(long, default_value = "voice")]
    pub kind: String,
    /// Insert into an existing track ID
    #[arg(long)]
    pub track: Option<String>,
    /// Insert at timeline position (seconds)
    #[arg(long)]
    pub at: Option<f64>,
    /// Split dual-channel stereo recording into two voice tracks (L/R)
    #[arg(long)]
    pub split_channels: bool,
}

#[derive(Subcommand, Debug)]
pub enum RecordAction {
    /// Start recording into an episode (blocks until Ctrl-C or --duration unless --detach)
    Start(RecordStartArgs),
    /// Stop the active recording and save takes into the episode
    Stop {
        /// Discard the recorded audio instead of saving
        #[arg(long)]
        discard: bool,
    },
    /// Show whether a recording is currently active
    Status,
}

#[derive(Args, Debug)]
pub struct RecordStartArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Input device name (or substring); defaults to system default mic
    #[arg(long)]
    pub device: Option<String>,
    /// Speaker / track name
    #[arg(long)]
    pub name: Option<String>,
    /// Specific input channel index (0-based)
    #[arg(long)]
    pub channel: Option<u16>,
    /// Input gain in dB (-24 to +18)
    #[arg(long, default_value_t = 0.0)]
    pub gain: f32,
    /// Insert at timeline position in seconds (defaults to end of episode)
    #[arg(long)]
    pub at: Option<f64>,
    /// Record into an existing track ID
    #[arg(long)]
    pub track: Option<String>,
    /// Automatically stop after N seconds (attached mode)
    #[arg(long)]
    pub duration: Option<f64>,
    /// Return immediately after starting; stop later with `podbay record stop`
    #[arg(long)]
    pub detach: bool,
}

#[derive(Args, Debug)]
pub struct TranscribeArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Specific track or take IDs to transcribe (repeatable; defaults to all voice takes)
    #[arg(long = "track")]
    pub tracks: Vec<String>,
    /// Override ASR engine (e.g. local, doubao, openai, groq, deepseek)
    #[arg(long)]
    pub engine: Option<String>,
}

#[derive(Args, Debug)]
pub struct EnhanceArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Specific track ID or name (defaults to all voice tracks)
    #[arg(long)]
    pub track: Option<String>,
    /// Denoise mode: isolate (natural) or deep (heavy background removal)
    #[arg(long)]
    pub mode: Option<String>,
    /// Voice timbre preset: natural, warm, or clear
    #[arg(long)]
    pub timbre: Option<String>,
    /// Denoise strength (0.0 to 1.0)
    #[arg(long)]
    pub strength: Option<f32>,
    /// Target loudness in LUFS (e.g. -16, -14, -19)
    #[arg(long)]
    pub lufs: Option<f32>,
    /// Disable denoising (keep leveler/EQ/loudness)
    #[arg(long)]
    pub no_denoise: bool,
    /// Enable de-esser
    #[arg(long)]
    pub deess: bool,
}

#[derive(Subcommand, Debug)]
pub enum PipelineAction {
    /// Show pipeline status for an episode
    Status { project: String },
    /// Start the one-click pipeline
    Start {
        project: String,
        /// Return immediately without waiting for completion
        #[arg(long)]
        no_wait: bool,
        /// Automatically apply "likely" trims if prompted
        #[arg(long)]
        auto_likely: bool,
    },
    /// Resume a paused or failed pipeline
    Resume {
        project: String,
        #[arg(long)]
        no_wait: bool,
    },
    /// Rerun pipeline starting from a step (align|repair|transcribe|trim|package)
    Rerun {
        project: String,
        step: String,
        #[arg(long)]
        no_wait: bool,
    },
    /// Cancel a running pipeline
    Cancel { project: String },
}

#[derive(Subcommand, Debug)]
pub enum AiAction {
    /// Run LLM transcript review (mark fillers and fix typos)
    Review {
        project: String,
        #[arg(long = "track")]
        tracks: Vec<String>,
    },
    /// Generate Show Notes with configured AI model
    Notes {
        project: String,
        /// Style: xiaoyuzhou, deep, social, or brief
        #[arg(long)]
        style: Option<String>,
        /// Also save Show Notes to a file
        #[arg(short, long)]
        output: Option<String>,
        /// Overwrite existing output file
        #[arg(long)]
        force: bool,
    },
    /// Extract cover copy options and highlight clips
    CoverCopy { project: String },
}

#[derive(Subcommand, Debug)]
pub enum ExportAction {
    /// Export mastered podcast audio (EBU R128 loudness + ID3 + cover)
    Audio(ExportAudioArgs),
    /// Export transcript, subtitles, or chapters (prints to stdout if -o is omitted or -)
    Transcript(ExportTranscriptArgs),
    /// Export full publish bundle directory (audio + notes + srt + chapters + transcript)
    Bundle(ExportBundleArgs),
}

#[derive(Args, Debug)]
pub struct ExportAudioArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Output audio file path (.mp3, .m4a, .wav, .flac)
    #[arg(short, long)]
    pub output: String,
    /// Audio format: mp3, m4a, wav, or flac (inferred from -o extension by default)
    #[arg(long)]
    pub format: Option<String>,
    /// Bitrate in kbps for mp3/m4a (64-320)
    #[arg(long, default_value_t = 192)]
    pub bitrate: u32,
    /// Target loudness in LUFS
    #[arg(long, default_value_t = -16.0)]
    pub lufs: f32,
    /// Disable two-pass EBU R128 loudness normalization
    #[arg(long)]
    pub no_normalize: bool,
    /// Export mono instead of stereo
    #[arg(long)]
    pub mono: bool,
    /// Override ID3 title metadata
    #[arg(long, default_value = "")]
    pub title: String,
    /// Override ID3 artist metadata
    #[arg(long, default_value = "")]
    pub artist: String,
    /// Override ID3 album metadata
    #[arg(long, default_value = "")]
    pub album: String,
    /// Override ID3 comment metadata
    #[arg(long, default_value = "")]
    pub comment: String,
    /// Path to 1:1 PNG cover art to embed (mp3/m4a/flac)
    #[arg(long)]
    pub cover: Option<String>,
    /// Overwrite existing output file
    #[arg(long)]
    pub force: bool,
}

#[derive(Args, Debug)]
pub struct ExportTranscriptArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Output file path (omit or use "-" for stdout)
    #[arg(short, long)]
    pub output: Option<String>,
    /// Format: txt, md, srt, vtt, or chapters
    #[arg(long)]
    pub format: Option<String>,
    /// Overwrite existing output file
    #[arg(long)]
    pub force: bool,
}

#[derive(Args, Debug)]
pub struct ExportBundleArgs {
    /// Episode ID, exact/prefix name, or "latest"
    pub project: String,
    /// Parent directory where "{episode}-发布包" will be created
    #[arg(short, long)]
    pub output: String,
    /// Audio format: mp3, m4a, wav, or flac
    #[arg(long)]
    pub format: Option<String>,
    #[arg(long, default_value_t = 192)]
    pub bitrate: u32,
    #[arg(long, default_value_t = -16.0)]
    pub lufs: f32,
    #[arg(long)]
    pub no_normalize: bool,
    #[arg(long)]
    pub mono: bool,
    /// Path to 1:1 PNG cover art
    #[arg(long)]
    pub cover: Option<String>,
    #[arg(long)]
    pub no_audio: bool,
    #[arg(long)]
    pub no_notes: bool,
    #[arg(long)]
    pub no_srt: bool,
    #[arg(long)]
    pub no_chapters: bool,
    #[arg(long)]
    pub no_transcript: bool,
}

#[derive(Subcommand, Debug)]
pub enum ModelsAction {
    /// List available local ASR models and install status
    List,
    /// Download a local ASR model by ID
    Download { id: String },
}
