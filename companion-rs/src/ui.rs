use eframe::egui;
use qrcode::QrCode;
use std::fs;
use std::path::PathBuf;
use tray_icon::menu::{Menu, MenuEvent, MenuItem};
use tray_icon::{Icon, MouseButton, TrayIcon, TrayIconBuilder, TrayIconEvent};

use crate::autostart::{
    is_autostart_enabled, is_tailscale_autostart_enabled, is_tailscale_installed, set_autostart,
    set_tailscale_autostart,
};
use crate::detect_tailscale_ip;
use crate::discovery::{list_all_sessions, HubInfo};
use crate::server::AppState;

#[cfg(windows)]
fn show_main_window_win32() {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> isize;
        fn ShowWindow(h_wnd: isize, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(h_wnd: isize) -> i32;
    }
    const SW_SHOW: i32 = 5;
    const SW_RESTORE: i32 = 9;
    let title: Vec<u16> = "Antigravity Sync\0".encode_utf16().collect();
    unsafe {
        let hwnd = FindWindowW(std::ptr::null(), title.as_ptr());
        if hwnd != 0 {
            ShowWindow(hwnd, SW_SHOW);
            ShowWindow(hwnd, SW_RESTORE);
            SetForegroundWindow(hwnd);
        }
    }
}

#[cfg(not(windows))]
fn show_main_window_win32() {}

fn restore_window(ctx: &egui::Context) {
    show_main_window_win32();
    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
    ctx.request_repaint();
}

const BG_CANVAS: egui::Color32 = egui::Color32::from_rgb(9, 9, 11);
const BG_CARD: egui::Color32 = egui::Color32::from_rgb(12, 12, 15);
const BG_MUTED: egui::Color32 = egui::Color32::from_rgb(24, 24, 27);
const BORDER_ZINC: egui::Color32 = egui::Color32::from_rgb(39, 39, 42);
const FG_PRIMARY: egui::Color32 = egui::Color32::from_rgb(250, 250, 250);
const FG_MUTED: egui::Color32 = egui::Color32::from_rgb(161, 161, 170);
const GREEN_OK: egui::Color32 = egui::Color32::from_rgb(34, 197, 94);
const GREEN_TEXT: egui::Color32 = egui::Color32::from_rgb(134, 239, 172);
const AMBER_WARN: egui::Color32 = egui::Color32::from_rgb(245, 158, 11);

pub struct CompanionApp {
    state: AppState,
    rt_handle: tokio::runtime::Handle,
    _tray: Option<TrayIcon>,
    autostart: bool,
    tailscale_autostart: bool,
    safeguards_status: Option<(String, bool)>,
    cached_qr_uri: String,
    cached_qr_tex: Option<egui::TextureHandle>,
    update_info: std::sync::Arc<std::sync::Mutex<(String, Option<String>)>>,
    show_tailscale_guide: bool,
    tailscale_url: String,
    logo_tex: Option<egui::TextureHandle>,
    cached_hubs: Vec<HubInfo>,
    last_refresh: std::time::Instant,
    wizard_step: Option<u8>,
    wizard_start_devices: usize,
    copied_until: Option<std::time::Instant>,
    styled: bool,
}

fn setup_marker_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("AntigravitySync")
        .join("setup_done")
}

fn is_setup_done() -> bool {
    setup_marker_path().exists()
}

fn mark_setup_done() {
    let p = setup_marker_path();
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(p, b"1");
}

fn make_tray_icon() -> Icon {
    let rgba = include_bytes!("../assets/icon_64.rgba").to_vec();
    Icon::from_rgba(rgba, 64, 64).unwrap_or_else(|_| Icon::from_rgba(vec![0; 4], 1, 1).unwrap())
}

fn apply_dark_zinc_style(ctx: &egui::Context) {
    let mut style = (*ctx.style()).clone();
    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = BG_CANVAS;
    visuals.window_fill = BG_CARD;
    visuals.extreme_bg_color = BG_CANVAS;
    visuals.faint_bg_color = BG_MUTED;
    visuals.widgets.noninteractive.bg_fill = BG_CARD;
    visuals.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0_f32, BORDER_ZINC);
    visuals.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0_f32, FG_PRIMARY);
    visuals.widgets.inactive.bg_fill = BG_MUTED;
    visuals.widgets.inactive.weak_bg_fill = BG_MUTED;
    visuals.widgets.inactive.bg_stroke = egui::Stroke::new(1.0_f32, BORDER_ZINC);
    visuals.widgets.inactive.fg_stroke = egui::Stroke::new(1.0_f32, FG_PRIMARY);
    visuals.widgets.inactive.rounding = egui::Rounding::same(8.0);
    visuals.widgets.hovered.bg_fill = egui::Color32::from_rgb(39, 39, 42);
    visuals.widgets.hovered.weak_bg_fill = egui::Color32::from_rgb(39, 39, 42);
    visuals.widgets.hovered.bg_stroke = egui::Stroke::new(1.0_f32, egui::Color32::from_rgb(63, 63, 70));
    visuals.widgets.hovered.rounding = egui::Rounding::same(8.0);
    visuals.widgets.active.bg_fill = egui::Color32::from_rgb(52, 52, 58);
    visuals.widgets.active.rounding = egui::Rounding::same(8.0);
    style.visuals = visuals;
    style.spacing.scroll = egui::style::ScrollStyle {
        floating: true,
        bar_width: 5.0,
        handle_min_length: 24.0,
        bar_inner_margin: 2.0,
        bar_outer_margin: 2.0,
        ..Default::default()
    };
    ctx.set_style(style);
}

