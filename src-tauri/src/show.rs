/**
 * [INPUT]: 依赖 store 的 PROJECT_FILE、write_atomic、now；依赖 trash::move_to_trash；依赖 serde / serde_json
 * [OUTPUT]: 导出 Show 及其子结构（SoundIdentity、ShowScripts、GlossaryTerm）、ShowLibrary、
 *           load/save/list/library/create/rename/duplicate/delete/set_current/set_project_show_id 与旧数据迁移 migrate / adopt
 * [POS]: 节目（Show）在磁盘上的唯一读写层。一档节目下有多期（Project），每期用 project.json 的 showId 认领所属节目。
 *        存储：<根目录>/shows/<id>/show.json。每档节目一个目录，后续配乐包（P1-C/P1-D）与录好的口播放在它旁边。
 *        store.rs 的 list 只认含 project.json 的目录，shows/ 不会被当成一期
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store;

pub const SHOWS_DIR: &str = "shows";
pub const SHOW_FILE: &str = "show.json";
/// 迁移时旧节目归入的节目。id 固定，迁移重复执行也只有这一档
pub const DEFAULT_SHOW_ID: &str = "default";
const DEFAULT_SHOW_NAME: &str = "默认节目";
const NEW_SHOW_NAME: &str = "新播客";
/// 记录当前节目 id 的纯文本文件，放在 shows/ 下
const CURRENT_FILE: &str = "current.txt";
/// 封面风格与发布台海报工坊的主题 id 一致（paper / obsidian / film / celadon / vermilion / cobalt）
const DEFAULT_COVER_STYLE: &str = "paper";
/// 封面版式（editorial / minimal / signal / voiceprint）
const DEFAULT_COVER_LAYOUT: &str = "editorial";

/* ============================== 数据模型 ============================== */

/// 节目级设置：每期都一样的东西放这里，一次设置，每期自动套用。
/// 所有字段带 serde default：旧文件缺字段照常读入，新增字段不破坏旧数据。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Show {
    pub id: String,
    pub name: String,
    /// 一句话定位或播客简介：供 AI 写稿、Show Notes 与封面副标参考
    pub description: String,
    /// 主播署名，按出场顺序
    pub hosts: Vec<String>,
    /// 封面与海报的默认主题 id
    pub cover_style: String,
    /// 封面与海报的默认版式 id（editorial / minimal / signal / voiceprint）
    pub cover_layout: String,
    /// 期号前缀，默认 "EP."
    pub episode_prefix: String,
    /// 固定 Show Notes 尾注（听友群、联系方式、订阅引导）
    pub footer_cta: String,
    /// 声音标识：片头、铺底、转场、片尾。P1-C 曲库与 P1-D 原创配乐填写
    pub sound_identity: SoundIdentity,
    /// 口播模板：每期固定的开场白与结束语
    pub scripts: ShowScripts,
    /// 节目术语表：嘉宾名、产品名、行业词。§5.3 用作 ASR 提示词与 LLM 校对词表
    pub glossary: Vec<GlossaryTerm>,
    pub created_at: String,
    pub updated_at: String,
}

