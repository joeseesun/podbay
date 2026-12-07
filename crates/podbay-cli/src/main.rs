/**
 * [INPUT]: 依赖 clap 解析命令行参数；依赖 cli_args、commands、output 模块执行并按 TTY/JSON 输出结果
 * [OUTPUT]: 无导出；作为 podbay 命令行二进制入口，统一映射错误退出码
 * [POS]: podbay-cli 可执行文件入口（打包进 泊声.app/Contents/Helpers/podbay，软链至 ~/.local/bin/podbay）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
mod cli_args;
mod client;
mod commands;
mod output;

use std::process::ExitCode;

use clap::Parser;
use clap::error::ErrorKind;
use podbay_cli_protocol::{CliError, ErrorCode};

use crate::cli_args::Cli;
use crate::output::OutputMode;

fn main() -> ExitCode {
    let raw_args: Vec<String> = std::env::args().collect();
    let wants_json = raw_args.iter().any(|arg| arg == "--json");

    let cli = match Cli::try_parse_from(&raw_args) {
        Ok(cli) => cli,
        Err(err) => {
            if matches!(err.kind(), ErrorKind::DisplayHelp | ErrorKind::DisplayVersion) {
                let _ = err.print();
                return ExitCode::SUCCESS;
            }
            let out = OutputMode::detect(wants_json);
            if out.json {
                let clean = err.render().to_string();
                let cli_err = CliError::new(ErrorCode::InvalidArguments, clean.trim());
                out.print_error(&cli_err);
            } else {
                let _ = err.print();
            }
            return ExitCode::from(ErrorCode::InvalidArguments.exit_code() as u8);
        }
    };

    let out = OutputMode::detect(cli.json);
    match commands::run(cli, out) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            out.print_error(&err);
            ExitCode::from(err.code.exit_code() as u8)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_core_subcommands_cleanly() {
        assert!(Cli::try_parse_from(["podbay", "status"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "doctor", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "show", "list"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "project", "create", "第1期", "--show", "default"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "import", "latest", "/tmp/a.wav", "--split-channels"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "record", "start", "latest", "--duration", "10"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "pipeline", "start", "latest", "--auto-likely"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "export", "audio", "latest", "-o", "/tmp/out.mp3", "--force"]).is_ok());
        assert!(Cli::try_parse_from(["podbay", "export", "transcript", "latest", "--format", "srt"]).is_ok());
    }
}
