//! Full NSH engine + `nsh_testing::Headless` end-to-end integration tests for
//! BOTH Rust (RS) usage modes:
//! 1. Drop-in `nsh-base::Terminal` powered by `ghostty_provider()` / `provide_ghostty_emulator()`
//! 2. Native `<GhosttyTerminal>` (`ghostty_terminal()` fluent Rust API)

use std::time::Duration;

use nsh_base::{Terminal, TerminalApi, TerminalEvent, terminal};
use nsh_core::{
    Size,
    element::{Root, measure_text},
    prelude::*,
};
use nsh_engine::{Clock, EngineConfig};
use nsh_ghostty::*;
use nsh_testing::Headless;

#[derive(Clone, PartialEq, Props)]
struct ColsProps {
    cols: u16,
}

// ---------------------------------------------------------------------------
// 1. Drop-in nsh-base::Terminal via GhosttyProvider / provide_ghostty_emulator
// ---------------------------------------------------------------------------

#[component]
fn ProviderSizeHarness(props: ColsProps) -> impl IntoElement {
    let sizes = signal(Vec::<String>::new());
    let cell = measure_text("13px monospace", "0000000000") / 10.0;
    ghostty_provider().child(
        view()
            .child(
                view()
                    .w(Length::from(cell * (props.cols as f32 + 0.5)))
                    .h(px(18.0 * 24.5))
                    .child(terminal().font_family("monospace").flex_1().on_resize(
                        move |e: &TerminalEvent| {
                            if let TerminalEvent::Resize(cols, rows) = e {
                                sizes.update(|s| s.push(format!("{cols}x{rows}")));
                            }
                        },
                    )),
            )
            .child(text(move || format!("Sizes {}", sizes.get().join(", ")))),
    )
}

fn start_provider_size(cols: u16) -> Headless {
    let config = EngineConfig {
        viewport: Size::new(px(1200.0), px(800.0)),
        ..EngineConfig::new(Root::new::<ProviderSizeHarness>(move || ColsProps { cols }))
    };
    Headless::start(config).expect("engine starts")
}

#[test]
fn ghostty_provider_first_layout_reports_exact_size_even_at_default_80x24() {
    let mut app = start_provider_size(80);
    app.wait_for("text:Sizes 80x24").unwrap();

    let mut wider = start_provider_size(81);
    wider.wait_for("text:Sizes 81x24").unwrap();
}

#[component]
fn ProviderDraggedHarness(_props: ColsProps) -> impl IntoElement {
    let sizes = signal(Vec::<String>::new());
    let cols = signal(80u16);
    let cell = measure_text("13px monospace", "0000000000") / 10.0;
    let _drag = set_interval(Duration::from_millis(10), move || {
        if cols.get_untracked() < 90 {
            cols.update(|c| *c += 1);
        }
    });
    ghostty_provider().child(
        view()
            .child(
                view()
                    .w(move || Length::from(cell * (cols.get() as f32 + 0.5)))
                    .h(px(18.0 * 24.5))
                    .child(terminal().font_family("monospace").flex_1().on_resize(
                        move |e: &TerminalEvent| {
                            if let TerminalEvent::Resize(cols, rows) = e {
                                sizes.update(|s| s.push(format!("{cols}x{rows}")));
                            }
                        },
                    )),
            )
            .child(text(move || format!("Sizes {}", sizes.get().join(", ")))),
    )
}

fn assert_debounced_drag(root: Root) {
    let config = EngineConfig {
        viewport: Size::new(px(1200.0), px(800.0)),
        clock: Clock::manual(std::time::SystemTime::UNIX_EPOCH),
        ..EngineConfig::new(root)
    };
    let mut app = Headless::start(config).expect("engine starts");
    // A slow render on CI must not turn a 10 ms drag step into an 80 ms pause.
    app.pause_clock().unwrap();
    app.first_render().unwrap();
    for _ in 0..10 {
        app.run_for(Duration::from_millis(10)).unwrap();
    }
    assert!(app.shows("Sizes 80x24"), "{:?}", app.screen().texts());
    app.run_for(Duration::from_millis(100)).unwrap();
    assert!(
        app.shows("Sizes 80x24, 90x24"),
        "{:?}",
        app.screen().texts()
    );
}

#[test]
fn ghostty_provider_drag_resize_debounces_to_settled_size() {
    assert_debounced_drag(Root::new::<ProviderDraggedHarness>(|| ColsProps {
        cols: 80,
    }));
}

