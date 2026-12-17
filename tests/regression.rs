//! Comprehensive VT protocol, rendering, input, ultra-long text, scroll-anchoring,
//! and edge-case regression suite against `GhosttyEmulator`, `GhosttyEngine`,
//! `SinkText`, `Ghostty`, and `paint_frame`.

use std::sync::Arc;

use nsh_base::{TerminalColor, TerminalEmulator, TerminalEmulatorEvent, TerminalSize};
use nsh_core::{
    canvas::{CanvasOp, PathOp},
    keymap::Modifiers,
    prelude::{KeyEvent, SharedString},
};
use nsh_ghostty::{
    DetectedLinkKind, Ghostty, GhosttyCursorStyle, GhosttyEmulator, GhosttyEngine, GhosttyEvent,
    GhosttySession, ImageLayerKind, PaintMetrics, PaintOverlay, Rgb, SemanticPromptKind,
    TerminalTheme, TerminalThemeName, UnderlineKind,
    input::{SinkText, TermMouseButton, should_handle_in_key_down},
    paint_frame,
};

fn engine(cols: u16, rows: u16) -> GhosttyEngine {
    GhosttyEngine::new(cols, rows, 10_000, TerminalTheme::default())
}

fn default_metrics(cols: u16, rows: u16) -> PaintMetrics {
    PaintMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: cols as f32 * 8.0 + 16.0,
        height: rows as f32 * 18.0 + 16.0,
    }
}

fn find_run<'a>(frame: &'a nsh_ghostty::TerminalFrame, needle: &str) -> &'a nsh_ghostty::FrameRun {
    for row in &frame.rows_data {
        for run in &row.runs {
            if run.text.contains(needle) {
                return run;
            }
        }
    }
    panic!("expected FrameRun containing {needle:?} in frame {frame:#?}");
}

// ---------------------------------------------------------------------------
// 1. Printing, Soft Wrap, Resize Reflow, 1-Column Extreme Terminal
// ---------------------------------------------------------------------------

#[test]
fn printing_soft_wrap_resize_reflow_and_one_column_terminal() {
    let mut eng = engine(20, 5);
    eng.feed(b"0123456789abcdefghijKLMNO");
    let f1 = eng.frame();
    assert!(
        f1.rows_data[0].wrapped,
        "25-char line in 20 cols should soft-wrap"
    );
    assert_eq!(eng.line(0), "0123456789abcdefghij");
    assert_eq!(eng.line(1), "KLMNO");

    // Narrow to 10 cols -> wraps into more lines & pushes into scrollback
    eng.resize(10, 2, 8, 18);
    assert!(
        eng.line_count() >= 3,
        "narrowing must reflow into >= 3 lines"
    );
    assert!(eng.full_text().contains("0123456789"));
    assert!(eng.full_text().contains("KLMNO"));

    // Widen back to 40 cols -> unwraps cleanly back into a single line!
    eng.resize(40, 5, 8, 18);
    let unwrapped = eng.full_text();
    assert!(
        unwrapped.contains("0123456789abcdefghijKLMNO"),
        "widening must unwrap soft-wrapped line, got: {unwrapped:?}"
    );

    // 1-column extreme terminal must never panic on ASCII, CJK, or resize
    let mut narrow = engine(1, 4);
    narrow.feed("AB\r\n中\r\nC".as_bytes());
    let nf = narrow.frame();
    assert_eq!(nf.cols, 1);
    assert_eq!(nf.rows, 4);
    narrow.resize(1, 1, 8, 18);
    let _ = narrow.frame();
}

// ---------------------------------------------------------------------------
// 2. Wide Characters: CJK, Emoji, ZWJ Emoji Sequences, Combining Diacritics
// ---------------------------------------------------------------------------

#[test]
fn wide_cjk_emoji_zwj_and_combining_diacritics_have_no_column_drift_or_spacer_leaks() {
    let mut eng = engine(40, 6);
    eng.feed("中文日本語한국어\r\n".as_bytes());
    eng.feed("A👨‍👩‍👧‍👦B\r\n".as_bytes());
    eng.feed("e\u{0301}X\r\n".as_bytes());

    let frame = eng.frame();

    // Row 0: 8 wide CJK chars -> 16 columns total, merged at col 0 with zero column drift
    let row0_text: String = frame.rows_data[0]
        .runs
        .iter()
        .map(|r| r.text.as_str())
        .collect();
    assert_eq!(row0_text, "中文日本語한국어");
    let row0_cols: u16 = frame.rows_data[0].runs.iter().map(|r| r.cols).sum();
    assert_eq!(row0_cols, 16, "8 CJK chars must occupy exactly 16 columns");
    assert!(frame.rows_data[0].runs.iter().any(|r| r.has_wide));
    let last_r0 = frame.rows_data[0].runs.last().unwrap();
    assert_eq!(
        last_r0.col + last_r0.cols,
        16,
        "wide CJK runs must end at exact column 16 with zero SpacerTail drift"
    );

    // Row 1: 'A' at col 0, ZWJ emoji at col 1 (2 cols), 'B' at col 3
    let row1_text: String = frame.rows_data[1]
        .runs
        .iter()
        .map(|r| r.text.as_str())
        .collect();
    assert!(row1_text.starts_with('A') && row1_text.ends_with('B'));
    assert!(
        row1_text.contains("👨"),
        "ZWJ family sequence should be preserved: {row1_text:?}"
    );

    // Row 2: combining acute accent stays attached to 'e' (1 cell), 'X' follows at col 1
    let row2_text: String = frame.rows_data[2]
        .runs
        .iter()
        .map(|r| r.text.as_str())
        .collect();
    assert!(
        row2_text.contains("e\u{0301}X"),
        "combining diacritic should remain attached without drift: {row2_text:?}"
    );

    // Also verify nsh_base::TerminalEmulator adapter (`GhosttyEmulator`) skips spacers cleanly
    let mut emu = GhosttyEmulator::new(TerminalSize::new(40, 6), 100);
    emu.feed("中文日本語한국어\r\ne\u{0301}X\r\n".as_bytes());
    assert_eq!(emu.line(0).text(), "中文日本語한국어");
    assert_eq!(emu.line(1).text(), "e\u{0301}X");
}

// ---------------------------------------------------------------------------
// 3. Full SGR Fidelity: 16/256/24-bit Colors, Attributes, 5 Underlines, SGR 58
// ---------------------------------------------------------------------------