fn card_frame() -> egui::Frame {
    egui::Frame::none()
        .fill(BG_CARD)
        .stroke(egui::Stroke::new(1.0_f32, BORDER_ZINC))
        .rounding(egui::Rounding::same(12.0))
        .inner_margin(egui::Margin::same(14.0))
}

fn badge(ui: &mut egui::Ui, text: &str, tone: u8) {
    live_badge(ui, text, tone, false);
}

fn live_badge(ui: &mut egui::Ui, text: &str, tone: u8, animated_ping: bool) {
    let (fill, stroke, fg, dot) = match tone {
        1 => (
            egui::Color32::from_rgba_unmultiplied(34, 197, 94, 25),
            egui::Color32::from_rgba_unmultiplied(34, 197, 94, 85),
            GREEN_TEXT,
            GREEN_OK,
        ),
        2 => (
            egui::Color32::from_rgba_unmultiplied(245, 158, 11, 25),
            egui::Color32::from_rgba_unmultiplied(245, 158, 11, 85),
            egui::Color32::from_rgb(252, 211, 77),
            AMBER_WARN,
        ),
        _ => (BG_MUTED, BORDER_ZINC, FG_MUTED, FG_MUTED),
    };
    egui::Frame::none()
        .fill(fill)
        .stroke(egui::Stroke::new(1.0_f32, stroke))
        .rounding(egui::Rounding::same(99.0))
        .inner_margin(egui::Margin::symmetric(10.0, 3.5))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 6.0;
                let (rect, _) = ui.allocate_exact_size(egui::vec2(8.0, 8.0), egui::Sense::hover());
                let painter = ui.painter();
                if animated_ping && tone == 1 {
                    let time = ui.input(|i| i.time);
                    let phase = (time * 1.4).fract() as f32;
                    let ping_r = 3.5 + phase * 5.5;
                    let ping_alpha = ((1.0 - phase) * 170.0) as u8;
                    painter.circle_stroke(
                        rect.center(),
                        ping_r,
                        egui::Stroke::new(1.0_f32, egui::Color32::from_rgba_unmultiplied(34, 197, 94, ping_alpha)),
                    );
                    ui.ctx().request_repaint();
                }
                painter.circle_filled(rect.center(), 3.5, dot);
                ui.label(egui::RichText::new(text).size(11.0).color(fg));
            });
        });
}

fn animated_switch(ui: &mut egui::Ui, id: &str, on: &mut bool) -> bool {
    let desired = egui::vec2(38.0, 21.0);
    let (rect, resp) = ui.allocate_exact_size(desired, egui::Sense::click());
    let changed = resp.clicked();
    if changed {
        *on = !*on;
    }
    let anim = ui.ctx().animate_bool(egui::Id::new(id), *on);
    let bg = egui::Color32::from_rgb(
        (39.0 + (34.0 - 39.0) * anim) as u8,
        (39.0 + (197.0 - 39.0) * anim) as u8,
        (42.0 + (94.0 - 42.0) * anim) as u8,
    );
    let painter = ui.painter();
    painter.rect_filled(rect, 10.5, bg);
    let knob_x = egui::lerp((rect.left() + 10.5)..=(rect.right() - 10.5), anim);
    painter.circle_filled(egui::pos2(knob_x, rect.center().y), 7.5, egui::Color32::WHITE);
    changed
}

fn primary_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(egui::RichText::new(label).size(12.0).strong().color(BG_CANVAS))
            .fill(FG_PRIMARY)
            .rounding(egui::Rounding::same(8.0))
            .min_size(egui::vec2(0.0, 30.0)),
    )
}

fn secondary_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(egui::RichText::new(label).size(12.0).color(FG_PRIMARY))
            .fill(BG_MUTED)
            .stroke(egui::Stroke::new(1.0_f32, BORDER_ZINC))
            .rounding(egui::Rounding::same(8.0))
            .min_size(egui::vec2(0.0, 30.0)),
    )
}

fn parse_version_parts(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split('.')
        .map(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<u64>().ok())
        .collect()
}

fn is_newer_version(latest: &str, current: &str) -> bool {
    let a = parse_version_parts(latest);
    let b = parse_version_parts(current);
    let len = a.len().max(b.len());
    for i in 0..len {
        let va = *a.get(i).unwrap_or(&0);
        let vb = *b.get(i).unwrap_or(&0);
        if va != vb {
            return va > vb;
        }
    }
    false
}