#[component]
fn ProvideContextFeedHarness(_props: ColsProps) -> impl IntoElement {
    provide_ghostty_emulator();
    let term_ref = component_ref::<Terminal>();
    let title = signal(String::new());
    let bells = signal(0u32);
    let status = signal(String::new());

    view()
        .child(
            view().w(px(480.0)).h(px(18.0 * 6.0)).child(
                terminal()
                    .font_family("monospace")
                    .scrollback(200)
                    .component_ref(&term_ref)
                    .flex_1()
                    .on_title_change(move |t: &SharedString| title.set(t.to_string()))
                    .on_bell(move || bells.update(|b| *b += 1)),
            ),
        )
        .child(
            view()
                .test_id("feed")
                .w(px(60.0))
                .h(px(24.0))
                .on_press(move || {
                    let Some(api) = term_ref.api::<TerminalApi>() else {
                        return;
                    };
                    // Split UTF-8 mid-codepoint (using nsh-base write_bytes) + split OSC title + BEL + 24-bit color + scrollback + alt-screen roundtrip
                    let utf8 = "你好".as_bytes();
                    api.write_bytes(b"");
                    api.write_bytes(&utf8[..2]);
                    api.write_bytes(&utf8[2..4]);
                    api.write_bytes(&utf8[4..]);
                    api.write_bytes(b" \x1b[38;2;255;128;64mRGB\x1b[0m\r\n");
                    for i in 0..12 {
                        api.write_bytes(format!("hist-{i}\r\n").as_bytes());
                    }
                    api.write_bytes(b"\x1b]0;Bu");
                    api.write_bytes(b"ild\x07");
                    api.write_bytes(b"\x07");
                    api.write_bytes(b"\x1b[?1049hALT_ONLY_CONTENT\x1b[?1049l");

                    let full = api.text();
                    let ok = full.contains("你好 RGB")
                        && full.contains("hist-0")
                        && full.contains("hist-11")
                        && !full.contains("ALT_ONLY_CONTENT");
                    status.set(if ok {
                        "OK".into()
                    } else {
                        format!("BAD:{full}")
                    });
                }),
        )
        .child(text(move || {
            format!(
                "Status={} Title={} Bells={}",
                status.get(),
                title.get(),
                bells.get()
            )
        }))
}

#[test]
fn provide_ghostty_emulator_handles_split_utf8_osc_bell_scrollback_and_alt_screen() {
    let config = EngineConfig {
        viewport: Size::new(px(700.0), px(400.0)),
        ..EngineConfig::new(Root::new::<ProvideContextFeedHarness>(|| ColsProps {
            cols: 80,
        }))
    };
    let mut app = Headless::start(config).expect("engine starts");
    app.wait_for("id:feed").unwrap();
    app.press("id:feed").unwrap();
    app.wait_for("text:Status=OK Title=Build Bells=1").unwrap();
}

// ---------------------------------------------------------------------------
// 2. Native <GhosttyTerminal> component via idiomatic Rust `ghostty_terminal()`
// ---------------------------------------------------------------------------

#[component]
fn NativeSizeHarness(props: ColsProps) -> impl IntoElement {
    let sizes = signal(Vec::<String>::new());
    let cell = measure_text("13px monospace", "0000000000") / 10.0;
    let pad = 8.0;
    view()
        .child(
            view()
                .w(Length::from(
                    cell * (props.cols as f32 + 0.5) + px(pad * 2.0),
                ))
                .h(px(18.0 * 24.5 + pad * 2.0))
                .child(
                    ghostty_terminal()
                        .font_family("monospace")
                        .font_size(px(13.0))
                        .line_height(px(18.0))
                        .padding(px(pad))
                        .renderer(TerminalRendererMode::Canvas)
                        .flex_1()
                        .on_resize(move |e: &GhosttyTerminalEvent| {
                            if let GhosttyTerminalEvent::Resize(cols, rows) = e {
                                sizes.update(|s| s.push(format!("{cols}x{rows}")));
                            }
                        }),
                ),
        )
        .child(text(move || format!("Sizes {}", sizes.get().join(", "))))
}

fn start_native_size(cols: u16) -> Headless {
    let config = EngineConfig {
        viewport: Size::new(px(1200.0), px(800.0)),
        ..EngineConfig::new(Root::new::<NativeSizeHarness>(move || ColsProps { cols }))
    };
    Headless::start(config).expect("engine starts")
}

