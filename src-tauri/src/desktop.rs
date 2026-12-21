//! 桌面执行层：找到资源管理器的桌面图标列表（SysListView32），跨进程读写图标名称与坐标。
//!
//! 关键事实（Win11 26300 实测）：
//! - 桌面图标列表在 SHELLDLL_DefView → SysListView32 里，属于 explorer.exe 进程；
//! - 跨进程读文本 / 坐标：VirtualAllocEx + SendMessageTimeoutW(LVM_GETITEMW / LVM_GETITEMPOSITION)；
//! - 写入位置用 LVM_SETITEMPOSITION，wParam=索引，lParam=MAKELPARAM(x,y)（列表视图客户区坐标）；
//! - 开启“自动排列”时列表带 LVS_AUTOARRANGE 样式，必须先清掉才能自由摆放；
//! - 开启“对齐网格”时坐标会被吸附到 网格原点 + k*(间距)，网格原点需从现有图标位置反推。

use crate::icons;
use crate::win32::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const LVM_GETEXTENDEDSTYLE: u32 = 0x1037;
const LVM_SETEXTENDEDSTYLE: u32 = 0x1036;
const LVS_EX_SNAPTOGRID: u32 = 0x00080000;
/// LVM_SETEXTENDEDSTYLE 的 wParam：要修改的位掩码，必须全 1 才能让 lParam 完整写回。
const EXT_STYLE_MASK: u32 = u32::MAX;
const MEM_SIZE: usize = 4096;
const TEXT_CAP: usize = 512;

// ── 对外数据结构 ─────────────────────────────────────────────────────

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct WorkOut {
    pub w: i32,
    pub h: i32,
}