fn spawn_update_check(
    rt_handle: &tokio::runtime::Handle,
    client: reqwest::Client,
    info_arc: std::sync::Arc<std::sync::Mutex<(String, Option<String>)>>,
    silent_if_error: bool,
) {
    if !silent_if_error {
        if let Ok(mut g) = info_arc.lock() {
            *g = ("Checking GitHub Releases...".to_string(), None);
        }
    }
    rt_handle.spawn(async move {
        let res = client
            .get("https://api.github.com/repos/shuaib-07/antigravity-sync/releases/latest")
            .header("User-Agent", "AntigravitySync-Desktop")
            .send()
            .await;
        let current = env!("CARGO_PKG_VERSION");
        let next = match res {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let tag = json.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let msi = json.get("assets").and_then(|v| v.as_array()).and_then(|arr| {
                        arr.iter().find_map(|a| {
                            let name = a.get("name")?.as_str()?;
                            if name.to_lowercase().ends_with(".msi") {
                                a.get("browser_download_url")?.as_str().map(|s| s.to_string())
                            } else {
                                None
                            }
                        })
                    });
                    if tag.is_empty() {
                        ("No releases published on GitHub yet.".to_string(), None)
                    } else if is_newer_version(&tag, current) {
                        (format!("Update available: {} (current v{})", tag, current), msi)
                    } else {
                        (format!("Up to date (v{})", current), None)
                    }
                } else {
                    ("Failed to parse release info.".to_string(), None)
                }
            }
            Ok(resp) => {
                if silent_if_error {
                    return;
                }
                (format!("GitHub HTTP {}", resp.status().as_u16()), None)
            }
            Err(e) => {
                if silent_if_error {
                    return;
                }
                (format!("Update check failed: {}", e), None)
            }
        };
        if let Ok(mut g) = info_arc.lock() {
            *g = next;
        }
    });
}

impl CompanionApp {
    pub fn new(ctx: egui::Context, state: AppState, rt_handle: tokio::runtime::Handle) -> Self {
        let menu = Menu::new();
        let open_item = MenuItem::new("Open Antigravity Sync", true, None);
        let quit_item = MenuItem::new("Quit", true, None);
        let menu_open_id = open_item.id().clone();
        let menu_quit_id = quit_item.id().clone();
        let _ = menu.append(&open_item);
        let _ = menu.append(&quit_item);

        let tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("Antigravity Sync")
            .with_icon(make_tray_icon())
            .build()
            .ok();

        let ctx_menu = ctx.clone();
        let open_id_bg = menu_open_id.clone();
        let quit_id_bg = menu_quit_id.clone();
        std::thread::spawn(move || {
            while let Ok(event) = MenuEvent::receiver().recv() {
                if event.id == open_id_bg {
                    restore_window(&ctx_menu);
                } else if event.id == quit_id_bg {
                    std::process::exit(0);
                }
            }
        });

        let ctx_tray = ctx.clone();
        std::thread::spawn(move || {
            while let Ok(event) = TrayIconEvent::receiver().recv() {
                if matches!(
                    event,
                    TrayIconEvent::Click { button: MouseButton::Left, .. }
                        | TrayIconEvent::DoubleClick { button: MouseButton::Left, .. }
                ) {
                    restore_window(&ctx_tray);
                }
            }
        });

        let dev_count = state.pairing.lock().map(|p| p.state.devices.len()).unwrap_or(0);
        let wizard_step = if !is_setup_done() || dev_count == 0 {
            Some(0)
        } else {
            None
        };

        let logo_rgba = include_bytes!("../assets/icon_64.rgba");
        let logo_img = egui::ColorImage::from_rgba_unmultiplied([64, 64], logo_rgba);
        let logo_tex = Some(ctx.load_texture("agy_logo", logo_img, egui::TextureOptions::LINEAR));

        let initial_ts = detect_tailscale_ip()
            .map(|ip| format!("http://{}:{}", ip, state.port))
            .unwrap_or_default();
        let update_info = std::sync::Arc::new(std::sync::Mutex::new((
            String::from("Checking for updates..."),
            None,
        )));
        spawn_update_check(
            &rt_handle,
            state.http_client.clone(),
            update_info.clone(),
            true,
        );
        Self {
            state,
            rt_handle,
            _tray: tray,
            autostart: is_autostart_enabled(),
            tailscale_autostart: is_tailscale_autostart_enabled(),
            safeguards_status: None,
            update_info,
            show_tailscale_guide: false,
            tailscale_url: initial_ts,
            cached_qr_uri: String::new(),
            cached_qr_tex: None,
            logo_tex,
            cached_hubs: Vec::new(),
            last_refresh: std::time::Instant::now() - std::time::Duration::from_secs(5),
            wizard_step,
            wizard_start_devices: dev_count,
            copied_until: None,
            styled: false,
        }
    }

    fn ensure_qr_texture(&mut self, ctx: &egui::Context, uri: &str) {
        if self.cached_qr_uri == uri && self.cached_qr_tex.is_some() {
            return;
        }
        self.cached_qr_uri = uri.to_string();
        if let Ok(code) = QrCode::new(uri.as_bytes()) {
            let w = code.width();
            let scale = 6usize;
            let border = 2usize;
            let img_w = (w + border * 2) * scale;
            let mut pixels = vec![egui::Color32::WHITE; img_w * img_w];
            for y in 0..w {
                for x in 0..w {
                    if code[(x, y)] == qrcode::Color::Dark {
                        for sy in 0..scale {
                            for sx in 0..scale {
                                let px = (x + border) * scale + sx;
                                let py = (y + border) * scale + sy;
                                pixels[py * img_w + px] = egui::Color32::from_rgb(9, 9, 11);
                            }
                        }
                    }
                }
            }
            let color_img = egui::ColorImage {
                size: [img_w, img_w],
                pixels,
            };
            self.cached_qr_tex = Some(ctx.load_texture(
                "pairing_qr",
                color_img,
                egui::TextureOptions::NEAREST,
            ));
        }
    }