#[test]
fn ghostty_terminal_first_layout_reports_exact_cols_and_rows() {
    let mut app = start_native_size(80);
    app.wait_for("text:Sizes 80x24").unwrap();

    let mut wider = start_native_size(81);
    wider.wait_for("text:Sizes 81x24").unwrap();
}

#[component]
fn NativeDraggedHarness(_props: ColsProps) -> impl IntoElement {
    let sizes = signal(Vec::<String>::new());
    let cols = signal(80u16);
    let cell = measure_text("13px monospace", "0000000000") / 10.0;
    let pad = 8.0;
    let _drag = set_interval(Duration::from_millis(10), move || {
        if cols.get_untracked() < 90 {
            cols.update(|c| *c += 1);
        }
    });
    view()
        .child(
            view()
                .w(move || Length::from(cell * (cols.get() as f32 + 0.5) + px(pad * 2.0)))
                .h(px(18.0 * 24.5 + pad * 2.0))
                .child(
                    ghostty_terminal()
                        .font_family("monospace")
                        .padding(px(pad))
                        .renderer(TerminalRendererMode::Canvas)
                        .flex_1()
                        .on_resize(move |e: &GhosttyTerminalEvent| {
                            if let GhosttyTerminalEvent::Resize(cols, rows) = e {
                                sizes.update(|s| s.push(format!("{cols}x{rows}")));
                            }
                        }),
                ),
        )
        .child(text(move || format!("Sizes {}", sizes.get().join(", "))))
}

#[test]
fn ghostty_terminal_drag_resize_debounces_to_settled_size() {
    assert_debounced_drag(Root::new::<NativeDraggedHarness>(|| ColsProps { cols: 80 }));
}

#[component]
fn NativeEventsHarness(_props: ColsProps) -> impl IntoElement {
    let term_ref = component_ref::<GhosttyTerminal>();
    let title = signal(String::new());
    let pwd = signal(String::new());
    let bells = signal(0u32);
    let clip = signal(String::new());
    let notif = signal(String::new());
    let progress = signal(String::new());
    let data_replies = signal(0u32);
    let screen_ok = signal(false);

    view()
        .child(
            view().w(px(640.0)).h(px(300.0)).child(
                ghostty_terminal()
                    .component_ref(&term_ref)
                    .font_family("monospace")
                    .theme(TerminalThemeName::TokyoNight)
                    .renderer(TerminalRendererMode::Canvas)
                    .cursor_style(GhosttyCursorStyle::Bar)
                    .cursor_blink(false)
                    .clipboard_write(true)
                    .mouse_reporting(true)
                    .scrollback(1000)
                    .flex_1()
                    .on_title_change(move |t: &SharedString| title.set(t.to_string()))
                    .on_pwd_change(move |p: &SharedString| pwd.set(p.to_string()))
                    .on_bell(move || bells.update(|b| *b += 1))
                    .on_clipboard_write(move |c: &SharedString| clip.set(c.to_string()))
                    .on_notification(move |e: &GhosttyTerminalEvent| {
                        if let GhosttyTerminalEvent::Notification(t, b) = e {
                            notif.set(format!("{t}|{b}"));
                        }
                    })
                    .on_progress(move |e: &GhosttyTerminalEvent| {
                        if let GhosttyTerminalEvent::Progress(s, p) = e {
                            progress.set(format!("{s}:{p}"));
                        }
                    })
                    .on_data(move |d: &SharedString| {
                        if !d.is_empty() {
                            data_replies.update(|n| *n += 1);
                        }
                    }),
            ),
        )
        .child(
            view()
                .test_id("drive")
                .w(px(60.0))
                .h(px(24.0))
                .on_press(move || {
                    let Some(api) = term_ref.api::<GhosttyTerminalApi>() else {
                        return;
                    };
                    // Split UTF-8 across chunks via write_bytes and write_raw
                    let cjk = "你好世界".as_bytes();
                    api.write_bytes(&cjk[..2]);
                    api.write_raw(cjk[2..5].to_vec());
                    api.write_bytes(&cjk[5..]);
                    // Split OSC 2 title
                    api.write_bytes(b"\x1b]2;Bu");
                    api.write_raw(b"ild\x07".to_vec());
                    // OSC 7 pwd
                    api.write_bytes(b"\x1b]7;file://localhost/tmp/nsh-ghostty\x07");
                    // OSC 9;4 progress (set 75%)
                    api.write_bytes(b"\x1b]9;4;1;75\x07");
                    // OSC 9 desktop notification
                    api.write_bytes(b"\x1b]9;Build finished\x07");
                    // OSC 52 clipboard write ("Hello Ghostty")
                    api.write_bytes(b"\x1b]52;c;SGVsbG8gR2hvc3R0eQ==\x07");
                    // BEL
                    api.write_bytes(b"\x07");
                    // DA1 query triggers PTY reply -> onData
                    api.write_bytes(b"\x1b[c");

                    let scr = api.screen_text();
                    let full = api.text();
                    screen_ok.set(scr.contains("你好世界") && full.contains("你好世界"));
                }),
        )
        .child(text(move || {
            format!(
                "Ok={} T={} Pwd={} Bell={} Clip={} Notif={} Prog={} Reply={}",
                screen_ok.get(),
                title.get(),
                pwd.get(),
                bells.get(),
                clip.get(),
                notif.get(),
                progress.get(),
                data_replies.get() > 0,
            )
        }))
}

