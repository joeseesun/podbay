/**
 * [INPUT]: 依赖 lib/api 的 api / CliInstallInfo / errorText、lib/notify 的 notify、SettingsControls 的 Block / Check / SectionProps 与 Icons
 * [OUTPUT]: 导出 SettingsCli 组件（命令行开关、~/.local/bin/podbay 软链安装/卸载、PATH 配置复制与常用示例）
 * [POS]: 设置页「命令行」分区，参照 Rockshot 的 PreferencesCommandLineSettingsView，支持一键装卸 podbay 命令并实时切换套接字服务
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useState } from "react";
import { api, type CliInstallInfo, errorText } from "../lib/api";
import { notify } from "../lib/notify";
import { IconCopy, IconRefresh, IconTerminal } from "./Icons";
import { Block, Check, type SectionProps } from "./SettingsControls";

function stateSummary(info: CliInstallInfo): { ok: boolean; label: string; detail: string } {
	switch (info.state.kind) {
		case "installed":
			return {
				ok: true,
				label: `已安装命令 ${info.commandName}`,
				detail: `符号链接位于 ${info.linkPath}，更新泊声后自动保持最新。`,
			};
		case "notInstalled":
			return {
				ok: false,
				label: `尚未安装命令 ${info.commandName}`,
				detail: `点击下方「安装到 ~/.local/bin」即可在终端与 AI Agent 中直接使用，不需要管理员密码。`,
			};
		case "pointsElsewhere":
			return {
				ok: false,
				label: "已有指向其他位置的同名链接",
				detail: `${info.linkPath} 当前指向 ${info.state.destination}。若它属于旧版泊声，可直接重新安装覆盖。`,
			};
		case "blockedByFile":
			return {
				ok: false,
				label: "目标路径被普通文件占用",
				detail: `${info.linkPath} 不是符号链接，为避免误删你的文件未自动替换，请先手动移走后再安装。`,
			};
		case "temporaryLocation":
			return {
				ok: false,
				label: "当前运行在临时位置（DMG 或只读卷）",
				detail: "请先把「泊声.app」拖入「应用程序」文件夹重新打开，再安装命令行工具。",
			};
		case "binaryMissing":
			return {
				ok: false,
				label: "未找到随附的命令行程序",
				detail: "开发模式请先在仓库根目录运行 cargo build -p podbay-cli，正式打包版会自动内嵌。",
			};
	}
}

export function SettingsCli({ settings, save }: SectionProps) {
	const [cliInfo, setCliInfo] = useState<CliInstallInfo | null>(null);
	const [busy, setBusy] = useState(false);
	const cliEnabled = settings.cliEnabled ?? true;

	const refresh = useCallback(async () => {
		try {
			setCliInfo(await api.cliStatus());
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh, cliEnabled]);

	const toggleEnabled = async (next: boolean) => {
		setBusy(true);
		try {
			await save({ cliEnabled: next });
			// 打开开关时若尚未安装且环境允许，顺手装上，贴合 Rockshot 体验
			if (next && cliInfo?.state.kind === "notInstalled") {
				try {
					setCliInfo(await api.cliInstall());
				} catch {
					// 临时位置或开发模式未编 CLI 时不打断开关保存
					await refresh();
				}
			} else {
				await refresh();
			}
		} finally {
			setBusy(false);
		}
	};

	const installLink = async () => {
		setBusy(true);
		try {
			const updated = await api.cliInstall();
			setCliInfo(updated);
			notify(`已将 ${updated.commandName} 安装到 ${updated.linkPath}`);
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setBusy(false);
		}
	};

	const uninstallLink = async () => {
		setBusy(true);
		try {
			const updated = await api.cliUninstall();
			setCliInfo(updated);
			notify(`已卸载 ${updated.commandName} 命令链接`);
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setBusy(false);
		}
	};

	const copyText = async (text: string, label: string) => {
		try {
			await navigator.clipboard.writeText(text);
			notify(`已复制${label}`);
		} catch {
			notify("复制失败，请手动选中复制", { kind: "error" });
		}
	};

	const summary = cliInfo ? stateSummary(cliInfo) : null;
	const cmd = cliInfo?.commandName ?? "podbay";
	const installed = cliInfo?.state.kind === "installed";

	return (
		<>
			<Block
				title="命令行访问"
				desc="允许终端脚本与 AI 助手（Claude Code、Codex、Antigravity 等）通过本机 Unix 套接字操控泊声：创建节目、导入音轨、录音、转写、声音美化、跑一键成片与导出。"
			>
				<Check
					checked={cliEnabled}
					onChange={(next) => void toggleEnabled(next)}
					label="启用命令行服务（本机当前用户专属套接字）"
					note={
						cliInfo?.serverRunning
							? `监听中：${cliInfo.socketPath}（0600 权限，仅接受同一 macOS 用户连接）`
							: cliEnabled
								? "正在等待套接字就绪…"
								: "已关闭；关闭后命令行工具无法连接泊声。"
					}
				/>
			</Block>

			<Block title="命令行工具安装" desc="在 ~/.local/bin 创建无密码软链接指向泊声内置的 CLI 程序，卸载时只移除指向本应用的链接。">
				<div className="ffmpeg-card">
					<div className="ffmpeg-head">
						<span className={`status-dot ${summary?.ok ? "ok" : "warn"}`} />
						<strong className="ffmpeg-title">{summary?.label ?? "正在检测…"}</strong>
						{cliInfo?.isDebug && <span className="tag">开发版隔离</span>}
						{installed && cliInfo?.inPath && <span className="tag">已在 PATH</span>}
					</div>

					{summary && <p className="s-hint">{summary.detail}</p>}

					{cliInfo && (
						<p className="ffmpeg-path mono">{cliInfo.linkPath}</p>
					)}

					<div className="s-actions">
						{!installed ? (
							<button
								type="button"
								className="primary small icon-btn"
								disabled={busy || cliInfo?.state.kind === "temporaryLocation" || cliInfo?.state.kind === "binaryMissing"}
								onClick={() => void installLink()}
							>
								<IconTerminal size={12} /> 安装到 ~/.local/bin
							</button>
						) : (
							<button type="button" className="secondary small" disabled={busy} onClick={() => void uninstallLink()}>
								卸载命令链接
							</button>
						)}
						<button type="button" className="ghost small icon-btn" disabled={busy} onClick={() => void refresh()}>
							<IconRefresh size={12} /> 刷新状态
						</button>
					</div>
				</div>

				{cliInfo && !cliInfo.inPath && (
					<div className="cli-path-tip">
						<p className="s-hint">
							如果终端提示 <code>command not found: {cmd}</code>，把下面这行加入 <code>~/.zshrc</code> 后重开终端：
						</p>
						<div className="path-row">
							<span className="path-text mono">{cliInfo.pathExportLine}</span>
							<button
								type="button"
								className="ghost small icon-btn"
								onClick={() => void copyText(cliInfo.pathExportLine, "PATH 配置")}
							>
								<IconCopy size={12} /> 复制
							</button>
						</div>
					</div>
				)}
			</Block>

			<Block title="快速上手" desc="非终端（管道或 Agent 调用）默认输出紧凑 JSON，终端中输出可读文本；加 --json 可强制 JSON 输出。">
				<dl className="facts">
					<div>
						<dt>体检与状态</dt>
						<dd className="mono">{cmd} doctor / {cmd} status</dd>
					</div>
					<div>
						<dt>新建并导入</dt>
						<dd className="mono">{cmd} project create "第 12 期" &amp;&amp; {cmd} import latest ./raw.wav</dd>
					</div>
					<div>
						<dt>一键成片</dt>
						<dd className="mono">{cmd} pipeline start latest --auto-likely</dd>
					</div>
					<div>
						<dt>导出成片与字幕</dt>
						<dd className="mono">{cmd} export audio latest -o ./ep12.mp3 &amp;&amp; {cmd} export transcript latest --format srt</dd>
					</div>
					<div>
						<dt>套接字位置</dt>
						<dd className="mono">{cliInfo?.socketPath ?? "—"}</dd>
					</div>
				</dl>
			</Block>
		</>
	);
}
