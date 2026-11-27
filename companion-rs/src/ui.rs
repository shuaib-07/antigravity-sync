use eframe::egui;
use qrcode::QrCode;
use std::fs;
use std::path::PathBuf;
use tray_icon::menu::{Menu, MenuEvent, MenuItem};
use tray_icon::{Icon, MouseButton, TrayIcon, TrayIconBuilder, TrayIconEvent};

use crate::autostart::{is_autostart_enabled, set_autostart};
use crate::discovery::HubInfo;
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
    cached_qr_uri: String,
    cached_qr_tex: Option<egui::TextureHandle>,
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
    visuals.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0, BORDER_ZINC);
    visuals.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0, FG_PRIMARY);
    visuals.widgets.inactive.bg_fill = BG_MUTED;
    visuals.widgets.inactive.weak_bg_fill = BG_MUTED;
    visuals.widgets.inactive.bg_stroke = egui::Stroke::new(1.0, BORDER_ZINC);
    visuals.widgets.inactive.fg_stroke = egui::Stroke::new(1.0, FG_PRIMARY);
    visuals.widgets.inactive.rounding = egui::Rounding::same(8.0);
    visuals.widgets.hovered.bg_fill = egui::Color32::from_rgb(39, 39, 42);
    visuals.widgets.hovered.weak_bg_fill = egui::Color32::from_rgb(39, 39, 42);
    visuals.widgets.hovered.bg_stroke = egui::Stroke::new(1.0, egui::Color32::from_rgb(63, 63, 70));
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
        .stroke(egui::Stroke::new(1.0, BORDER_ZINC))
        .rounding(egui::Rounding::same(12.0))
        .inner_margin(egui::Margin::same(14.0))
}