#[test]
fn full_sgr_colors_attributes_five_underlines_and_underline_color() {
    let mut eng = engine(100, 10);
    // 16 ANSI red fg (31) + 256-color bg (48;5;196)
    eng.feed(b"\x1b[31;48;5;196mA16\x1b[0m\r\n");
    // 24-bit RGB fg & bg
    eng.feed(b"\x1b[38;2;12;34;56;48;2;90;80;70mRGB24\x1b[0m\r\n");
    // Bold, faint, italic, inverse, invisible, strikethrough, overline
    eng.feed(b"\x1b[1;2;3;7;9;53mATTRS\x1b[0m \x1b[8mSECRET\x1b[0m\r\n");
    // All 5 underline styles (4:1 .. 4:5) + SGR 58 RGB underline color
    eng.feed(
        b"\x1b[4:1mU1\x1b[0m \x1b[4:2mU2\x1b[0m \x1b[4:3;58:2::255:40:20mU3\x1b[0m \x1b[4:4mU4\x1b[0m \x1b[4:5mU5\x1b[0m\r\n",
    );

    let frame = eng.frame();
    let theme = TerminalTheme::default();

    let r_a16 = find_run(&frame, "A16");
    assert_eq!(r_a16.attrs.fg, Some(theme.palette[1]));
    assert_eq!(r_a16.attrs.bg, Some(theme.palette[196]));

    let r_rgb = find_run(&frame, "RGB24");
    assert_eq!(r_rgb.attrs.fg, Some(Rgb(12, 34, 56)));
    assert_eq!(r_rgb.attrs.bg, Some(Rgb(90, 80, 70)));

    let r_attrs = find_run(&frame, "ATTRS");
    assert!(r_attrs.attrs.bold);
    assert!(r_attrs.attrs.faint);
    assert!(r_attrs.attrs.italic);
    assert!(r_attrs.attrs.inverse);
    assert!(r_attrs.attrs.strikethrough);
    assert!(r_attrs.attrs.overline);

    let r_inv = find_run(&frame, "SECRET");
    assert!(r_inv.attrs.invisible);

    assert_eq!(
        find_run(&frame, "U1").attrs.underline,
        UnderlineKind::Single
    );
    assert_eq!(
        find_run(&frame, "U2").attrs.underline,
        UnderlineKind::Double
    );
    let r_u3 = find_run(&frame, "U3");
    assert_eq!(r_u3.attrs.underline, UnderlineKind::Curly);
    assert_eq!(r_u3.attrs.underline_color, Some(Rgb(255, 40, 20)));
    assert_eq!(
        find_run(&frame, "U4").attrs.underline,
        UnderlineKind::Dotted
    );
    assert_eq!(
        find_run(&frame, "U5").attrs.underline,
        UnderlineKind::Dashed
    );

    // Also check GhosttyEmulator SGR mapping
    let mut emu = GhosttyEmulator::new(TerminalSize::new(80, 4), 100);
    emu.feed(b"\x1b[1;3;4;9;38;2;10;20;30;48;5;42mStyled\x1b[0m");
    let line0 = emu.line(0);
    assert_eq!(line0.runs.len(), 1);
    let s = line0.runs[0].style;
    assert!(s.bold && s.italic && s.underline && s.strikethrough);
    assert_eq!(s.fg, Some(TerminalColor::Rgb(10, 20, 30)));
    assert_eq!(s.bg, Some(TerminalColor::Indexed(42)));
}

// ---------------------------------------------------------------------------
// 4. Dynamic OSC Color Overrides (OSC 10 / 11 / 12 / 4 & OSC 104 / 110 / 111 / 112)
// ---------------------------------------------------------------------------

#[test]
fn dynamic_osc_color_overrides_and_resets() {
    let theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let mut eng = GhosttyEngine::new(40, 6, 100, theme.clone());

    // Override fg (OSC 10), bg (OSC 11), cursor (OSC 12), and palette index 1 (OSC 4)
    eng.feed(b"\x1b]10;#112233\x07\x1b]11;#445566\x07\x1b]12;#778899\x07\x1b]4;1;#aa11bb\x07");
    eng.feed(b"\x1b[31mPAL1\x1b[0m");
    let f1 = eng.frame();
    assert_eq!(f1.fg, Rgb(0x11, 0x22, 0x33));
    assert_eq!(f1.bg, Rgb(0x44, 0x55, 0x66));
    assert_eq!(f1.cursor_color, Rgb(0x77, 0x88, 0x99));
    assert_eq!(find_run(&f1, "PAL1").attrs.fg, Some(Rgb(0xaa, 0x11, 0xbb)));

    // Reset palette 1 (OSC 104;1), fg (OSC 110), bg (OSC 111), cursor (OSC 112)
    eng.feed(b"\x1b]104;1\x07\x1b]110\x07\x1b]111\x07\x1b]112\x07");
    let f2 = eng.frame();
    assert_eq!(f2.fg, theme.foreground);
    assert_eq!(f2.bg, theme.background);
    assert_eq!(f2.cursor_color, theme.cursor);
    assert_eq!(find_run(&f2, "PAL1").attrs.fg, Some(theme.palette[1]));
}

// ---------------------------------------------------------------------------
// 5. Alternate Screen (?1049h / ?1049l)
// ---------------------------------------------------------------------------

#[test]
fn alternate_screen_preserves_primary_screen_cursor_and_clean_scrollback() {
    let mut eng = engine(40, 5);
    for i in 0..8 {
        eng.feed(format!("primary-{i}\r\n").as_bytes());
    }
    eng.feed(b"PROMPT>");
    let pre_frame = eng.frame();
    let pre_cursor = (pre_frame.cursor.col, pre_frame.cursor.row);
    let pre_total = eng.scrollbar().total;
    assert!(!eng.is_alternate_screen());

    // Enter alt screen and scribble fullscreen TUI content
    eng.feed(b"\x1b[?1049h\x1b[2J\x1b[HALT_TUI_HEADER\r\nALT_BODY");
    assert!(eng.is_alternate_screen());
    assert!(eng.screen_text().contains("ALT_TUI_HEADER"));
    assert!(!eng.screen_text().contains("PROMPT>"));

    // Exit alt screen -> primary screen, cursor, and scrollback are intact without alt debris
    eng.feed(b"\x1b[?1049l");
    assert!(!eng.is_alternate_screen());
    let post_frame = eng.frame();
    assert_eq!((post_frame.cursor.col, post_frame.cursor.row), pre_cursor);
    assert_eq!(eng.scrollbar().total, pre_total);
    assert!(eng.screen_text().contains("PROMPT>"));
    assert!(!eng.full_text().contains("ALT_TUI_HEADER"));
}

// ---------------------------------------------------------------------------
// 6. Device Queries (DA1, DSR, DECRQM, XTVERSION)
// ---------------------------------------------------------------------------

