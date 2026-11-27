//! [INPUT]: 依赖 std 的 Mutex/VecDeque/Instant 与 recorder::SourceSpec
//! [OUTPUT]: 导出 Retro 回溯缓冲（每轨最近 60 秒）、topology（音源拓扑键）与 aligned_tails（多轨等长尾巴）
//! [POS]: src-tauri 的回溯录音层。试音监听时 recorder 的写入线程往这里推增益后的单声道样本；
//!        开始正式录音且用户选了「把刚才那段也带上」时，recorder 取出等长尾巴先写进每条音轨开头。
//!        它活在 AppState 里，因为监听会话先停、录音会话后起，缓冲必须跨会话存活
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::recorder::SourceSpec;

/// 每轨保留的秒数
pub const RETRO_SECONDS: f64 = 60.0;
/// 监听停下超过这么久，缓冲就算过期，不再带入录音
const STALE_AFTER: Duration = Duration::from_secs(20);

#[derive(Default)]
struct Ring {
    rate: u32,
    samples: VecDeque<f32>,
}

#[derive(Default)]
struct Inner {
    topology: Vec<String>,
    rings: Vec<Ring>,
    ended: Option<Instant>,
}

/// 回溯缓冲。所有方法只持锁做内存拷贝，不做 IO，写入线程调用它不会阻塞音频
#[derive(Default)]
pub struct Retro {
    inner: Mutex<Inner>,
}

/// 音源拓扑：第 i 轨来自哪个设备的哪个声道。拓扑不同的缓冲不能带进录音
pub fn topology(specs: &[SourceSpec]) -> Vec<String> {
    specs
        .iter()
        .map(|spec| format!("{}#{:?}", spec.device, spec.channel))
        .collect()
}

impl Retro {
    /// 监听会话开始：按新拓扑清空重建
    pub fn reset(&self, topology: Vec<String>) {
        let mut inner = self.inner.lock().unwrap();
        inner.rings = topology.iter().map(|_| Ring::default()).collect();
        inner.topology = topology;
        inner.ended = None;
    }

    /// 丢弃全部缓冲（正式录音开始却不带回溯时调用，防止下一条误用旧声音）
    pub fn clear(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.rings.clear();
        inner.topology.clear();
        inner.ended = None;
    }

    /// 写入线程推入第 index 轨的一块样本
    pub fn push(&self, index: usize, rate: u32, samples: &[f32]) {
        let mut inner = self.inner.lock().unwrap();
        let Some(ring) = inner.rings.get_mut(index) else {
            return;
        };
        ring.rate = rate;
        ring.samples.extend(samples);
        let cap = (RETRO_SECONDS * f64::from(rate)) as usize;
        let excess = ring.samples.len().saturating_sub(cap);
        ring.samples.drain(..excess);
    }

    /// 监听会话结束：记下时间，用于判断过期
    pub fn mark_ended(&self) {
        self.inner.lock().unwrap().ended = Some(Instant::now());
    }

    /// 当前可带入的秒数（各轨取最短）
    pub fn seconds(&self) -> f64 {
        let inner = self.inner.lock().unwrap();
        shortest_seconds(&inner.rings)
    }

    /// 取出与 topology 对应的等长尾巴并清空缓冲。拓扑不符、已过期或为空时返回 None
    pub fn take(&self, topology: &[String]) -> Option<Vec<Vec<f32>>> {
        let mut inner = self.inner.lock().unwrap();
        let fresh = inner.ended.is_none_or(|at| at.elapsed() < STALE_AFTER);
        if !fresh || inner.topology.as_slice() != topology || inner.rings.is_empty() {
            inner.rings.clear();
            return None;
        }
        let shapes: Vec<(usize, u32)> = inner
            .rings
            .iter()
            .map(|ring| (ring.samples.len(), ring.rate))
            .collect();
        let keep = aligned_tails(&shapes);
        if keep.iter().all(|&n| n == 0) {
            return None;
        }
        let tails = inner
            .rings
            .iter()
            .zip(&keep)
            .map(|(ring, &n)| {
                let skip = ring.samples.len() - n;
                ring.samples.iter().skip(skip).copied().collect()
            })
            .collect();
        inner.rings.clear();
        inner.topology.clear();
        Some(tails)
    }
}

fn shortest_seconds(rings: &[Ring]) -> f64 {
    rings
        .iter()
        .map(|ring| ring.samples.len() as f64 / f64::from(ring.rate.max(1)))
        .reduce(f64::min)
        .unwrap_or(0.0)
}

/// 多轨对齐的核心：各轨缓冲都结束在同一时刻（监听停下的那一刻），
/// 所以从尾部各取相同的时长，开头就对齐了。返回每轨应保留的帧数。
/// 采样率为 0（还没收到数据）的轨让所有轨都取 0。
pub fn aligned_tails(shapes: &[(usize, u32)]) -> Vec<usize> {
    if shapes.iter().any(|&(_, rate)| rate == 0) {
        return vec![0; shapes.len()];
    }
    let seconds = shapes
        .iter()
        .map(|&(len, rate)| len as f64 / f64::from(rate))
        .reduce(f64::min)
        .unwrap_or(0.0);
    shapes
        .iter()
        .map(|&(len, rate)| ((seconds * f64::from(rate)).floor() as usize).min(len))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(device: &str, channel: Option<u16>) -> SourceSpec {
        SourceSpec {
            device: device.into(),
            channel,
            name: String::new(),
            gain_db: 0.0,
            muted: false,
        }
    }

    #[test]
    fn 等长尾巴按最短的一轨对齐() {
        // 48k 轨 2 秒、44.1k 轨 1.5 秒 → 都取 1.5 秒
        assert_eq!(aligned_tails(&[(96_000, 48_000), (66_150, 44_100)]), vec![72_000, 66_150]);
        assert_eq!(aligned_tails(&[(10, 48_000), (0, 0)]), vec![0, 0]);
        assert!(aligned_tails(&[]).is_empty());
    }

    #[test]
    fn 每轨只保留最近六十秒() {
        let retro = Retro::default();
        retro.reset(vec!["a".into()]);
        let block = vec![0.5f32; 1000];
        for _ in 0..70 {
            retro.push(0, 1000, &block);
        }
        assert!((retro.seconds() - RETRO_SECONDS).abs() < 1e-9);
    }

    #[test]
    fn 取出后多轨等长且尾部是最新样本() {
        let retro = Retro::default();
        let topo = topology(&[spec("mic", None), spec("usb", Some(1))]);
        retro.reset(topo.clone());
        retro.push(0, 100, &(0..300).map(|i| i as f32).collect::<Vec<_>>());
        retro.push(1, 100, &(0..250).map(|i| i as f32).collect::<Vec<_>>());
        retro.mark_ended();
        let tails = retro.take(&topo).expect("应有缓冲");
        assert_eq!(tails[0].len(), 250);
        assert_eq!(tails[1].len(), 250);
        assert_eq!(tails[0].last(), Some(&299.0));
        // 取出即清空
        assert!(retro.take(&topo).is_none());
    }

    #[test]
    fn 拓扑不符时不带入() {
        let retro = Retro::default();
        retro.reset(topology(&[spec("mic", None)]));
        retro.push(0, 100, &[0.1; 100]);
        assert!(retro.take(&topology(&[spec("other", None)])).is_none());
    }
}
