//! [INPUT]: 依赖 cpal 默认输出设备；依赖 podcast_core::wav::WavWriter 写 AI 音轨
//! [OUTPUT]: 导出 Speaker（begin / push / end / clear / busy / stop）、Marks（每段 AI 回复在 AI 文件里的起止秒数）与 FILE_RATE
//! [POS]: dialog 模块的「嘴」与时钟。声卡回调按硬件节奏从队列取 24 kHz 样本（没有就补静音），
//!        取出的样本原样（24→48 kHz）写进 AI 音轨文件：文件里是「实际放出来的声音」，含静音，所以和同时开录的麦克风文件按时间对齐。
//!        网络突发到达的音频只进队列，不直接写盘。插话时 clear 丢掉没放完的部分
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use anyhow::Context;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use podcast_core::wav::{SAMPLE_RATE, WavWriter};

use super::protocol::OUTPUT_RATE;

/// AI 音轨直接写成节目素材的采样率（48 kHz），收尾时不用再转码
pub const FILE_RATE: u32 = SAMPLE_RATE;

enum Item {
    Audio(Vec<f32>, usize),
    /// 某段回复开始或结束：放到这里时记下 AI 文件里的秒数
    Start(String),
    End(String),
}

/// 每段回复在 AI 文件里的 (开始, 结束) 秒数
pub type Marks = HashMap<String, (f64, Option<f64>)>;

#[derive(Default)]
struct Queue {
    items: VecDeque<Item>,
    /// 已经放出（含静音）的 24 kHz 样本数 = AI 文件的长度
    played: u64,
    marks: Marks,
    /// 正在放的回复
    current: Option<String>,
}

impl Queue {
    fn seconds(&self) -> f64 {
        self.played as f64 / f64::from(OUTPUT_RATE)
    }

    fn next(&mut self) -> f32 {
        loop {
            match self.items.front_mut() {
                Some(Item::Audio(samples, at)) => {
                    let sample = samples[*at];
                    *at += 1;
                    if *at >= samples.len() {
                        self.items.pop_front();
                    }
                    self.played += 1;
                    return sample;
                }
                Some(Item::Start(_)) => {
                    let Some(Item::Start(id)) = self.items.pop_front() else { unreachable!() };
                    let at = self.seconds();
                    self.marks.entry(id.clone()).or_insert((at, None));
                    self.current = Some(id);
                }
                Some(Item::End(_)) => {
                    let Some(Item::End(id)) = self.items.pop_front() else { unreachable!() };
                    let at = self.seconds();
                    if let Some(mark) = self.marks.get_mut(&id) {
                        mark.1 = Some(at);
                    }
                    self.current = None;
                }
                None => {
                    self.played += 1;
                    return 0.0;
                }
            }
        }
    }
}

pub struct Speaker {
    queue: Arc<Mutex<Queue>>,
    stop: Arc<AtomicBool>,
    stream: Option<JoinHandle<()>>,
    writer: Option<JoinHandle<anyhow::Result<u64>>>,
    path: PathBuf,
}

