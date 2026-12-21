//! 桌面 Shell 视图的持久化视图标志（FOLDERFLAGS：自动排列 / 对齐网格）读写。
//!
//! 背景：`desktop.rs` 落位时用 `SetWindowLongPtrW(GWL_STYLE)` 和 `LVM_SETEXTENDEDSTYLE`
//! 清掉的 `LVS_AUTOARRANGE` / `LVS_EX_SNAPTOGRID` 只是 ListView 控件的**内存样式位**；
//! 真正持久化的视图状态是 Shell 的 folder flags（落在
//! `HKCU\Software\Microsoft\Windows\Shell\Bags\1\Desktop\FFlags`，即桌面右键菜单
//! 「自动排列图标 / 将图标与网格对齐」那一份）。桌面一刷新（F5 / 右键刷新，对应
//! `IShellView::Refresh`）或资源管理器重启，DefView 会按这份持久标志重新套用，
//! 把整理好的布局打回原样 —— 只改窗口样式治不了这个。
//!
//! 这里走和桌面右键菜单同一份状态：
//!
//! ```text
//! CoCreateInstance(CLSID_ShellWindows) → IShellWindows
//!   → FindWindowSW(SWC_DESKTOP) → IDispatch
//!   → QI(IServiceProvider) → QueryService(SID_STopLevelBrowser) → IShellBrowser
//!   → QueryActiveShellView() → IShellView
//!   → QI(IFolderView2) → Get/SetCurrentFolderFlags
//! ```
//!
//! `SetCurrentFolderFlags` 会立刻同步 ListView 的窗口样式 / 扩展样式，并写进 Shell
//! 视图状态持久保存（实测：清掉后 `FFlags` 由 0x40200225 变为 0x40200220，刷新后仍是
//! 关闭状态）。纯 FFI，不引入额外依赖。

use crate::win32::*;
use std::ffi::c_void;

/// 自动排列图标（对应 ListView 的 LVS_AUTOARRANGE）
pub const FWF_AUTOARRANGE: u32 = 0x0000_0001;
/// 将图标与网格对齐（对应 ListView 的 LVS_EX_SNAPTOGRID）
pub const FWF_SNAPTOGRID: u32 = 0x0000_0004;
/// 整理 / 撤销时需要一起处理的两位标志
pub const FWF_ARRANGE_MASK: u32 = FWF_AUTOARRANGE | FWF_SNAPTOGRID;

const SWC_DESKTOP: i32 = 8;
const SWFO_NEEDDISPATCH: i32 = 1;
const CLSCTX_ALL: u32 = 0x17;
const RPC_E_CHANGED_MODE: HRESULT = 0x8001_0106u32 as HRESULT;

const CLSID_SHELL_WINDOWS: GUID =
    guid(0x9BA05972, 0xF6A8, 0x11CF, [0xA4, 0x42, 0x00, 0xA0, 0xC9, 0x0A, 0x8F, 0x39]);
const IID_ISHELL_WINDOWS: GUID =
    guid(0x85CB6900, 0x4D95, 0x11CF, [0x96, 0x0C, 0x00, 0x80, 0xC7, 0xF4, 0xEE, 0x85]);
const IID_ISERVICE_PROVIDER: GUID =
    guid(0x6D5140C1, 0x7436, 0x11CE, [0x80, 0x34, 0x00, 0xAA, 0x00, 0x60, 0x09, 0xFA]);
const SID_STOP_LEVEL_BROWSER: GUID =
    guid(0x4C96BE40, 0x915C, 0x11CF, [0x99, 0xD3, 0x00, 0xAA, 0x00, 0x4A, 0xE8, 0x37]);
const IID_ISHELL_BROWSER: GUID =
    guid(0x000214E2, 0, 0, [0xC0, 0, 0, 0, 0, 0, 0, 0x46]);
const IID_IFOLDER_VIEW2: GUID =
    guid(0x1AF3A467, 0x214F, 0x4298, [0x90, 0x8E, 0x06, 0xB0, 0x3E, 0x0B, 0x39, 0xF9]);

/// FindWindowSW 的 `VARIANT` 参数（x64 布局：8 字节头 + 16 字节 union）。
/// 只用来传 `VT_I4 = CSIDL_DESKTOP(0)` 与一个空的 locRoot。
#[repr(C)]
struct Variant {
    vt: u16,
    r1: u16,
    r2: u16,
    r3: u16,
    data: [u64; 2],
}

