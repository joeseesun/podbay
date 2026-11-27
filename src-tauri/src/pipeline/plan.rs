/**
 * [INPUT]: 依赖 serde 与 serde_json 做落盘；依赖 store::now 打时间戳；依赖 pipeline::edits::Edit 保存每处修改
 * [OUTPUT]: 导出 StepId、StepStatus、StepState、PipelineRecord（状态机方法）与 load/save
 * [POS]: 流水线的纯状态机与持久化层。run.rs 只按它的判定推进步骤，不自己改状态字段
 *        记录写在节目目录的 pipeline.json，与 project.json 并列。它不进 Project，因此不进前端撤销历史
 *        状态规则：
 *        - 开始：全部步骤回到待运行，active 置真。已有修改记录保留，由精简步骤重跑时自己收回
 *        - 重跑某步：该步与其后的步骤回到待运行，该步打 rerun 标记，然后从该步继续推进
 *        - 取消或失败：停在该步，active 置假，已完成的步骤保留；失败消息 = 原因 + StepId::fix_hint 的修复方法
 *        - 两步之间取消（cancel_between）：下一步记为已取消，不再推进
 *        - 重开应用：残留的「运行中」就是被杀掉的进程，回到待运行；active 为真则从该步继续
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::edits::Edit;
use crate::store;

pub const RECORD_FILE: &str = "pipeline.json";

/* ============================== 步骤 ============================== */

/// 流水线步骤。顺序即 ORDER 的顺序；新增步骤只需加枚举值与 ORDER 一项
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepId {
    #[default]
    Align,
    Repair,
    Transcribe,
    Trim,
    Package,
}

impl StepId {
    pub const ORDER: [StepId; 5] = [
        StepId::Align,
        StepId::Repair,
        StepId::Transcribe,
        StepId::Trim,
        StepId::Package,
    ];