    fn render_wizard(
        &mut self,
        ui: &mut egui::Ui,
        step: u8,
        hostname: &str,
        code: &str,
        device_count: usize,
        tailscale_url: &str,
    ) {
        card_frame().show(ui, |ui| {
            ui.set_width(ui.available_width());
            // Animated step pills
            ui.horizontal(|ui| {
                let w = (ui.available_width() - 12.0) / 3.0;
                for i in 0..3u8 {
                    let active = i <= step;
                    let t = ui.ctx().animate_bool(egui::Id::new(("wiz_pill", i)), active);
                    let col = egui::Color32::from_rgb(
                        (39.0 + (250.0 - 39.0) * t) as u8,
                        (39.0 + (250.0 - 39.0) * t) as u8,
                        (42.0 + (250.0 - 42.0) * t) as u8,
                    );
                    let (rect, _) = ui.allocate_exact_size(egui::vec2(w, 4.0), egui::Sense::hover());
                    ui.painter().rect_filled(rect, 2.0, col);
                }
            });
            ui.add_space(12.0);

            match step {
                0 => {
                    ui.label(egui::RichText::new(format!("Welcome to Antigravity Sync — {}", hostname)).size(16.0).strong().color(FG_PRIMARY));
                    ui.add_space(4.0);
                    ui.label(egui::RichText::new("Connect your Android Antigravity app directly to live Antigravity, Antigravity IDE, and VS Code sessions on this PC.").size(12.5).color(FG_MUTED));
                    ui.add_space(14.0);
                    ui.horizontal(|ui| {
                        ui.vertical(|ui| {
                            ui.label(egui::RichText::new("Start on Windows Login").size(13.0).strong().color(FG_PRIMARY));
                            ui.label(egui::RichText::new("Runs quietly in your taskbar hidden icons").size(11.5).color(FG_MUTED));
                        });
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let mut auto = self.autostart;
                            if animated_switch(ui, "wiz_auto", &mut auto) && set_autostart(auto).is_ok() {
                                self.autostart = auto;
                            }
                        });
                    });
                    if is_tailscale_installed() {
                        ui.add_space(8.0);
                        ui.separator();
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new("Start Tailscale on Windows Login").size(13.0).strong().color(FG_PRIMARY));
                                ui.label(egui::RichText::new("Runs Tailscale tray on boot for 24/7 remote pairing").size(11.5).color(FG_MUTED));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let mut ts_auto = self.tailscale_autostart;
                                if animated_switch(ui, "wiz_ts_auto", &mut ts_auto) && set_tailscale_autostart(ts_auto).is_ok() {
                                    self.tailscale_autostart = ts_auto;
                                }
                            });
                        });
                    }
                    ui.add_space(18.0);
                    ui.horizontal(|ui| {
                        if secondary_button(ui, "Skip").clicked() {
                            mark_setup_done();
                            self.wizard_step = None;
                        }
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if primary_button(ui, "Next: Remote Access ->").clicked() {
                                self.wizard_step = Some(1);
                            }
                        });
                    });
                }
                1 => {
                    ui.label(egui::RichText::new("Connection Mode (LAN or Tailscale)").size(16.0).strong().color(FG_PRIMARY));
                    ui.add_space(4.0);
                    ui.label(egui::RichText::new("Use Local LAN Wi-Fi at home, or install Tailscale (100% Free) on PC & phone with the same account for permanent remote access anywhere.").size(12.5).color(FG_MUTED));
                    ui.add_space(12.0);
                    ui.horizontal(|ui| {
                        let ts_ok = !tailscale_url.is_empty();
                        badge(ui, if ts_ok { "Tailscale Online" } else { "Tailscale Not Detected" }, if ts_ok { 1 } else { 0 });
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if secondary_button(ui, "Download Tailscale").clicked() {
                                let _ = std::process::Command::new("cmd").args(["/C", "start", "https://tailscale.com/download/windows"]).spawn();
                            }
                        });
                    });
                    if !tailscale_url.is_empty() {
                        ui.add_space(6.0);
                        ui.label(egui::RichText::new(format!("Tailscale URL: {}", tailscale_url)).size(11.5).color(FG_MUTED));
                    }
                    ui.add_space(18.0);
                    ui.horizontal(|ui| {
                        if secondary_button(ui, "<- Back").clicked() {
                            self.wizard_step = Some(0);
                        }
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if primary_button(ui, "Next: Pair Phone ->").clicked() {
                                self.wizard_start_devices = device_count;
                                self.wizard_step = Some(2);
                            }
                        });
                    });
                }
                _ => {
                    ui.label(egui::RichText::new("Pair Your Android Phone").size(16.0).strong().color(FG_PRIMARY));
                    ui.add_space(8.0);
                    ui.horizontal(|ui| {
                        ui.vertical(|ui| {
                            ui.label(egui::RichText::new("1. Open Antigravity Sync on your phone").size(12.0).color(FG_MUTED));
                            ui.label(egui::RichText::new("2. Settings (⚙) -> Remote PC -> Scan QR").size(12.0).color(FG_MUTED));
                            ui.add_space(6.0);
                            ui.label(egui::RichText::new(code).size(28.0).strong().monospace().color(FG_PRIMARY));
                            ui.label(egui::RichText::new(format!("LAN: {}", self.state.lan_url)).size(11.0).color(FG_MUTED));
                            if !tailscale_url.is_empty() {
                                ui.label(egui::RichText::new(format!("Tailscale: {}", tailscale_url)).size(11.0).color(FG_MUTED));
                            }
                            if device_count > self.wizard_start_devices {
                                ui.add_space(6.0);
                                badge(ui, "Phone paired!", 1);
                            }
                        });
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if let Some(ref tex) = self.cached_qr_tex {
                                egui::Frame::none()
                                    .fill(egui::Color32::WHITE)
                                    .rounding(egui::Rounding::same(10.0))
                                    .inner_margin(egui::Margin::same(5.0))
                                    .show(ui, |ui| {
                                        ui.image((tex.id(), egui::vec2(142.0, 142.0)));
                                    });
                            }
                        });
                    });
                    ui.add_space(14.0);
                    ui.horizontal(|ui| {
                        if secondary_button(ui, "<- Back").clicked() {
                            self.wizard_step = Some(1);
                        }
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if primary_button(ui, "Finish Setup").clicked() {
                                mark_setup_done();
                                self.wizard_step = None;
                            }
                        });
                    });
                }
            }
        });
    }
}