#[test]
fn device_queries_emit_pty_write_and_emulator_replies() {
    let mut eng = engine(80, 24);
    eng.feed(b"12345"); // cursor at col 5, row 0 (1-based: 1;6)

    let da1 = eng.feed(b"\x1b[c");
    assert!(
        da1.iter()
            .any(|e| matches!(e, GhosttyEvent::PtyWrite(b) if b.starts_with(b"\x1b[?"))),
        "DA1 should emit CSI ? ... c reply, got {da1:?}"
    );

    let dsr = eng.feed(b"\x1b[6n");
    assert!(
        dsr.iter()
            .any(|e| matches!(e, GhosttyEvent::PtyWrite(b) if b == b"\x1b[1;6R")),
        "DSR 6n should report cursor at 1;6R, got {dsr:?}"
    );

    let decrqm = eng.feed(b"\x1b[?2004$p");
    assert!(
        decrqm.iter().any(|e| matches!(e, GhosttyEvent::PtyWrite(b) if b.starts_with(b"\x1b[?2004;") && b.ends_with(b"$y"))),
        "DECRQM ?2004 should emit CSI ?2004;...$y, got {decrqm:?}"
    );

    let xtv = eng.feed(b"\x1b[>q");
    assert!(
        xtv.iter().any(|e| matches!(e, GhosttyEvent::PtyWrite(b) if b.starts_with(b"\x1bP>|") && String::from_utf8_lossy(b).contains("nsh-ghostty"))),
        "XTVERSION should reply with DCS >| nsh-ghostty ..., got {xtv:?}"
    );

    // Also verify GhosttyEmulator surfaces Reply events
    let mut emu = GhosttyEmulator::new(TerminalSize::new(80, 24), 100);
    emu.feed(b"\x1b[6n");
    let evs = emu.take_events();
    assert!(
        evs.iter()
            .any(|e| matches!(e, TerminalEmulatorEvent::Reply(b) if b == b"\x1b[1;1R")),
        "GhosttyEmulator should emit Reply for DSR 6n, got {evs:?}"
    );
}

// ---------------------------------------------------------------------------
// 7. Kitty Keyboard Protocol & Legacy DECCKM & Apple Line Editing
// ---------------------------------------------------------------------------

#[test]
fn kitty_keyboard_protocol_legacy_decckm_and_apple_line_editing() {
    let mut eng = engine(80, 24);
    let none = Modifiers::default();
    let ctrl = Modifiers {
        ctrl: true,
        ..Default::default()
    };
    let shift = Modifiers {
        shift: true,
        ..Default::default()
    };
    let cmd = Modifiers {
        cmd: true,
        ..Default::default()
    };

    // Legacy arrow up: CSI A vs DECCKM (?1h) SS3 A
    assert_eq!(
        eng.encode_key("ArrowUp", "ArrowUp", none, true, false, None, false),
        b"\x1b[A"
    );
    eng.feed(b"\x1b[?1h");
    assert!(eng.is_application_cursor());
    assert_eq!(
        eng.encode_key("ArrowUp", "ArrowUp", none, true, false, None, false),
        b"\x1bOA"
    );
    eng.feed(b"\x1b[?1l");

    // Legacy Ctrl+C -> 0x03
    assert_eq!(
        eng.encode_key("c", "KeyC", ctrl, true, false, Some("c"), false),
        b"\x03"
    );

    // Apple Cmd line editing shortcuts
    assert_eq!(
        eng.encode_key("ArrowLeft", "ArrowLeft", cmd, true, false, None, true),
        b"\x01"
    );
    assert_eq!(
        eng.encode_key("ArrowRight", "ArrowRight", cmd, true, false, None, true),
        b"\x05"
    );
    assert_eq!(
        eng.encode_key("Backspace", "Backspace", cmd, true, false, None, true),
        b"\x15"
    );

    // Enable Kitty Keyboard Protocol flags = 1 (disambiguate)
    eng.feed(b"\x1b[>1u");
    let kitty_ctrl_c = eng.encode_key("c", "KeyC", ctrl, true, false, Some("c"), false);
    assert_eq!(
        kitty_ctrl_c, b"\x1b[99;5u",
        "Kitty disambiguate Ctrl+C must be CSI 99;5u"
    );

    // Enable full Kitty flags = 31 (disambiguate + report events + alternate keys + report all + text)
    eng.feed(b"\x1b[>31u");
    assert!(eng.is_kitty_report_all_keys());

    let shift_enter = eng.encode_key("Enter", "Enter", shift, true, false, None, false);
    assert!(
        shift_enter.starts_with(b"\x1b[13;2") && shift_enter.ends_with(b"u"),
        "Kitty Shift+Enter should encode CSI 13;2...u, got {:?}",
        String::from_utf8_lossy(&shift_enter)
    );

    let key_release = eng.encode_key("ArrowUp", "ArrowUp", none, false, false, None, false);
    assert!(
        key_release.starts_with(b"\x1b[1;1:3") && key_release.ends_with(b"A"),
        "Kitty release event for ArrowUp should encode :3 release, got {:?}",
        String::from_utf8_lossy(&key_release)
    );
}

// ---------------------------------------------------------------------------
// 8. SGR Mouse Reporting (?1000;1002;1006h), Focus (?1004h), Paste Safety & Bracketed Paste
// ---------------------------------------------------------------------------

