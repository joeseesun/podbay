use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use podcast_core::mixer::{MixState, Mixer, frames};
use podcast_core::stretch::TimeStretcher;
use podcast_core::wav::SAMPLE_RATE;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

struct Shared {
    mixer: Option<Arc<Mixer>>,
    project: Option<String>,
    position: i64,
    render_pos: i64,
    phase: f64,
    playing: bool,
    speed: f32,
    level_l: f32,
    level_r: f32,
    state: MixState,
    stretcher: TimeStretcher,
    buffer: Vec<f32>,
    stretch_in: Vec<f32>,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            mixer: None,
            project: None,
            position: 0,
            render_pos: 0,
            phase: 0.0,
            playing: false,
            speed: 1.0,
            level_l: 0.0,
            level_r: 0.0,
            state: MixState::default(),
            stretcher: TimeStretcher::new(1.0),
            buffer: Vec::new(),
            stretch_in: Vec::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackStatus {
    pub time: f64,
    pub playing: bool,
    pub duration: f64,
    pub speed: f32,
    pub level_l: f32,
    pub level_r: f32,
}

/// Plays the edited mix through the default output device. The mixer is
/// swapped on every edit, so mute, gain and cuts take effect while playing.
#[derive(Default)]
pub struct Player {
    shared: Arc<Mutex<Shared>>,
    started: Mutex<bool>,
}

impl Player {
    pub fn ensure_started(&self, app: &AppHandle) -> anyhow::Result<()> {
        let mut started = self.started.lock().unwrap();
        if *started {
            return Ok(());
        }
        let shared = self.shared.clone();
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
        std::thread::Builder::new()
            .name("playback".into())
            .spawn(move || match open_stream(shared) {
                Ok(stream) => {
                    let _ = ready_tx.send(Ok(()));
                    let _keep = stream;
                    loop {
                        std::thread::park();
                    }
                }
                Err(error) => {
                    let _ = ready_tx.send(Err(format!("{error:#}")));
                }
            })?;
        ready_rx
            .recv()
            .context("播放线程启动失败")?
            .map_err(anyhow::Error::msg)?;
        let shared = self.shared.clone();
        let app = app.clone();
        std::thread::Builder::new()
            .name("playback-events".into())
            .spawn(move || {
                let mut last = (f64::NAN, false, f32::NAN);
                loop {
                    std::thread::sleep(Duration::from_millis(33));
                    let status = {
                        let mut guard = shared.lock().unwrap();
                        let s = status_of(&guard);
                        if !guard.playing {
                            guard.level_l *= 0.6;
                            guard.level_r *= 0.6;
                            if guard.level_l < 1e-4 {
                                guard.level_l = 0.0;
                            }
                            if guard.level_r < 1e-4 {
                                guard.level_r = 0.0;
                            }
                        }
                        s
                    };
                    if status.playing
                        || last.1 != status.playing
                        || last.0 != status.time
                        || last.2 != status.speed
                        || status.level_l > 0.0
                        || status.level_r > 0.0
                    {
                        let _ = app.emit("playback", status);
                        last = (status.time, status.playing, status.speed);
                    }
                }
            })?;
        *started = true;
        Ok(())
    }

    pub fn attach(&self, project: &str, mixer: Arc<Mixer>) {
        let mut shared = self.shared.lock().unwrap();
        if shared.project.as_deref() != Some(project) {
            shared.position = 0;
            shared.render_pos = 0;
            shared.playing = false;
            shared.level_l = 0.0;
            shared.level_r = 0.0;
            shared.state.reset();
            shared.stretcher.reset();
        }
        shared.project = Some(project.to_string());
        shared.mixer = Some(mixer);
    }

    pub fn update(&self, project: &str, mixer: Arc<Mixer>) {
        let mut shared = self.shared.lock().unwrap();
        if shared.project.as_deref() == Some(project) {
            let total = mixer.total_frames();
            shared.position = shared.position.min(total);
            shared.render_pos = shared.render_pos.min(total);
            shared.mixer = Some(mixer);
        }
    }

    pub fn detach(&self, project: &str) {
        let mut shared = self.shared.lock().unwrap();
        if shared.project.as_deref() == Some(project) {
            shared.project = None;
            shared.mixer = None;
            shared.playing = false;
            shared.position = 0;
            shared.render_pos = 0;
            shared.level_l = 0.0;
            shared.level_r = 0.0;
            shared.stretcher.reset();
        }
    }

    pub fn play(&self, from: Option<f64>) {
        let mut shared = self.shared.lock().unwrap();
        if let Some(from) = from {
            shared.position = frames(from.max(0.0));
            shared.phase = 0.0;
        }
        let total = shared
            .mixer
            .as_ref()
            .map_or(0, |mixer| mixer.total_frames());
        if shared.position >= total {
            shared.position = 0;
        }
        shared.render_pos = shared.position;
        shared.state.reset();
        shared.stretcher.reset();
        shared.playing = true;
    }

    pub fn pause(&self) {
        let mut shared = self.shared.lock().unwrap();
        shared.playing = false;
        shared.stretcher.reset();
    }

    pub fn seek(&self, time: f64) {
        let mut shared = self.shared.lock().unwrap();
        let total = shared
            .mixer
            .as_ref()
            .map_or(0, |mixer| mixer.total_frames());
        shared.position = frames(time.max(0.0)).min(total);
        shared.render_pos = shared.position;
        shared.phase = 0.0;
        shared.state.reset();
        shared.stretcher.reset();
    }

