mod atomic;
mod config;
mod desktop;
mod history;
mod icons;
mod shellview;
mod win32;

use config::DeskConfig;
use desktop::{ApplyOut, MetricsOut, MoveIn, SavedSnapshot, ScanOut, UndoOut};
use history::HistoryEntry;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{LogicalSize, Manager, PhysicalPosition, State};

/// 主题生效值：system 按 Windows 深浅色偏好解析为 pine / lamp；未知值同样回落到系统偏好。
fn resolve_theme(theme: &str) -> &'static str {
    match theme {
        "pine" => "pine",
        "lamp" => "lamp",
        "gallant" => "gallant",
        _ => if win32::system_prefers_dark() { "lamp" } else { "pine" },
    }
}

/// 原生窗口外观：DWM 边框色 [R,G,B] 与首帧底色 [R,G,B,A]，与 theme.css 的三套主题一一对应。
fn theme_native(eff: &str) -> ([u8; 3], [u8; 4]) {
    match eff {
        "lamp" => ([0x2A, 0x3A, 0x32], [0x0F, 0x16, 0x13, 0xFF]),
        "gallant" => ([0xC9, 0xD3, 0xE2], [0xFF, 0xFF, 0xFF, 0xFF]),
        _ => ([0xC3, 0xCE, 0xB8], [0xEF, 0xF1, 0xE7, 0xFF]),
    }
}

/// 默认窗口的期望逻辑尺寸（大屏上限）。
const WIN_PREF_W: f64 = 1480.0;
const WIN_PREF_H: f64 = 930.0;
/// 缩放后窗口仍可用的逻辑下限（与 tauri.conf.json 的 minWidth / minHeight 一致）。
const WIN_MIN_W: f64 = 940.0;
const WIN_MIN_H: f64 = 520.0;
/// 启动时最多占主屏工作区的 92%，四周留出余量。
const WIN_WORK_RATIO: f64 = 0.92;

#[derive(Debug, Clone, Copy)]
struct WindowFit {
    w: f64,
    h: f64,
    x: i32,
    y: i32,
}

/// 按主屏工作区（物理像素）与缩放比收敛初始窗口：不超过 1480×930（逻辑），
/// 也不超过工作区的 92%，并在工作区内居中。高 DPI 小屏（如 1920×1080@150%、
/// 1366×768@125%）上默认窗口与最小窗口都不会再顶出屏幕。
fn fit_window(work_x: i32, work_y: i32, work_w: u32, work_h: u32, scale: f64) -> WindowFit {
    let s = if scale.is_finite() && scale > 0.25 { scale } else { 1.0 };
    let avail_w = work_w as f64 * WIN_WORK_RATIO / s;
    let avail_h = work_h as f64 * WIN_WORK_RATIO / s;
    let w = WIN_PREF_W.min(avail_w).max(WIN_MIN_W);
    let h = WIN_PREF_H.min(avail_h).max(WIN_MIN_H);
    let pw = (w * s).round() as i32;
    let ph = (h * s).round() as i32;
    let x = if pw >= work_w as i32 {
        work_x
    } else {
        work_x + (work_w as i32 - pw) / 2
    };
    let y = if ph >= work_h as i32 {
        work_y
    } else {
        work_y + (work_h as i32 - ph) / 2
    };
    WindowFit { w, h, x, y }
}

/// 把主题套到原生窗口上：圆角边框描边 + WebView 首帧底色，
/// 避免切到深色后窗口外沿仍露出松烟的灰绿描边，或首帧前闪一下浅米色。
fn apply_native_theme(win: &tauri::WebviewWindow, eff: &str) {
    let (border, bg) = theme_native(eff);
    if let Ok(hwnd) = win.hwnd() {
        win32::dress_window(hwnd.0 as *mut std::ffi::c_void, border);
    }
    let _ = win.set_background_color(Some(tauri::window::Color(bg[0], bg[1], bg[2], bg[3])));
}

/// 桌面整理的状态与动作核心（不依赖 Tauri，可在命令行测试里直接驱动）。
struct Core {
    snapshot: Mutex<Option<SavedSnapshot>>,
    snapshot_file: Option<PathBuf>,
}

