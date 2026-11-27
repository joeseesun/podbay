/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,notify,voiceprint} 与 Icons
 * [OUTPUT]: 导出 VoiceprintThumb 缩略图组件与 VoiceprintModal 声纹画预览及 PNG 导出弹窗
 * [POS]: 节目库「作品墙」（PRODUCT.md §8.2）的视觉组件：异步缓存加载特征并在 Canvas 绘制确定性声纹画，提供三种画风切换与 1600px PNG 导出
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { api, errorText, type ProjectSummary, type VoiceprintFeatures } from "../lib/api";
import { clock } from "../lib/format";
import { notify } from "../lib/notify";
import {
	onVoiceprint,
	renderVoiceprint,
	renderVoiceprintCover,
	VOICEPRINT_STYLES,
	type VoiceprintStyle,
	voiceprintCoverPng,
	voiceprintFor,
	voiceprintPng,
} from "../lib/voiceprint";
import { IconDownload, IconFolder, IconX } from "./Icons";

interface ThumbProps {
	projectId: string;
	updatedAt: string;
	active: boolean;
	style: VoiceprintStyle;
	width: number;
	height: number;
	className?: string;
}

export function VoiceprintThumb({ projectId, updatedAt, active, style, width, height, className }: ThumbProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
	const [, setTick] = useState(0);

	useEffect(() => onVoiceprint(() => setTick((n) => n + 1)), []);

	useEffect(() => {
		const node = canvasRef.current;
		if (!node || typeof IntersectionObserver === "undefined") {
			setVisible(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setVisible(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "160px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

	const features = active && visible ? voiceprintFor(projectId, updatedAt) : null;

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || !features) return;
		const ratio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		renderVoiceprint(canvas, features, style, width, height, ratio);
	}, [features, height, style, width]);

	return (
		<canvas
			ref={canvasRef}
			className={`vp-thumb ${features ? "ready" : "blank"}${className ? ` ${className}` : ""}`}
			style={{ width, height }}
			aria-hidden="true"
		/>
	);
}

interface ModalProps {
	project: ProjectSummary;
	features: VoiceprintFeatures;
	style: VoiceprintStyle;
	onStyleChange: (style: VoiceprintStyle) => void;
	onClose: () => void;
}

export function VoiceprintModal({ project, features, style, onStyleChange, onClose }: ModalProps) {
	const previewRef = useRef<HTMLCanvasElement>(null);
	const [withCaption, setWithCaption] = useState(false);
	const [exporting, setExporting] = useState(false);
	const [lastPath, setLastPath] = useState<string | null>(null);
	const meta = `${clock(project.duration)} · ${features.speakers} 位说话人`;

	useEffect(() => {
		const canvas = previewRef.current;
		if (!canvas) return;
		const ratio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		if (withCaption) {
			void renderVoiceprintCover(canvas, features, style, 380, 380, {
				ratio,
				title: project.name,
				meta,
			});
		} else {
			renderVoiceprint(canvas, features, style, 380, 380, ratio);
		}
	}, [features, meta, project.name, style, withCaption]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	const exportPng = async () => {
		setExporting(true);
		try {
			const dataUrl = withCaption
				? await voiceprintCoverPng(features, style, { size: 1600, title: project.name, meta })
				: voiceprintPng(features, style, 1600);
			const safe = (project.name || "podcast").replace(/[\\/:*?"<>|]/g, "_");
			const filename = `${safe}-声纹画-${style}.png`;
			if ((window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) {
				const link = document.createElement("a");
				link.href = dataUrl;
				link.download = filename;
				link.click();
				notify(`已生成声纹画 PNG（${filename}）`);
				return;
			}
			const path = await save({
				defaultPath: filename,
				filters: [{ name: "PNG 图片", extensions: ["png"] }],
			});
			if (!path) return;
			await api.savePosterPng(path, dataUrl);
			setLastPath(path);
			notify(`声纹画已导出到 ${path}`);
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setExporting(false);
		}
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div className="modal vp-modal" role="dialog" aria-modal="true" aria-label="声纹画预览与导出" onClick={(e) => e.stopPropagation()}>
				<div className="modal-head">
					<h2 className="grow">{project.name} · 声纹画</h2>
					<button type="button" className="ghost icon" onClick={onClose} aria-label="关闭">
						<IconX size={15} />
					</button>
				</div>

				<div className="vp-stage">
					<canvas ref={previewRef} className="vp-canvas" />
				</div>

				<div className="vp-controls">
					<div className="segmented" role="group" aria-label="声纹画风">
						{VOICEPRINT_STYLES.map((item) => (
							<button key={item.id} type="button" className={style === item.id ? "active" : ""} onClick={() => onStyleChange(item.id)}>
								{item.label}
							</button>
						))}
					</div>
					<span className="muted small-text">{meta} · 交替 {features.switches} 次</span>
				</div>

				<label className="inline small-text">
					<input type="checkbox" checked={withCaption} onChange={(e) => setWithCaption(e.target.checked)} />
					底边印上节目名与时长（霞鹜文楷）
				</label>

				<div className="modal-actions">
					{lastPath && (
						<button type="button" className="link icon-btn" onClick={() => void revealItemInDir(lastPath)}>
							<IconFolder size={13} /> 在访达中显示
						</button>
					)}
					<span className="spacer" />
					<button type="button" className="secondary" onClick={onClose}>
						关闭
					</button>
					<button type="button" className="primary icon-btn" disabled={exporting} onClick={() => void exportPng()}>
						<IconDownload size={14} />
						{exporting ? "导出中…" : "导出 PNG（1600×1600）"}
					</button>
				</div>
			</div>
		</div>
	);
}