#[test]
fn mouse_reporting_focus_reporting_and_paste_safety() {
    let mut eng = engine(80, 24);
    let none = Modifiers::default();

    // Mouse tracking disabled by default
    assert!(!eng.is_mouse_tracking());
    assert!(
        eng.encode_mouse_button(TermMouseButton::Left, true, 16.0, 36.0, 8, 18, none)
            .is_empty()
    );

    // Enable button-event + SGR mouse reporting (?1000;1002;1006h)
    eng.feed(b"\x1b[?1000;1002;1006h");
    assert!(eng.is_mouse_tracking());

    let press = eng.encode_mouse_button(TermMouseButton::Left, true, 16.0, 36.0, 8, 18, none);
    assert!(
        press.starts_with(b"\x1b[<0;") && press.ends_with(b"M"),
        "SGR left press: {:?}",
        String::from_utf8_lossy(&press)
    );

    let drag = eng.encode_mouse_motion(Some(TermMouseButton::Left), 40.0, 54.0, 8, 18, none);
    assert!(
        drag.starts_with(b"\x1b[<32;") && drag.ends_with(b"M"),
        "SGR drag motion: {:?}",
        String::from_utf8_lossy(&drag)
    );

    let release = eng.encode_mouse_button(TermMouseButton::Left, false, 40.0, 54.0, 8, 18, none);
    assert!(
        release.starts_with(b"\x1b[<0;") && release.ends_with(b"m"),
        "SGR left release: {:?}",
        String::from_utf8_lossy(&release)
    );

    let wheel_up = eng.encode_mouse_button(TermMouseButton::WheelUp, true, 16.0, 36.0, 8, 18, none);
    assert!(
        wheel_up.starts_with(b"\x1b[<64;") && wheel_up.ends_with(b"M"),
        "SGR wheel up: {:?}",
        String::from_utf8_lossy(&wheel_up)
    );

    let wheel_down =
        eng.encode_mouse_button(TermMouseButton::WheelDown, true, 16.0, 36.0, 8, 18, none);
    assert!(
        wheel_down.starts_with(b"\x1b[<65;") && wheel_down.ends_with(b"M"),
        "SGR wheel down: {:?}",
        String::from_utf8_lossy(&wheel_down)
    );

    // Focus reporting (?1004h)
    assert!(!eng.is_focus_reporting());
    assert!(eng.encode_focus(true).is_empty());
    assert!(eng.encode_focus(false).is_empty());
    eng.feed(b"\x1b[?1004h");
    assert!(eng.is_focus_reporting());
    assert_eq!(eng.encode_focus(true), b"\x1b[I");
    assert_eq!(eng.encode_focus(false), b"\x1b[O");

    // Paste safety & bracketed paste (?2004h)
    assert!(Ghostty::is_paste_safe("echo hello".to_owned()));
    assert!(!Ghostty::is_paste_safe("rm -rf /\n".to_owned()));
    assert!(!Ghostty::is_paste_safe("safe\x1b[201~evil".to_owned()));

    assert!(!eng.is_bracketed_paste());
    assert_eq!(eng.encode_paste("a\nb"), b"a\rb");

    eng.feed(b"\x1b[?2004h");
    assert!(eng.is_bracketed_paste());
    let wrapped = eng.encode_paste("hello\nworld");
    assert!(wrapped.starts_with(b"\x1b[200~") && wrapped.ends_with(b"\x1b[201~"));
    assert!(!String::from_utf8_lossy(&wrapped).contains("\x1b[201~evil"));
}

// ---------------------------------------------------------------------------
// 9. Synchronized Output (DEC 2026), OSC 8 Hyperlinks, Search, Selection, Snapshot
// ---------------------------------------------------------------------------

#[test]
fn synchronized_output_holds_frame_until_released() {
    let mut eng = engine(40, 5);
    eng.feed(b"BEFORE_SYNC");
    let before = eng.frame();
    assert!(
        before.rows_data[0]
            .runs
            .iter()
            .any(|r| r.text.contains("BEFORE_SYNC"))
    );

    // Begin synchronized update (?2026h) and write mid-frame mutations
    let hold_evs = eng.feed(b"\x1b[?2026h\x1b[2J\x1b[HMID_SYNC_TEAR");
    assert!(eng.is_render_held());
    assert!(hold_evs.contains(&GhosttyEvent::RenderHold(true)));

    // frame() while held MUST return the pre-hold frame cleanly without tearing!
    let held_frame = eng.frame();
    assert!(
        held_frame.rows_data[0]
            .runs
            .iter()
            .any(|r| r.text.contains("BEFORE_SYNC")),
        "frame must stay frozen on pre-hold state during DEC 2026"
    );
    assert!(
        !held_frame.rows_data[0]
            .runs
            .iter()
            .any(|r| r.text.contains("MID_SYNC_TEAR")),
        "mid-sync partial state must not leak before ?2026l"
    );

    // End synchronized update (?2026l) -> new state appears atomically
    let release_evs = eng.feed(b"\r\nFINAL_SYNC\x1b[?2026l");
    assert!(!eng.is_render_held());
    assert!(release_evs.contains(&GhosttyEvent::RenderHold(false)));

    let after = eng.frame();
    assert!(
        after.rows_data[0]
            .runs
            .iter()
            .any(|r| r.text.contains("MID_SYNC_TEAR"))
    );
    assert!(
        after.rows_data[1]
            .runs
            .iter()
            .any(|r| r.text.contains("FINAL_SYNC"))
    );
}

#[test]
fn osc8_hyperlinks_search_selection_and_snapshot_roundtrip() {
    let mut eng = engine(60, 6);
    eng.feed(b"Visit \x1b]8;;https://ghostty.org\x07Ghostty\x1b]8;;\x07 now\r\n");
    assert_eq!(eng.hyperlink_at(0, 0), None);
    assert_eq!(
        eng.hyperlink_at(6, 0).as_deref(),
        Some("https://ghostty.org")
    );
    assert_eq!(
        eng.hyperlink_at(12, 0).as_deref(),
        Some("https://ghostty.org")
    );
    assert_eq!(eng.hyperlink_at(14, 0), None);

    // Populate scrollback + screen with searchable terms
    for i in 0..20 {
        eng.feed(format!("entry-{i:02} alpha-beta gamma\r\n").as_bytes());
    }
    eng.feed(b"\x1b]2;SavedTitle\x07\x1b[?2004h");

    // Search across scrollback + screen, stepping next & prev wraps around
    let (total, active0) = eng.search("alpha-beta");
    assert_eq!(total, 20);
    assert_eq!(active0, Some(0));
    assert_eq!(eng.find_next(), Some(1));
    assert_eq!(eng.find_prev(), Some(0));
    assert_eq!(
        eng.find_prev(),
        Some(19),
        "find_prev from 0 must wrap to last match"
    );
    let frame_with_hl = eng.frame();
    assert!(
        !frame_with_hl.search_highlights.is_empty(),
        "visible matches must produce HighlightSpan entries"
    );
    assert!(frame_with_hl.search_highlights.iter().any(|h| h.active));
    eng.clear_search();
    assert!(eng.frame().search_highlights.is_empty());

    // Selection: word, line, range, rectangular, select-all
    eng.scroll_to_bottom();
    eng.select_word(10, 0);
    assert!(eng.selection_text().is_some_and(|s| !s.is_empty()));

    eng.select_line(0);
    assert!(eng.selection_text().is_some_and(|s| s.contains("entry-")));

    eng.select_range(0, 0, 5, 1, false);
    assert!(eng.selection_text().is_some_and(|s| s.contains("entry-")));

    eng.select_range(0, 0, 4, 2, true); // rectangular
    let rect_sel = eng.selection_text().unwrap_or_default();
    assert!(
        rect_sel.lines().count() >= 2,
        "rectangular selection should span multiple rows: {rect_sel:?}"
    );

    eng.select_all();
    let all = eng.selection_text().unwrap_or_default();
    assert!(all.contains("Ghostty") && all.contains("entry-19"));
    eng.clear_selection();
    assert!(eng.selection_text().is_none());

    // Snapshot encode & restore preserves screen text, styles, cursor, scrollback, title, and modes
    let snap = eng.snapshot();
    assert!(!snap.is_empty());

    let mut restored = engine(60, 6);
    assert!(!restored.restore_snapshot(&[]));
    assert!(!restored.restore_snapshot(b"corrupted-snapshot-bytes"));
    assert!(restored.restore_snapshot(&snap));
    assert_eq!(restored.title(), "SavedTitle");
    assert!(restored.is_bracketed_paste());
    assert!(restored.full_text().contains("entry-00"));
    assert!(restored.full_text().contains("entry-19"));
    assert_eq!(restored.screen_text(), eng.screen_text());
}

