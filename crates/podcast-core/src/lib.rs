//! [INPUT]: 无外部模块输入；汇总 podcast-core 纯音频与文稿处理子模块
//! [OUTPUT]: 导出 bleed、clap、cuts、disfluency、energy、enhance、ffmpeg、fillers、mixer、model、peaks、prompter、sfx、snap、spoken、stretch、timeline、transcript、wav
//! [POS]: podcast-core 的库根入口，为 src-tauri 提供零 UI 依赖的纯 Rust 音频与文稿处理原语
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

pub mod bleed;
pub mod clap;
pub mod cuts;
pub mod disfluency;
pub mod energy;
pub mod enhance;
pub mod ffmpeg;
pub mod fillers;
pub mod mixer;
pub mod model;
pub mod peaks;
pub mod prompter;
pub mod sfx;
pub mod snap;
pub mod spoken;
pub mod stretch;
pub mod timeline;
pub mod transcript;
pub mod wav;
