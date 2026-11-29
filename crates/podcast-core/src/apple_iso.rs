//! [INPUT]: 依赖 macOS AudioToolbox 系统框架（`aufx/vois/appl` AUSoundIsolation）与 wav::{AudioAsset, SAMPLE_RATE, WavWriter}
//! [OUTPUT]: 导出 is_available 与 denoise（离线硬件加速人声隔离）
//! [POS]: podcast-core 修复层的系统级人声隔离引擎：零包体积、Apple Silicon 神经网络引擎离线加速，内部固定 100% 湿声以保持相位一致（避免 AUv3 内置 Wet/Dry 混音引发的人声相消染色），再按需做零延迟线性干湿混合；非 macOS 回落不可用
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::Path;
use std::sync::atomic::AtomicBool;

use crate::wav::AudioAsset;

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::path::Path;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};

    use anyhow::{Context, bail, ensure};

    use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

    const AU_TYPE_EFFECT: u32 = u32::from_be_bytes(*b"aufx");
    const AU_SUBTYPE_VOICE_ISOLATION: u32 = u32::from_be_bytes(*b"vois");
    const AU_MFR_APPLE: u32 = u32::from_be_bytes(*b"appl");

    const SCOPE_GLOBAL: u32 = 0;
    const SCOPE_INPUT: u32 = 1;
    const SCOPE_OUTPUT: u32 = 2;

    const PROP_STREAM_FORMAT: u32 = 8;
    const PROP_LATENCY: u32 = 12;
    const PROP_MAX_FRAMES_PER_SLICE: u32 = 14;
    const PROP_SET_RENDER_CALLBACK: u32 = 23;
    const PROP_OFFLINE_RENDER: u32 = 37;

    const PARAM_WET_DRY_MIX: u32 = 0;
    const PARAM_SOUND_TO_ISOLATE: u32 = 1;

    const FORMAT_LINEAR_PCM: u32 = u32::from_be_bytes(*b"lpcm");
    const FORMAT_FLAGS_F32_NONINTERLEAVED: u32 = 0x29;
    const TIME_SAMPLE_TIME_VALID: u32 = 0x1;

    const CHUNK_FRAMES: usize = 4096;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AudioComponentDescription {
        component_type: u32,
        component_sub_type: u32,
        component_manufacturer: u32,
        component_flags: u32,
        component_flags_mask: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AudioStreamBasicDescription {
        sample_rate: f64,
        format_id: u32,
        format_flags: u32,
        bytes_per_packet: u32,
        frames_per_packet: u32,
        bytes_per_frame: u32,
        channels_per_frame: u32,
        bits_per_channel: u32,
        reserved: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AudioBuffer {
        number_channels: u32,
        data_byte_size: u32,
        data: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferList {
        number_buffers: u32,
        buffers: [AudioBuffer; 1],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AudioTimeStamp {
        sample_time: f64,
        host_time: u64,
        rate_scalar: f64,
        word_clock_time: u64,
        smpte_time: [u8; 24],
        flags: u32,
        reserved: u32,
    }

    type RenderCallbackFn = unsafe extern "C" fn(
        in_ref_con: *mut c_void,
        io_action_flags: *mut u32,
        in_time_stamp: *const AudioTimeStamp,
        in_bus_number: u32,
        in_number_frames: u32,
        io_data: *mut AudioBufferList,
    ) -> i32;

    #[repr(C)]
    struct AURenderCallbackStruct {
        input_proc: Option<RenderCallbackFn>,
        input_proc_ref_con: *mut c_void,
    }

    #[link(name = "AudioToolbox", kind = "framework")]
    unsafe extern "C" {
        fn AudioComponentFindNext(
            in_component: *mut c_void,
            in_desc: *const AudioComponentDescription,
        ) -> *mut c_void;
        fn AudioComponentInstanceNew(
            in_component: *mut c_void,
            out_instance: *mut *mut c_void,
        ) -> i32;
        fn AudioComponentInstanceDispose(in_instance: *mut c_void) -> i32;
        fn AudioUnitInitialize(in_unit: *mut c_void) -> i32;
        fn AudioUnitUninitialize(in_unit: *mut c_void) -> i32;
        fn AudioUnitSetProperty(
            in_unit: *mut c_void,
            in_id: u32,
            in_scope: u32,
            in_element: u32,
            in_data: *const c_void,
            in_data_size: u32,
        ) -> i32;
        fn AudioUnitGetProperty(
            in_unit: *mut c_void,
            in_id: u32,
            in_scope: u32,
            in_element: u32,
            out_data: *mut c_void,
            io_data_size: *mut u32,
        ) -> i32;
        fn AudioUnitSetParameter(
            in_unit: *mut c_void,
            in_id: u32,
            in_scope: u32,
            in_element: u32,
            in_value: f32,
            in_buffer_offset_in_frames: u32,
        ) -> i32;
        fn AudioUnitRender(
            in_unit: *mut c_void,
            io_action_flags: *mut u32,
            in_time_stamp: *const AudioTimeStamp,
            in_output_bus_number: u32,
            in_number_frames: u32,
            io_data: *mut AudioBufferList,
        ) -> i32;
    }

    fn component_desc() -> AudioComponentDescription {
        AudioComponentDescription {
            component_type: AU_TYPE_EFFECT,
            component_sub_type: AU_SUBTYPE_VOICE_ISOLATION,
            component_manufacturer: AU_MFR_APPLE,
            component_flags: 0,
            component_flags_mask: 0,
        }
    }

    fn find_component() -> *mut c_void {
        let desc = component_desc();
        unsafe { AudioComponentFindNext(ptr::null_mut(), &desc) }
    }

    pub fn is_available() -> bool {
        !find_component().is_null()
    }

    struct UnitGuard {
        unit: *mut c_void,
        initialized: bool,
    }

    impl Drop for UnitGuard {
        fn drop(&mut self) {
            unsafe {
                if self.initialized {
                    AudioUnitUninitialize(self.unit);
                }
                if !self.unit.is_null() {
                    AudioComponentInstanceDispose(self.unit);
                }
            }
        }
    }

    struct FeedState<'a> {
        asset: &'a AudioAsset,
        cursor: usize,
        buffer: Vec<f32>,
    }

    unsafe extern "C" fn feed_render_callback(
        in_ref_con: *mut c_void,
        _io_action_flags: *mut u32,
        _in_time_stamp: *const AudioTimeStamp,
        _in_bus_number: u32,
        in_number_frames: u32,
        io_data: *mut AudioBufferList,
    ) -> i32 {
        if in_ref_con.is_null() || io_data.is_null() {
            return -50;
        }
        let state = unsafe { &mut *(in_ref_con as *mut FeedState<'_>) };
        let count = in_number_frames as usize;
        if state.buffer.len() < count {
            state.buffer.resize(count, 0.0);
        }
        let total = state.asset.frames();
        for (i, dst) in state.buffer[..count].iter_mut().enumerate() {
            let pos = state.cursor + i;
            *dst = if pos < total {
                state.asset.mono(pos).clamp(-1.0, 1.0)
            } else {
                0.0
            };
        }
        state.cursor += count;
        let abl = unsafe { &mut *io_data };
        if abl.number_buffers == 0 {
            return -50;
        }
        abl.buffers[0].number_channels = 1;
        abl.buffers[0].data_byte_size = (count * size_of::<f32>()) as u32;
        abl.buffers[0].data = state.buffer.as_mut_ptr().cast();
        0
    }

    fn check_status(status: i32, step: &str) -> anyhow::Result<()> {
        if status == 0 {
            Ok(())
        } else {
            bail!("AUSoundIsolation {step} 失败 (OSStatus={status})")
        }
    }

    pub fn denoise(
        input: &AudioAsset,
        output: &Path,
        wet_percent: f32,
        high_quality: bool,
        progress: &mut dyn FnMut(f32),
        cancel: &AtomicBool,
    ) -> anyhow::Result<()> {
        ensure!(
            input.sample_rate() == SAMPLE_RATE,
            "AUSoundIsolation 仅支持 48 kHz 素材"
        );
        let comp = find_component();
        ensure!(!comp.is_null(), "当前系统不支持 Apple 语音隔离引擎");

        let mut raw_unit: *mut c_void = ptr::null_mut();
        check_status(
            unsafe { AudioComponentInstanceNew(comp, &mut raw_unit) },
            "创建实例",
        )?;
        let mut guard = UnitGuard {
            unit: raw_unit,
            initialized: false,
        };

        // 尽力启用离线提示；AUv3 SoundIsolation 在某些 macOS 版本下不支持该属性但不影响 AudioUnitRender 离线调用
        let offline: u32 = 1;
        let _ = unsafe {
            AudioUnitSetProperty(
                guard.unit,
                PROP_OFFLINE_RENDER,
                SCOPE_GLOBAL,
                0,
                (&offline as *const u32).cast(),
                size_of::<u32>() as u32,
            )
        };

        let max_frames: u32 = CHUNK_FRAMES as u32;
        check_status(
            unsafe {
                AudioUnitSetProperty(
                    guard.unit,
                    PROP_MAX_FRAMES_PER_SLICE,
                    SCOPE_GLOBAL,
                    0,
                    (&max_frames as *const u32).cast(),
                    size_of::<u32>() as u32,
                )
            },
            "设置切片大小",
        )?;

        let asbd = AudioStreamBasicDescription {
            sample_rate: f64::from(SAMPLE_RATE),
            format_id: FORMAT_LINEAR_PCM,
            format_flags: FORMAT_FLAGS_F32_NONINTERLEAVED,
            bytes_per_packet: 4,
            frames_per_packet: 1,
            bytes_per_frame: 4,
            channels_per_frame: 1,
            bits_per_channel: 32,
            reserved: 0,
        };
        for scope in [SCOPE_INPUT, SCOPE_OUTPUT] {
            check_status(
                unsafe {
                    AudioUnitSetProperty(
                        guard.unit,
                        PROP_STREAM_FORMAT,
                        scope,
                        0,
                        (&asbd as *const AudioStreamBasicDescription).cast(),
                        size_of::<AudioStreamBasicDescription>() as u32,
                    )
                },
                "设置音频格式",
            )?;
        }

        let mut feed = Box::new(FeedState {
            asset: input,
            cursor: 0,
            buffer: vec![0.0; CHUNK_FRAMES],
        });
        let cb = AURenderCallbackStruct {
            input_proc: Some(feed_render_callback),
            input_proc_ref_con: (&mut *feed as *mut FeedState<'_>).cast(),
        };
        check_status(
            unsafe {
                AudioUnitSetProperty(
                    guard.unit,
                    PROP_SET_RENDER_CALLBACK,
                    SCOPE_INPUT,
                    0,
                    (&cb as *const AURenderCallbackStruct).cast(),
                    size_of::<AURenderCallbackStruct>() as u32,
                )
            },
            "绑定输入回调",
        )?;

        // 必须在 AudioUnitInitialize 前设定 Sound to Isolate（0 = High Quality Voice），初始化后才能拿到准确的 4440 帧延迟
        let iso_mode = if high_quality { 0.0f32 } else { 1.0f32 };
        let set_hq = unsafe {
            AudioUnitSetParameter(
                guard.unit,
                PARAM_SOUND_TO_ISOLATE,
                SCOPE_GLOBAL,
                0,
                iso_mode,
                0,
            )
        };
        if set_hq != 0 && high_quality {
            let _ = unsafe {
                AudioUnitSetParameter(
                    guard.unit,
                    PARAM_SOUND_TO_ISOLATE,
                    SCOPE_GLOBAL,
                    0,
                    1.0,
                    0,
                )
            };
        }
        let wet_ratio = wet_percent.clamp(0.0, 100.0) / 100.0;
        // AUv3 内部固定 100% 湿声，避免内置干湿混音参数引发相位相消与音色失真
        check_status(
            unsafe {
                AudioUnitSetParameter(guard.unit, PARAM_WET_DRY_MIX, SCOPE_GLOBAL, 0, 100.0, 0)
            },
            "设置湿声比例",
        )?;

        check_status(unsafe { AudioUnitInitialize(guard.unit) }, "初始化音频单元")?;
        guard.initialized = true;

        let mut latency_sec: f64 = 0.0;
        let mut prop_size = size_of::<f64>() as u32;
        let latency_frames = if unsafe {
            AudioUnitGetProperty(
                guard.unit,
                PROP_LATENCY,
                SCOPE_GLOBAL,
                0,
                (&mut latency_sec as *mut f64).cast(),
                &mut prop_size,
            )
        } == 0
            && latency_sec.is_finite()
            && latency_sec > 0.0
        {
            (latency_sec * f64::from(SAMPLE_RATE)).round() as usize
        } else {
            0
        };

        let frames = input.frames();
        let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)
            .with_context(|| format!("创建隔离输出失败: {}", output.display()))?;
        let mut out_buf = vec![0.0f32; CHUNK_FRAMES];
        let mut blend_buf = Vec::with_capacity(CHUNK_FRAMES);
        let mut skipped = 0usize;
        let mut written = 0usize;
        let mut sample_time = 0.0f64;

        while written < frames {
            if cancel.load(Ordering::Relaxed) {
                bail!("已取消");
            }
            let mut flags: u32 = 0;
            let ts = AudioTimeStamp {
                sample_time,
                host_time: 0,
                rate_scalar: 0.0,
                word_clock_time: 0,
                smpte_time: [0; 24],
                flags: TIME_SAMPLE_TIME_VALID,
                reserved: 0,
            };
            let mut abl = AudioBufferList {
                number_buffers: 1,
                buffers: [AudioBuffer {
                    number_channels: 1,
                    data_byte_size: (CHUNK_FRAMES * size_of::<f32>()) as u32,
                    data: out_buf.as_mut_ptr().cast(),
                }],
            };
            check_status(
                unsafe {
                    AudioUnitRender(
                        guard.unit,
                        &mut flags,
                        &ts,
                        0,
                        CHUNK_FRAMES as u32,
                        &mut abl,
                    )
                },
                "离线渲染",
            )?;
            sample_time += CHUNK_FRAMES as f64;

            let mut start = 0usize;
            if skipped < latency_frames {
                let drop_here = CHUNK_FRAMES.min(latency_frames - skipped);
                skipped += drop_here;
                start = drop_here;
            }
            if start < CHUNK_FRAMES {
                let take = (CHUNK_FRAMES - start).min(frames - written);
                if take > 0 {
                    if wet_ratio >= 0.999 {
                        writer.write(&out_buf[start..start + take])?;
                    } else {
                        blend_buf.clear();
                        let dry_ratio = 1.0 - wet_ratio;
                        for (idx, &isolated) in out_buf[start..start + take].iter().enumerate() {
                            let dry = input.mono(written + idx).clamp(-1.0, 1.0);
                            blend_buf.push(isolated * wet_ratio + dry * dry_ratio);
                        }
                        writer.write(&blend_buf)?;
                    }
                    written += take;
                    progress((written as f32 / frames.max(1) as f32).clamp(0.0, 1.0));
                }
            }
        }
        writer.finish()?;
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    use anyhow::bail;

    use crate::wav::AudioAsset;

    pub fn is_available() -> bool {
        false
    }

    pub fn denoise(
        _input: &AudioAsset,
        _output: &Path,
        _wet_percent: f32,
        _high_quality: bool,
        _progress: &mut dyn FnMut(f32),
        _cancel: &AtomicBool,
    ) -> anyhow::Result<()> {
        bail!("当前平台不支持 Apple 语音隔离引擎")
    }
}

pub fn is_available() -> bool {
    mac::is_available()
}

pub fn denoise(
    input: &AudioAsset,
    output: &Path,
    wet_percent: f32,
    high_quality: bool,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    mac::denoise(input, output, wet_percent, high_quality, progress, cancel)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::dfn;
    use crate::wav::{SAMPLE_RATE, write_wav};

    #[test]
    fn apple_isolation_preserves_length_and_quiets_noise() {
        if !is_available() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("in.wav");
        let output = dir.path().join("out.wav");
        let mut seed = 0x2026_1128u32;
        let samples: Vec<f32> = (0..72_000)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                (seed as f32 / u32::MAX as f32 - 0.5) * 0.11
            })
            .collect();
        write_wav(&input, &samples, 1, SAMPLE_RATE).unwrap();
        let asset = AudioAsset::open(&input).unwrap();
        let before = dfn::noise_floor_db(&asset).unwrap();
        denoise(&asset, &output, 100.0, true, &mut |_| {}, &AtomicBool::new(false)).unwrap();
        let cleaned = AudioAsset::open(&output).unwrap();
        assert_eq!(cleaned.frames(), asset.frames());
        let after = dfn::noise_floor_db(&cleaned).unwrap_or(-120.0);
        assert!(after < before - 12.0, "before {before} after {after}");
    }
}