// ---------------------------------------------------------------------------
// 10. IME SinkText Composition & PC/macOS Key Routing + Scroll Anchoring + Alt-Scroll
// ---------------------------------------------------------------------------

#[test]
fn ime_sink_text_commit_cancel_and_key_down_routing() {
    let mut sink = SinkText::new();
    // Normal typing emits only incremental delta
    assert_eq!(sink.changed("a"), "a");
    assert_eq!(sink.changed("ab"), "b");

    // IME composition buffers intermediate pinyin until committed once
    assert_eq!(sink.composed(true), "");
    assert!(sink.is_composing());
    assert_eq!(sink.changed("abn"), "");
    assert_eq!(sink.changed("abni"), "");
    assert_eq!(sink.changed("ab你"), "");
    assert_eq!(sink.composed(false), "你");
    assert!(!sink.is_composing());

    // Cancelled composition emits nothing
    assert_eq!(sink.composed(true), "");
    assert_eq!(sink.changed("ab你h"), "");
    assert_eq!(sink.changed("ab你"), "");
    assert_eq!(sink.composed(false), "");

    // Key routing: plain printable goes to IME sink unless Kitty report-all-keys is on
    let make_key = |key: &'static str, code: &'static str, modifiers: Modifiers| {
        let mut ev = KeyEvent::default();
        ev.key = SharedString::new_static(key);
        ev.code = SharedString::new_static(code);
        ev.modifiers = modifiers;
        ev
    };
    let plain_a = make_key("a", "KeyA", Modifiers::default());
    assert!(!should_handle_in_key_down(&plain_a, false, true));
    assert!(should_handle_in_key_down(&plain_a, true, true));

    // Ctrl+C & Enter always handled in key_down; Cmd+C preserved for host clipboard on macOS
    let ctrl_c = make_key(
        "c",
        "KeyC",
        Modifiers {
            ctrl: true,
            ..Default::default()
        },
    );
    assert!(should_handle_in_key_down(&ctrl_c, false, true));

    let cmd_c = make_key(
        "c",
        "KeyC",
        Modifiers {
            cmd: true,
            ..Default::default()
        },
    );
    assert!(!should_handle_in_key_down(&cmd_c, false, true));

    // Alt-scroll Mode 1007 check
    let mut eng = engine(40, 10);
    eng.feed(b"\x1b[?1007h\x1b[?1049h");
    assert!(eng.is_alternate_screen());
    assert!(eng.is_alt_scroll());
}

// ---------------------------------------------------------------------------
// 11. Ultra-Long Single Line, 50,000-Line Scrollback Cap, Huge Malformed Payloads
// ---------------------------------------------------------------------------

#[test]
fn ultra_long_lines_massive_scrollback_and_huge_malformed_sequences_stay_fast_and_safe() {
    // A. 12,000-char single ASCII + ANSI line and 6,000-char CJK line wrap & reflow cleanly
    let mut long_eng = engine(80, 24);
    let mut payload = String::with_capacity(16_000);
    payload.push_str("\x1b[38;2;80;200;120m");
    for i in 0..1_200 {
        payload.push_str(&format!("{i:04}abcdef")); // 12,000 chars
    }
    payload.push_str("\x1b[0m\r\n");
    for _ in 0..3_000 {
        payload.push_str("中文"); // 6,000 CJK chars (12,000 cells)
    }
    long_eng.feed(payload.as_bytes());
    let f_long = long_eng.frame();
    assert_eq!(
        f_long.rows_data.len(),
        24,
        "frame only extracts visible viewport rows"
    );
    long_eng.resize(120, 30, 8, 18);
    let f_reflow = long_eng.frame();
    assert_eq!(f_reflow.rows_data.len(), 30);

    // B. 50,000 lines fed into 10,000-line scrollback cap -> bounded memory & O(viewport) paint
    let mut cap_eng = GhosttyEngine::new(80, 24, 10_000, TerminalTheme::default());
    let mut chunk = String::with_capacity(200_000);
    for i in 0..50_000 {
        chunk.push_str(&format!("log-line-{i:05} status=OK\r\n"));
        if chunk.len() >= 131_072 {
            cap_eng.feed(chunk.as_bytes());
            chunk.clear();
        }
    }
    if !chunk.is_empty() {
        cap_eng.feed(chunk.as_bytes());
    }

    let sb = cap_eng.scrollbar();
    assert!(sb.at_bottom());
    assert!(
        sb.total <= 10_024,
        "scrollback cap must bound total rows <= 10_000 + rows, got {}",
        sb.total
    );
    assert!(
        sb.total >= 5_000,
        "scrollback should retain history, got {}",
        sb.total
    );

    let (found, _) = cap_eng.search("log-line-49999");
    assert_eq!(found, 1);

    // Viewport-only painting invariant: 24 rows -> <= 24 FillText ops regardless of 10k scrollback!
    let frame = cap_eng.frame();
    let drawing = paint_frame(
        &frame,
        &default_metrics(80, 24),
        &PaintOverlay {
            focused: true,
            composition: None,
            cursor_blink_on: true,
            theme: cap_eng.theme(),
            hovered_link: None,
        },
    )
    .finish();
    let fill_texts = drawing
        .ops
        .iter()
        .filter(|op| matches!(op, CanvasOp::FillText { .. }))
        .count();
    assert!(
        fill_texts <= 26,
        "paint_frame must remain O(viewport_rows), got {fill_texts} FillText ops"
    );

    // C. Huge / malformed 128 KB OSC & CSI payloads never panic or corrupt subsequent output
    let mut fuzz_eng = engine(80, 24);
    let mut huge_osc = Vec::with_capacity(131_200);
    huge_osc.extend_from_slice(b"\x1b]2;");
    huge_osc.resize(131_072, b'X');
    huge_osc.push(0x07);
    fuzz_eng.feed(&huge_osc);

    let mut huge_csi = Vec::with_capacity(131_200);
    huge_csi.extend_from_slice(b"\x1b[");
    for _ in 0..32_000 {
        huge_csi.extend_from_slice(b"999;");
    }
    huge_csi.push(b'm');
    fuzz_eng.feed(&huge_csi);

    fuzz_eng.feed(b"\r\nSTILL_ALIVE");
    assert!(fuzz_eng.screen_text().contains("STILL_ALIVE"));
}

