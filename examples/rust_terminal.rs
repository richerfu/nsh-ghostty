//! Standalone Rust (RS) mode example demonstrating BOTH first-class `nsh-ghostty`
//! integrations in pure Rust:
//! 1. Native `ghostty_terminal()` fluent builder (GPU surface + Canvas fallback)
//! 2. Drop-in `ghostty_provider().child(nsh_base::terminal())`

use nsh_base::{Terminal, TerminalApi, terminal};
use nsh_core::{Size, element::Root, prelude::*};
use nsh_engine::EngineConfig;
use nsh_ghostty::*;
use nsh_testing::Headless;

/// Interactive pure-Rust demo component switching between `<GhosttyTerminal>`
/// and `<GhosttyProvider><Terminal /></GhosttyProvider>`.
#[component]
fn RustTerminalApp() -> impl IntoElement {
    let use_provider_mode = signal(false);
    let theme_name = signal(TerminalThemeName::TokyoNight);
    let renderer_mode = signal(TerminalRendererMode::Auto);
    let status = signal(String::from("Ready"));
    let title = signal(String::from("nsh-ghostty (Rust)"));

    let native_ref = component_ref::<GhosttyTerminal>();
    let base_ref = component_ref::<Terminal>();

    view()
        .flex_1()
        .flex_col()
        .gap(px(8.0))
        .p(px(12.0))
        .child(
            view()
                .flex_row()
                .gap(px(8.0))
                .child(
                    view()
                        .test_id("demo-output")
                        .on_press(move || {
                            let banner = concat!(
                                "\x1b]2;Ghostty Rust Demo\x07",
                                "\x1b[1;36mnsh-ghostty\x1b[0m ",
                                "\x1b[4:3;58:2::255:90:90mlibghostty-vt\x1b[0m ",
                                "中文日本語🚀\r\n",
                            );
                            if use_provider_mode.get_untracked() {
                                if let Some(api) = base_ref.api::<TerminalApi>() {
                                    api.write(banner.to_owned());
                                    status.set("Wrote via GhosttyProvider".to_owned());
                                }
                            } else if let Some(api) = native_ref.api::<GhosttyTerminalApi>() {
                                api.write_bytes(banner.as_bytes());
                                let pkt = api.gpu_packet();
                                status.set(format!(
                                    "Backend={} Packet={}B",
                                    api.renderer_backend(),
                                    pkt.len()
                                ));
                            }
                        })
                        .child(text("Run Demo")),
                )
                .child(
                    view()
                        .test_id("toggle-mode")
                        .on_press(move || use_provider_mode.update(|m| *m = !*m))
                        .child(text(move || {
                            if use_provider_mode.get() {
                                "Mode: GhosttyProvider"
                            } else {
                                "Mode: GhosttyTerminal"
                            }
                        })),
                )
                .child(
                    view()
                        .test_id("cycle-theme")
                        .on_press(move || {
                            theme_name.update(|t| {
                                *t = match *t {
                                    TerminalThemeName::TokyoNight => {
                                        TerminalThemeName::CatppuccinMocha
                                    }
                                    TerminalThemeName::CatppuccinMocha => {
                                        TerminalThemeName::GruvboxDark
                                    }
                                    _ => TerminalThemeName::TokyoNight,
                                };
                            });
                        })
                        .child(text("Cycle Theme")),
                )
                .child(
                    view()
                        .test_id("toggle-renderer")
                        .on_press(move || {
                            renderer_mode.update(|r| {
                                *r = match *r {
                                    TerminalRendererMode::Auto => TerminalRendererMode::Canvas,
                                    TerminalRendererMode::Canvas => TerminalRendererMode::Gpu,
                                    TerminalRendererMode::Gpu => TerminalRendererMode::Auto,
                                };
                            });
                        })
                        .child(text("Switch Renderer")),
                ),
        )
        .child(view().flex_1().child(dynamic(move || {
            if use_provider_mode.get() {
                ghostty_provider()
                    .child(
                        terminal()
                            .component_ref(&base_ref)
                            .font_family("monospace")
                            .scrollback(5_000)
                            .flex_1()
                            .on_title_change(move |t: &SharedString| title.set(t.to_string())),
                    )
                    .into_element()
            } else {
                ghostty_terminal()
                    .component_ref(&native_ref)
                    .theme(theme_name)
                    .renderer(renderer_mode)
                    .font_family("monospace")
                    .font_size(px(13.0))
                    .line_height(px(18.0))
                    .cursor_style(GhosttyCursorStyle::Block)
                    .cursor_blink(true)
                    .scrollback(10_000)
                    .padding(px(8.0))
                    .flex_1()
                    .on_title_change(move |t: &SharedString| title.set(t.to_string()))
                    .on_resize(move |e: &GhosttyTerminalEvent| {
                        if let GhosttyTerminalEvent::Resize(cols, rows) = e {
                            status.set(format!("Grid {cols}x{rows}"));
                        }
                    })
                    .into_element()
            }
        })))
        .child(
            view()
                .flex_row()
                .gap(px(12.0))
                .child(text(move || title.get()))
                .child(text(move || status.get())),
        )
}

fn main() {
    let config = EngineConfig {
        viewport: Size::new(px(960.0), px(640.0)),
        ..EngineConfig::new(Root::new::<RustTerminalApp>(|| ()))
    };
    let mut app = Headless::start(config).expect("failed to start headless NSH engine");
    app.wait_for("id:demo-output").expect("demo button mounted");
    app.press("id:demo-output").expect("press demo button");
    app.wait_for("text:Ghostty Rust Demo")
        .expect("title updated from libghostty-vt");

    // Also verify switching to drop-in GhosttyProvider + nsh_base::Terminal mode
    app.press("id:toggle-mode")
        .expect("switch to provider mode");
    app.wait_for("text:Mode: GhosttyProvider")
        .expect("provider mode active");
    app.press("id:demo-output").expect("write via provider");
    app.wait_for("text:Wrote via GhosttyProvider")
        .expect("provider write confirmed");

    println!(
        "nsh-ghostty Rust example OK (VT={}, GPU={})",
        Ghostty::backend(),
        Ghostty::gpu_backend()
    );
}