fn badge(ui: &mut egui::Ui, text: &str, tone: u8) {
    let (fill, stroke, fg, dot) = match tone {
        1 => (
            egui::Color32::from_rgba_unmultiplied(34, 197, 94, 30),
            egui::Color32::from_rgba_unmultiplied(34, 197, 94, 90),
            GREEN_TEXT,
            GREEN_OK,
        ),
        2 => (
            egui::Color32::from_rgba_unmultiplied(245, 158, 11, 30),
            egui::Color32::from_rgba_unmultiplied(245, 158, 11, 90),
            egui::Color32::from_rgb(252, 211, 77),
            AMBER_WARN,
        ),
        _ => (BG_MUTED, BORDER_ZINC, FG_MUTED, FG_MUTED),
    };
    egui::Frame::none()
        .fill(fill)
        .stroke(egui::Stroke::new(1.0, stroke))
        .rounding(egui::Rounding::same(99.0))
        .inner_margin(egui::Margin::symmetric(9.0, 3.0))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 5.0;
                let (rect, _) = ui.allocate_exact_size(egui::vec2(6.0, 6.0), egui::Sense::hover());
                ui.painter().circle_filled(rect.center(), 3.0, dot);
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
            .stroke(egui::Stroke::new(1.0, BORDER_ZINC))
            .rounding(egui::Rounding::same(8.0))
            .min_size(egui::vec2(0.0, 30.0)),
    )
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
        let tunnel_bg = state.tunnel.clone();
        std::thread::spawn(move || {
            while let Ok(event) = MenuEvent::receiver().recv() {
                if event.id == open_id_bg {
                    restore_window(&ctx_menu);
                } else if event.id == quit_id_bg {
                    tunnel_bg.stop();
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

        Self {
            state,
            rt_handle,
            _tray: tray,
            autostart: is_autostart_enabled(),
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
        remote_url: &str,
        tunnel_status: &str,
        tunnel_running: bool,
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
                    ui.label(egui::RichText::new("Connection Mode").size(16.0).strong().color(FG_PRIMARY));
                    ui.add_space(4.0);
                    ui.label(egui::RichText::new("Use local Wi-Fi at home, or enable a zero-account Cloudflare Remote Tunnel to connect over 5G anywhere.").size(12.5).color(FG_MUTED));
                    ui.add_space(12.0);
                    ui.horizontal(|ui| {
                        let tone = if !remote_url.is_empty() { 1 } else if tunnel_running { 2 } else { 0 };
                        badge(ui, tunnel_status, tone);
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if !tunnel_running {
                                if primary_button(ui, "Enable Remote Access").clicked() {
                                    self.state.tunnel.start(self.state.port);
                                }
                            } else if secondary_button(ui, "Stop Tunnel").clicked() {
                                self.state.tunnel.stop();
                            }
                        });
                    });
                    if !remote_url.is_empty() {
                        ui.add_space(6.0);
                        ui.label(egui::RichText::new(format!("Remote URL: {}", remote_url)).size(11.5).color(FG_MUTED));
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
                            ui.label(egui::RichText::new("1. Open Antigravity on your phone").size(12.0).color(FG_MUTED));
                            ui.label(egui::RichText::new("2. Settings (⚙) -> Remote PC -> Scan QR").size(12.0).color(FG_MUTED));
                            ui.add_space(6.0);
                            ui.label(egui::RichText::new(code).size(28.0).strong().monospace().color(FG_PRIMARY));
                            ui.label(egui::RichText::new(format!("LAN: {}", self.state.lan_url)).size(11.0).color(FG_MUTED));
                            if !remote_url.is_empty() {
                                ui.label(egui::RichText::new(format!("Remote: {}", remote_url)).size(11.0).color(FG_MUTED));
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
        }

        let (hostname, code, device_count, pairing_uri, remote_url, tunnel_status, tunnel_running) = {
            let t = self
                .state
                .tunnel
                .state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let mut p = self.state.pairing.lock().unwrap();
            let pending = p.current_code();
            let uri = p.build_pairing_uri(&self.state.lan_url, &t.public_url, &pending.code);
            (
                p.state.hostname.clone(),
                pending.code,
                p.state.devices.len(),
                uri,
                t.public_url,
                t.status_text,
                t.running,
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
                        badge(ui, &hubs_label, if self.cached_hubs.is_empty() { 0 } else { 1 });
                    });
                });
                ui.add_space(8.0);
                ui.separator();
                ui.add_space(8.0);

                egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
                    if let Some(step) = self.wizard_step {
                        self.render_wizard(ui, step, &hostname, &code, device_count, &remote_url, &tunnel_status, tunnel_running);
                        return;
                    }

                    // Pairing Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new("Pairing Code").size(12.0).color(FG_MUTED));
                                ui.label(egui::RichText::new(&code).size(30.0).strong().monospace().color(FG_PRIMARY));
                                ui.label(egui::RichText::new(format!("LAN: {}", self.state.lan_url)).size(11.0).color(FG_MUTED));
                                if !remote_url.is_empty() {
                                    ui.label(egui::RichText::new(format!("Remote: {}", remote_url)).size(11.0).color(FG_MUTED));
                                }
                                ui.add_space(8.0);
                                ui.horizontal(|ui| {
                                    if secondary_button(ui, "New Code").clicked() {
                                        if let Ok(mut p) = self.state.pairing.lock() {
                                            p.issue_pairing_code(10 * 60 * 1000);
                                        }
                                    }
                                    if !remote_url.is_empty() {
                                        let copied = self.copied_until.map(|t| t > std::time::Instant::now()).unwrap_or(false);
                                        if secondary_button(ui, if copied { "Copied!" } else { "Copy Remote URL" }).clicked() {
                                            ui.ctx().copy_text(remote_url.clone());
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

                    // Remote Access Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.horizontal(|ui| {
                            ui.vertical(|ui| {
                                ui.label(egui::RichText::new("Remote Access (Away From Home)").size(13.0).strong().color(FG_PRIMARY));
                                ui.label(egui::RichText::new("Encrypted Cloudflare Quick Tunnel for 5G / external Wi-Fi").size(11.5).color(FG_MUTED));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let tone = if !remote_url.is_empty() { 1 } else if tunnel_running { 2 } else { 0 };
                                badge(ui, &tunnel_status, tone);
                            });
                        });
                        ui.add_space(8.0);
                        if !tunnel_running {
                            if primary_button(ui, "Enable Remote Access").clicked() {
                                self.state.tunnel.start(self.state.port);
                            }
                        } else if secondary_button(ui, "Stop Tunnel").clicked() {
                            self.state.tunnel.stop();
                        }
                    });
                    ui.add_space(10.0);

                    // Live IDE Hubs Card
                    card_frame().show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.label(egui::RichText::new("Live IDE Hubs").size(13.0).strong().color(FG_PRIMARY));
                        ui.add_space(4.0);
                        if self.cached_hubs.is_empty() {
                            ui.label(egui::RichText::new("No active Antigravity or IDE windows detected yet.").size(12.0).color(FG_MUTED));
                        } else {
                            for h in &self.cached_hubs {
                                egui::Frame::none()
                                    .fill(BG_MUTED)
                                    .stroke(egui::Stroke::new(1.0, BORDER_ZINC))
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
                                ui.label(egui::RichText::new("Runs quietly in your taskbar hidden icons").size(11.5).color(FG_MUTED));
                            });
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let mut auto = self.autostart;
                                if animated_switch(ui, "main_auto", &mut auto) && set_autostart(auto).is_ok() {
                                    self.autostart = auto;
                                }
                            });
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
                                self.state.tunnel.stop();
                                std::process::exit(0);
                            }
                        });
                    });
                });
            });

        ctx.request_repaint_after(std::time::Duration::from_millis(250));
    }
}