#[test]
fn ghostty_terminal_split_utf8_and_all_osc_events_fire_cleanly() {
    let config = EngineConfig {
        viewport: Size::new(px(800.0), px(500.0)),
        ..EngineConfig::new(Root::new::<NativeEventsHarness>(|| ColsProps { cols: 80 }))
    };
    let mut app = Headless::start(config).expect("engine starts");
    app.wait_for("id:drive").unwrap();
    app.press("id:drive").unwrap();
    app.wait_for(
        "text:Ok=true T=Build Pwd=file://localhost/tmp/nsh-ghostty Bell=1 Clip=Hello Ghostty Notif=|Build finished Prog=set:75 Reply=true",
    )
    .unwrap();
}

#[component]
fn NativeApiRoundtripHarness(_props: ColsProps) -> impl IntoElement {
    let term_ref = component_ref::<GhosttyTerminal>();
    let last_selection = signal(String::new());
    let last_paste = signal(String::new());
    let summary = signal(String::new());

    view()
        .child(
            view().w(px(640.0)).h(px(260.0)).child(
                ghostty_terminal()
                    .component_ref(&term_ref)
                    .font_family("monospace")
                    .scrollback(2000)
                    .renderer(TerminalRendererMode::Auto)
                    .flex_1()
                    .on_selection_change(move |s: &SharedString| last_selection.set(s.to_string()))
                    .on_data(move |d: &SharedString| last_paste.set(d.to_string())),
            ),
        )
        .child(
            view()
                .test_id("run-api")
                .w(px(80.0))
                .h(px(24.0))
                .on_press(move || {
                    let Some(api) = term_ref.api::<GhosttyTerminalApi>() else {
                        return;
                    };
                    for i in 0..45 {
                        let line = if i % 15 == 0 {
                            format!("row-{i:02} ghostty-needle\r\n")
                        } else {
                            format!("row-{i:02} payload\r\n")
                        };
                        api.write(line);
                    }

                    // Search & navigation
                    let count = api.search("ghostty-needle".to_owned());
                    let next_ok = api.find_next();
                    let prev_ok = api.find_prev();
                    api.clear_search();

                    // Selection
                    api.select_all();
                    let sel = api.selection_text();
                    let sel_has = sel.contains("row-00") && sel.contains("row-44");
                    api.clear_selection();
                    let sel_cleared = api.selection_text().is_empty();

                    // Scroll controls
                    api.scroll_to_top();
                    let at_top_offset = api.scrollbar().offset;
                    api.scroll_lines(5);
                    let mid_offset = api.scrollbar().offset;
                    api.scroll_to_bottom();
                    let back_at_bottom = api.scrollbar().at_bottom();

                    // Bracketed paste via API
                    api.write("\x1b[?2004h".to_owned());
                    api.paste("line1\nline2".to_owned());

                    // GPU packet + session id + backend diagnostics
                    let packet = api.gpu_packet();
                    let decoded_ok = nsh_ghostty::gpu::decode_packet(&packet).is_ok();
                    let sid_ok = api.session_id() > 0;
                    let backend_ok = !api.renderer_backend().is_empty();

                    // Snapshot -> reset -> restore_snapshot roundtrip
                    let snap = api.snapshot();
                    api.reset();
                    let after_reset_empty = !api.text().contains("ghostty-needle");
                    let restored = api.restore_snapshot(snap);
                    let after_restore_has = api.text().contains("ghostty-needle")
                        && api.text().contains("row-44");

                    summary.set(format!(
                        "Search={count}/{next_ok}/{prev_ok} Sel={sel_has}/{sel_cleared} Scroll={}/{}/{back_at_bottom} Gpu={decoded_ok}/{sid_ok}/{backend_ok} Snap={after_reset_empty}/{restored}/{after_restore_has}",
                        at_top_offset == 0,
                        mid_offset > at_top_offset
                    ));
                }),
        )
        .child(text(move || {
            format!("{} Paste={}", summary.get(), last_paste.get().contains("\x1b[200~"))
        }))
}

