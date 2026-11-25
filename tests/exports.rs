//! TypeScript declaration, documentation completeness, and native module export
//! contract tests for `#[native_module("nsh-ghostty/native")]`.

use nsh_core::element::PropEnum;
use nsh_core::element::description::{Description, ExportKind, SetDescription};
use nsh_ghostty::{GhosttyCursorStyle, OptionAsAltMode, TerminalRendererMode, TerminalThemeName};

fn declarations() -> String {
    nsh_core::element::declarations(&nsh_ghostty::registry(), &[])
}

#[test]
fn registry_has_expected_specifier_and_set_description() {
    let reg = nsh_ghostty::registry();
    assert_eq!(reg.specifier(), Some("nsh-ghostty/native"));

    let set = SetDescription::of(&reg).expect("nsh-ghostty/native has a SetDescription");
    assert_eq!(set.specifier, "nsh-ghostty/native");

    let components: Vec<&str> = set.exports_of(ExportKind::Component).collect();
    assert!(
        components.contains(&"GhosttyTerminal"),
        "missing GhosttyTerminal component in {components:?}"
    );
    assert!(
        components.contains(&"GhosttyProvider"),
        "missing GhosttyProvider component in {components:?}"
    );

    let classes: Vec<&str> = set.exports_of(ExportKind::Class).collect();
    assert!(
        classes.contains(&"GhosttySession"),
        "missing GhosttySession class in {classes:?}"
    );
    #[cfg(all(feature = "pty", not(target_arch = "wasm32")))]
    assert!(
        classes.contains(&"GhosttyPty"),
        "missing GhosttyPty class in {classes:?}"
    );

    let modules: Vec<&str> = set.exports_of(ExportKind::Module).collect();
    assert!(
        modules.contains(&"Ghostty"),
        "missing Ghostty module in {modules:?}"
    );

    // Description must survive JSON serialization roundtrip cleanly.
    let desc = Description::of(&[reg]);
    let json = desc.to_json();
    let decoded = Description::from_json(&json).expect("Description JSON roundtrip");
    assert_eq!(decoded, desc);
}

#[test]
fn every_public_js_export_is_documented() {
    assert_eq!(
        nsh_ghostty::registry().undocumented(),
        Vec::<String>::new(),
        "all TS-visible exports, props, events, methods, classes, and modules must have doc comments"
    );
}

#[test]
fn top_level_exports_are_declared() {
    let ts = declarations();
    for expected in [
        "export declare const GhosttyTerminal: ((props: GhosttyTerminalProps) => JSX.Element);",
        "export declare const GhosttyProvider: ((props: GhosttyProviderProps) => JSX.Element);",
        "export declare class GhosttySession",
        "export declare const Ghostty: GhosttyModule;",
    ] {
        assert!(ts.contains(expected), "missing {expected:?} in:\n{ts}");
    }

    #[cfg(all(feature = "pty", not(target_arch = "wasm32")))]
    assert!(
        ts.contains("export declare class GhosttyPty"),
        "missing GhosttyPty class declaration in:\n{ts}"
    );
}

