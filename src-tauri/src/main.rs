#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 必须取物理像素坐标：在创建任何窗口之前声明 Per-Monitor V2 DPI 感知
    #[cfg(target_os = "windows")]
    unsafe {
        #[link(name = "user32")]
        extern "system" {
            fn SetProcessDpiAwarenessContext(value: isize) -> i32;
        }
        SetProcessDpiAwarenessContext(-4);
    }

    let args: Vec<String> = std::env::args().collect();
    let has = |flag: &str| args.iter().any(|a| a == flag);

    if has("--dump-flags") {
        match desksort_lib::dump_view_flags() {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if has("--dump-scan") {
        match desksort_lib::dump_scan_json() {
            Ok(json) => println!("{json}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if has("--self-test") {
        match desksort_lib::self_test_roundtrip() {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if has("--self-test-flow") {
        match desksort_lib::self_test_flow() {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if has("--self-test-config") {
        match desksort_lib::self_test_config() {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if has("--self-test-history") {
        match desksort_lib::self_test_history() {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }
    if has("--self-test-swap") {
        match desksort_lib::self_test_swap() {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }

    desksort_lib::run();
}