    pub fn set_speed(&self, speed: f32) -> f32 {
        let mut shared = self.shared.lock().unwrap();
        let clamped = if speed.is_finite() {
            speed.clamp(0.5, 2.5)
        } else {
            1.0
        };
        if (shared.speed - clamped).abs() > 1e-4 {
            shared.speed = clamped;
            shared.stretcher.set_speed(clamped);
            shared.stretcher.reset();
            shared.render_pos = shared.position;
        }
        shared.speed
    }

    pub fn status(&self) -> PlaybackStatus {
        status_of(&self.shared.lock().unwrap())
    }
}

fn status_of(shared: &Shared) -> PlaybackStatus {
    PlaybackStatus {
        time: shared.position as f64 / f64::from(SAMPLE_RATE),
        playing: shared.playing,
        duration: shared.mixer.as_ref().map_or(0.0, |mixer| {
            mixer.total_frames() as f64 / f64::from(SAMPLE_RATE)
        }),
        speed: shared.speed,
        level_l: shared.level_l,
        level_r: shared.level_r,
    }
}

fn open_stream(shared: Arc<Mutex<Shared>>) -> anyhow::Result<cpal::Stream> {
    let host = cpal::default_host();
    let device = host.default_output_device().context("没有可用的输出设备")?;
    let preferred = device
        .supported_output_configs()?
        .filter(|range| range.sample_format() == cpal::SampleFormat::F32)
        .find(|range| {
            range.min_sample_rate().0 <= SAMPLE_RATE && range.max_sample_rate().0 >= SAMPLE_RATE
        })
        .map(|range| range.with_sample_rate(cpal::SampleRate(SAMPLE_RATE)));
    let supported = match preferred {
        Some(config) => config,
        None => device.default_output_config()?,
    };
    anyhow::ensure!(
        supported.sample_format() == cpal::SampleFormat::F32,
        "输出设备不支持 32 位浮点"
    );
    let config: cpal::StreamConfig = supported.into();
    let channels = usize::from(config.channels.max(1));
    let rate = config.sample_rate.0;
    let stream = device.build_output_stream(
        &config,
        move |data: &mut [f32], _| fill(data, channels, rate, &shared),
        |error| eprintln!("playback stream error: {error}"),
        None,
    )?;
    stream.play()?;
    Ok(stream)
}

fn fill(data: &mut [f32], channels: usize, rate: u32, shared: &Mutex<Shared>) {
    let count = data.len() / channels;
    let Ok(mut guard) = shared.lock() else {
        data.fill(0.0);
        return;
    };
    let shared = &mut *guard;
    let Some(mixer) = shared.mixer.clone().filter(|_| shared.playing) else {
        data.fill(0.0);
        return;
    };
    let step = f64::from(SAMPLE_RATE) / f64::from(rate);
    let needed = if rate == SAMPLE_RATE {
        count
    } else {
        (count as f64 * step + shared.phase).ceil() as usize + 2
    };
    shared.buffer.resize(needed * 2, 0.0);
    let unity_speed = (shared.speed - 1.0).abs() < 1e-3;
    if unity_speed {
        mixer.render(
            shared.position,
            &mut shared.buffer[..needed * 2],
            &mut shared.state,
        );
    } else {
        const CHUNK: usize = 2048;
        shared.stretch_in.resize(CHUNK * 2, 0.0);
        let mut guard_iters = 0;
        while shared.stretcher.available_frames() < needed && guard_iters < 12 {
            mixer.render(
                shared.render_pos,
                &mut shared.stretch_in[..CHUNK * 2],
                &mut shared.state,
            );
            shared.render_pos += CHUNK as i64;
            shared.stretcher.push_interleaved(&shared.stretch_in[..CHUNK * 2]);
            guard_iters += 1;
        }
        let got = shared
            .stretcher
            .pop_interleaved(&mut shared.buffer[..needed * 2]);
        if got < needed {
            shared.buffer[got * 2..needed * 2].fill(0.0);
        }
    }
    let mut peak_l = 0.0f32;
    let mut peak_r = 0.0f32;
    for frame in 0..count {
        let (left, right) = if rate == SAMPLE_RATE {
            (shared.buffer[frame * 2], shared.buffer[frame * 2 + 1])
        } else {
            let x = shared.phase + frame as f64 * step;
            let index = x.floor() as usize;
            let t = (x - index as f64) as f32;
            let at = |i: usize, c: usize| shared.buffer.get(i * 2 + c).copied().unwrap_or(0.0);
            (
                at(index, 0) * (1.0 - t) + at(index + 1, 0) * t,
                at(index, 1) * (1.0 - t) + at(index + 1, 1) * t,
            )
        };
        let clamped_l = left.clamp(-1.0, 1.0);
        let clamped_r = right.clamp(-1.0, 1.0);
        peak_l = peak_l.max(clamped_l.abs());
        peak_r = peak_r.max(clamped_r.abs());
        let out = &mut data[frame * channels..(frame + 1) * channels];
        if channels == 1 {
            out[0] = (clamped_l + clamped_r) * 0.5;
        } else {
            out[0] = clamped_l;
            out[1] = clamped_r;
            out[2..].fill(0.0);
        }
    }
    shared.level_l = peak_l.max(shared.level_l * 0.72);
    shared.level_r = peak_r.max(shared.level_r * 0.72);
    let speed = f64::from(shared.speed);
    if rate == SAMPLE_RATE && unity_speed {
        shared.position += count as i64;
        shared.render_pos = shared.position;
    } else {
        let advance = shared.phase + count as f64 * step * speed;
        shared.position += advance.floor() as i64;
        shared.phase = advance.fract();
        if unity_speed {
            shared.render_pos = shared.position;
        }
    }
    if shared.position >= mixer.total_frames() {
        shared.position = mixer.total_frames();
        shared.playing = false;
        shared.stretcher.reset();
    }
}