impl Speaker {
    /// 打开默认输出设备开始放（先放静音），AI 音轨写到 `path`
    pub fn start(path: &Path) -> anyhow::Result<Self> {
        let queue = Arc::new(Mutex::new(Queue::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<Vec<f32>>();
        let mut wav = WavWriter::create(path, 1, FILE_RATE)?;
        let writer = std::thread::Builder::new().name("dialog-writer".into()).spawn(move || {
            let mut last = 0.0f32;
            for batch in rx {
                wav.write(&double_rate(&batch, &mut last))?;
            }
            wav.finish()
        })?;
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
        let (q, s) = (queue.clone(), stop.clone());
        let stream = std::thread::Builder::new().name("dialog-speaker".into()).spawn(move || match open(q, tx) {
            Ok(stream) => {
                let _ = ready_tx.send(Ok(()));
                while !s.load(Ordering::Relaxed) {
                    std::thread::park_timeout(std::time::Duration::from_millis(100));
                }
                drop(stream);
            }
            Err(error) => {
                let _ = ready_tx.send(Err(format!("{error:#}")));
            }
        })?;
        ready_rx.recv().context("放音线程启动失败")?.map_err(anyhow::Error::msg)?;
        Ok(Self { queue, stop, stream: Some(stream), writer: Some(writer), path: path.to_path_buf() })
    }

    pub fn begin(&self, response_id: &str) {
        self.queue.lock().unwrap().items.push_back(Item::Start(response_id.to_string()));
    }

    pub fn push(&self, samples: Vec<f32>) {
        if !samples.is_empty() {
            self.queue.lock().unwrap().items.push_back(Item::Audio(samples, 0));
        }
    }

    pub fn end(&self, response_id: &str) {
        self.queue.lock().unwrap().items.push_back(Item::End(response_id.to_string()));
    }

    /// AI 还有没放完的声音
    pub fn busy(&self) -> bool {
        let queue = self.queue.lock().unwrap();
        queue.current.is_some() || queue.items.iter().any(|item| matches!(item, Item::Audio(..)))
    }

    /// 用户插话：丢掉没放完的声音，正在放的那段就停在这里
    pub fn clear(&self) {
        let mut queue = self.queue.lock().unwrap();
        queue.items.clear();
        let at = queue.seconds();
        if let Some(id) = queue.current.take()
            && let Some(mark) = queue.marks.get_mut(&id)
        {
            mark.1 = Some(at);
        }
    }

    /// 停止放音并写完文件；返回文件路径、帧数与每段回复的起止
    pub fn stop(mut self) -> anyhow::Result<(PathBuf, u64, Marks)> {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(stream) = self.stream.take() {
            stream.thread().unpark();
            let _ = stream.join();
        }
        let frames = match self.writer.take() {
            Some(writer) => writer.join().map_err(|_| anyhow::anyhow!("AI 音轨写入线程异常退出"))??,
            None => 0,
        };
        let mut queue = self.queue.lock().unwrap();
        let end = queue.seconds();
        for mark in queue.marks.values_mut() {
            mark.1.get_or_insert(end);
        }
        Ok((self.path.clone(), frames, std::mem::take(&mut queue.marks)))
    }
}

impl Drop for Speaker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// 24 kHz → 48 kHz：每个样本前插一个与上一个样本的中点
fn double_rate(batch: &[f32], last: &mut f32) -> Vec<f32> {
    let mut out = Vec::with_capacity(batch.len() * 2);
    for &sample in batch {
        out.push((*last + sample) * 0.5);
        out.push(sample);
        *last = sample;
    }
    out
}

fn open(queue: Arc<Mutex<Queue>>, tx: mpsc::Sender<Vec<f32>>) -> anyhow::Result<cpal::Stream> {
    let device = cpal::default_host().default_output_device().context("没有可用的输出设备")?;
    let supported = device.default_output_config()?;
    anyhow::ensure!(supported.sample_format() == cpal::SampleFormat::F32, "输出设备不支持 32 位浮点");
    let config: cpal::StreamConfig = supported.into();
    let channels = usize::from(config.channels.max(1));
    // 设备采样率 → 24 kHz：每个输出帧前进 step 个 AI 样本，两个样本之间线性插值
    let step = f64::from(OUTPUT_RATE) / f64::from(config.sample_rate.0);
    let (mut previous, mut current, mut phase) = (0.0f32, 0.0f32, 1.0f64);
    let stream = device.build_output_stream(
        &config,
        move |data: &mut [f32], _| {
            let mut batch = Vec::with_capacity((data.len() as f64 * step) as usize + 2);
            if let Ok(mut queue) = queue.lock() {
                for frame in data.chunks_mut(channels) {
                    while phase >= 1.0 {
                        phase -= 1.0;
                        previous = current;
                        current = queue.next();
                        batch.push(current);
                    }
                    let value = previous + (current - previous) * phase as f32;
                    phase += step;
                    frame.fill(value);
                }
            } else {
                data.fill(0.0);
            }
            let _ = tx.send(batch);
        },
        |error| eprintln!("dialog speaker error: {error}"),
        None,
    )?;
    stream.play()?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_follow_playback_and_silence_fills_gaps() {
        let mut queue = Queue::default();
        for _ in 0..24 {
            queue.next(); // 1 毫秒静音
        }
        queue.items.push_back(Item::Start("r1".into()));
        queue.items.push_back(Item::Audio(vec![0.5; 48], 0));
        queue.items.push_back(Item::End("r1".into()));
        let played: Vec<f32> = (0..96).map(|_| queue.next()).collect();
        assert_eq!(played.iter().filter(|s| **s == 0.5).count(), 48);
        let (start, end) = queue.marks["r1"];
        assert!((start - 0.001).abs() < 1e-9);
        assert!((end.unwrap() - 0.003).abs() < 1e-9);
        assert_eq!(queue.played, 24 + 96);
    }

    #[test]
    fn doubles_rate_with_midpoints() {
        let mut last = 0.0;
        assert_eq!(double_rate(&[1.0, 0.0], &mut last), vec![0.5, 1.0, 0.5, 0.0]);
        assert_eq!(last, 0.0);
    }
}