/// 一套声音标识。四件素材都是相对节目目录的文件名，未生成时为空
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SoundIdentity {
    /// 来源："library"（内置曲库）或 "generated"（原创配乐）
    pub source: Option<String>,
    /// 情绪：温暖、明亮、沉静、俏皮、深夜
    pub mood: Option<String>,
    /// 原创配乐的种子。同一种子生成同一整套
    pub seed: Option<u64>,
    pub intro: Option<String>,
    pub bed: Option<String>,
    pub transition: Option<String>,
    pub outro: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShowScripts {
    pub opening: String,
    pub closing: String,
}

/// 术语：正确写法 + 识别常错成的写法。改字时把错写记进 misheard
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GlossaryTerm {
    pub term: String,
    pub misheard: Vec<String>,
}

/// 节目库：全部节目与当前节目（持久化在 shows/current.txt）
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowLibrary {
    pub shows: Vec<Show>,
    pub current_id: String,
}

/* ============================== 读写 ============================== */

pub fn show_dir(root: &Path, id: &str) -> PathBuf {
    root.join(SHOWS_DIR).join(id)
}

fn show_file(root: &Path, id: &str) -> PathBuf {
    show_dir(root, id).join(SHOW_FILE)
}

/// 文件名含「.」，check_id 不认它，list 扫描 shows/ 时自然跳过
fn current_file(root: &Path) -> PathBuf {
    root.join(SHOWS_DIR).join(CURRENT_FILE)
}

/// id 会拼进路径，只允许字母、数字、- 与 _
fn check_id(id: &str) -> anyhow::Result<()> {
    let ok = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    anyhow::ensure!(ok, "节目 id 不合法：{id}");
    Ok(())
}

pub fn load(root: &Path, id: &str) -> anyhow::Result<Show> {
    check_id(id)?;
    let mut show: Show = serde_json::from_slice(&std::fs::read(show_file(root, id))?)?;
    show.id = id.to_string();
    Ok(show)
}

pub fn save(root: &Path, show: &Show) -> anyhow::Result<()> {
    check_id(&show.id)?;
    std::fs::create_dir_all(show_dir(root, &show.id))?;
    store::write_atomic(
        &show_file(root, &show.id),
        &serde_json::to_vec_pretty(show)?,
    )
}

/// 默认节目排第一，其余按创建时间。读不出的 show.json 跳过，不删不改
pub fn list(root: &Path) -> Vec<Show> {
    let Ok(entries) = std::fs::read_dir(root.join(SHOWS_DIR)) else {
        return Vec::new();
    };
    let mut shows: Vec<Show> = entries
        .flatten()
        .filter_map(|entry| load(root, &entry.file_name().to_string_lossy()).ok())
        .collect();
    shows.sort_by(|a, b| {
        (a.id != DEFAULT_SHOW_ID, &a.created_at).cmp(&(b.id != DEFAULT_SHOW_ID, &b.created_at))
    });
    shows
}

/// 当前节目取自 shows/current.txt；文件缺失或指向已删的节目时回落到排第一的节目
pub fn library(root: &Path) -> anyhow::Result<ShowLibrary> {
    ensure_default(root)?;
    let shows = list(root);
    let stored = std::fs::read_to_string(current_file(root)).unwrap_or_default();
    let current_id = shows
        .iter()
        .find(|show| show.id == stored.trim())
        .or_else(|| shows.first())
        .map_or_else(|| DEFAULT_SHOW_ID.to_string(), |show| show.id.clone());
    Ok(ShowLibrary { shows, current_id })
}

/// 切换当前节目。新建的一期归入当前节目
pub fn set_current(root: &Path, id: &str) -> anyhow::Result<()> {
    check_id(id)?;
    anyhow::ensure!(show_file(root, id).exists(), "节目不存在：{id}");
    store::write_atomic(&current_file(root), id.as_bytes())
}

/// 新建一档节目并设为当前节目。id 随机生成，名字为空时用「新播客」
pub fn create(root: &Path, name: &str) -> anyhow::Result<Show> {
    let now = store::now();
    let name = name.trim();
    let show = Show {
        id: store::new_id(),
        name: if name.is_empty() { NEW_SHOW_NAME.into() } else { name.into() },
        cover_style: DEFAULT_COVER_STYLE.into(),
        cover_layout: DEFAULT_COVER_LAYOUT.into(),
        episode_prefix: "EP.".into(),
        created_at: now.clone(),
        updated_at: now,
        ..Show::default()
    };
    save(root, &show)?;
    set_current(root, &show.id)?;
    Ok(show)
}

/// 轻量原地改名，不覆盖其他字段
pub fn rename(root: &Path, id: &str, name: &str) -> anyhow::Result<Show> {
    let name = name.trim();
    anyhow::ensure!(!name.is_empty(), "播客名字不能为空");
    let mut show = load(root, id)?;
    show.name = name.to_string();
    show.updated_at = store::now();
    save(root, &show)?;
    Ok(show)
}

/// 复制一档播客的设置模板（不复制单期音频），并设为当前播客
pub fn duplicate(root: &Path, id: &str) -> anyhow::Result<Show> {
    let source = load(root, id)?;
    let now = store::now();
    let copy = Show {
        id: store::new_id(),
        name: format!("{} 副本", source.name),
        created_at: now.clone(),
        updated_at: now,
        ..source
    };
    save(root, &copy)?;
    set_current(root, &copy.id)?;
    Ok(copy)
}

/// 修改单期节目的归属播客（只改 project.json 的 showId，不碰其他字段与 updatedAt）
pub fn set_project_show_id(root: &Path, dir: &Path, show_id: &str) -> anyhow::Result<()> {
    check_id(show_id)?;
    anyhow::ensure!(show_file(root, show_id).exists(), "目标播客不存在：{show_id}");
    let path = dir.join(store::PROJECT_FILE);
    let mut value: Value = serde_json::from_slice(&std::fs::read(&path)?)?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| anyhow::anyhow!("project.json 不是对象"))?;
    object.insert("showId".into(), Value::from(show_id));
    store::write_atomic(&path, &serde_json::to_vec(&value)?)?;
    Ok(())
}