#[test]
fn ghostty_terminal_search_selection_scroll_gpu_packet_and_snapshot_roundtrip() {
    let config = EngineConfig {
        viewport: Size::new(px(800.0), px(500.0)),
        ..EngineConfig::new(Root::new::<NativeApiRoundtripHarness>(|| ColsProps {
            cols: 80,
        }))
    };
    let mut app = Headless::start(config).expect("engine starts");
    app.wait_for("id:run-api").unwrap();
    app.press("id:run-api").unwrap();
    app.wait_for(
        "text:Search=3/true/true Sel=true/true Scroll=true/true/true Gpu=true/true/true Snap=true/true/true Paste=true",
    )
    .unwrap();
}

#[component]
fn MobileOrientationAndScrollAnchorHarness(_props: ColsProps) -> impl IntoElement {
    let term_ref = component_ref::<GhosttyTerminal>();
    let landscape = signal(false);
    let resize_log = signal(Vec::<(u32, u32)>::new());
    let anchor_status = signal(String::new());

    view()
        .child(
            view()
                .w(move || {
                    if landscape.get() {
                        px(660.0)
                    } else {
                        px(360.0)
                    }
                })
                .h(move || {
                    if landscape.get() {
                        px(300.0)
                    } else {
                        px(500.0)
                    }
                })
                .child(
                    ghostty_terminal()
                        .component_ref(&term_ref)
                        .font_family("monospace")
                        .scrollback(2000)
                        .renderer(TerminalRendererMode::Canvas)
                        .flex_1()
                        .on_resize(move |e: &GhosttyTerminalEvent| {
                            if let GhosttyTerminalEvent::Resize(cols, rows) = e {
                                resize_log.update(|v| v.push((*cols, *rows)));
                            }
                        }),
                ),
        )
        .child(
            view()
                .test_id("anchor-and-rotate")
                .w(px(80.0))
                .h(px(24.0))
                .on_press(move || {
                    let Some(api) = term_ref.api::<GhosttyTerminalApi>() else {
                        return;
                    };
                    for i in 0..80 {
                        api.write(format!(
                            "mobile-line-{i:03} wrapping content across narrow viewport\r\n"
                        ));
                    }
                    // Scroll up to read scrollback history
                    api.scroll_lines(-15);
                    let before_sb = api.scrollbar();
                    let was_scrolled_up = !before_sb.at_bottom();

                    // Incoming live output must keep the viewport anchored instead of jumping to bottom!
                    for i in 80..88 {
                        api.write(format!("live-arrival-{i:03}\r\n"));
                    }
                    let after_sb = api.scrollbar();
                    let stayed_anchored =
                        !after_sb.at_bottom() && after_sb.offset == before_sb.offset;

                    anchor_status.set(format!("Anchored={was_scrolled_up}/{stayed_anchored}"));
                    // Trigger portrait -> landscape rotation
                    landscape.set(true);
                }),
        )
        .child(text(move || {
            let log = resize_log.get();
            let rotated = log.len() >= 2
                && log.last().unwrap().0 > log.first().unwrap().0
                && log.last().unwrap().1 < log.first().unwrap().1;
            format!("{} Rotated={rotated}", anchor_status.get())
        }))
}

#[test]
fn ghostty_terminal_mobile_scroll_anchoring_and_orientation_reflow() {
    let config = EngineConfig {
        viewport: Size::new(px(800.0), px(700.0)),
        ..EngineConfig::new(Root::new::<MobileOrientationAndScrollAnchorHarness>(|| {
            ColsProps { cols: 40 }
        }))
    };
    let mut app = Headless::start(config).expect("engine starts");
    app.wait_for("id:anchor-and-rotate").unwrap();
    app.press("id:anchor-and-rotate").unwrap();
    app.wait_for("text:Anchored=true/true Rotated=true")
        .unwrap();
}