fn default_snapshot_file() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("DESKSORT_STATE_DIR") {
        return Some(PathBuf::from(dir).join("snapshot.json"));
    }
    std::env::var_os("APPDATA").map(|p| PathBuf::from(p).join("DeskSort").join("snapshot.json"))
}

fn snapshot_to_items(snap: &SavedSnapshot, grid: &desktop::GridOut, work: &desktop::WorkOut) -> Vec<desktop::SnapItem> {
    // 桌面缩放或改分辨率后，把快照位置换算到当前网格并夹在工作区内，预览里的“整理前”也不会飞出屏幕
    desktop::mapped_snapshot_items(snap, grid, work)
}

impl Core {
    fn with_file(snapshot_file: Option<PathBuf>) -> Core {
        let mut snapshot: Option<SavedSnapshot> = None;
        if let Some(text) = snapshot_file.as_ref().and_then(|p| std::fs::read_to_string(p).ok()) {
            // 旧版快照文件没有 history_id 字段：按位置内容认领时间线里的记录，
            // 撤销时才知道该移除哪条；新版快照即便写入了 null（历史落盘失败）也不乱认领。
            let legacy = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .map(|v| v.get("history_id").is_none())
                .unwrap_or(false);
            if let Ok(mut snap) = serde_json::from_str::<SavedSnapshot>(&text) {
                if legacy && snap.history_id.is_none() {
                    snap.history_id = history::find_matching(&snap);
                }
                snapshot = Some(snap);
            }
        }
        Core { snapshot: Mutex::new(snapshot), snapshot_file }
    }

    fn new() -> Core {
        let file = default_snapshot_file();
        // 升级自旧版本：把仅存的一份撤销快照认成一条历史
        history::migrate_legacy(file.as_ref());
        Core::with_file(file)
    }

    fn scan(&self) -> Result<ScanOut, String> {
        let mut out = desktop::scan()?;
        if let Ok(guard) = self.snapshot.lock() {
            if let Some(snap) = guard.as_ref() {
                out.can_undo = true;
                out.undo_snapshot = Some(snapshot_to_items(snap, &out.grid, &out.work));
            }
        }
        Ok(out)
    }

    fn apply(&self, moves: &[MoveIn]) -> Result<ApplyOut, String> {
        if moves.is_empty() {
            return Err("没有可整理的图标".into());
        }
        let (mut out, mut snap) = desktop::apply_moves(moves)?;

        // 时间线额外留一份，支持回到更早的整理；失败不阻断已完成的桌面整理，
        // 但把原因如实带回前端提示，而不是静默忽略。
        match history::add(&snap, out.applied) {
            Ok(entry) => snap.history_id = Some(entry.id),
            Err(e) => out.warning = Some(format!("整理记录未能保存：{e}")),
        }

        // 撤销快照原子落盘，并关联刚生成的历史记录 id（重启后撤销才能精确移除对应记录）
        if let Some(path) = &self.snapshot_file {
            let result = serde_json::to_string(&snap)
                .map_err(|e| e.to_string())
                .and_then(|text| atomic::write(path, text.as_bytes()));
            if let Err(e) = result {
                let msg = format!("撤销快照未能保存：{e}");
                out.warning = Some(match out.warning.take() {
                    Some(prev) => format!("{prev}；{msg}"),
                    None => msg,
                });
            }
        }
        if let Ok(mut guard) = self.snapshot.lock() {
            *guard = Some(snap);
        }
        Ok(out)
    }

    /// 布局守护：按给定目标位置重新落位。不改撤销快照、不追加整理记录（撤销仍回到最初整理前）。
    fn reapply(&self, moves: &[MoveIn]) -> Result<ApplyOut, String> {
        if moves.is_empty() {
            return Err("没有可整理的图标".into());
        }
        desktop::reapply_moves(moves)
    }