/// 删除一档播客。默认节目与最后一档不可删；旗下节目按 trash_episodes 决定移入最近删除还是归回默认节目。
/// 返回受影响的单期数量。
pub fn delete(root: &Path, id: &str, trash_episodes: bool) -> anyhow::Result<usize> {
    check_id(id)?;
    anyhow::ensure!(id != DEFAULT_SHOW_ID, "默认节目不能删除");
    anyhow::ensure!(show_file(root, id).exists(), "播客不存在：{id}");
    let all = list(root);
    anyhow::ensure!(all.len() > 1, "至少保留一档播客");
    ensure_default(root)?;

    let mut affected = 0;
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.join(store::PROJECT_FILE).is_file() {
                continue;
            }
            let Ok(project) = store::load(&dir) else {
                continue;
            };
            if project.show_id != id {
                continue;
            }
            if trash_episodes {
                if let Some(pid) = dir.file_name().and_then(|s| s.to_str()) {
                    crate::trash::move_to_trash(root, pid)?;
                    affected += 1;
                }
            } else {
                set_project_show_id(root, &dir, DEFAULT_SHOW_ID)?;
                affected += 1;
            }
        }
    }

    let dir = show_dir(root, id);
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir)?;
    }

    let stored = std::fs::read_to_string(current_file(root)).unwrap_or_default();
    if stored.trim() == id {
        let fallback = list(root)
            .first()
            .map_or_else(|| DEFAULT_SHOW_ID.to_string(), |s| s.id.clone());
        let _ = set_current(root, &fallback);
    }
    Ok(affected)
}

/// 默认节目的 show.json 不存在才创建。已存在（哪怕读不出）一律不碰，避免覆盖用户的设置
fn ensure_default(root: &Path) -> anyhow::Result<bool> {
    if show_file(root, DEFAULT_SHOW_ID).exists() {
        return Ok(false);
    }
    let now = store::now();
    save(
        root,
        &Show {
            id: DEFAULT_SHOW_ID.into(),
            name: DEFAULT_SHOW_NAME.into(),
            cover_style: DEFAULT_COVER_STYLE.into(),
            cover_layout: DEFAULT_COVER_LAYOUT.into(),
            episode_prefix: "EP.".into(),
            created_at: now.clone(),
            updated_at: now,
            ..Show::default()
        },
    )?;
    Ok(true)
}

/* ============================== 旧数据迁移 ============================== */

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MigrationReport {
    pub created_default: bool,
    /// 本次被归入默认节目的期数
    pub adopted: usize,
    /// 读不出的 project.json 数量（跳过，不改）
    pub unreadable: usize,
}

/// 把根目录下没有所属节目的期归入默认节目。
/// 幂等：第二次执行时没有可归的期，不写任何文件。
pub fn migrate(root: &Path) -> anyhow::Result<MigrationReport> {
    let mut report = MigrationReport {
        created_default: ensure_default(root)?,
        ..MigrationReport::default()
    };
    let Ok(entries) = std::fs::read_dir(root) else {
        return Ok(report);
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.join(store::PROJECT_FILE).is_file() {
            continue;
        }
        match adopt(root, &dir) {
            Ok(true) => report.adopted += 1,
            Ok(false) => {}
            Err(error) => {
                eprintln!("节目迁移跳过 {}: {error:#}", dir.display());
                report.unreadable += 1;
            }
        }
    }
    Ok(report)
}