    pub fn label(self) -> &'static str {
        match self {
            StepId::Align => "对齐多轨",
            StepId::Repair => "声音修复",
            StepId::Transcribe => "转写",
            StepId::Trim => "精简",
            StepId::Package => "包装",
        }
    }

    /// 失败时接在原因后面的修复方法（PRODUCT.md §2.2：停在哪一步，就说明原因与修复方法）
    pub fn fix_hint(self) -> &'static str {
        match self {
            StepId::Align => "先录音或导入音频，再点「重试」",
            StepId::Transcribe => "到设置 › 转写检查引擎与模型（本机模型要先下载，豆包要填密钥），再点「重试」",
            StepId::Repair | StepId::Trim | StepId::Package => "点「重试」再跑这一步，已完成的步骤不会重做",
        }
    }

    fn position(self) -> usize {
        Self::ORDER.iter().position(|id| *id == self).unwrap_or(0)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepStatus {
    #[default]
    Pending,
    Running,
    Done,
    /// 空步骤或无事可做；与 Done 一样算完成
    Skipped,
    Failed,
    Cancelled,
}

impl StepStatus {
    pub fn finished(self) -> bool {
        matches!(self, StepStatus::Done | StepStatus::Skipped)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StepState {
    pub id: StepId,
    pub status: StepStatus,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    /// 一句话结果；失败时是原因与修复方法
    pub message: String,
    pub summary: Option<Value>,
    /// 用户点了重跑。转写步骤据此重转全部人声轨，而不只是没有文稿的轨
    pub rerun: bool,
}

impl StepState {
    fn new(id: StepId) -> Self {
        Self {
            id,
            ..Self::default()
        }
    }

    fn reset(&mut self) {
        *self = Self::new(self.id);
    }
}

/// 一步执行完的结果，由 run.rs 交给 PipelineRecord::finish
#[derive(Clone, Debug, Default)]
pub struct Outcome {
    pub skipped: bool,
    pub message: String,
    pub summary: Option<Value>,
    /// 这一步重新产出的全部修改；Some 时替换该步旧的修改记录
    pub edits: Option<Vec<Edit>>,
    pub ask_likely: bool,
}

/* ============================== 记录 ============================== */

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PipelineRecord {
    pub version: u32,
    /// 流水线应当继续推进。开始、重跑、继续置真；跑完、失败、取消置假
    pub active: bool,
    pub steps: Vec<StepState>,
    /// 每处自动修改与建议，带置信度与理由。审阅队列与成片报告读它
    pub edits: Vec<Edit>,
    /// 这次产生了「较确定」修改，而用户还没决定这类修改要不要自动执行
    pub ask_likely: bool,
    pub updated_at: String,
}

impl Default for PipelineRecord {
    fn default() -> Self {
        Self {
            version: 1,
            active: false,
            steps: StepId::ORDER.iter().copied().map(StepState::new).collect(),
            edits: Vec::new(),
            ask_likely: false,
            updated_at: String::new(),
        }
    }
}

impl PipelineRecord {
    /// 按 ORDER 重排步骤：补上新加的步骤，丢掉已不存在的步骤
    fn normalize(&mut self) {
        let old = std::mem::take(&mut self.steps);
        self.steps = StepId::ORDER
            .iter()
            .map(|id| {
                old.iter()
                    .find(|step| step.id == *id)
                    .cloned()
                    .unwrap_or_else(|| StepState::new(*id))
            })
            .collect();
    }

    pub fn step(&self, id: StepId) -> &StepState {
        &self.steps[id.position()]
    }

    fn step_mut(&mut self, id: StepId) -> &mut StepState {
        &mut self.steps[id.position()]
    }

    pub fn running(&self) -> Option<StepId> {
        self.steps
            .iter()
            .find(|step| step.status == StepStatus::Running)
            .map(|step| step.id)
    }

    /// 下一个要跑的步骤：第一个还没完成的步骤
    pub fn next(&self) -> Option<StepId> {
        self.steps
            .iter()
            .find(|step| !step.status.finished())
            .map(|step| step.id)
    }

    pub fn start(&mut self) {
        for step in &mut self.steps {
            step.reset();
        }
        self.active = true;
    }

    /// 从停下的步骤继续（取消或失败之后）
    pub fn resume(&mut self) {
        self.active = self.next().is_some();
    }

    /// 强制重跑（区别于 resume：resume 只是重试失败或取消的那一步，不打 rerun 标记）
    pub fn rerun(&mut self, id: StepId) {
        for step in &mut self.steps[id.position()..] {
            step.reset();
        }
        self.step_mut(id).rerun = true;
        self.active = true;
    }

    pub fn begin(&mut self, id: StepId) {
        let step = self.step_mut(id);
        step.status = StepStatus::Running;
        step.started_at = Some(store::now());
        step.finished_at = None;
        step.message.clear();
        step.summary = None;
    }

    pub fn finish(&mut self, id: StepId, outcome: Outcome) {
        let step = self.step_mut(id);
        step.status = if outcome.skipped {
            StepStatus::Skipped
        } else {
            StepStatus::Done
        };
        step.finished_at = Some(store::now());
        step.message = outcome.message;
        step.summary = outcome.summary;
        step.rerun = false;
        if let Some(edits) = outcome.edits {
            self.edits.retain(|edit| edit.step != id);
            self.edits.extend(edits);
            self.ask_likely = outcome.ask_likely;
        }
        if self.next().is_none() {
            self.active = false;
        }
    }

    pub fn fail(&mut self, id: StepId, message: String) {
        self.halt(id, StepStatus::Failed, message);
    }

    pub fn cancel(&mut self, id: StepId) {
        self.halt(id, StepStatus::Cancelled, "已取消".into());
    }

    /// 两步之间按下取消：上一步已结束、下一步还没起任务。把下一步记为已取消，不再推进。
    /// 返回是否有改动；没有在推进或已有一步在跑时不动
    pub fn cancel_between(&mut self) -> bool {
        if !self.active || self.running().is_some() {
            return false;
        }
        match self.next() {
            Some(id) => self.cancel(id),
            None => self.active = false,
        }
        true
    }

    fn halt(&mut self, id: StepId, status: StepStatus, message: String) {
        let step = self.step_mut(id);
        step.status = status;
        step.finished_at = Some(store::now());
        step.message = message;
        self.active = false;
    }

    /// 进程被杀后重开：「运行中」改回待运行。返回是否应当自动继续
    pub fn recover(&mut self) -> bool {
        for step in &mut self.steps {
            if step.status == StepStatus::Running {
                step.status = StepStatus::Pending;
                step.message = "上次被中断，从这里继续".into();
            }
        }
        self.active && self.next().is_some()
    }
}

/* ============================== 落盘 ============================== */

pub fn load(dir: &Path) -> Option<PipelineRecord> {
    let bytes = std::fs::read(dir.join(RECORD_FILE)).ok()?;
    let mut record: PipelineRecord = serde_json::from_slice(&bytes).ok()?;
    record.normalize();
    Some(record)
}

/// 先写临时文件再改名，进程在任何时刻被杀都不会留下半个文件
pub fn save(dir: &Path, record: &mut PipelineRecord) -> anyhow::Result<()> {
    record.updated_at = store::now();
    let temp = dir.join("pipeline.json.tmp");
    std::fs::write(&temp, serde_json::to_vec_pretty(record)?)?;
    std::fs::rename(temp, dir.join(RECORD_FILE))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(record: &mut PipelineRecord, id: StepId) {
        record.begin(id);
        record.finish(id, Outcome::default());
    }

    #[test]
    fn steps_run_in_order_and_finish_deactivates() {
        let mut record = PipelineRecord::default();
        record.start();
        for id in StepId::ORDER {
            assert_eq!(record.next(), Some(id));
            done(&mut record, id);
        }
        assert_eq!(record.next(), None);
        assert!(!record.active);
    }

    #[test]
    fn killed_process_resumes_at_the_interrupted_step() {
        let mut record = PipelineRecord::default();
        record.start();
        done(&mut record, StepId::Align);
        done(&mut record, StepId::Repair);
        record.begin(StepId::Transcribe);
        // 进程在转写时被杀：磁盘上留着「运行中」
        let dir = std::env::temp_dir().join(format!("podbay-pipeline-{}", store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        save(&dir, &mut record).unwrap();

        let mut reopened = load(&dir).unwrap();
        assert!(reopened.recover());
        assert_eq!(reopened.next(), Some(StepId::Transcribe));
        assert_eq!(reopened.step(StepId::Align).status, StepStatus::Done);
        assert_eq!(reopened.step(StepId::Transcribe).status, StepStatus::Pending);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cancel_halts_at_the_step_and_resume_picks_it_up() {
        let mut record = PipelineRecord::default();
        record.start();
        done(&mut record, StepId::Align);
        record.begin(StepId::Repair);
        record.cancel(StepId::Repair);
        assert!(!record.active);
        assert!(!record.recover(), "取消后重开不应自动继续");
        record.resume();
        assert!(record.active);
        assert_eq!(record.next(), Some(StepId::Repair));
        assert_eq!(record.step(StepId::Align).status, StepStatus::Done);
    }

    #[test]
    fn cancel_between_steps_stops_before_the_next_one() {
        let mut record = PipelineRecord::default();
        record.start();
        done(&mut record, StepId::Align);
        assert!(record.cancel_between());
        assert!(!record.active);
        assert_eq!(record.step(StepId::Repair).status, StepStatus::Cancelled);
        assert_eq!(record.next(), Some(StepId::Repair));

        // 已有一步在跑：交给后台任务的取消标志，这里不动
        record.resume();
        record.begin(StepId::Repair);
        assert!(!record.cancel_between());
        assert_eq!(record.step(StepId::Repair).status, StepStatus::Running);
    }

    #[test]
    fn failure_keeps_finished_steps() {
        let mut record = PipelineRecord::default();
        record.start();
        done(&mut record, StepId::Align);
        record.begin(StepId::Repair);
        record.fail(StepId::Repair, "坏了".into());
        assert_eq!(record.step(StepId::Align).status, StepStatus::Done);
        assert_eq!(record.step(StepId::Repair).status, StepStatus::Failed);
        assert_eq!(record.next(), Some(StepId::Repair));
        assert!(!record.active);
    }

    #[test]
    fn rerun_resets_the_step_and_everything_after_it() {
        let mut record = PipelineRecord::default();
        record.start();
        for id in StepId::ORDER {
            done(&mut record, id);
        }
        record.rerun(StepId::Transcribe);
        assert!(record.active);
        assert!(record.step(StepId::Transcribe).rerun);
        assert_eq!(record.step(StepId::Repair).status, StepStatus::Done);
        assert_eq!(record.step(StepId::Trim).status, StepStatus::Pending);
        assert_eq!(record.next(), Some(StepId::Transcribe));
        done(&mut record, StepId::Transcribe);
        assert!(!record.step(StepId::Transcribe).rerun);
    }

    #[test]
    fn finishing_a_step_replaces_only_its_own_edits() {
        let mut record = PipelineRecord::default();
        let other = Edit {
            step: StepId::Package,
            ..Edit::default()
        };
        let old = Edit {
            step: StepId::Trim,
            reason: "旧".into(),
            ..Edit::default()
        };
        record.edits = vec![other.clone(), old];
        let new = Edit {
            step: StepId::Trim,
            reason: "新".into(),
            ..Edit::default()
        };
        record.begin(StepId::Trim);
        record.finish(
            StepId::Trim,
            Outcome {
                edits: Some(vec![new.clone()]),
                ask_likely: true,
                ..Outcome::default()
            },
        );
        assert_eq!(record.edits, vec![other, new]);
        assert!(record.ask_likely);
    }

    #[test]
    fn old_records_gain_new_steps_in_order() {
        let json = r#"{"active":true,"steps":[{"id":"transcribe","status":"done"},{"id":"align","status":"done"}]}"#;
        let mut record: PipelineRecord = serde_json::from_str(json).unwrap();
        record.normalize();
        let ids: Vec<StepId> = record.steps.iter().map(|step| step.id).collect();
        assert_eq!(ids, StepId::ORDER);
        assert_eq!(record.step(StepId::Transcribe).status, StepStatus::Done);
        assert_eq!(record.next(), Some(StepId::Repair));
    }
}