    fn undo(&self) -> Result<UndoOut, String> {
        let snap = match self.snapshot.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => None,
        }
        .ok_or("没有可以撤销的整理")?;
        let restored = desktop::restore(&snap)?;
        if let Some(path) = &self.snapshot_file {
            let _ = std::fs::remove_file(path);
        }
        if let Ok(mut guard) = self.snapshot.lock() {
            *guard = None;
        }
        // 只移除这份快照对应的历史记录，与时间线解耦；旧快照无 id 时不动历史
        if let Some(id) = snap.history_id.as_deref() {
            if let Err(e) = history::remove(id) {
                eprintln!("[DeskSort] 移除整理记录失败：{e}");
            }
        }
        Ok(UndoOut { restored })
    }

    fn list_history(&self) -> Vec<HistoryEntry> {
        history::list()
    }

    fn restore_history(&self, id: &str) -> Result<UndoOut, String> {
        // 直接按目标快照落位即可：history::restore 会同时作废该条之后的记录
        let restored = history::restore(id)?;
        if let Some(path) = &self.snapshot_file {
            let _ = std::fs::remove_file(path);
        }
        if let Ok(mut guard) = self.snapshot.lock() {
            *guard = None;
        }
        Ok(UndoOut { restored })
    }
}

struct AppState {
    core: Core,
}

#[tauri::command]
fn scan_desktop(state: State<'_, AppState>) -> Result<ScanOut, String> {
    state.core.scan()
}

#[tauri::command]
fn desk_metrics() -> Result<MetricsOut, String> {
    desktop::metrics()
}

#[tauri::command]
fn apply_layout(state: State<'_, AppState>, moves: Vec<MoveIn>) -> Result<ApplyOut, String> {
    state.core.apply(&moves)
}

/// 布局守护：桌面被刷新重排 / 图标增删后，按当前布局自动重新落位（不写快照与时间线）。
#[tauri::command]
fn reapply_layout(state: State<'_, AppState>, moves: Vec<MoveIn>) -> Result<ApplyOut, String> {
    state.core.reapply(&moves)
}

#[tauri::command]
fn undo_layout(state: State<'_, AppState>) -> Result<UndoOut, String> {
    state.core.undo()
}

/// 时间线：列出最近 10 次整理（新 → 旧）
#[tauri::command]
fn list_history(state: State<'_, AppState>) -> Result<Vec<HistoryEntry>, String> {
    Ok(state.core.list_history())
}

/// 回到某次整理之前（同时作废那次之后的记录）
#[tauri::command]
fn restore_history(state: State<'_, AppState>, id: String) -> Result<UndoOut, String> {
    state.core.restore_history(&id)
}

#[tauri::command]
fn clear_history() -> Result<(), String> {
    history::clear()
}

/// 读取用户设置（场景、规则顺序、分组偏好、图钉）。首次启动时返回默认值。
#[tauri::command]
fn load_config() -> Result<DeskConfig, String> {
    config::load()
}

/// 保存用户设置，落盘到 %APPDATA%\DeskSort\config.json。
#[tauri::command]
fn save_config(cfg: DeskConfig) -> Result<(), String> {
    config::save(&cfg)
}

/// 前端主题变化时同步原生窗口：DWM 边框色与首帧底色跟随松烟 / 青灯 / 果敢。
/// system 由后端按 Windows 深浅色偏好解析，与 theme.js 的 effective() 规则一致。
#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: String) {
    apply_native_theme(&window, resolve_theme(&theme));
}