/// 图标网格：相对于主屏工作区左上角的原点、步长和容量。
#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct GridOut {
    pub cw: i32,
    pub ch: i32,
    pub ox: i32,
    pub oy: i32,
    pub cols: i32,
    pub rows: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemOut {
    pub index: i32,
    pub name: String,
    pub kind: String,
    pub ext: String,
    pub mtime: i64,
    pub path: Option<String>,
    pub icon: Option<String>,
    /// 相对于主屏工作区左上角的位置
    pub x: i32,
    pub y: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapItem {
    pub index: i32,
    pub name: String,
    pub x: i32,
    pub y: i32,
}

/// 轻量桌面指标：不读名称与图标，供前端轮询桌面缩放 / 分辨率 / 图标大小是否变化。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsOut {
    pub work: WorkOut,
    pub grid: GridOut,
    pub auto_arrange: bool,
    pub snap_to_grid: bool,
    pub total: usize,
    /// 所有图标当前位置的哈希签名：变了就说明桌面被外部改动（刷新重排 / 拖动 / 增删图标）
    pub pos_sig: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOut {
    pub work: WorkOut,
    pub grid: GridOut,
    pub auto_arrange: bool,
    pub snap_to_grid: bool,
    pub items: Vec<ItemOut>,
    /// 不在主屏工作区内、不参与整理的图标数（其他显示器等）
    pub skipped: usize,
    pub total: usize,
    pub can_undo: bool,
    pub undo_snapshot: Option<Vec<SnapItem>>,
    /// 与 `MetricsOut.pos_sig` 同一套算法的位置签名
    pub pos_sig: String,
}

#[derive(Deserialize, Clone)]
pub struct MoveIn {
    pub index: i32,
    pub name: String,
    /// 相对于主屏工作区左上角的目标位置
    pub x: i32,
    pub y: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOut {
    pub applied: usize,
    pub mismatched: usize,
    pub moved: Vec<SnapItem>,
    pub snapshot: Vec<SnapItem>,
    pub auto_arrange_cleared: bool,
    /// 桌面已整理，但历史记录 / 撤销快照未能落盘等非致命提示
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Serialize)]
pub struct UndoOut {
    pub restored: usize,
}

/// 整理前快照（落盘，重开应用仍可撤销）。坐标相对于主屏工作区。
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct SavedItem {
    pub index: i32,
    pub name: String,
    pub x: i32,
    pub y: i32,
}

/// 快照拍摄时的网格；桌面缩放 / 改分辨率后撤销时按「第几列第几行」映射回新网格。
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
pub struct SavedGrid {
    pub cw: i32,
    pub ch: i32,
    pub ox: i32,
    pub oy: i32,
    pub cols: i32,
    pub rows: i32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SavedSnapshot {
    pub originally_auto: bool,
    /// 整理前「将图标与网格对齐」是否开启；旧快照没有这一项，缺省按关处理（保持旧行为：撤销时不恢复吸附）
    #[serde(default)]
    pub originally_snap: bool,
    pub items: Vec<SavedItem>,
    /// 旧版本快照没有这一项，缺省时按原始像素位置恢复并夹回工作区
    #[serde(default)]
    pub grid: Option<SavedGrid>,
    /// 对应整理历史里的记录 id；撤销时按它精确移除，旧快照缺省
    #[serde(default)]
    pub history_id: Option<String>,
}

// ── 桌面列表视图封装 ─────────────────────────────────────────────────

struct Desktop {
    hwnd: HWND,
    process: HANDLE,
    mem: *mut c_void,
    origin: POINT,
    work: RECT,
}

impl Desktop {
    unsafe fn open() -> Result<Desktop, String> {
        let hwnd = find_desktop_listview().ok_or("没有找到桌面图标列表，请确认资源管理器正在运行")?;
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return Err("无法获取桌面进程".into());
        }
        let process = OpenProcess(
            PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_QUERY_INFORMATION,
            0,
            pid,
        );
        if process.is_null() {
            return Err(format!("无法打开桌面进程：{}", std::io::Error::last_os_error()));
        }
        let mem = VirtualAllocEx(
            process,
            std::ptr::null_mut(),
            MEM_SIZE,
            MEM_COMMIT | MEM_RESERVE,
            PAGE_READWRITE,
        );
        if mem.is_null() {
            CloseHandle(process);
            return Err("无法在桌面进程中分配临时内存".into());
        }
        let (work, origin) = work_area_and_origin(hwnd);
        Ok(Desktop { hwnd, process, mem, origin, work })
    }

    unsafe fn send(&self, msg: u32, w: usize, l: isize) -> isize {
        let mut res: usize = 0;
        SendMessageTimeoutW(self.hwnd, msg, w, l, SMTO_ABORTIFHUNG, 2000, &mut res);
        res as isize
    }

    unsafe fn count(&self) -> i32 {
        self.send(LVM_GETITEMCOUNT, 0, 0) as i32
    }

    unsafe fn name(&self, i: i32) -> String {
        let hdr = std::mem::size_of::<LVITEMW>();
        let mut item: LVITEMW = zeroed();
        item.mask = LVIF_TEXT;
        item.i_item = i;
        item.i_sub_item = 0;
        item.psz_text = (self.mem as usize + hdr) as *mut u16;
        item.cch_text_max = TEXT_CAP as i32;
        let mut written = 0usize;
        WriteProcessMemory(
            self.process,
            self.mem,
            &item as *const _ as *const c_void,
            hdr,
            &mut written,
        );
        self.send(LVM_GETITEMW, 0, self.mem as isize);
        let mut buf = vec![0u16; TEXT_CAP];
        ReadProcessMemory(
            self.process,
            (self.mem as usize + hdr) as *const c_void,
            buf.as_mut_ptr() as *mut c_void,
            TEXT_CAP * 2,
            &mut written,
        );
        let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
        String::from_utf16_lossy(&buf[..len])
    }

    unsafe fn pos(&self, i: i32) -> POINT {
        let mut p = POINT::default();
        let mut got = 0usize;
        self.send(LVM_GETITEMPOSITION, i as usize, self.mem as isize);
        ReadProcessMemory(
            self.process,
            self.mem as *const c_void,
            &mut p as *mut POINT as *mut c_void,
            8,
            &mut got,
        );
        p
    }

    unsafe fn set_pos(&self, i: i32, x: i32, y: i32) -> bool {
        let lp = (((y as u32) & 0xffff) << 16) | ((x as u32) & 0xffff);
        self.send(LVM_SETITEMPOSITION, i as usize, lp as isize) != 0
    }

    unsafe fn spacing(&self) -> (i32, i32) {
        let r = self.send(LVM_GETITEMSPACING, 0, 0) as u32;
        ((r & 0xffff) as i32, ((r >> 16) & 0xffff) as i32)
    }

    unsafe fn style(&self) -> isize {
        GetWindowLongPtrW(self.hwnd, GWL_STYLE)
    }

    unsafe fn ext_style(&self) -> u32 {
        self.send(LVM_GETEXTENDEDSTYLE, 0, 0) as u32
    }

    /// 设置扩展样式。Win32 契约：wParam = 要修改的位掩码，lParam = 这些位的新值。
    /// 必须传全 1 掩码，lParam 才会作为完整样式写回；wParam=0 表示「不修改任何位」，
    /// 曾导致临时关闭“对齐到网格”失效，图标被 Windows 吸附挤压。
    unsafe fn set_ext_style(&self, style: u32) {
        self.send(LVM_SETEXTENDEDSTYLE, EXT_STYLE_MASK as usize, style as isize);
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        unsafe {
            if !self.mem.is_null() {
                VirtualFreeEx(self.process, self.mem, 0, MEM_RELEASE);
            }
            if !self.process.is_null() {
                CloseHandle(self.process);
            }
        }
    }
}

unsafe fn find_desktop_listview() -> Option<HWND> {
    let def = wide("SHELLDLL_DefView");
    let sys = wide("SysListView32");
    let progman = FindWindowW(wide("Progman").as_ptr(), std::ptr::null());
    let mut defview = FindWindowExW(progman, std::ptr::null_mut(), def.as_ptr(), std::ptr::null());
    if defview.is_null() {
        // 壁纸轮播等情况下 SHELLDLL_DefView 会挂到某个 WorkerW 下
        let mut tops: Vec<HWND> = Vec::new();
        unsafe extern "system" fn collect(h: HWND, l: LPARAM) -> BOOL {
            let v = &mut *(l as *mut Vec<HWND>);
            v.push(h);
            1
        }
        EnumWindows(Some(collect), &mut tops as *mut _ as LPARAM);
        for h in tops {
            let dv = FindWindowExW(h, std::ptr::null_mut(), def.as_ptr(), std::ptr::null());
            if !dv.is_null() {
                defview = dv;
                break;
            }
        }
    }
    if defview.is_null() {
        return None;
    }
    let lv = FindWindowExW(defview, std::ptr::null_mut(), sys.as_ptr(), std::ptr::null());
    if lv.is_null() {
        None
    } else {
        Some(lv)
    }
}

// ── 分类 ─────────────────────────────────────────────────────────────

fn kind_by_ext(ext: &str) -> &'static str {
    match ext {
        // 办公文档：微软 Office 与 WPS 文字 / 表格 / 演示（含模板、含宏变体），
        // 以及 PDF / OFD 等版式文件。WPS 系列的 .wps / .et / .dps 与 .wpt / .ett / .dpt 一并认。
        "doc" | "docx" | "docm" | "dot" | "dotx" | "dotm" | "wps" | "wpt" | "xls" | "xlsx" | "xlsm"
        | "xlsb" | "xlt" | "xltx" | "xltm" | "et" | "ett" | "ppt" | "pptx" | "pptm" | "pps"
        | "ppsx" | "ppsm" | "pot" | "potx" | "potm" | "dps" | "dpt" | "pdf" | "ofd" | "rtf"
        | "odt" | "ods" | "odp" | "epub" => "doc",
        "jpg" | "jpeg" | "png" | "gif" | "bmp" | "webp" | "tif" | "tiff" | "heic" | "heif" | "svg"
        | "ico" | "psd" | "mp3" | "wav" | "flac" | "ape" | "aac" | "m4a" | "ogg" | "wma" | "mid"
        | "midi" | "amr" => "media",
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "iso" | "cab" | "exe" | "msi"
        | "msix" | "appx" => "pack",
        "txt" | "md" | "markdown" => "note",
        "csv" | "tsv" => "data",
        _ => "other",
    }
}