impl Variant {
    fn i4(v: i32) -> Variant {
        Variant { vt: 3, r1: 0, r2: 0, r3: 0, data: [v as u32 as u64, 0] }
    }
    fn empty() -> Variant {
        Variant { vt: 0, r1: 0, r2: 0, r3: 0, data: [0, 0] }
    }
}

#[repr(C)]
struct IUnknownVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
struct IServiceProviderVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    query_service: unsafe extern "system" fn(
        *mut c_void,
        *const GUID,
        *const GUID,
        *mut *mut c_void,
    ) -> HRESULT,
}

/// IShellWindows 的 vtable（slots 0-14 用不到，占位；FindWindowSW 在槽位 15）。
#[repr(C)]
struct IShellWindowsVtbl {
    _slot0_6: [usize; 7],
    _slot7_14: [usize; 8],
    find_window_sw: unsafe extern "system" fn(
        *mut c_void,
        *const Variant,
        *const Variant,
        i32,
        *mut i32,
        i32,
        *mut *mut c_void,
    ) -> HRESULT,
}

/// IShellBrowser 的 vtable（QueryActiveShellView 在槽位 15）。
#[repr(C)]
struct IShellBrowserVtbl {
    _slot0_14: [usize; 15],
    query_active_shell_view: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}

/// IFolderView2 的 vtable 前半段（只用到 Get/SetCurrentFolderFlags，槽位 24/25）。
#[repr(C)]
struct IFolderView2Vtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    _slot3_23: [usize; 21],
    set_current_folder_flags: unsafe extern "system" fn(*mut c_void, u32, u32) -> HRESULT,
    get_current_folder_flags: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT,
}

fn hr_text(hr: HRESULT) -> String {
    format!("0x{:08X}", hr as u32)
}

unsafe fn release(p: *mut c_void) {
    if !p.is_null() {
        let vt = *(p as *const *const IUnknownVtbl);
        ((*vt).release)(p);
    }
}

/// 本线程的 COM 套间守卫：已初始化过（如 WebView 线程）就不重复反初始化。
struct CoGuard {
    owned: bool,
}

impl CoGuard {
    fn new() -> Result<CoGuard, String> {
        let hr = unsafe { CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED) };
        if hr >= 0 {
            Ok(CoGuard { owned: true })
        } else if hr == RPC_E_CHANGED_MODE {
            // 已以别的套间模型初始化：照样可以走代理调 Shell 视图
            Ok(CoGuard { owned: false })
        } else {
            Err(format!("COM 初始化失败（HRESULT {}）", hr_text(hr)))
        }
    }
}

impl Drop for CoGuard {
    fn drop(&mut self) {
        if self.owned {
            unsafe { CoUninitialize() };
        }
    }
}

/// 桌面 Shell 视图的 IFolderView2；Drop 时按 fv → sv 的顺序 Release。
struct DesktopView {
    fv: *mut c_void,
    sv: *mut c_void,
}

impl Drop for DesktopView {
    fn drop(&mut self) {
        unsafe {
            release(self.fv);
            release(self.sv);
        }
    }
}