impl eframe::App for CompanionApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        if !self.styled {
            apply_dark_zinc_style(ctx);
            self.styled = true;
        }
        if ctx.input(|i| i.viewport().close_requested()) {
            ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
            return;
        }

        if self.last_refresh.elapsed().as_secs() >= 2 {
            self.last_refresh = std::time::Instant::now();
            self.cached_hubs = self
                .rt_handle
                .block_on(async { self.state.snapshot.read().await.hubs.clone() });
            self.tailscale_url = detect_tailscale_ip()
                .map(|ip| format!("http://{}:{}", ip, self.state.port))
                .unwrap_or_default();
        }

        let (tunnel_running, tunnel_url, tunnel_status) = self
            .state
            .tunnel
            .state
            .lock()
            .map(|g| (g.running, g.public_url.clone(), g.status_text.clone()))
            .unwrap_or_default();
        let tailscale_url = self.tailscale_url.clone();
        let effective_remote = if !tunnel_url.is_empty() {
            tunnel_url.clone()
        } else {
            tailscale_url.clone()
        };
        let (hostname, code, device_count, pairing_uri) = {
            let mut p = self.state.pairing.lock().unwrap();
            let pending = p.current_code();
            let uri = p.build_pairing_uri(&self.state.lan_url, &effective_remote, &pending.code);
            (
                p.state.hostname.clone(),
                pending.code,
                p.state.devices.len(),
                uri,
            )
        };

        self.ensure_qr_texture(ctx, &pairing_uri);

        egui::CentralPanel::default()
            .frame(egui::Frame::none().fill(BG_CANVAS).inner_margin(egui::Margin::same(16.0)))
            .show(ctx, |ui| {
                // Header
                ui.horizontal(|ui| {
                    if let Some(ref tex) = self.logo_tex {
                        ui.add(egui::Image::new((tex.id(), egui::vec2(28.0, 28.0))).rounding(egui::Rounding::same(7.0)));
                    }
                    ui.vertical(|ui| {
                        ui.label(egui::RichText::new("Antigravity Sync").size(15.0).strong().color(FG_PRIMARY));
                        ui.label(egui::RichText::new(format!("{} · {} paired device(s)", hostname, device_count)).size(11.0).color(FG_MUTED));
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let hubs_label = format!("{} Active", self.cached_hubs.len());
                        live_badge(ui, &hubs_label, if self.cached_hubs.is_empty() { 0 } else { 1 }, true);
                        let has_update = self.update_info.lock().map(|g| g.1.is_some()).unwrap_or(false);
                        if has_update {
                            badge(ui, "Update Available", 2);
                        }
                        if secondary_button(ui, "↻ Reload").clicked() {
                            self.tailscale_url = detect_tailscale_ip()
                                .map(|ip| format!("http://{}:{}", ip, self.state.port))
                                .unwrap_or_default();
                            let snap = self.rt_handle.block_on(list_all_sessions(&self.state.http_client, &self.state.antigravity_dir));
                            self.cached_hubs = snap.hubs.clone();
                            let state_clone = self.state.clone();
                            self.rt_handle.spawn(async move {
                                let mut w = state_clone.snapshot.write().await;
                                *w = snap;
                            });
                        }
                    });
                });
                ui.add_space(8.0);
                ui.separator();
                ui.add_space(8.0);

                egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
                    if let Some(step) = self.wizard_step {
                        self.render_wizard(ui, step, &hostname, &code, device_count, &tailscale_url);
                        return;
                    }

                    // Pairing Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        let left_w = (ui.available_width() - 166.0).max(160.0);
                        ui.horizontal(|ui| {
                            ui.allocate_ui_with_layout(egui::vec2(left_w, 0.0), egui::Layout::top_down(egui::Align::LEFT), |ui| {
                                ui.set_max_width(left_w);
                                ui.label(egui::RichText::new("Pairing Code").size(12.0).color(FG_MUTED));
                                ui.label(egui::RichText::new(&code).size(30.0).strong().monospace().color(FG_PRIMARY));
                                ui.add(egui::Label::new(egui::RichText::new(format!("LAN: {}", self.state.lan_url)).size(11.0).color(FG_MUTED)).wrap());
                                if !tailscale_url.is_empty() {
                                    ui.add(egui::Label::new(egui::RichText::new(format!("Tailscale: {}", tailscale_url)).size(11.0).color(FG_MUTED)).wrap());
                                }
                                if !tunnel_url.is_empty() {
                                    ui.add(egui::Label::new(egui::RichText::new(format!("Temp Tunnel: {}", tunnel_url)).size(11.0).color(AMBER_WARN)).wrap());
                                }
                                ui.add_space(8.0);
                                ui.horizontal(|ui| {
                                    if secondary_button(ui, "New Code").clicked() {
                                        if let Ok(mut p) = self.state.pairing.lock() {
                                            p.issue_pairing_code(10 * 60 * 1000);
                                        }
                                    }
                                    let copy_target = if !tunnel_url.is_empty() {
                                        tunnel_url.clone()
                                    } else {
                                        tailscale_url.clone()
                                    };
                                    if !copy_target.is_empty() {
                                        let copied = self.copied_until.map(|t| t > std::time::Instant::now()).unwrap_or(false);
                                        let copy_lbl = if copied {
                                            "Copied!"
                                        } else if !tunnel_url.is_empty() {
                                            "Copy Tunnel URL"
                                        } else {
                                            "Copy Tailscale URL"
                                        };
                                        if secondary_button(ui, copy_lbl).clicked() {
                                            ui.ctx().copy_text(copy_target);
                                            self.copied_until = Some(std::time::Instant::now() + std::time::Duration::from_millis(1400));
                                        }
                                    }
                                });
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                if let Some(ref tex) = self.cached_qr_tex {
                                    egui::Frame::none()
                                        .fill(egui::Color32::WHITE)
                                        .rounding(egui::Rounding::same(10.0))
                                        .inner_margin(egui::Margin::same(5.0))
                                        .show(ui, |ui| {
                                            ui.image((tex.id(), egui::vec2(142.0, 142.0)));
                                        });
                                }
                            });
                        });
                    });
                    ui.add_space(10.0);

                    // Remote Access (Tailscale) Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        let ts_ok = !tailscale_url.is_empty();
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new("Remote Access (Tailscale · 100% Free)").size(13.0).strong().color(FG_PRIMARY));
                                ui.label(egui::RichText::new("Permanent encrypted access over 5G / external Wi-Fi using Tailscale").size(11.5).color(FG_MUTED));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                badge(ui, if ts_ok { "Online (Tailscale)" } else { "Not Detected" }, if ts_ok { 1 } else { 0 });
                            });
                        });
                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            if secondary_button(ui, if self.show_tailscale_guide { "Hide Tailscale Guide" } else { "Tailscale Setup Guide" }).clicked() {
                                self.show_tailscale_guide = !self.show_tailscale_guide;
                            }
                            if secondary_button(ui, "Apply DNS Safeguards").clicked() {
                                let ts_cli = if std::path::Path::new("C:\\Program Files\\Tailscale\\tailscale.exe").exists() {
                                    "C:\\Program Files\\Tailscale\\tailscale.exe"
                                } else {
                                    "tailscale"
                                };
                                let output = std::process::Command::new(ts_cli)
                                    .args(["set", "--accept-dns=false", "--exit-node-allow-lan-access=true"])
                                    .output();
                                match output {
                                    Ok(out) if out.status.success() => {
                                        self.safeguards_status = Some(("Safeguards applied: accept-dns=false & LAN access enabled.".to_string(), true));
                                    }
                                    Ok(out) => {
                                        let note = String::from_utf8_lossy(&out.stderr);
                                        let msg = if note.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { note };
                                        let clean_msg = msg.trim().to_string();
                                        self.safeguards_status = Some((if clean_msg.is_empty() { "Command completed.".to_string() } else { clean_msg }, out.status.success()));
                                    }
                                    Err(e) => {
                                        self.safeguards_status = Some((format!("Failed to run tailscale: {}", e), false));
                                    }
                                }
                            }
                            if secondary_button(ui, "Download PC App").clicked() {
                                let _ = std::process::Command::new("cmd").args(["/C", "start", "https://tailscale.com/download/windows"]).spawn();
                            }
                            if secondary_button(ui, "Android App").clicked() {
                                let _ = std::process::Command::new("cmd").args(["/C", "start", "https://play.google.com/store/apps/details?id=com.tailscale.ipn"]).spawn();
                            }
                        });
                        if let Some((ref msg, ok)) = self.safeguards_status {
                            ui.add_space(6.0);
                            badge(ui, msg, if ok { 1 } else { 2 });
                        }
                        if self.show_tailscale_guide {
                            ui.add_space(8.0);
                            egui::Frame::none()
                                .fill(BG_MUTED)
                                .stroke(egui::Stroke::new(1.0_f32, BORDER_ZINC))
                                .rounding(egui::Rounding::same(8.0))
                                .inner_margin(egui::Margin::same(10.0))
                                .show(ui, |ui| {
                                    ui.set_width(ui.available_width());
                                    ui.label(egui::RichText::new("How to Set Up Tailscale (100% Free, No Domain Needed)").size(12.0).strong().color(FG_PRIMARY));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new("1. Install Tailscale on this Windows PC (click 'Download PC App' above).").size(11.0).color(FG_MUTED));
                                    ui.label(egui::RichText::new("2. Install Tailscale on your Android phone (click 'Android App' above).").size(11.0).color(FG_MUTED));
                                    ui.label(egui::RichText::new("3. IMPORTANT: Sign into BOTH PC and phone using the EXACT SAME account (e.g. the same Google account).").size(11.0).strong().color(FG_PRIMARY));
                                    ui.label(egui::RichText::new("4. Turn Tailscale ON on both devices — Antigravity Sync auto-detects your 100.x.y.z IP and embeds it in the QR code.").size(11.0).color(FG_MUTED));
                                    ui.label(egui::RichText::new("5. Scan the QR code once from Settings -> Remote PC. It saves BOTH LAN (home Wi-Fi, Tailscale OFF) and Tailscale (5G, Tailscale ON) and auto-switches!").size(11.0).color(FG_MUTED));
                                    ui.add_space(4.0);
                                    ui.label(egui::RichText::new("IMPORTANT (Mobile Internet Fix): In the Tailscale Android app -> tap top-right Settings/Account icon -> turn 'Use Tailscale DNS' OFF (or else internet may not work on mobile), and set Android Settings -> Network & internet -> Private DNS to Automatic or Off.").size(11.0).strong().color(AMBER_WARN));
                                    ui.add_space(3.0);
                                    ui.label(egui::RichText::new("To ensure no extra desktop features interfere:").size(11.0).strong().color(AMBER_WARN));
                                    ui.label(egui::RichText::new("• Check Exit Node: Right-click the Tailscale icon in the Windows Taskbar System Tray (near the clock). Hover over Exit Nodes → ensure None is selected (so your regular internet doesn't route through another machine).").size(11.0).color(FG_MUTED));
                                    ui.label(egui::RichText::new("• DNS Setting: If you open Tailscale Settings / Preferences, ensure 'Use Tailscale DNS settings' is toggled OFF (or run `tailscale set --accept-dns=false` in cmd).").size(11.0).color(FG_MUTED));
                                    ui.add_space(4.0);
                                    if secondary_button(ui, "Open Tailscale Admin Console").clicked() {
                                        let _ = std::process::Command::new("cmd").args(["/C", "start", "https://login.tailscale.com/admin/machines"]).spawn();
                                    }
                                });
                        }
                    });
                    ui.add_space(10.0);

                    // Temporary Remote Access (Cloudflare Quick Tunnel) Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        let text_w = (ui.available_width() - 60.0).max(200.0);
                        ui.horizontal(|ui| {
                            ui.allocate_ui_with_layout(egui::vec2(text_w, 0.0), egui::Layout::top_down(egui::Align::LEFT), |ui| {
                                ui.set_max_width(text_w);
                                ui.label(egui::RichText::new("Temporary Remote Access (Cloudflare Quick Tunnel)").size(13.0).strong().color(FG_PRIMARY));
                                ui.label(egui::RichText::new("Zero-account instant trycloudflare.com link for quick sessions").size(11.5).color(FG_MUTED));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let mut on = tunnel_running;
                                if animated_switch(ui, "cf_quick_tunnel", &mut on) {
                                    if on {
                                        self.state.tunnel.start(self.state.port);
                                    } else {
                                        self.state.tunnel.stop();
                                    }
                                }
                            });
                        });
                        ui.add_space(6.0);
                        ui.horizontal(|ui| {
                            let lvl = if !tunnel_url.is_empty() { 1 } else if tunnel_running { 2 } else { 0 };
                            badge(ui, &tunnel_status, lvl);
                        });
                        ui.add_space(6.0);
                        ui.add(egui::Label::new(
                            egui::RichText::new(
                                "Warning: This link is temporary. The URL will change and pairing must be done again if Antigravity Sync closes and reopens or if your PC/laptop restarts."
                            )
                            .size(11.0)
                            .color(AMBER_WARN),
                        ).wrap());
                        if !tunnel_url.is_empty() {
                            ui.add_space(4.0);
                            ui.add(egui::Label::new(egui::RichText::new(format!("Active URL: {}", tunnel_url)).size(11.0).color(FG_MUTED)).wrap());
                        }
                    });
                    ui.add_space(10.0);

                    // Live IDE Hubs Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.label(egui::RichText::new("Live IDE Hubs").size(13.0).strong().color(FG_PRIMARY));
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                if secondary_button(ui, "Refresh").clicked() {
                                    let snap = self.rt_handle.block_on(list_all_sessions(&self.state.http_client, &self.state.antigravity_dir));
                                    self.cached_hubs = snap.hubs.clone();
                                    let state_clone = self.state.clone();
                                    self.rt_handle.spawn(async move {
                                        let mut w = state_clone.snapshot.write().await;
                                        *w = snap;
                                    });
                                }
                            });
                        });
                        ui.add_space(4.0);
                        if self.cached_hubs.is_empty() {
                            ui.label(egui::RichText::new("No active Antigravity or IDE windows detected yet.").size(12.0).color(FG_MUTED));
                        } else {
                            for h in &self.cached_hubs {
                                egui::Frame::none()
                                    .fill(BG_MUTED)
                                    .stroke(egui::Stroke::new(1.0_f32, BORDER_ZINC))
                                    .rounding(egui::Rounding::same(8.0))
                                    .inner_margin(egui::Margin::symmetric(10.0, 8.0))
                                    .show(ui, |ui| {
                                        ui.set_width(ui.available_width());
                                        ui.horizontal(|ui| {
                                            ui.vertical(|ui| {
                                                ui.label(egui::RichText::new(&h.app_name).size(12.5).strong().color(FG_PRIMARY));
                                                let sub = if h.http_port == 0 {
                                                    "ACP stdio (local only)".to_string()
                                                } else if h.workspace.is_empty() {
                                                    format!("Port {}", h.http_port)
                                                } else {
                                                    format!("Port {} · {}", h.http_port, h.workspace)
                                                };
                                                ui.label(egui::RichText::new(sub).size(11.0).color(FG_MUTED));
                                            });
                                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                                badge(ui, "Live", 1);
                                            });
                                        });
                                    });
                                ui.add_space(4.0);
                            }
                        }
                    });
                    ui.add_space(10.0);

                    // Autostart Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new("Start on Windows Login").size(13.0).strong().color(FG_PRIMARY));
                                ui.label(egui::RichText::new("Runs quietly in your taskbar system tray").size(11.5).color(FG_MUTED));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let mut auto = self.autostart;
                                if animated_switch(ui, "main_auto", &mut auto) && set_autostart(auto).is_ok() {
                                    self.autostart = auto;
                                }
                            });
                        });
                        if is_tailscale_installed() {
                            ui.add_space(8.0);
                            ui.separator();
                            ui.add_space(8.0);
                            ui.horizontal(|ui| {
                                ui.vertical(|ui| {
                                    ui.label(egui::RichText::new("Start Tailscale on Windows Login").size(13.0).strong().color(FG_PRIMARY));
                                    ui.label(egui::RichText::new("Runs Tailscale tray app on boot for seamless remote access").size(11.5).color(FG_MUTED));
                                });
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    let mut ts_auto = self.tailscale_autostart;
                                    if animated_switch(ui, "main_ts_auto", &mut ts_auto) && set_tailscale_autostart(ts_auto).is_ok() {
                                        self.tailscale_autostart = ts_auto;
                                    }
                                });
                            });
                        }
                    });
                    ui.add_space(10.0);

                    // Paired Devices Card
                    let paired_list: Vec<(String, String, String)> = self.state.pairing.lock().map(|p| {
                        p.state.devices.values().map(|d| (d.device_id.clone(), d.device_name.clone(), d.paired_at.clone())).collect()
                    }).unwrap_or_default();
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.label(egui::RichText::new(format!("Paired Devices ({})", paired_list.len())).size(13.0).strong().color(FG_PRIMARY));
                        ui.add_space(4.0);
                        if paired_list.is_empty() {
                            ui.label(egui::RichText::new("No phones paired yet.").size(11.5).color(FG_MUTED));
                        } else {
                            for (did, dname, dat) in paired_list {
                                ui.horizontal(|ui| {
                                    ui.vertical(|ui| {
                                        ui.label(egui::RichText::new(&dname).size(12.0).strong().color(FG_PRIMARY));
                                        ui.label(egui::RichText::new(format!("Paired {}", dat)).size(10.5).color(FG_MUTED));
                                    });
                                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                        if secondary_button(ui, "Revoke").clicked() {
                                            if let Ok(mut p) = self.state.pairing.lock() {
                                                p.revoke_device(&did);
                                            }
                                        }
                                    });
                                });
                                ui.add_space(3.0);
                            }
                        }
                    });
                    ui.add_space(10.0);

                    // About & Updates Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        let (upd_msg, upd_url) = self.update_info.lock().map(|g| g.clone()).unwrap_or_default();
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new(format!("About Antigravity Sync v{}", env!("CARGO_PKG_VERSION"))).size(13.0).strong().color(FG_PRIMARY));
                                ui.label(egui::RichText::new("shuaib-07/antigravity-sync · Built on salmanbappi/antigravity-android (Apache 2.0)").size(11.0).color(FG_MUTED));
                                ui.label(egui::RichText::new(&upd_msg).size(11.0).color(FG_MUTED));
                            });
                        });
                        ui.add_space(6.0);
                        ui.horizontal(|ui| {
                            if secondary_button(ui, "Check Updates").clicked() {
                                spawn_update_check(
                                    &self.rt_handle,
                                    self.state.http_client.clone(),
                                    self.update_info.clone(),
                                    false,
                                );
                            }
                            if let Some(dl_url) = upd_url {
                                if primary_button(ui, "Install Update").clicked() {
                                    let info_arc = self.update_info.clone();
                                    let client = self.state.http_client.clone();
                                    if let Ok(mut g) = info_arc.lock() {
                                        *g = ("Downloading MSI installer...".to_string(), None);
                                    }
                                    self.rt_handle.spawn(async move {
                                        if let Ok(resp) = client.get(&dl_url).header("User-Agent", "AntigravitySync-Desktop").send().await {
                                            if let Ok(bytes) = resp.bytes().await {
                                                let out = std::env::temp_dir().join("AntigravitySync-Update.msi");
                                                if std::fs::write(&out, &bytes).is_ok() {
                                                    if std::process::Command::new("msiexec").arg("/i").arg(&out).spawn().is_ok() {
                                                        if let Ok(mut g) = info_arc.lock() {
                                                            *g = ("Installer launched — closing app for update...".to_string(), None);
                                                        }
                                                        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                                                        std::process::exit(0);
                                                    }
                                                }
                                            }
                                        }
                                        if let Ok(mut g) = info_arc.lock() {
                                            *g = ("Failed to download MSI update.".to_string(), None);
                                        }
                                    });
                                }
                            }
                            if secondary_button(ui, "GitHub").clicked() {
                                let _ = std::process::Command::new("cmd")
                                    .args(["/C", "start", "https://github.com/shuaib-07/antigravity-sync"])
                                    .spawn();
                            }
                        });
                    });
                    ui.add_space(10.0);

                    // Footer
                    ui.horizontal(|ui| {
                        if secondary_button(ui, "Setup Wizard").clicked() {
                            self.wizard_start_devices = device_count;
                            self.wizard_step = Some(0);
                        }
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if secondary_button(ui, "Quit").clicked() {
                                std::process::exit(0);
                            }
                        });
                    });
                });
            });

        ctx.request_repaint_after(std::time::Duration::from_millis(250));
    }
}