// ---------------------------------------------------------------------------
// 12. paint_frame Invariants: Arc::ptr_eq Row Cache Reuse & Batched Draw Ops
// ---------------------------------------------------------------------------

#[test]
fn paint_frame_row_cache_ptr_eq_and_batched_draw_ops() {
    let mut eng = engine(120, 40);
    let line120 = "X".repeat(120);
    for i in 0..39 {
        eng.feed(format!("{line120}\r\n").as_bytes());
        let _ = i;
    }
    eng.feed(line120.as_bytes());

    // Move cursor onto row 0 first, take baseline frame, then update row 0 in-place
    // so only 1 of 40 rows is dirty (cursor stays on row 0).
    eng.feed(b"\x1b[1;1H");
    let f1 = eng.frame();
    assert_eq!(f1.rows_data.len(), 40);

    // Update ONLY row 0 (1 of 40 rows dirty)
    eng.feed(b"\x1b[1;1HUPDATED_ROW_0");
    let f2 = eng.frame();

    let reused = f1
        .rows_data
        .iter()
        .zip(f2.rows_data.iter())
        .filter(|(a, b)| Arc::ptr_eq(a, b))
        .count();
    assert!(
        reused >= 39,
        "at least 39/40 clean rows must reuse Arc<FrameRow> via Arc::ptr_eq, got {reused}/40"
    );

    // Single-line 120-column ASCII test -> MUST emit 1 FillText, NOT 120!
    let mut single = engine(120, 1);
    single.feed("A".repeat(120).as_bytes());
    let sf = single.frame();
    let drawing = paint_frame(
        &sf,
        &default_metrics(120, 1),
        &PaintOverlay {
            focused: false, // unfocused -> no inverted cursor glyph re-draw
            composition: None,
            cursor_blink_on: false,
            theme: single.theme(),
            hovered_link: None,
        },
    )
    .finish();

    let fill_texts: Vec<&str> = drawing
        .ops
        .iter()
        .filter_map(|op| match op {
            CanvasOp::FillText { text, .. } => Some(text.as_ref()),
            _ => None,
        })
        .collect();
    assert_eq!(
        fill_texts.len(),
        1,
        "120-column uniform ASCII line must batch into 1 FillText op, got {}: {fill_texts:?}",
        fill_texts.len()
    );
    assert_eq!(fill_texts[0].len(), 120);

    // Curly underline emits QuadTo path ops; unfocused draws StrokeRect hollow cursor; IME draws preedit
    let mut fancy = engine(40, 4);
    fancy.feed(b"\x1b[4:3;58:2::255:0:0mCurly\x1b[0m \x1b[8mHidden\x1b[0m");
    let ff = fancy.frame();
    let fancy_draw = paint_frame(
        &ff,
        &default_metrics(40, 4),
        &PaintOverlay {
            focused: true,
            composition: Some("拼音"),
            cursor_blink_on: true,
            theme: fancy.theme(),
            hovered_link: None,
        },
    )
    .finish();
    assert!(
        fancy_draw
            .ops
            .iter()
            .any(|op| matches!(op, CanvasOp::Path(PathOp::QuadTo(_)))),
        "curly underline must draw quadratic Bezier wave ops"
    );
    assert!(
        !fancy_draw
            .ops
            .iter()
            .any(|op| matches!(op, CanvasOp::FillText { text, .. } if text.contains("Hidden"))),
        "invisible (SGR 8) text must not emit FillText"
    );
    assert!(
        fancy_draw
            .ops
            .iter()
            .any(|op| matches!(op, CanvasOp::FillText { text, .. } if text.contains("拼音"))),
        "IME composition overlay must emit preedit text"
    );

    // Verify all cursor shapes paint without panic
    for style in [
        GhosttyCursorStyle::Block,
        GhosttyCursorStyle::Bar,
        GhosttyCursorStyle::Underline,
        GhosttyCursorStyle::Hollow,
    ] {
        fancy.set_default_cursor_style(style, false);
        let cf = fancy.frame();
        let d = paint_frame(
            &cf,
            &default_metrics(40, 4),
            &PaintOverlay {
                focused: true,
                composition: None,
                cursor_blink_on: true,
                theme: fancy.theme(),
                hovered_link: None,
            },
        )
        .finish();
        assert!(!d.ops.is_empty());
    }
}

// ---------------------------------------------------------------------------
// 13. Phase 2: Custom Theme JSON, Kitty Graphics, OSC 133, Auto Links, OSC 52 Read
// ---------------------------------------------------------------------------

#[test]
fn custom_runtime_theme_json_patch_and_error_handling() {
    let base = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let patched = base
        .apply_custom_json(
            r##"{
                "background": "#0a0e14",
                "foreground": "#f0f4f8",
                "cursor": "rgb:ff/88/00",
                "selectionBackground": "#234",
                "selectionForeground": "#ffffff",
                "palette": { "0": "#111111", "1": "coral" }
            }"##,
        )
        .expect("valid custom theme JSON");
    assert_eq!(patched.background, Rgb(0x0a, 0x0e, 0x14));
    assert_eq!(patched.foreground, Rgb(0xf0, 0xf4, 0xf8));
    assert_eq!(patched.cursor, Rgb(0xff, 0x88, 0x00));
    assert_eq!(patched.selection_bg, Rgb(0x22, 0x33, 0x44));
    assert_eq!(patched.selection_fg, Some(Rgb(0xff, 0xff, 0xff)));
    assert_eq!(patched.palette[0], Rgb(0x11, 0x11, 0x11));
    assert_eq!(patched.palette[1], Rgb(0xff, 0x7f, 0x50)); // X11 coral

    // Array palette syntax + GhosttyEngine::set_custom_theme_json
    let mut eng = engine(40, 6);
    eng.set_custom_theme_json(
        r##"{"background":"#121620","foreground":"#e6edf3","palette":["#000000","#dd2233"]}"##,
    )
    .expect("engine custom theme applies");
    eng.feed(b"\x1b[31mRED\x1b[0m");
    let frame = eng.frame();
    assert_eq!(frame.bg, Rgb(0x12, 0x16, 0x20));
    assert_eq!(frame.fg, Rgb(0xe6, 0xed, 0xf3));
    assert_eq!(
        find_run(&frame, "RED").attrs.fg,
        Some(Rgb(0xdd, 0x22, 0x33))
    );

    // Invalid JSON / invalid color returns Err without corrupting existing theme
    assert!(eng.set_custom_theme_json("not-json").is_err());
    assert!(
        eng.set_custom_theme_json(r#"{"background":"not-a-color"}"#)
            .is_err()
    );
    assert_eq!(eng.theme().background, Rgb(0x12, 0x16, 0x20));
}

