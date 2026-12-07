/**
 * [INPUT]: 依赖 std::io::IsTerminal 自动区分终端与管道输出；依赖 podbay_cli_protocol::CliError 与 serde_json
 * [OUTPUT]: 导出 OutputMode、print_json / print_error / format_duration / format_bytes 等终端与 JSON 输出原语
 * [POS]: podbay-cli 输出渲染层，严格遵循 Rockshot 约定：非 TTY 或传入 --json 输出结构化 JSON，TTY 下输出简洁易读文本，错误始终走 stderr
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::io::IsTerminal;

use podbay_cli_protocol::CliError;
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug)]
pub struct OutputMode {
    pub json: bool,
    pub pretty: bool,
}

impl OutputMode {
    pub fn detect(force_json: bool) -> Self {
        let tty = std::io::stdout().is_terminal();
        Self {
            json: force_json || !tty,
            pretty: tty,
        }
    }

    pub fn print_value(&self, value: &Value) {
        if self.pretty {
            println!("{}", serde_json::to_string_pretty(value).unwrap_or_default());
        } else {
            println!("{}", serde_json::to_string(value).unwrap_or_default());
        }
    }

    pub fn print_error(&self, err: &CliError) {
        let stderr_tty = std::io::stderr().is_terminal();
        if self.json || !stderr_tty {
            let body = json!({ "error": err });
            if self.pretty && stderr_tty {
                eprintln!("{}", serde_json::to_string_pretty(&body).unwrap_or_default());
            } else {
                eprintln!("{}", serde_json::to_string(&body).unwrap_or_default());
            }
        } else {
            eprintln!("错误 [{}]: {}", err.code.as_str(), err.message);
            if let Some(ref hint) = err.hint {
                eprintln!("提示: {hint}");
            }
        }
    }
}

pub fn format_duration(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

pub fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_durations_and_bytes_cleanly() {
        assert_eq!(format_duration(0.0), "00:00");
        assert_eq!(format_duration(125.4), "02:05");
        assert_eq!(format_duration(3661.0), "01:01:01");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(2048), "2.0 KB");
        assert_eq!(format_bytes(3 * 1024 * 1024), "3.0 MB");
    }
}