#[test]
fn ghostty_terminal_props_and_enums_are_declared() {
    let ts = declarations();
    for prop in [
        "scrollback?: number;",
        "fontFamily?: string | null;",
        "fontSize?: number;",
        "lineHeight?: number;",
        "theme?: TerminalThemeName;",
        "renderer?: TerminalRendererMode;",
        "cursorStyle?: GhosttyCursorStyle;",
        "cursorBlink?: boolean;",
        "macosOptionAsAlt?: OptionAsAltMode;",
        "mouseReporting?: boolean;",
        "clipboardWrite?: boolean;",
        "clipboardRead?: boolean;",
        "ligatures?: boolean;",
        "customTheme?: string | null;",
        "autoDetectLinks?: boolean;",
        "postProcessShader?: string | null;",
        "padding?: number;",
        "accessibilityLabel?: string | null;",
    ] {
        assert!(ts.contains(prop), "missing prop {prop:?} in:\n{ts}");
    }

    // Verify all PropEnum variants appear in the generated TS unions.
    for variant in [
        TerminalThemeName::Auto.js_name(),
        TerminalThemeName::GhosttyDark.js_name(),
        TerminalThemeName::GhosttyLight.js_name(),
        TerminalThemeName::TokyoNight.js_name(),
        TerminalThemeName::CatppuccinMocha.js_name(),
        TerminalThemeName::SolarizedDark.js_name(),
        TerminalThemeName::SolarizedLight.js_name(),
        TerminalThemeName::GruvboxDark.js_name(),
        TerminalRendererMode::Auto.js_name(),
        TerminalRendererMode::Gpu.js_name(),
        TerminalRendererMode::Canvas.js_name(),
        GhosttyCursorStyle::Block.js_name(),
        GhosttyCursorStyle::Bar.js_name(),
        GhosttyCursorStyle::Underline.js_name(),
        GhosttyCursorStyle::Hollow.js_name(),
        OptionAsAltMode::False.js_name(),
        OptionAsAltMode::True.js_name(),
        OptionAsAltMode::Left.js_name(),
        OptionAsAltMode::Right.js_name(),
    ] {
        let quoted = format!("\"{variant}\"");
        assert!(
            ts.contains(&quoted),
            "missing PropEnum literal {quoted} in:\n{ts}"
        );
    }
}

#[test]
fn ghostty_terminal_events_are_declared() {
    let ts = declarations();
    for event in [
        "onData?:",
        "onResize?:",
        "onTitleChange?:",
        "onPwdChange?:",
        "onBell?:",
        "onClipboardWrite?:",
        "onClipboardRead?:",
        "onNotification?:",
        "onProgress?:",
        "onSelectionChange?:",
        "onHyperlinkClick?:",
        "onContextMenu?:",
    ] {
        assert!(ts.contains(event), "missing event {event:?} in:\n{ts}");
    }
}

#[test]
fn ghostty_terminal_ref_methods_are_declared() {
    let ts = declarations();
    for method in [
        "write(data: string):",
        "writeRaw(bytes:",
        "reset():",
        "clearScrollback():",
        "focus():",
        "blur():",
        "paste(text: string):",
        "scrollLines(delta: number):",
        "scrollToTop():",
        "scrollToBottom():",
        "search(query: string):",
        "findNext():",
        "findPrev():",
        "clearSearch():",
        "selectAll():",
        "clearSelection():",
        "selectionText():",
        "screenText():",
        "text():",
        "title():",
        "pwd():",
        "cols():",
        "rows():",
        "isAlternateScreen():",
        "isMouseTracking():",
        "snapshot():",
        "restoreSnapshot(data:",
        "gpuPacket():",
        "sessionId():",
        "rendererBackend():",
        "setCustomTheme(json: string):",
        "jumpToPrevPrompt():",
        "jumpToNextPrompt():",
        "selectCommandOutput(col: number, row: number):",
        "linkAt(col: number, row: number):",
        "replyClipboardRead(text: string):",
    ] {
        assert!(
            ts.contains(method),
            "missing ref method {method:?} in:\n{ts}"
        );
    }
}

#[test]
fn ghostty_session_and_module_methods_are_declared() {
    let ts = declarations();
    for member in [
        "writeBytes(bytes:",
        "drainEvents():",
        "fullText():",
        "line(index: number):",
        "lineCount():",
        "cursor():",
        "modes():",
        "scrollbar():",
        "scroll(delta: number):",
        "encodeKey(",
        "encodePaste(text: string):",
        "encodeFocus(focused: boolean):",
        "setCustomTheme(json: string):",
        "jumpToPrevPrompt():",
        "jumpToNextPrompt():",
        "selectCommandOutput(col: number, row: number):",
        "linkAt(col: number, row: number):",
        "kittyImageCount():",
        "injectInlineImageRgba(",
        "replyClipboardRead(text: string):",
        "backend(): string;",
        "gpuBackend(): string;",
        "version(): string;",
        "capabilities():",
        "isPasteSafe(text: string): boolean;",
        "parseColor(input: string):",
        "terminfoDir():",
        "shellIntegrationDir():",
    ] {
        assert!(
            ts.contains(member),
            "missing GhosttySession/Ghostty member {member:?} in:\n{ts}"
        );
    }
}