/// 单期迁移：showId 为空、或指向已不存在的节目时，改为默认节目。返回是否写了盘。
/// 按 JSON 值改写，只动 showId 一个键，本版本不认识的字段原样保留，updatedAt 不变。
pub fn adopt(root: &Path, dir: &Path) -> anyhow::Result<bool> {
    let path = dir.join(store::PROJECT_FILE);
    let mut value: Value = serde_json::from_slice(&std::fs::read(&path)?)?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| anyhow::anyhow!("project.json 不是对象"))?;
    let current = object.get("showId").and_then(Value::as_str).unwrap_or("");
    let owned = !current.is_empty()
        && check_id(current).is_ok()
        && show_file(root, current).exists();
    if owned {
        return Ok(false);
    }
    ensure_default(root)?;
    object.insert("showId".into(), Value::from(DEFAULT_SHOW_ID));
    store::write_atomic(&path, &serde_json::to_vec(&value)?)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("podbay-show-{tag}-{}", store::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 写一期旧版 project.json：没有 showId，带一个本版本不认识的字段
    fn legacy_episode(root: &Path, id: &str) -> PathBuf {
        let dir = root.join(id);
        std::fs::create_dir_all(&dir).unwrap();
        let json = format!(
            r#"{{"version":1,"id":"{id}","name":"旧节目 {id}","updatedAt":"2026-01-01T00:00:00+08:00","script":"稿子","futureField":{{"keep":true}}}}"#
        );
        std::fs::write(dir.join(store::PROJECT_FILE), json).unwrap();
        dir
    }

    fn read(dir: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(dir.join(store::PROJECT_FILE)).unwrap()).unwrap()
    }

    #[test]
    fn legacy_episodes_join_default_show_without_losing_data() {
        let root = scratch("legacy");
        let a = legacy_episode(&root, "20260101-a");
        let b = legacy_episode(&root, "20260102-b");

        let report = migrate(&root).unwrap();
        assert_eq!(
            report,
            MigrationReport {
                created_default: true,
                adopted: 2,
                unreadable: 0
            }
        );
        for dir in [&a, &b] {
            let value = read(dir);
            assert_eq!(value["showId"], DEFAULT_SHOW_ID);
            assert_eq!(value["script"], "稿子");
            assert_eq!(value["updatedAt"], "2026-01-01T00:00:00+08:00");
            assert_eq!(value["futureField"]["keep"], true);
        }
        let project = store::load(&a).unwrap();
        assert_eq!(project.show_id, DEFAULT_SHOW_ID);

        let lib = library(&root).unwrap();
        assert_eq!(lib.shows.len(), 1);
        assert_eq!(lib.current_id, DEFAULT_SHOW_ID);
        assert_eq!(lib.shows[0].name, DEFAULT_SHOW_NAME);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn migration_is_idempotent() {
        let root = scratch("idem");
        let a = legacy_episode(&root, "20260101-a");
        migrate(&root).unwrap();
        let show_bytes = std::fs::read(show_file(&root, DEFAULT_SHOW_ID)).unwrap();
        let episode_bytes = std::fs::read(a.join(store::PROJECT_FILE)).unwrap();

        let again = migrate(&root).unwrap();
        assert_eq!(again, MigrationReport::default());
        assert_eq!(std::fs::read(show_file(&root, DEFAULT_SHOW_ID)).unwrap(), show_bytes);
        assert_eq!(std::fs::read(a.join(store::PROJECT_FILE)).unwrap(), episode_bytes);
        assert_eq!(list(&root).len(), 1);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn episodes_of_other_shows_stay_and_orphans_are_adopted() {
        let root = scratch("multi");
        save(
            &root,
            &Show {
                id: "talk".into(),
                name: "第二档".into(),
                created_at: "2026-02-01".into(),
                ..Show::default()
            },
        )
        .unwrap();
        let (_, mine) = store::create(&root, "第二档第一期", "talk").unwrap();
        let (_, orphan) = store::create(&root, "孤儿", "deleted-show").unwrap();

        let report = migrate(&root).unwrap();
        assert_eq!(report.adopted, 1);
        assert_eq!(store::load(&mine).unwrap().show_id, "talk");
        assert_eq!(store::load(&orphan).unwrap().show_id, DEFAULT_SHOW_ID);

        let ids: Vec<String> = list(&root).into_iter().map(|show| show.id).collect();
        assert_eq!(ids, [DEFAULT_SHOW_ID, "talk"]);
        // shows/ 目录不会被当成一期
        assert_eq!(store::list(&root).len(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unreadable_episode_is_skipped_and_untouched() {
        let root = scratch("broken");
        let good = legacy_episode(&root, "20260101-a");
        let broken = root.join("20260103-c");
        std::fs::create_dir_all(&broken).unwrap();
        std::fs::write(broken.join(store::PROJECT_FILE), b"{ not json").unwrap();

        let report = migrate(&root).unwrap();
        assert_eq!((report.adopted, report.unreadable), (1, 1));
        assert_eq!(read(&good)["showId"], DEFAULT_SHOW_ID);
        assert_eq!(std::fs::read(broken.join(store::PROJECT_FILE)).unwrap(), b"{ not json");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn existing_default_show_is_never_overwritten() {
        let root = scratch("keep");
        let mut show = library(&root).unwrap().shows.remove(0);
        show.name = "乔木播客".into();
        show.hosts = vec!["乔木".into()];
        save(&root, &show).unwrap();
        legacy_episode(&root, "20260101-a");

        migrate(&root).unwrap();
        let kept = load(&root, DEFAULT_SHOW_ID).unwrap();
        assert_eq!(kept.name, "乔木播客");
        assert_eq!(kept.hosts, ["乔木"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn old_show_file_missing_fields_still_loads() {
        let root = scratch("old");
        std::fs::create_dir_all(show_dir(&root, "x")).unwrap();
        std::fs::write(show_file(&root, "x"), r#"{"name":"只有名字"}"#).unwrap();
        let show = load(&root, "x").unwrap();
        assert_eq!(show.id, "x");
        assert_eq!(show.name, "只有名字");
        assert!(show.glossary.is_empty());
        assert_eq!(show.sound_identity, SoundIdentity::default());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn current_show_persists_and_falls_back() {
        let root = scratch("current");
        assert_eq!(library(&root).unwrap().current_id, DEFAULT_SHOW_ID);
        let talk = create(&root, "  第二档 ").unwrap();
        assert_eq!(talk.name, "第二档");
        // 新建即切换；current.txt 不会被当成一档节目
        let lib = library(&root).unwrap();
        assert_eq!((lib.current_id.as_str(), lib.shows.len()), (talk.id.as_str(), 2));

        set_current(&root, DEFAULT_SHOW_ID).unwrap();
        assert_eq!(library(&root).unwrap().current_id, DEFAULT_SHOW_ID);
        assert!(set_current(&root, "missing").is_err());

        // 当前节目被删掉时回落到默认节目
        set_current(&root, &talk.id).unwrap();
        std::fs::remove_dir_all(show_dir(&root, &talk.id)).unwrap();
        assert_eq!(library(&root).unwrap().current_id, DEFAULT_SHOW_ID);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_project_json_without_show_id_deserializes() {
        let root = scratch("serde");
        let dir = legacy_episode(&root, "20260101-a");
        let project = store::load(&dir).unwrap();
        assert_eq!(project.show_id, "");
        assert_eq!(project.script, "稿子");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_temp() {
        let root = scratch("atomic");
        let target = root.join("a.json");
        store::write_atomic(&target, b"old").unwrap();
        store::write_atomic(&target, b"new").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!root.join("a.json.tmp").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn path_like_ids_are_rejected() {
        let root = scratch("ids");
        assert!(load(&root, "../etc").is_err());
        let bad = Show {
            id: "a/b".into(),
            ..Show::default()
        };
        assert!(save(&root, &bad).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rename_duplicate_move_and_delete_show() {
        let root = scratch("lifecycle");
        library(&root).unwrap();
        let created = create(&root, "深夜对谈").unwrap();
        assert_eq!(created.episode_prefix, "EP.");

        // 重命名
        let renamed = rename(&root, &created.id, "  深夜科技  ").unwrap();
        assert_eq!(renamed.name, "深夜科技");
        assert!(rename(&root, &created.id, "   ").is_err());

        // 复制设置
        let mut rich = load(&root, &created.id).unwrap();
        rich.hosts = vec!["乔木".into()];
        rich.description = "聊 AI 与独立开发".into();
        rich.footer_cta = "听友群：xxx".into();
        save(&root, &rich).unwrap();
        let copy = duplicate(&root, &created.id).unwrap();
        assert_eq!(copy.name, "深夜科技 副本");
        assert_eq!(copy.hosts, ["乔木"]);
        assert_eq!(copy.description, "聊 AI 与独立开发");
        assert_eq!(copy.footer_cta, "听友群：xxx");

        // 移动节目归属
        let (_, ep_dir) = store::create(&root, "第一期", &created.id).unwrap();
        set_project_show_id(&root, &ep_dir, &copy.id).unwrap();
        assert_eq!(store::load(&ep_dir).unwrap().show_id, copy.id);

        // 默认节目不可删除
        assert!(delete(&root, DEFAULT_SHOW_ID, false).is_err());

        // 删除播客并将旗下节目移入默认节目
        let moved = delete(&root, &copy.id, false).unwrap();
        assert_eq!(moved, 1);
        assert_eq!(store::load(&ep_dir).unwrap().show_id, DEFAULT_SHOW_ID);
        assert_eq!(library(&root).unwrap().current_id, DEFAULT_SHOW_ID);

        // 删除播客并将旗下节目移入最近删除
        let (ep2, _) = store::create(&root, "第二期", &created.id).unwrap();
        let trashed = delete(&root, &created.id, true).unwrap();
        assert_eq!(trashed, 1);
        assert!(crate::trash::list(&root).iter().any(|t| t.summary.id == ep2.id));

        std::fs::remove_dir_all(root).unwrap();
    }
}
