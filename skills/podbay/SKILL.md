---
name: podbay
description: "Control 泊声 Podbay from the command line on macOS with `podbay`: create/manage shows and episodes, import & clap-align multi-track audio, record from microphones, transcribe (Qwen3-ASR / Whisper / cloud), enhance voice with DeepFilterNet3 / Apple Voice Isolation, run the one-click production pipeline, generate AI Show Notes & cover copy, and export mastered audio, subtitles, or publish bundles. Use when the user asks to automate podcast editing, process audio through Podbay, export transcripts/MP3s from Podbay, or troubleshoot `podbay` CLI."
---

# podbay

`podbay` is a thin client for `泊声.app`. All audio processing, microphone access, FFmpeg, local ASR models, LLM credentials, and live project state stay in `泊声.app` over a same-user Unix domain socket. Commands output compact JSON on stdout when stdout is not a terminal (the default for agent execution), JSON errors on stderr, and structured exit codes.

## Finding the binary

Try in order:

1. `podbay` on PATH (`~/.local/bin/podbay`, auto-linked on first launch or via Settings → 命令行).
2. `podbay-debug` on PATH (for debug/dev builds).
3. `/Applications/泊声.app/Contents/Helpers/podbay` (always embedded inside the installed app).

## Workflow

1. **Check readiness**: `podbay status` (auto-launches Podbay in the background if closed) or `podbay doctor` (never launches Podbay).
2. **Create or locate an episode**: `podbay project list`, `podbay project create "EP.12 标题"`, or address the newest episode directly with `latest`.
3. **Import or record**:
   - `podbay import latest /abs/path/host.wav /abs/path/guest.wav` (multi-track voice auto-runs clap alignment; pass `--split-channels` for dual-channel L/R field recordings).
   - `podbay record start latest --duration 30` (or `--detach` + `podbay record stop`).
4. **Process**:
   - Full automatic workflow: `podbay pipeline start latest --auto-likely`
   - Or step-by-step: `podbay enhance latest --mode isolate`, `podbay transcribe latest`, `podbay ai review latest`, `podbay ai notes latest --style xiaoyuzhou`.
5. **Export**:
   - Audio: `podbay export audio latest -o /tmp/ep12.mp3 --lufs -16 --force`
   - Transcript/subtitles: `podbay export transcript latest --format srt -o /tmp/ep12.srt` (omit `-o` to receive transcript directly in JSON `content`).
   - Publish bundle: `podbay export bundle latest -o /tmp/out/`

## Exit codes

| Exit | Meaning | What to do |
| --- | --- | --- |
| `0` | Success | Read returned JSON |
| `1` | Internal / task error | Inspect `error.message` and report |
| `2` | Invalid arguments / output exists | Fix flags or add `--force` |
| `3` | Missing dependency or permission | FFmpeg, ASR model/key, LLM config, or Microphone permission missing — guide user to Podbay Settings |
| `4` | Target not found | Re-list with `podbay project list` / `show list` / `devices` |
| `5` | Unavailable / disabled / busy / version mismatch | Enable Settings → 命令行, wait if busy, or run `podbay doctor` |
| `6` | Cancelled | Task was cancelled |