fn lower_ext(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

/// 判断磁盘上的一个条目该归哪条规则。快捷方式解析到真实目标再决定。
fn classify_path(path: &Path) -> &'static str {
    if let Ok(md) = std::fs::metadata(path) {
        if md.is_dir() {
            return "folder";
        }
    }
    let ext = lower_ext(path);
    match ext.as_str() {
        "lnk" => match resolve_lnk(path) {
            LinkTarget::Folder => "folder",
            LinkTarget::App => "app",
            LinkTarget::File(e) => kind_by_ext(e.trim_start_matches('.')),
            LinkTarget::Namespace => "other",
            LinkTarget::Unknown => "app",
        },
        "url" => "app",
        other => kind_by_ext(other),
    }
}

/// 桌面显示名 → 磁盘路径。显示名可能省掉了扩展名，也可能来自公共桌面。
fn resolve_item_file(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    for d in dirs {
        let direct = d.join(name);
        if direct.exists() {
            return Some(direct);
        }
        for suffix in [".lnk", ".url"] {
            let p = d.join(format!("{name}{suffix}"));
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

fn mtime_of(path: &Path) -> i64 {
    std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn icon_url_for_file(path: &Path) -> Option<String> {
    icons::icon_for_path(&path.to_string_lossy()).and_then(|i| icons::png_data_url(&i))
}

/// 已知文件夹显示名 → PNG data URL 映射（此电脑、回收站、控制面板、网络…）。
fn system_icon_map() -> HashMap<String, String> {
    let mut map = HashMap::new();
    for (name, icon) in icons::known_folder_icons() {
        if let Some(url) = icons::png_data_url(&icon) {
            map.insert(name, url);
        }
    }
    map
}

/// 系统文件夹（此电脑、回收站、控制面板、网络）的本地化显示名。
fn system_names() -> Vec<String> {
    let ids = [&FOLDERID_COMPUTER, &FOLDERID_RECYCLE_BIN, &FOLDERID_CONTROL_PANEL, &FOLDERID_NETWORK];
    let mut out = Vec::new();
    for rfid in ids {
        if let Some(n) = known_folder_display_name(rfid) {
            let n = n.trim().to_string();
            if !n.is_empty() {
                out.push(n);
            }
        }
    }
    out
}

fn mode_of(values: impl Iterator<Item = i32>) -> i32 {
    let mut counts: HashMap<i32, usize> = HashMap::new();
    let mut best = 0i32;
    let mut best_n = 0usize;
    for v in values {
        let c = counts.entry(v).or_insert(0);
        *c += 1;
        if *c > best_n {
            best_n = *c;
            best = v;
        }
    }
    best
}

// ── 网格推导 ─────────────────────────────────────────────────────────

/// 网格容量只算完整落在工作区里的格子，保证最右一列、最下一行不会伸出屏幕。
fn grid_from(work: &RECT, cw: i32, ch: i32, ox: i32, oy: i32) -> GridOut {
    let w = work.right - work.left;
    let h = work.bottom - work.top;
    let cols = if w > ox { ((w - ox) / cw).max(1) } else { 1 };
    let rows = if h > oy { ((h - oy) / ch).max(1) } else { 1 };
    GridOut { cw, ch, ox, oy, cols, rows }
}

/// 按工作区相对坐标反推网格原点（众数）。
fn infer_origin(cw: i32, ch: i32, rel: &[(i32, i32)]) -> (i32, i32) {
    if rel.is_empty() {
        return (0, 0);
    }
    let ox = mode_of(rel.iter().map(|p| p.0.rem_euclid(cw)));
    let oy = mode_of(rel.iter().map(|p| p.1.rem_euclid(ch)));
    (ox, oy)
}

unsafe fn current_grid(d: &Desktop, cw: i32, ch: i32) -> GridOut {
    let n = d.count().max(0);
    let mut rel: Vec<(i32, i32)> = Vec::new();
    for i in 0..n {
        let p = d.pos(i);
        let sx = p.x + d.origin.x;
        let sy = p.y + d.origin.y;
        if sx >= d.work.left && sy >= d.work.top && sx < d.work.right && sy < d.work.bottom {
            rel.push((sx - d.work.left, sy - d.work.top));
        }
    }
    let (ox, oy) = infer_origin(cw, ch, &rel);
    grid_from(&d.work, cw, ch, ox, oy)
}

fn as_saved_grid(g: &GridOut) -> SavedGrid {
    SavedGrid { cw: g.cw, ch: g.ch, ox: g.ox, oy: g.oy, cols: g.cols, rows: g.rows }
}

/// 把快照里的旧位置换算到当前网格：同一格（列、行）在新网格上的位置；
/// 网格没变时保持原像素位置；无论怎样都保证落在当前工作区内，绝不飞出屏幕。
fn remap_pos(x: i32, y: i32, old: Option<&SavedGrid>, cur: &GridOut, work_w: i32, work_h: i32) -> (i32, i32) {
    let mut nx = x;
    let mut ny = y;
    if let Some(sg) = old {
        if sg.cw > 0 && sg.ch > 0 && (sg.cw != cur.cw || sg.ch != cur.ch || sg.ox != cur.ox || sg.oy != cur.oy) {
            let c = ((x - sg.ox) as f64 / sg.cw as f64).round() as i32;
            let r = ((y - sg.oy) as f64 / sg.ch as f64).round() as i32;
            let c = c.max(0).min(cur.cols - 1);
            let r = r.max(0).min(cur.rows - 1);
            nx = cur.ox + c * cur.cw;
            ny = cur.oy + r * cur.ch;
        }
    }
    let max_x = (work_w - 1).max(0);
    let max_y = (work_h - 1).max(0);
    (nx.clamp(0, max_x), ny.clamp(0, max_y))
}

/// 供预览展示的「整理前位置」：按当前网格换算并夹在工作区内。
pub fn mapped_snapshot_items(snap: &SavedSnapshot, cur: &GridOut, work: &WorkOut) -> Vec<SnapItem> {
    let sg = snap.grid.as_ref();
    snap.items
        .iter()
        .map(|it| {
            let (x, y) = remap_pos(it.x, it.y, sg, cur, work.w, work.h);
            SnapItem { index: it.index, name: it.name.clone(), x, y }
        })
        .collect()
}

// ── 轻量指标（前端轮询）─────────────────────────────────────────────

/// 位置签名：按图标索引顺序把每个图标的 (x, y) 混进 FNV-1a 64 位哈希。
/// 前端轮询 `desk_metrics` 时拿它和上次 `scan_desktop` 的签名比对：不一样就说明
/// 桌面被外部改动（刷新重排 / 拖动 / 增删图标），用来触发自动保持布局与入队。
unsafe fn positions_sig(d: &Desktop) -> String {
    let n = d.count().max(0);
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for i in 0..n {
        let p = d.pos(i);
        for b in p.x.to_le_bytes().iter().chain(p.y.to_le_bytes().iter()) {
            h ^= *b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01B3);
        }
    }
    format!("{h:016x}")
}

pub fn metrics() -> Result<MetricsOut, String> {
    unsafe {
        let d = Desktop::open()?;
        let n = d.count();
        if n < 0 {
            return Err("读取桌面图标数量失败".into());
        }
        let style = d.style();
        let (cw, ch) = d.spacing();
        let (cw, ch) = (cw.max(1), ch.max(1));
        let grid = current_grid(&d, cw, ch);
        Ok(MetricsOut {
            work: WorkOut { w: d.work.right - d.work.left, h: d.work.bottom - d.work.top },
            grid,
            auto_arrange: (style & LVS_AUTOARRANGE) != 0,
            snap_to_grid: (d.ext_style() & LVS_EX_SNAPTOGRID) != 0,
            total: n as usize,
            pos_sig: positions_sig(&d),
        })
    }
}

// ── 扫描桌面 ─────────────────────────────────────────────────────────

pub fn scan() -> Result<ScanOut, String> {
    unsafe {
        let d = Desktop::open()?;
        let n = d.count();
        if n < 0 {
            return Err("读取桌面图标数量失败".into());
        }
        let style = d.style();
        let auto_arrange = (style & LVS_AUTOARRANGE) != 0;
        let snap_to_grid = (d.ext_style() & LVS_EX_SNAPTOGRID) != 0;
        let (cw, ch) = d.spacing();
        let (cw, ch) = (cw.max(1), ch.max(1));
        let work = d.work;
        let origin = d.origin;

        let dirs: Vec<PathBuf> = [known_folder_path(&FOLDERID_DESKTOP), known_folder_path(&FOLDERID_PUBLIC_DESKTOP)]
            .into_iter()
            .flatten()
            .collect();
        let sys_icons = system_icon_map();
        let sys_names = system_names();

        let mut items: Vec<ItemOut> = Vec::new();
        let mut skipped = 0usize;

        for i in 0..n {
            let p = d.pos(i);
            let name = d.name(i);
            let sx = p.x + origin.x;
            let sy = p.y + origin.y;
            // 只整理落在主屏工作区内的图标，其他显示器上的保持不动
            if sx < work.left || sy < work.top || sx >= work.right || sy >= work.bottom {
                skipped += 1;
                continue;
            }
            let rx = sx - work.left;
            let ry = sy - work.top;

            let file = resolve_item_file(&name, &dirs);
            let is_sys_name = sys_names.iter().any(|n| n == &name);
            let (kind, ext, path, mtime, icon): (&str, String, Option<PathBuf>, i64, Option<String>) =
                if let Some(file) = file {
                    let is_dir = file.is_dir();
                    let mut k = if is_dir { "folder" } else { classify_path(&file) };
                    // 桌面上的“此电脑 / 回收站”等可能是指向命名空间的 .lnk，按显示名认回系统图标
                    if is_sys_name && lower_ext(&file) == "lnk" {
                        k = "sys";
                    }
                    let ext = if is_dir { String::new() } else { lower_ext(&file) };
                    let mt = mtime_of(&file);
                    let icon = if k == "sys" {
                        sys_icons.get(&name).cloned().or_else(|| icon_url_for_file(&file))
                    } else {
                        icon_url_for_file(&file)
                    };
                    (k, ext, Some(file), mt, icon)
                } else if is_sys_name {
                    ("sys", String::new(), None, 0, sys_icons.get(&name).cloned())
                } else {
                    ("other", String::new(), None, 0, None)
                };

            items.push(ItemOut {
                index: i,
                name,
                kind: kind.to_string(),
                ext,
                mtime,
                path: path.map(|p| p.to_string_lossy().to_string()),
                icon,
                x: rx,
                y: ry,
            });
        }

        // 反推网格原点（相对于工作区）
        let rel: Vec<(i32, i32)> = items.iter().map(|it| (it.x, it.y)).collect();
        let (ox, oy) = infer_origin(cw, ch, &rel);
        let grid = grid_from(&work, cw, ch, ox, oy);

        Ok(ScanOut {
            work: WorkOut { w: work.right - work.left, h: work.bottom - work.top },
            grid,
            auto_arrange,
            snap_to_grid,
            total: n as usize,
            skipped,
            items,
            can_undo: false,
            undo_snapshot: None,
            pos_sig: positions_sig(&d),
        })
    }
}

// ── 应用布局 ─────────────────────────────────────────────────────────

/// 落位期间临时关掉“对齐到网格”，返回新的扩展样式与原本是否开启（写完按原值恢复）。
fn suspend_snap(ext: u32) -> (u32, bool) {
    let was = (ext & LVS_EX_SNAPTOGRID) != 0;
    (if was { ext & !LVS_EX_SNAPTOGRID } else { ext }, was)
}

fn apply_moves_inner(moves: &[MoveIn], record_snapshot: bool) -> Result<(ApplyOut, Option<SavedSnapshot>), String> {
    unsafe {
        let d = Desktop::open()?;
        let n = d.count();
        if n < 0 {
            return Err("读取桌面图标数量失败".into());
        }
        let (cw, ch) = d.spacing();
        let (cw, ch) = (cw.max(1), ch.max(1));

        // 先校验：索引还在、名字对得上（桌面可能刚发生变化）
        for m in moves {
            if m.index < 0 || m.index >= n {
                return Err("桌面图标已经变化，请刷新后重试".into());
            }
            if d.name(m.index) != m.name {
                return Err(format!("桌面图标「{}」已经变化，请刷新后重试", m.name));
            }
        }

        let work = d.work;
        let origin = d.origin;
        let work_w = work.right - work.left;
        let work_h = work.bottom - work.top;
        // 目标位置必须完整落在工作区内：宁可拒绝，也不把图标摆到屏幕外面去
        for m in moves {
            if m.x < 0 || m.y < 0 || m.x + cw > work_w || m.y + ch > work_h {
                return Err(format!("「{}」的目标位置会超出桌面可用区域，请重新扫描后再整理", m.name));
            }
        }
        let style = d.style();
        let was_auto = (style & LVS_AUTOARRANGE) != 0;
        let ext = d.ext_style();
        let (ext_during, was_snap) = suspend_snap(ext);

        // ① 先改 Shell 视图的「持久化」folder flags（和桌面右键菜单「自动排列图标 / 将图标与网格
        //    对齐」写的是同一份状态，落在 Bags\1\Desktop\FFlags）：只清 ListView 的窗口样式
        //    （内存位）不够 —— 桌面一刷新（F5 / 右键刷新 / IShellView::Refresh）或资源管理器重启，
        //    DefView 会按持久标志把自动排列 / 对齐网格重新套回来，把整理好的布局打回原样。
        //    拿不到 Shell 视图时不阻断，下面照旧清窗口样式兜底。
        let shell_flags_cleared =
            crate::shellview::set_desktop_folder_flags(crate::shellview::FWF_ARRANGE_MASK, 0).is_ok();

        // ② ListView 的窗口样式 / 扩展样式同步清一遍（与①一致；①失败时这是唯一手段）
        if was_auto {
            SetWindowLongPtrW(d.hwnd, GWL_STYLE, style & !LVS_AUTOARRANGE);
        }
        if was_snap {
            d.set_ext_style(ext_during);
        }
        if was_auto || was_snap || shell_flags_cleared {
            // 关掉自动排列后 DefView 会按它保存的布局重放一次图标位置，等稳定后再拍快照
            std::thread::sleep(std::time::Duration::from_millis(180));
        }

        let mut snapshot = SavedSnapshot {
            originally_auto: was_auto,
            originally_snap: was_snap,
            items: Vec::new(),
            grid: None,
            history_id: None,
        };
        for i in 0..n {
            let p = d.pos(i);
            let nm = d.name(i);
            snapshot.items.push(SavedItem {
                index: i,
                name: nm,
                x: p.x + origin.x - work.left,
                y: p.y + origin.y - work.top,
            });
        }
        // 记下拍快照时的网格，缩放 / 改分辨率后撤销时按列行映射回新网格
        let snap_rel: Vec<(i32, i32)> = snapshot
            .items
            .iter()
            .filter(|s| s.x >= 0 && s.y >= 0 && s.x + cw <= work_w && s.y + ch <= work_h)
            .map(|s| (s.x, s.y))
            .collect();
        let (s_ox, s_oy) = infer_origin(cw, ch, &snap_rel);
        snapshot.grid = Some(as_saved_grid(&grid_from(&work, cw, ch, s_ox, s_oy)));

        // 对齐到网格同理，整理后保持关闭（Shell 标志与 ListView 扩展样式都已清掉）：
        // 开着时目标格若还被别的图标占着，Windows 会把写入的图标挤到相邻空格；而且
        // Windows 的吸附原点与我们按现有图标反推的网格原点可能不同，恢复吸附会把位置二次吸偏。
        for m in moves {
            let lvx = work.left + m.x - origin.x;
            let lvy = work.top + m.y - origin.y;
            d.set_pos(m.index, lvx, lvy);
        }
        std::thread::sleep(std::time::Duration::from_millis(180));
        // 有意不恢复 LVS_EX_SNAPTOGRID：恢复会按 Windows 的网格原点二次吸附，破坏精确落位。

        let mut moved = Vec::with_capacity(moves.len());
        let mut mismatched = 0usize;
        for m in moves {
            let p = d.pos(m.index);
            let rx = p.x + origin.x - work.left;
            let ry = p.y + origin.y - work.top;
            // 网格吸附最多让位置偏半个格子，超出说明没生效
            if (rx - m.x).abs() > cw / 2 + 2 || (ry - m.y).abs() > ch / 2 + 2 {
                mismatched += 1;
            }
            moved.push(SnapItem { index: m.index, name: m.name.clone(), x: rx, y: ry });
        }

        let snapshot_out: Vec<SnapItem> = if record_snapshot {
            snapshot
                .items
                .iter()
                .map(|s| SnapItem { index: s.index, name: s.name.clone(), x: s.x, y: s.y })
                .collect()
        } else {
            Vec::new()
        };

        let out = ApplyOut {
            applied: moved.len(),
            mismatched,
            moved,
            snapshot: snapshot_out,
            auto_arrange_cleared: was_auto,
            warning: None,
        };
        Ok((out, if record_snapshot { Some(snapshot) } else { None }))
    }
}

pub fn apply_moves(moves: &[MoveIn]) -> Result<(ApplyOut, SavedSnapshot), String> {
    let (out, snapshot) = apply_moves_inner(moves, true)?;
    Ok((out, snapshot.expect("record_snapshot=true 时必定返回快照")))
}

/// 布局守护用：按给定目标位置重新落位，不写撤销快照、不追加整理记录。
/// 桌面被刷新重排 / 新增图标后，前端用它自动把桌面排回当前布局（新图标按规则入队）。
pub fn reapply_moves(moves: &[MoveIn]) -> Result<ApplyOut, String> {
    let (out, _) = apply_moves_inner(moves, false)?;
    Ok(out)
}

// ── 撤销：恢复快照 ───────────────────────────────────────────────────

pub fn restore(snap: &SavedSnapshot) -> Result<usize, String> {
    unsafe {
        let d = Desktop::open()?;
        let n = d.count();
        if n < 0 {
            return Err("读取桌面图标数量失败".into());
        }
        let work = d.work;
        let origin = d.origin;
        let (cw, ch) = d.spacing();
        let (cw, ch) = (cw.max(1), ch.max(1));
        let work_w = work.right - work.left;
        let work_h = work.bottom - work.top;
        // 当前网格（缩放 / 分辨率 / 图标大小可能已经不同于整理时）
        let cur = current_grid(&d, cw, ch);

        // 索引优先，名字兜底（桌面顺序可能已变）
        let mut by_name: HashMap<String, i32> = HashMap::new();
        for i in 0..n {
            by_name.entry(d.name(i)).or_insert(i);
        }

        // 与 apply_moves 对称：还原时目标格同样可能还被别的图标占着，先关掉吸附再写。
        // 自动排列也要先关（用户可能在整理后手动重新打开过，或持久标志仍未清），
        // 否则 LVM_SETITEMPOSITION 会被自动排列吞掉；快照记录的原始开关在落位完成后恢复。
        let style = d.style();
        let was_auto = (style & LVS_AUTOARRANGE) != 0;
        let ext = d.ext_style();
        let (ext_during, was_snap) = suspend_snap(ext);
        let _ = crate::shellview::set_desktop_folder_flags(crate::shellview::FWF_ARRANGE_MASK, 0);
        if was_auto {
            SetWindowLongPtrW(d.hwnd, GWL_STYLE, style & !LVS_AUTOARRANGE);
        }
        if was_snap {
            d.set_ext_style(ext_during);
        }
        if was_auto || was_snap {
            std::thread::sleep(std::time::Duration::from_millis(180));
        }

        let mut restored = 0usize;
        for it in &snap.items {
            let idx = if it.index < n && d.name(it.index) == it.name {
                Some(it.index)
            } else {
                by_name.get(&it.name).copied()
            };
            if let Some(idx) = idx {
                let (x, y) = remap_pos(it.x, it.y, snap.grid.as_ref(), &cur, work_w, work_h);
                let lvx = work.left + x - origin.x;
                let lvy = work.top + y - origin.y;
                if d.set_pos(idx, lvx, lvy) {
                    restored += 1;
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(180));

        // 把 Shell 的持久化 folder flags 恢复成整理前的样子：自动排列 / 对齐网格原本开着就恢复开
        // （旧快照没有 originally_snap 字段，serde default 为关，与旧版行为一致）。
        let want_flags = crate::shellview::restore_flags(snap.originally_auto, snap.originally_snap);
        let _ = crate::shellview::set_desktop_folder_flags(crate::shellview::FWF_ARRANGE_MASK, want_flags);

        // 同步 ListView 样式（Shell 调用失败时兜底）：原本开着自动排列就恢复 LVS_AUTOARRANGE
        if snap.originally_auto {
            let style = d.style();
            SetWindowLongPtrW(d.hwnd, GWL_STYLE, style | LVS_AUTOARRANGE);
            std::thread::sleep(std::time::Duration::from_millis(180));
        }
        // 原本开着“对齐到网格”就恢复 LVS_EX_SNAPTOGRID
        if snap.originally_snap {
            let ext_now = d.ext_style();
            d.set_ext_style(ext_now | LVS_EX_SNAPTOGRID);
            std::thread::sleep(std::time::Duration::from_millis(120));
        }
        Ok(restored)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(w: i32, h: i32) -> RECT {
        RECT { left: 0, top: 0, right: w, bottom: h }
    }

    #[test]
    fn grid_capacity_only_counts_full_cells() {
        // 150% DPI、任务栏 60 的真实工作区：最右一列、最下一行都必须完整落在工作区内
        let g = grid_from(&rect(2560, 1380), 93, 136, 13, 2);
        assert_eq!((g.cols, g.rows), (27, 10));
        assert!(g.ox + (g.cols - 1) * g.cw + g.cw <= 2560);
        assert!(g.oy + (g.rows - 1) * g.ch + g.ch <= 1380);

        let g2 = grid_from(&rect(2560, 1380), 93, 125, 0, 5);
        assert_eq!((g2.cols, g2.rows), (27, 11));
        assert!(g2.ox + (g2.cols - 1) * g2.cw + g2.cw <= 2560);
        assert!(g2.oy + (g2.rows - 1) * g2.ch + g2.ch <= 1380);
    }

    #[test]
    fn remap_keeps_same_cell_when_scaled() {
        let old = SavedGrid { cw: 93, ch: 125, ox: 0, oy: 5, cols: 27, rows: 11 };
        let cur = GridOut { cw: 124, ch: 167, ox: 0, oy: 0, cols: 20, rows: 6 };
        let (x, y) = remap_pos(4 * 93, 5 + 3 * 125, Some(&old), &cur, 2560, 1380);
        assert_eq!((x, y), (4 * 124, 3 * 167));

        // 旧位置在最后一列 / 最后一行之外时夹进新网格
        let (x, y) = remap_pos(27 * 93, 5 + 12 * 125, Some(&old), &cur, 2560, 1380);
        assert_eq!((x, y), (19 * 124, 5 * 167));
    }

    #[test]
    fn remap_unchanged_grid_keeps_pixels_and_clamps_into_screen() {
        let cur = GridOut { cw: 93, ch: 125, ox: 0, oy: 5, cols: 27, rows: 11 };
        assert_eq!(remap_pos(372, 505, None, &cur, 2560, 1380), (372, 505));
        assert_eq!(remap_pos(-200, 5000, None, &cur, 2560, 1380), (0, 1379));

        let old = SavedGrid { cw: 93, ch: 125, ox: 0, oy: 5, cols: 27, rows: 11 };
        // 网格相同不做换算，保留原像素（包括贴着底边、标签被任务栏压住的用户原位置）
        assert_eq!(remap_pos(0, 1362, Some(&old), &cur, 2560, 1380), (0, 1362));
    }

    #[test]
    fn snap_grid_toggle_preserves_other_styles() {
        // 落位期间只清掉 LVS_EX_SNAPTOGRID 一位，写回时恢复原样式；
        // 其它扩展样式位不应被误伤。
        let ext: u32 = 0x0005_0000 | LVS_EX_SNAPTOGRID; // 假设还有别的扩展样式位（避开 0x80000）
        let (during, was_snap) = suspend_snap(ext);
        assert!(was_snap);
        assert_eq!(during & LVS_EX_SNAPTOGRID, 0);
        assert_eq!(during | LVS_EX_SNAPTOGRID, ext); // 恢复后与原始完全一致
        // 原本没开吸附时不做任何改动
        assert_eq!(suspend_snap(0x0005_0000), (0x0005_0000, false));
        // LVM_SETEXTENDEDSTYLE 必须用全 1 掩码，否则 wParam=0 表示不改任何位，
        // 曾导致“关闭吸附”静默失败、图标被 Windows 二次吸附到错误网格。
        assert_eq!(EXT_STYLE_MASK, u32::MAX);
        assert_ne!(EXT_STYLE_MASK & LVS_EX_SNAPTOGRID, 0);
    }

    #[test]
    fn doc_kind_covers_office_and_wps_families() {
        // Word / WPS 文字、Excel / WPS 表格、PPT / WPS 演示：正式格式、模板与含宏变体都归入文档规则
        for ext in [
            "doc", "docx", "docm", "dot", "dotx", "dotm", "wps", "wpt", "xls", "xlsx", "xlsm",
            "xlsb", "xlt", "xltx", "xltm", "et", "ett", "ppt", "pptx", "pptm", "pps", "ppsx",
            "ppsm", "pot", "potx", "potm", "dps", "dpt", "pdf", "ofd", "rtf", "odt", "ods",
            "odp", "epub",
        ] {
            assert_eq!(kind_by_ext(ext), "doc", "{ext} 应归入 doc");
        }
        // 其它分类不能被顺手带进来
        assert_eq!(kind_by_ext("png"), "media");
        assert_eq!(kind_by_ext("zip"), "pack");
        assert_eq!(kind_by_ext("csv"), "data");
        assert_eq!(kind_by_ext("txt"), "note");
        assert_eq!(kind_by_ext("wptx"), "other");
    }

    #[test]
    fn classify_path_reads_wps_files_case_insensitively() {
        let dir = std::env::temp_dir().join(format!("desksort-classify-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for (name, want) in [
            ("季度报告.WPS", "doc"),
            ("预算表.ET", "doc"),
            ("路演.DPS", "doc"),
            ("旧合同.doc", "doc"),
        ] {
            let p = dir.join(name);
            std::fs::write(&p, b"").unwrap();
            assert_eq!(classify_path(&p), want, "{name}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_snapshot_without_history_id_still_parses() {
        let json = r#"{"originally_auto":false,"items":[{"index":0,"name":"回收站","x":0,"y":5}]}"#;
        let s: SavedSnapshot = serde_json::from_str(json).unwrap();
        assert_eq!(s.items.len(), 1);
        assert!(s.grid.is_none());
        assert!(s.history_id.is_none());
        // 旧快照没有 originally_snap：默认按关处理（撤销时保持旧行为，不恢复对齐网格）
        assert!(!s.originally_snap);
    }
}