/// 命令行自检：确认设置能写入、读回，且图钉与场景顺序完整保留。
pub fn self_test_config() -> Result<String, String> {
    let dir = std::env::temp_dir().join(format!("desksort_config_{}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::env::set_var("DESKSORT_STATE_DIR", &dir);
    let file = dir.join("config.json");
    let _ = std::fs::remove_file(&file);

    let mut cfg = DeskConfig::default();
    cfg.scene = "material".into();
    cfg.gap = "loose".into();
    cfg.show_zones = false;
    cfg.theme = "lamp".into();
    cfg.pinned = vec!["回收站".into(), "选题资料".into()];
    if let Some(v) = cfg.orders.get_mut("material") {
        v.swap(0, 1);
    }
    config::save(&cfg)?;
    let back = config::load()?;

    let mut report = String::new();
    report.push_str(&format!(
        "[save] file_exists={} scene={} gap={} zones={} pinned={:?}\n",
        file.exists(), cfg.scene, cfg.gap, cfg.show_zones, cfg.pinned
    ));
    report.push_str(&format!(
        "[load] scene={} gap={} zones={} pinned={:?} theme={} order0={}\n",
        back.scene, back.gap, back.show_zones, back.pinned, back.theme,
        back.orders.get("material").and_then(|v| v.first()).cloned().unwrap_or_default()
    ));
    let ok = back.theme == "lamp"
        && back.scene == cfg.scene
        && back.gap == cfg.gap
        && back.show_zones == cfg.show_zones
        && back.pinned == cfg.pinned
        && back.orders.get("material").and_then(|v| v.first())
            == cfg.orders.get("material").and_then(|v| v.first());
    // 旧配置没有 theme、或未知主题：都要能读且回落 system
    std::fs::write(&file, r#"{"scene":"work"}"#).map_err(|e| e.to_string())?;
    let legacy = config::load()?;
    std::fs::write(&file, r#"{"theme":"neon"}"#).map_err(|e| e.to_string())?;
    let unknown = config::load()?;
    report.push_str(&format!(
        "[theme] legacy={} unknown={}\n",
        legacy.theme, unknown.theme
    ));
    let ok = ok && legacy.theme == "system" && unknown.theme == "system";
    let _ = std::fs::remove_dir_all(&dir);
    if ok {
        Ok(report)
    } else {
        Err(format!("设置自检未通过：\n{report}"))
    }
}

/// 命令行自检：时间线写入两条、按内容认领、按 id 移除、清空（不动真实桌面）。
pub fn self_test_history() -> Result<String, String> {
    let dir = std::env::temp_dir().join(format!("desksort_history_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    std::env::set_var("DESKSORT_STATE_DIR", &dir);
    history::clear()?;
    let snap = SavedSnapshot {
        originally_auto: false,
        originally_snap: false,
        items: vec![desktop::SavedItem { index: 0, name: "示例".into(), x: 0, y: 0 }],
        grid: None,
        history_id: None,
    };
    let first = history::add(&snap, 1)?;
    let second = history::add(&snap, 2)?;
    let entries = history::list();
    if entries.len() != 2 || entries[0].moved != 2 {
        return Err(format!("时间线读回异常：{entries:?}"));
    }
    if history::find_matching(&snap).as_deref() != Some(second.id.as_str()) {
        return Err(format!("按内容认领最新记录失败：{:?}", history::find_matching(&snap)));
    }
    // 按 id 移除指定记录（撤销走这条路径），而不是盲删最后一条
    if !history::remove(&second.id)? {
        return Err("移除指定整理记录未命中".into());
    }
    let entries = history::list();
    if entries.len() != 1 || entries[0].id != first.id || entries[0].moved != 1 {
        return Err(format!("撤销后时间线异常：{entries:?}"));
    }
    history::clear()?;
    let report = format!(
        "[history] added=2 matched_latest=true removed_by_id=true after_undo={} cleared_empty={}",
        history::list().len(),
        history::list().is_empty()
    );
    let _ = std::fs::remove_dir_all(&dir);
    Ok(report)
}

/// 命令行诊断：打印桌面 Shell 视图的持久化 folder flags（自动排列 / 对齐网格）。
/// 0x40200225 表示自动排列、对齐网格都开着；整理 / 撤销后应与桌面右键菜单里的勾选一致。
pub fn dump_view_flags() -> Result<String, String> {
    let flags = shellview::desktop_folder_flags()?;
    Ok(format!(
        "shell_folder_flags=0x{:08X} auto_arrange={} snap_to_grid={}",
        flags,
        flags & shellview::FWF_AUTOARRANGE != 0,
        flags & shellview::FWF_SNAPTOGRID != 0
    ))
}

/// 命令行调试：把当前桌面扫描结果打印成 JSON（不启动窗口）。
pub fn dump_scan_json() -> Result<String, String> {
    let out = Core::new().scan()?;
    serde_json::to_string_pretty(&out).map_err(|e| e.to_string())
}

/// 命令行自检：把前 8 个非系统图标整体右移 9 列，核对写入结果，再撤销并确认回到原状。
pub fn self_test_roundtrip() -> Result<String, String> {
    let before = desktop::scan()?;
    if before.items.is_empty() {
        return Err("桌面没有可整理的图标".into());
    }
    let grid = before.grid;
    let mut moves = Vec::new();
    for it in before
        .items
        .iter()
        .filter(|it| it.kind != "sys" && it.x + grid.cw <= before.work.w && it.y + grid.ch <= before.work.h)
        .take(8)
    {
        let cx = ((it.x - grid.ox) / grid.cw).clamp(0, grid.cols - 1);
        let cy = ((it.y - grid.oy) / grid.ch).clamp(0, grid.rows - 1);
        moves.push(desktop::MoveIn {
            index: it.index,
            name: it.name.clone(),
            x: grid.ox + (cx + 9).min(grid.cols - 1) * grid.cw,
            y: grid.oy + cy * grid.ch,
        });
    }
    let mut report = String::new();
    report.push_str(&format!(
        "[before] work={}x{} grid={}x{} origin=({},{}) auto={} items={}\n",
        before.work.w, before.work.h, grid.cols, grid.rows, grid.ox, grid.oy, before.auto_arrange, before.items.len()
    ));

    let (out, snap) = desktop::apply_moves(&moves)?;
    report.push_str(&format!(
        "[apply] applied={} mismatched={} autoCleared={}\n",
        out.applied, out.mismatched, out.auto_arrange_cleared
    ));
    for m in &out.moved {
        let want = moves.iter().find(|x| x.index == m.index).unwrap();
        report.push_str(&format!(
            "  #{} {} 目标({},{}) 实际({},{})\n",
            m.index, m.name, want.x, want.y, m.x, m.y
        ));
    }
    let after = desktop::scan()?;
    report.push_str(&format!(
        "[after apply] grid={}x{} origin=({},{}) auto={}\n",
        after.grid.cols, after.grid.rows, after.grid.ox, after.grid.oy, after.auto_arrange
    ));

    let restored = desktop::restore(&snap)?;
    let back = desktop::scan()?;
    let mut diffs = 0;
    for old in &before.items {
        if let Some(now) = back.items.iter().find(|x| x.index == old.index && x.name == old.name) {
            if (now.x, now.y) != (old.x, old.y) {
                diffs += 1;
                report.push_str(&format!(
                    "  diff #{} {} 原({},{}) 现({},{})\n",
                    old.index, old.name, old.x, old.y, now.x, now.y
                ));
            }
        }
    }
    report.push_str(&format!(
        "[undo] restored={} auto={} grid={}x{} origin=({},{}) 与整理前位置不一致={}\n",
        restored, back.auto_arrange, back.grid.cols, back.grid.rows, back.grid.ox, back.grid.oy, diffs
    ));
    Ok(report)
}

/// 命令行自检：把所有图标整体按网格平移一列（目标格全部被别的图标占用），
/// 验证 snapToGrid 开启时落位仍精确到位、无“挤压错位”，随后撤销还原。
/// 这直接复现用户报告的“整理后对不上 / 出现空缺”场景。
pub fn self_test_swap() -> Result<String, String> {
    let before = desktop::scan()?;
    if before.items.len() < 2 {
        return Err("桌面图标太少，无法自检".into());
    }
    let grid = before.grid;
    let mut moves = Vec::new();
    for it in &before.items {
        if it.x + grid.cw > before.work.w {
            continue;
        }
        moves.push(desktop::MoveIn {
            index: it.index,
            name: it.name.clone(),
            x: it.x + grid.cw,
            y: it.y,
        });
    }
    if moves.is_empty() {
        return Err("没有可平移的图标".into());
    }

    let mut report = String::new();
    report.push_str(&format!(
        "[before] items={} grid={}x{} snapToGrid={} auto={}\n",
        before.items.len(), grid.cols, grid.rows, before.snap_to_grid, before.auto_arrange
    ));

    let (out, snap) = desktop::apply_moves(&moves)?;
    let exact = moves
        .iter()
        .zip(out.moved.iter())
        .filter(|(want, got)| (want.x - got.x).abs() <= 2 && (want.y - got.y).abs() <= 2)
        .count();
    report.push_str(&format!(
        "[apply] applied={} mismatched={} exact={}/{} grid={}x{} origin=({},{})\n",
        out.applied, out.mismatched, exact, moves.len(), grid.cols, grid.rows, grid.ox, grid.oy
    ));

    desktop::restore(&snap)?;
    let back = desktop::scan()?;
    let mut diffs = 0;
    for old in &before.items {
        if let Some(now) = back.items.iter().find(|x| x.index == old.index && x.name == old.name) {
            if (now.x, now.y) != (old.x, old.y) {
                diffs += 1;
            }
        }
    }
    report.push_str(&format!("[undo] 与整理前位置不一致={}\n", diffs));

    if out.mismatched > 0 || exact < moves.len() || diffs > 0 {
        return Err(format!("自检未通过：{}\n", report));
    }
    Ok(report)
}

/// 命令行自检：模拟「应用命令 → 快照落盘 → 重启后读取 → 撤销」的完整流程。
pub fn self_test_flow() -> Result<String, String> {
    let dir = std::env::temp_dir().join(format!("desksort_flow_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    // 隔离历史目录，避免自检把记录写进用户真实的时间线
    std::env::set_var("DESKSORT_STATE_DIR", &dir);
    let file = dir.join("snapshot.json");
    let _ = std::fs::remove_file(&file);

    let before = desktop::scan()?;
    if before.items.is_empty() {
        return Err("桌面没有可整理的图标".into());
    }
    let grid = before.grid;
    let mut moves = Vec::new();
    for it in before
        .items
        .iter()
        .filter(|it| it.kind != "sys" && it.x + grid.cw <= before.work.w && it.y + grid.ch <= before.work.h)
        .take(6)
    {
        let cx = ((it.x - grid.ox) / grid.cw).clamp(0, grid.cols - 1);
        let cy = ((it.y - grid.oy) / grid.ch).clamp(0, grid.rows - 1);
        moves.push(desktop::MoveIn {
            index: it.index,
            name: it.name.clone(),
            x: grid.ox + (cx + 9).min(grid.cols - 1) * grid.cw,
            y: grid.oy + cy * grid.ch,
        });
    }
    let mut report = String::new();

    // 1) 首次启动：整理 + 快照落盘
    let core = Core::with_file(Some(file.clone()));
    let out = core.apply(&moves)?;
    report.push_str(&format!(
        "[1 apply] applied={} mismatched={} autoCleared={} snapshot_exists={}\n",
        out.applied, out.mismatched, out.auto_arrange_cleared, file.exists()
    ));
    let scan_after_apply = core.scan()?;
    report.push_str(&format!(
        "[1 scan] auto={} canUndo={} undoSnapshot={}\n",
        scan_after_apply.auto_arrange,
        scan_after_apply.can_undo,
        scan_after_apply.undo_snapshot.as_ref().map(|v| v.len()).unwrap_or(0)
    ));

    // 2) 模拟重启：新建 Core 从磁盘读回快照
    let core2 = Core::with_file(Some(file.clone()));
    let scan_restarted = core2.scan()?;
    report.push_str(&format!(
        "[2 restart] canUndo={} undoSnapshot={} auto={}\n",
        scan_restarted.can_undo,
        scan_restarted.undo_snapshot.as_ref().map(|v| v.len()).unwrap_or(0),
        scan_restarted.auto_arrange
    ));

    // 3) 撤销：恢复位置、恢复自动排列、清掉快照
    let undo = core2.undo()?;
    let after = core2.scan()?;
    let mut diffs = 0;
    for old in &before.items {
        if let Some(now) = after.items.iter().find(|x| x.index == old.index && x.name == old.name) {
            if (now.x, now.y) != (old.x, old.y) {
                diffs += 1;
            }
        }
    }
    report.push_str(&format!(
        "[3 undo] restored={} auto={} canUndo={} snapshot_exists={} 与整理前位置不一致={}\n",
        undo.restored, after.auto_arrange, after.can_undo, file.exists(), diffs
    ));
    let _ = std::fs::remove_dir_all(&dir);
    Ok(report)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState { core: Core::new() })
        .invoke_handler(tauri::generate_handler![
            scan_desktop, desk_metrics, apply_layout, reapply_layout, undo_layout,
            list_history, restore_history, clear_history,
            load_config, save_config, set_window_theme
        ])
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                // P0-1 · 启动时按主屏工作区与 DPI 收敛窗口尺寸并居中，避免高 DPI 小屏顶出屏幕
                if let Ok(Some(mon)) = win.primary_monitor() {
                    let wa = mon.work_area();
                    let fit = fit_window(
                        wa.position.x,
                        wa.position.y,
                        wa.size.width,
                        wa.size.height,
                        mon.scale_factor(),
                    );
                    let _ = win.set_size(LogicalSize::new(fit.w, fit.h));
                    let _ = win.set_position(PhysicalPosition::new(fit.x, fit.y));
                }
                // 启动时先按已保存的配置套一次原生外观；跟随系统时按 Windows 深浅色偏好解析
                let theme = config::load().map(|c| c.theme).unwrap_or_else(|_| "system".into());
                apply_native_theme(&win, resolve_theme(&theme));
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_theme_matches_css_tokens() {
        assert_eq!(theme_native("pine"), ([0xC3, 0xCE, 0xB8], [0xEF, 0xF1, 0xE7, 0xFF]));
        assert_eq!(theme_native("lamp"), ([0x2A, 0x3A, 0x32], [0x0F, 0x16, 0x13, 0xFF]));
        assert_eq!(theme_native("gallant"), ([0xC9, 0xD3, 0xE2], [0xFF, 0xFF, 0xFF, 0xFF]));
    }

    #[test]
    fn resolve_theme_keeps_explicit_and_resolves_system() {
        assert_eq!(resolve_theme("pine"), "pine");
        assert_eq!(resolve_theme("lamp"), "lamp");
        assert_eq!(resolve_theme("gallant"), "gallant");
        let sys = resolve_theme("system");
        assert!(sys == "pine" || sys == "lamp", "unexpected system theme: {sys}");
        let unknown = resolve_theme("neon");
        assert!(unknown == "pine" || unknown == "lamp");
    }

    #[test]
    fn window_fit_respects_work_area_and_dpi() {
        // (工作区宽, 高, 缩放, 期望逻辑宽, 期望逻辑高)
        let cases = [
            // 1920×1080 @150%：工作区约 1920×1040 物理像素
            (1920u32, 1040u32, 1.5f64, 1177.6, 637.87),
            // 1366×768 @125%：工作区约 1366×720 物理像素
            (1366, 720, 1.25, 1005.38, 529.92),
            // 1366×768 @100%
            (1366, 728, 1.0, 1256.72, 669.76),
            // 2560×1440 @100%：取默认上限
            (2560, 1400, 1.0, 1480.0, 930.0),
        ];
        for (ww, wh, s, want_w, want_h) in cases {
            let f = fit_window(0, 0, ww, wh, s);
            assert!((f.w - want_w).abs() < 0.2, "w {} vs {}", f.w, want_w);
            assert!((f.h - want_h).abs() < 0.2, "h {} vs {}", f.h, want_h);
            assert!(f.w >= WIN_MIN_W && f.h >= WIN_MIN_H);
            assert!(f.w <= WIN_PREF_W && f.h <= WIN_PREF_H);
            let pw = (f.w * s).round() as i32;
            let ph = (f.h * s).round() as i32;
            assert!(pw <= ww as i32 && ph <= wh as i32, "physical {}x{} > work {}x{}", pw, ph, ww, wh);
            assert!(f.x >= 0 && f.y >= 0);
            assert!(f.x + pw <= ww as i32 && f.y + ph <= wh as i32);
        }
        // 大屏下居中；带任务栏时上下留白对称
        let big = fit_window(0, 0, 2560, 1400, 1.0);
        assert_eq!((big.x, big.y), ((2560 - 1480) / 2, (1400 - 930) / 2));
        // 副屏位于主屏左侧（负坐标）时，窗口也留在那块工作区内
        let left = fit_window(-1920, 0, 1920, 1040, 1.0);
        assert!(left.x >= -1920 && left.x + 1480 <= 0);
        // 极小工作区：不小于最小尺寸，左上角贴住工作区原点，不跑到屏幕外
        let tiny = fit_window(10, 20, 900, 480, 1.0);
        assert_eq!((tiny.w, tiny.h), (WIN_MIN_W, WIN_MIN_H));
        assert_eq!((tiny.x, tiny.y), (10, 20));
    }
}
