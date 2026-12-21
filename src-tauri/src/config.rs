//! 用户设置持久化：场景、规则顺序、组内排法、分组偏好与图钉。
//! 与 snapshot.json（撤销快照）分开存放，升级安装不会清除。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

pub const VERSION: u32 = 1;

fn default_version() -> u32 { VERSION }
fn default_scene() -> String { "default".into() }
fn default_gap() -> String { "near".into() }
fn default_direction() -> String { "horizontal".into() }
fn default_position() -> String { "center".into() }
fn default_fit() -> String { "focus".into() }
fn default_theme() -> String { "system".into() }
fn default_by() -> String { "name".into() }
fn default_true() -> bool { true }

/// 用户自建规则：按文件名关键词或扩展名命中，优先级由 orders 里的位置决定。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CustomRule {
    pub id: String,
    pub name: String,
    /// 匹配的文件名片段（不区分大小写），任一命中即归入此规则
    #[serde(default)]
    pub keywords: Vec<String>,
    /// 匹配的扩展名（不含点、小写），任一命中即归入此规则
    #[serde(default)]
    pub exts: Vec<String>,
}

/// 每条规则的组内排法。`sub = None` 表示开启细分，Some(false) 表示整组直接排。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SortCfg {
    #[serde(default = "default_by")]
    pub by: String,
    #[serde(default)]
    pub sub: Option<bool>,
    #[serde(default)]
    pub order: Vec<String>,
}

impl Default for SortCfg {
    fn default() -> Self {
        Self { by: default_by(), sub: None, order: Vec::new() }
    }
}

/// 落盘的用户设置。所有字段都有默认值，旧配置缺字段时平滑升级。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeskConfig {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default = "default_scene")]
    pub scene: String,
    #[serde(default)]
    pub orders: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub sorts: BTreeMap<String, SortCfg>,
    #[serde(default = "default_gap")]
    pub gap: String,
    /// 排列方向：horizontal=每组一行横排（默认）| vertical=每组一列竖排。旧配置缺省为 horizontal。
    #[serde(default = "default_direction")]
    pub direction: String,
    /// 排序位置（整个图标块的水平锚点）：left=靠左 | center=屏幕居中（默认）| right=靠右。旧配置缺省为 center。
    #[serde(default = "default_position")]
    pub position: String,
    #[serde(default = "default_true")]
    pub show_zones: bool,
    /// 预览尺度：focus=整块缩放，fill=铺满宽度
    #[serde(default = "default_fit")]
    pub fit: String,
    /// 固定图标的显示名。用名字而非索引：桌面图标增减后索引会变，名字不会。
    #[serde(default)]
    pub pinned: Vec<String>,
    /// 用户自建规则；旧配置缺省时为空。
    #[serde(default)]
    pub custom_rules: Vec<CustomRule>,
    /// 外观主题：system（跟随系统）| pine（松烟）| lamp（青灯）。旧配置缺省时为 system。
    #[serde(default = "default_theme")]
    pub theme: String,
}

fn order(scene: &str) -> Vec<String> {
    let ids: &[&str] = match scene {
        "work" => &["folder", "doc", "app", "pack", "sys", "media", "other"],
        "material" => &["media", "folder", "pack", "app", "doc", "sys", "other"],
        _ => &["sys", "folder", "app", "doc", "media", "pack", "other"],
    };
    ids.iter().map(|s| s.to_string()).collect()
}

impl Default for DeskConfig {
    fn default() -> Self {
        let mut orders = BTreeMap::new();
        for scene in ["default", "work", "material"] {
            orders.insert(scene.to_string(), order(scene));
        }
        Self {
            version: VERSION,
            scene: "default".into(),
            orders,
            sorts: BTreeMap::new(),
            gap: "near".into(),
            direction: default_direction(),
            position: default_position(),
            show_zones: true,
            fit: "focus".into(),
            pinned: Vec::new(),
            custom_rules: Vec::new(),
            theme: default_theme(),
        }
    }
}

impl DeskConfig {
    /// 把未知主题（手改配置 / 新版本回退）收敛回默认值，避免页面落入没有配色规则的状态。
    pub fn sanitize(&mut self) {
        if !matches!(self.theme.as_str(), "system" | "pine" | "lamp" | "gallant") {
            self.theme = default_theme();
        }
        if !matches!(self.direction.as_str(), "horizontal" | "vertical") {
            self.direction = default_direction();
        }
        if !matches!(self.position.as_str(), "left" | "center" | "right") {
            self.position = default_position();
        }
    }
}

fn file_path() -> PathBuf {
    if let Some(dir) = std::env::var_os("DESKSORT_STATE_DIR") {
        return PathBuf::from(dir).join("config.json");
    }
    std::env::var_os("APPDATA")
        .map(|p| PathBuf::from(p).join("DeskSort").join("config.json"))
        .unwrap_or_else(|| PathBuf::from("config.json"))
}