unsafe fn open_desktop_view() -> Result<DesktopView, String> {
    let mut sw: *mut c_void = std::ptr::null_mut();
    let hr = CoCreateInstance(
        &CLSID_SHELL_WINDOWS,
        std::ptr::null_mut(),
        CLSCTX_ALL,
        &IID_ISHELL_WINDOWS,
        &mut sw,
    );
    if hr < 0 || sw.is_null() {
        return Err(format!("创建 ShellWindows 失败（HRESULT {}）", hr_text(hr)));
    }
    let vt = *(sw as *const *const IShellWindowsVtbl);
    let loc = Variant::i4(0); // CSIDL_DESKTOP
    let root = Variant::empty();
    let mut hwnd: i32 = 0;
    let mut disp: *mut c_void = std::ptr::null_mut();
    let hr = ((*vt).find_window_sw)(
        sw,
        &loc,
        &root,
        SWC_DESKTOP,
        &mut hwnd,
        SWFO_NEEDDISPATCH,
        &mut disp,
    );
    release(sw);
    if hr < 0 || disp.is_null() {
        return Err(format!("没找到桌面 Shell 视图（HRESULT {}）", hr_text(hr)));
    }

    let dvt = *(disp as *const *const IUnknownVtbl);
    let mut sp: *mut c_void = std::ptr::null_mut();
    let hr = ((*dvt).query_interface)(disp, &IID_ISERVICE_PROVIDER, &mut sp);
    release(disp);
    if hr < 0 || sp.is_null() {
        return Err(format!("取 IServiceProvider 失败（HRESULT {}）", hr_text(hr)));
    }

    let svt = *(sp as *const *const IServiceProviderVtbl);
    let mut sb: *mut c_void = std::ptr::null_mut();
    let hr = ((*svt).query_service)(sp, &SID_STOP_LEVEL_BROWSER, &IID_ISHELL_BROWSER, &mut sb);
    release(sp);
    if hr < 0 || sb.is_null() {
        return Err(format!("取 IShellBrowser 失败（HRESULT {}）", hr_text(hr)));
    }

    let bvt = *(sb as *const *const IShellBrowserVtbl);
    let mut sv: *mut c_void = std::ptr::null_mut();
    let hr = ((*bvt).query_active_shell_view)(sb, &mut sv);
    release(sb);
    if hr < 0 || sv.is_null() {
        return Err(format!("取 IShellView 失败（HRESULT {}）", hr_text(hr)));
    }

    let vvt = *(sv as *const *const IUnknownVtbl);
    let mut fv: *mut c_void = std::ptr::null_mut();
    let hr = ((*vvt).query_interface)(sv, &IID_IFOLDER_VIEW2, &mut fv);
    if hr < 0 || fv.is_null() {
        release(sv);
        return Err(format!("取 IFolderView2 失败（HRESULT {}）", hr_text(hr)));
    }
    Ok(DesktopView { fv, sv })
}

/// 读取桌面 Shell 视图当前的 FOLDERFLAGS（含 FWF_AUTOARRANGE / FWF_SNAPTOGRID 等位）。
pub fn desktop_folder_flags() -> Result<u32, String> {
    let _co = CoGuard::new()?;
    unsafe {
        let view = open_desktop_view()?;
        let vt = *(view.fv as *const *const IFolderView2Vtbl);
        let mut flags: u32 = 0;
        let hr = ((*vt).get_current_folder_flags)(view.fv, &mut flags);
        if hr < 0 {
            return Err(format!("读取桌面视图标志失败（HRESULT {}）", hr_text(hr)));
        }
        Ok(flags)
    }
}

/// 写入桌面 Shell 视图的 FOLDERFLAGS：`mask` 指定要改的位，`flags` 给出这些位的新值。
/// 与桌面右键菜单的「自动排列图标 / 将图标与网格对齐」写的是同一份持久化状态，
/// 并且会立刻同步到 ListView 的窗口样式 / 扩展样式。
pub fn set_desktop_folder_flags(mask: u32, flags: u32) -> Result<(), String> {
    let _co = CoGuard::new()?;
    unsafe {
        let view = open_desktop_view()?;
        let vt = *(view.fv as *const *const IFolderView2Vtbl);
        let hr = ((*vt).set_current_folder_flags)(view.fv, mask, flags);
        if hr < 0 {
            return Err(format!("写入桌面视图标志失败（HRESULT {}）", hr_text(hr)));
        }
        Ok(())
    }
}

/// 把整理前的自动排列 / 对齐网格状态编码成 FOLDERFLAGS 里对应的位。
pub fn restore_flags(originally_auto: bool, originally_snap: bool) -> u32 {
    (if originally_auto { FWF_AUTOARRANGE } else { 0 })
        | (if originally_snap { FWF_SNAPTOGRID } else { 0 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_flags_maps_both_bits() {
        assert_eq!(restore_flags(false, false), 0);
        assert_eq!(restore_flags(true, false), FWF_AUTOARRANGE);
        assert_eq!(restore_flags(false, true), FWF_SNAPTOGRID);
        assert_eq!(restore_flags(true, true), FWF_AUTOARRANGE | FWF_SNAPTOGRID);
        // 两位都落在清理掩码里
        assert_eq!(restore_flags(true, true) & FWF_ARRANGE_MASK, restore_flags(true, true));
    }
}