#[component]
fn Phase2FeaturesHarness(_props: ColsProps) -> impl IntoElement {
    let term_ref = component_ref::<GhosttyTerminal>();
    let clip_loc = signal(String::new());
    let clip_reply = signal(String::new());
    let result = signal(String::new());

    view()
        .child(
            view().w(px(720.0)).h(px(260.0)).child(
                ghostty_terminal()
                    .component_ref(&term_ref)
                    .font_family("monospace")
                    .scrollback(1000)
                    .renderer(TerminalRendererMode::Canvas)
                    .ligatures(true)
                    .auto_detect_links(true)
                    .clipboard_read(true)
                    .custom_theme(r##"{"background":"#10141c","foreground":"#eef2ff"}"##)
                    .post_process_shader("crt")
                    .flex_1()
                    .on_clipboard_read(move |loc: &SharedString| clip_loc.set(loc.to_string()))
                    .on_data(move |d: &SharedString| clip_reply.set(d.to_string())),
            ),
        )
        .child(
            view()
                .test_id("phase2-run")
                .w(px(80.0))
                .h(px(24.0))
                .on_press(move || {
                    let Some(api) = term_ref.api::<GhosttyTerminalApi>() else {
                        return;
                    };
                    // 1. OSC 133 semantic prompts + outputs across scrollback
                    for i in 0..3 {
                        api.write(format!(
                            "\x1b]133;A\x07$ \x1b]133;B\x07cmd-{i}\r\n\x1b]133;C\x07out-{i}-line1\r\nout-{i}-line2\r\n\x1b]133;D;0\x07"
                        ));
                        for pad in 0..6 {
                            api.write(format!("pad-{i}-{pad}\r\n"));
                        }
                    }
                    // Final visible links line (URL + file path)
                    api.write(
                        "See https://github.com/richerfu/nsh-ghostty and native/src/engine.rs:42:5\r\n"
                            .to_owned(),
                    );
                    // Trigger OSC 52 clipboard read query and reply
                    api.write("\x1b]52;c;?\x07".to_owned());
                    api.reply_clipboard_read("hello-clip".to_owned());

                    // Detect links on visible row containing our URL + file path
                    let screen = api.screen_text();
                    let link_row = screen
                        .lines()
                        .position(|l| l.contains("https://github.com/richerfu/nsh-ghostty"))
                        .unwrap_or(0) as u32;
                    let url_found = api.link_at(8, link_row);
                    let file_col = screen
                        .lines()
                        .nth(link_row as usize)
                        .and_then(|l| l.find("native/src/engine.rs"))
                        .unwrap_or(0) as u32;
                    let file_found = api.link_at(file_col + 2, link_row);

                    // Jump across OSC 133 prompts
                    let prev_ok = api.jump_to_prev_prompt();
                    let next_ok = api.jump_to_next_prompt();
                    api.scroll_to_bottom();

                    // Runtime custom theme patch (valid + invalid)
                    let theme_ok = api.set_custom_theme(
                        r##"{"background":"#090d16","palette":{"1":"#ff3366"}}"##.to_owned(),
                    );
                    let bad_theme = api.set_custom_theme("{not valid json".to_owned());

                    // GHFR v2 GPU packet carries ligatures & post-process shader
                    let pkt = api.gpu_packet();
                    let scene = nsh_ghostty::gpu::decode_packet(&pkt).expect("GHFR v2 decode");

                    result.set(format!(
                        "Url={} File={} Prompt={prev_ok}/{next_ok} Theme={theme_ok}/{bad_theme} V2={}/{}",
                        url_found.as_deref() == Some("https://github.com/richerfu/nsh-ghostty"),
                        file_found.as_deref() == Some("native/src/engine.rs:42:5"),
                        scene.ligatures,
                        scene.post_process_wgsl.as_deref() == Some("crt"),
                    ));
                }),
        )
        .child(text(move || {
            format!(
                "{} ClipLoc={} ReplyOk={}",
                result.get(),
                clip_loc.get(),
                clip_reply.get().contains("aGVsbG8tY2xpcA==")
            )
        }))
}

#[test]
fn ghostty_terminal_phase2_custom_theme_osc133_links_clipboard_read_and_shader() {
    let config = EngineConfig {
        viewport: Size::new(px(800.0), px(500.0)),
        ..EngineConfig::new(Root::new::<Phase2FeaturesHarness>(|| ColsProps {
            cols: 80,
        }))
    };
    let mut app = Headless::start(config).expect("engine starts");
    app.wait_for("id:phase2-run").unwrap();
    app.press("id:phase2-run").unwrap();
    app.wait_for(
        "text:Url=true File=true Prompt=true/true Theme=true/false V2=true/true ClipLoc=c ReplyOk=true",
    )
    .unwrap();
}