#[test]
fn kitty_graphics_protocol_apc_layered_placements_caching_and_painter() {
    let mut eng = engine(40, 10);

    // 1. Feed a real Kitty Graphics RGBA APC (2x2 red image: 16 bytes -> base64)
    // 4 pixels of [255, 0, 0, 255] = "/wAA//8AAP//AAD//wAA/w=="? Let's encode cleanly:
    // Each pixel = [255, 0, 0, 255]; 4 pixels = [0xff,0x00,0x00,0xff] x 4
    // Base64 of 16 bytes [ff,00,00,ff, ff,00,00,ff, ff,00,00,ff, ff,00,00,ff]:
    // ff 00 00 -> /wAA, ff ff 00 -> //8A, 00 ff ff -> AP//, 00 00 ff -> AAD/, ff 00 00 -> /wAA, ff -> /w==
    let apc = "\x1b_Ga=T,f=32,s=2,v=2,i=42,c=2,r=1;/wAA//8AAP//AAD//wAA/w==\x1b\\";
    eng.feed(apc.as_bytes());
    assert!(
        eng.kitty_image_count() >= 1,
        "Kitty Graphics APC should register image in terminal"
    );

    // 2. Also inject 3 explicit Z-layer images (BelowBackground, BelowText, AboveText)
    let rgba = [20u8, 180, 255, 255].repeat(4);
    let id_above = eng.inject_inline_image_rgba_layered(
        0,
        2,
        4,
        2,
        2,
        2,
        rgba.clone(),
        ImageLayerKind::AboveText,
        5,
    );
    let id_below_bg = eng.inject_inline_image_rgba_layered(
        0,
        2,
        4,
        2,
        2,
        2,
        rgba.clone(),
        ImageLayerKind::BelowBackground,
        -10,
    );
    let id_below_txt =
        eng.inject_inline_image_rgba_layered(0, 2, 4, 2, 2, 2, rgba, ImageLayerKind::BelowText, -1);
    assert!(id_above > 0 && id_below_bg > 0 && id_below_txt > 0);

    let f1 = eng.frame();
    assert!(f1.images.len() >= 3);
    assert!(f1.image_textures.len() >= 3);

    // Verify Z-order sorting: BelowBackground <= BelowText <= AboveText
    for win in f1.images.windows(2) {
        assert!(
            (win[0].layer, win[0].z) <= (win[1].layer, win[1].z),
            "images must be Z-sorted: {:?} vs {:?}",
            win[0],
            win[1]
        );
    }

    // Texture Arc bytes should be cached by (id, generation) across frames
    let f2 = eng.frame();
    let tex1 = f1.image_textures.iter().find(|t| t.id == id_above).unwrap();
    let tex2 = f2.image_textures.iter().find(|t| t.id == id_above).unwrap();
    assert!(
        Arc::ptr_eq(&tex1.rgba, &tex2.rgba),
        "unchanged Kitty image texture RGBA should stay Arc-cached across frames"
    );

    // Canvas painter emits DrawImage ops for Kitty Graphics images
    let drawing = paint_frame(
        &f1,
        &default_metrics(40, 10),
        &PaintOverlay::new(eng.theme()),
    )
    .finish();
    assert!(
        drawing
            .ops
            .iter()
            .any(|op| matches!(op, CanvasOp::DrawImage { .. })),
        "paint_frame must emit CanvasOp::DrawImage for Kitty Graphics placements"
    );
}

#[test]
fn osc133_semantic_prompts_navigation_output_selection_and_gutter_markers() {
    let mut eng = engine(60, 8);
    for i in 0..4 {
        eng.feed(
            format!(
                "\x1b]133;A\x07user@host$ \x1b]133;B\x07echo run-{i}\r\n\x1b]133;C\x07output-for-run-{i}\r\nsecond-line-{i}\r\n\x1b]133;D;0\x07"
            )
            .as_bytes(),
        );
        for k in 0..4 {
            eng.feed(format!("filler-{i}-{k}\r\n").as_bytes());
        }
    }

    // Current frame should have at least one prompt row marked with SemanticPromptKind::Prompt
    eng.scroll_to_top();
    let top_frame = eng.frame();
    assert!(
        top_frame
            .rows_data
            .iter()
            .any(|r| r.semantic_prompt == SemanticPromptKind::Prompt),
        "OSC 133;A rows must carry SemanticPromptKind::Prompt"
    );

    // Painter emits gutter marker rect for prompt rows
    let drawing = paint_frame(
        &top_frame,
        &default_metrics(60, 8),
        &PaintOverlay::new(eng.theme()),
    )
    .finish();
    let fill_rects = drawing
        .ops
        .iter()
        .filter(|op| matches!(op, CanvasOp::FillRect(_)))
        .count();
    assert!(
        fill_rects >= 2,
        "expected canvas bg + OSC 133 prompt gutter marker FillRects, got {fill_rects}"
    );

    // Select command output for the first prompt's output row (row 1 = "output-for-run-0")
    let out = eng.select_command_output(2, 1);
    assert!(
        out.contains("output-for-run-0"),
        "select_command_output must capture command output block, got: {out:?}"
    );

    // Jump prev / next across prompts in scrollback
    eng.scroll_to_bottom();
    let bottom_off = eng.scrollbar().offset;
    assert!(
        eng.jump_to_prev_prompt(),
        "jump_to_prev_prompt should scroll up to prior prompt"
    );
    let prev_off = eng.scrollbar().offset;
    assert!(
        prev_off < bottom_off,
        "offset should move upward: {prev_off} < {bottom_off}"
    );
    assert!(
        eng.jump_to_next_prompt(),
        "jump_to_next_prompt should advance toward newer prompt"
    );
    assert!(eng.scrollbar().offset > prev_off);
}