pub fn load() -> Result<DeskConfig, String> {
    let path = file_path();
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(DeskConfig::default()),
        Err(e) => return Err(format!("读取设置失败：{e}")),
    };
    match serde_json::from_str::<DeskConfig>(&text) {
        Ok(mut cfg) => {
            cfg.sanitize();
            Ok(cfg)
        }
        Err(_) => {
            // 配置损坏时留一份备份再回退默认值，绝不因为设置问题挡住软件启动
            let backup = path.with_extension("json.bak");
            let _ = std::fs::copy(&path, &backup);
            Ok(DeskConfig::default())
        }
    }
}

pub fn save(cfg: &DeskConfig) -> Result<(), String> {
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    // 原子写盘：写临时文件并刷盘后覆盖，替换瞬间也不会出现配置缺失或半截 JSON
    crate::atomic::write(&file_path(), text.as_bytes()).map_err(|e| format!("保存设置失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_has_three_scenes() {
        let c = DeskConfig::default();
        assert_eq!(c.orders.len(), 3);
        assert!(c.orders["default"].contains(&"sys".to_string()));
        assert_eq!(c.scene, "default");
        assert!(c.pinned.is_empty());
        assert_eq!(c.theme, "system");
        assert_eq!(c.direction, "horizontal");
        assert_eq!(c.position, "center");
    }

    #[test]
    fn position_defaults_center_and_keeps_left_right() {
        // 旧配置没有 position 字段：默认屏幕居中
        let c: DeskConfig = serde_json::from_str(r#"{"scene":"work"}"#).unwrap();
        assert_eq!(c.position, "center");
        // 用户选择左侧 / 右侧：原样保留
        let c: DeskConfig = serde_json::from_str(r#"{"position":"left"}"#).unwrap();
        assert_eq!(c.position, "left");
        let c: DeskConfig = serde_json::from_str(r#"{"position":"right"}"#).unwrap();
        assert_eq!(c.position, "right");
        // 未知值在 sanitize 时回落居中；合法值保留
        let mut c: DeskConfig = serde_json::from_str(r#"{"position":"top"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.position, "center");
        let mut c: DeskConfig = serde_json::from_str(r#"{"position":"left"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.position, "left");
        let mut c: DeskConfig = serde_json::from_str(r#"{"position":"right"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.position, "right");
    }

    #[test]
    fn direction_defaults_horizontal_and_keeps_vertical() {
        // 旧配置没有 direction 字段：默认横排
        let c: DeskConfig = serde_json::from_str(r#"{"scene":"work"}"#).unwrap();
        assert_eq!(c.direction, "horizontal");
        // 用户选择竖排：原样保留
        let c: DeskConfig = serde_json::from_str(r#"{"direction":"vertical"}"#).unwrap();
        assert_eq!(c.direction, "vertical");
        // 未知值在 sanitize 时回落横排
        let mut c: DeskConfig = serde_json::from_str(r#"{"direction":"diagonal"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.direction, "horizontal");
        let mut c: DeskConfig = serde_json::from_str(r#"{"direction":"vertical"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.direction, "vertical");
    }

    #[test]
    fn theme_defaults_for_legacy_and_sanitizes_unknown() {
        // 旧配置没有 theme 字段：按默认 system 读取，不报错
        let c: DeskConfig = serde_json::from_str(r#"{"scene":"work"}"#).unwrap();
        assert_eq!(c.theme, "system");
        // 显式值原样保留
        let c: DeskConfig = serde_json::from_str(r#"{"theme":"lamp"}"#).unwrap();
        assert_eq!(c.theme, "lamp");
        // 未知值在 sanitize 时回落默认
        let mut c: DeskConfig = serde_json::from_str(r#"{"theme":"neon"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.theme, "system");
        let mut c: DeskConfig = serde_json::from_str(r#"{"theme":"pine"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.theme, "pine");
        let mut c: DeskConfig = serde_json::from_str(r#"{"theme":"gallant"}"#).unwrap();
        c.sanitize();
        assert_eq!(c.theme, "gallant");
    }

    #[test]
    fn parses_legacy_partial_config() {
        let json = r#"{"scene":"work","pinned":["回收站"],"orders":{"work":["media","other"]}}"#;
        let c: DeskConfig = serde_json::from_str(json).unwrap();
        assert_eq!(c.scene, "work");
        assert_eq!(c.pinned, vec!["回收站"]);
        assert_eq!(c.gap, "near");
        assert_eq!(c.direction, "horizontal");
        assert_eq!(c.position, "center");
        assert_eq!(c.fit, "focus");
        assert!(c.show_zones);
        assert_eq!(c.orders["work"], vec!["media", "other"]);
        assert!(c.orders.get("default").is_none()); // 缺省场景由前端按需补全
        assert!(c.custom_rules.is_empty());
    }

    #[test]
    fn parses_custom_rules() {
        let json = r#"{"customRules":[{"id":"c1","name":"截图","keywords":["截图","shot"],"exts":["png"]}]}"#;
        let c: DeskConfig = serde_json::from_str(json).unwrap();
        assert_eq!(c.custom_rules.len(), 1);
        assert_eq!(c.custom_rules[0].name, "截图");
        assert_eq!(c.custom_rules[0].keywords, vec!["截图", "shot"]);
        assert_eq!(c.custom_rules[0].exts, vec!["png"]);
    }
}