#[test]
fn auto_url_and_filepath_link_detection_and_hover_underline() {
    let mut eng = engine(100, 6);
    eng.feed(
        "Link: \x1b]8;;https://osc8.dev\x07OSC8\x1b]8;;\x07 https://github.com/richerfu/nsh-ghostty file:///tmp/a.txt\r\n"
            .as_bytes(),
    );
    eng.feed("中文 mailto:dev@example.com native/src/engine.rs:42:5 end\r\n".as_bytes());

    // OSC 8 takes priority
    let osc8 = eng.detect_link_at(7, 0).expect("OSC 8 link detected");
    assert_eq!(osc8.kind, DetectedLinkKind::Osc8);
    assert_eq!(osc8.url, "https://osc8.dev");

    // Auto HTTP(S) URL
    let https = eng.detect_link_at(15, 0).expect("https URL detected");
    assert_eq!(https.kind, DetectedLinkKind::Url);
    assert_eq!(https.url, "https://github.com/richerfu/nsh-ghostty");

    // Auto file:// URL
    let file_url = eng.detect_link_at(58, 0).expect("file:// URL detected");
    assert_eq!(file_url.kind, DetectedLinkKind::Url);
    assert_eq!(file_url.url, "file:///tmp/a.txt");

    // Wide CJK ("中文" = cols 0..4, space = col 4) followed by mailto: (col 5..27) and file path:line:col
    let mailto = eng
        .detect_link_at(10, 1)
        .expect("mailto link detected after CJK");
    assert_eq!(mailto.kind, DetectedLinkKind::Url);
    assert_eq!(mailto.url, "mailto:dev@example.com");

    let fp = eng
        .detect_link_at(32, 1)
        .expect("file path:line:col detected");
    assert_eq!(fp.kind, DetectedLinkKind::FilePath);
    assert_eq!(fp.url, "native/src/engine.rs:42:5");

    // Outside links -> None
    assert!(eng.detect_link_at(0, 0).is_none());

    // Painter draws hover underline when PaintOverlay.hovered_link is set
    let frame = eng.frame();
    let plain = paint_frame(
        &frame,
        &default_metrics(100, 6),
        &PaintOverlay::new(eng.theme()),
    )
    .finish();
    let mut hovered_overlay = PaintOverlay::new(eng.theme());
    hovered_overlay.hovered_link = Some((0, https.start_col, https.end_col));
    let hovered = paint_frame(&frame, &default_metrics(100, 6), &hovered_overlay).finish();
    assert!(
        hovered.ops.len() > plain.ops.len(),
        "hovered_link overlay must emit underline draw ops"
    );
}

#[test]
fn osc52_clipboard_read_gating_base64_reply_and_session_capabilities() {
    let mut eng = engine(60, 6);
    // Disabled by default -> OSC 52 `?` must NOT emit ClipboardRead
    assert!(!eng.is_clipboard_read_allowed());
    let suppressed = eng.feed(b"\x1b]52;c;?\x07");
    assert!(
        !suppressed
            .iter()
            .any(|e| matches!(e, GhosttyEvent::ClipboardRead { .. })),
        "clipboard read must be blocked when clipboard_read_allowed is false"
    );

    // Enable clipboard read -> both BEL and ST terminators emit ClipboardRead
    eng.set_clipboard_read_allowed(true);
    assert!(eng.is_clipboard_read_allowed());
    let ev_bel = eng.feed(b"\x1b]52;c;?\x07");
    assert!(ev_bel.contains(&GhosttyEvent::ClipboardRead {
        location: "c".to_owned(),
    }));
    let ev_st = eng.feed(b"\x1b]52;p;?\x1b\\");
    assert!(ev_st.contains(&GhosttyEvent::ClipboardRead {
        location: "p".to_owned(),
    }));

    // Base64 reply encoding
    let reply = eng.encode_clipboard_read_reply("Hello 🦀");
    assert_eq!(reply, b"\x1b]52;c;SGVsbG8g8J+mgA==\x1b\\");

    // GhosttySession Phase 2 methods & Ghostty::capabilities()
    let caps = Ghostty::capabilities();
    assert_eq!(caps["osc133Prompts"], true);
    assert_eq!(caps["autoLinks"], true);
    assert_eq!(caps["clipboardRead"], true);
    assert_eq!(caps["ligatures"], true);
    assert_eq!(caps["colorEmoji"], true);
    assert_eq!(caps["kittyGraphics"], true);

    let mut sess = GhosttySession::new(60, 8, 500);
    assert!(sess.set_custom_theme(r##"{"background":"#0b0f17"}"##.to_owned()));
    assert!(!sess.set_custom_theme("invalid".to_owned()));
    sess.write("Visit https://ghostty.org now\r\n".to_owned());
    assert_eq!(sess.link_at(8, 0).as_deref(), Some("https://ghostty.org"));
    let img_id = sess.inject_inline_image_rgba(0, 1, 2, 1, 1, 1, vec![255, 0, 0, 255]);
    assert!(img_id > 0);
    assert!(sess.kitty_image_count() >= 1);
    assert_eq!(
        sess.reply_clipboard_read("ok".to_owned()),
        b"\x1b]52;c;b2s=\x1b\\"
    );
}

// ---------------------------------------------------------------------------
// 14. Optional PTY feature integration check
// ---------------------------------------------------------------------------

#[cfg(all(feature = "pty", not(target_arch = "wasm32")))]
#[test]
fn ghostty_pty_spawns_shell_and_streams_output_non_blocking() {
    use std::time::{Duration, Instant};

    // Keep the shell alive until the reader has drained the marker.
    #[cfg(windows)]
    let (shell, args) = (
        "cmd.exe",
        vec!["/D", "/K", "echo", "GHOSTTY_PTY_INTEGRATION_OK"],
    );
    #[cfg(not(windows))]
    let (shell, args) = (
        "/bin/sh",
        vec!["-c", "printf 'GHOSTTY_PTY_INTEGRATION_OK\\n'; read _"],
    );
    let mut pty = nsh_ghostty::GhosttyPty::spawn(
        shell.to_owned(),
        args.into_iter().map(str::to_owned).collect(),
        80,
        24,
        None,
    )
    .expect("spawn shell in PTY");

    let mut terminal = engine(80, 24);
    let mut collected = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let chunk = pty.read();
        if !chunk.is_empty() {
            // ConPTY asks for the initial cursor position before starting the shell.
            for event in terminal.feed(&chunk) {
                if let GhosttyEvent::PtyWrite(reply) = event {
                    pty.write(reply);
                }
            }
            collected.extend_from_slice(&chunk);
            if String::from_utf8_lossy(&collected).contains("GHOSTTY_PTY_INTEGRATION_OK") {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    pty.kill();

    let out = String::from_utf8_lossy(&collected);
    assert!(
        out.contains("GHOSTTY_PTY_INTEGRATION_OK"),
        "expected PTY output marker, got: {out:?}"
    );
}
