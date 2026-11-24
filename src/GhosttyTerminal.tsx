import { cleanup, colorScheme, platform, View } from "nsh";
import {
  GhosttyProvider,
  GhosttyTerminal as NativeGhosttyTerminal,
  type GhosttyTerminalRef as NativeGhosttyTerminalRef,
} from "nsh-ghostty/native";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { TerminalStatusBar } from "./TerminalStatusBar";
import { TerminalTouchBar } from "./TerminalTouchBar";
import { resolveTerminalTheme } from "./themes";
import type {
  GhosttyTerminalProps,
  TerminalRendererMode,
  TerminalThemeName,
} from "./types";

export { GhosttyProvider };

/**
 * Ergonomic Ghostty (`libghostty-vt`) terminal component for Native Shell.
 *
 * Wraps the native `<GhosttyTerminal>` canvas component, optionally binding a
 * `TerminalController` to mirror all VT events into reactive NSH signals and
 * render built-in `<TerminalSearchBar>` and `<TerminalStatusBar>` chrome.
 */
export function GhosttyTerminal(props: GhosttyTerminalProps) {
  let attachedRef: NativeGhosttyTerminalRef | null = null;

  cleanup(() => {
    if (attachedRef) {
      props.controller?._detach(attachedRef);
      attachedRef = null;
    }
  });

  const activeTheme = (): TerminalThemeName =>
    props.theme ?? props.controller?.theme() ?? "auto";

  const activeRenderer = (): TerminalRendererMode =>
    props.renderer ?? props.controller?.renderer() ?? "auto";

  const activeFontSize = () => props.fontSize ?? props.controller?.fontSize();

  const activeLineHeight = () => {
    if (props.lineHeight !== undefined) return props.lineHeight;
    if (props.fontSize === undefined && props.controller) {
      return props.controller.lineHeight();
    }
    return undefined;
  };

  const palette = () => resolveTerminalTheme(activeTheme(), colorScheme());

  const handleRef = (nativeRef: NativeGhosttyTerminalRef) => {
    attachedRef = nativeRef;
    props.controller?._attach(nativeRef);
    const userRef = props.ref;
    if (typeof userRef === "function") {
      userRef(nativeRef);
    }
  };

  return (
    <View
      testID={props.testID}
      class={props.class}
      classList={props.classList}
      activeStyle={props.activeStyle}
      hoverStyle={props.hoverStyle}
      focusStyle={props.focusStyle}
      focusWithinStyle={props.focusWithinStyle}
      focusVisibleStyle={props.focusVisibleStyle}
      disabledStyle={props.disabledStyle}
      tooltip={props.tooltip}
      onLayout={props.onLayout}
      onFileDragEnter={props.onFileDragEnter}
      onFileDragLeave={props.onFileDragLeave}
      onFileDrop={props.onFileDrop}
      onMouseEnter={props.onMouseEnter}
      onMouseMove={props.onMouseMove}
      onMouseLeave={props.onMouseLeave}
      onMouseUp={props.onMouseUp}
      onContextMenu={props.onContextMenu}
      style={[
        {
          position: "relative",
          overflow: "hidden",
          backgroundColor: palette().background,
        },
        props.style,
      ]}
    >
      <View style={{ flex: 1, position: "relative" }}>
        <NativeGhosttyTerminal
          ref={handleRef}
          class={props.terminalClass}
          style={[{ flex: 1 }, props.terminalStyle]}
          scrollback={props.scrollback}
          fontFamily={props.fontFamily}
          fontSize={activeFontSize()}
          lineHeight={activeLineHeight()}
          theme={activeTheme()}
          renderer={activeRenderer()}
          cursorStyle={props.cursorStyle}
          cursorBlink={props.cursorBlink}
          macosOptionAsAlt={props.macosOptionAsAlt}
          mouseReporting={props.mouseReporting}
          clipboardWrite={props.clipboardWrite}
          padding={props.padding}
          accessibilityLabel={props.accessibilityLabel}
          onData={(e) => {
            props.onData?.(e);
          }}
          onResize={(e) => {
            props.controller?._onResize(e.cols, e.rows);
            props.onResize?.(e);
          }}
          onTitleChange={(e) => {
            props.controller?._onTitleChange(e.title);
            props.onTitleChange?.(e);
          }}
          onPwdChange={(e) => {
            props.controller?._onPwdChange(e.pwd);
            props.onPwdChange?.(e);
          }}
          onBell={() => {
            props.controller?._onBell();
            props.onBell?.();
          }}
          onClipboardWrite={(e) => {
            props.onClipboardWrite?.(e);
          }}
          onNotification={(e) => {
            props.controller?._onNotification(e.title, e.body);
            props.onNotification?.(e);
          }}
          onProgress={(e) => {
            props.controller?._onProgress(e.state, e.progress);
            props.onProgress?.(e);
          }}
          onSelectionChange={(e) => {
            props.controller?._onSelectionChange(e.text);
            props.onSelectionChange?.(e);
          }}
          onHyperlinkClick={(e) => {
            props.onHyperlinkClick?.(e);
          }}
        />

        <If
          when={Boolean(
            props.controller &&
              props.showSearchBar !== false &&
              props.controller.searchOpen(),
          )}
        >
          <View
            style={{
              position: "absolute",
              top: 10,
              right: 12,
              zIndex: 20,
            }}
          >
            <TerminalSearchBar
              controller={props.controller!}
              theme={activeTheme()}
            />
          </View>
        </If>
      </View>

      <If
        when={
          props.showTouchBar === true ||
          (props.showTouchBar === "auto" && !platform.desktop)
        }
      >
        <TerminalTouchBar
          controller={props.controller}
          theme={activeTheme()}
          onSendKey={(data) => props.onData?.({ data })}
        />
      </If>

      <If when={Boolean(props.controller && props.showStatusBar)}>
        <TerminalStatusBar
          controller={props.controller!}
          theme={activeTheme()}
          extra={props.statusBarExtra}
        />
      </If>
    </View>
  );
}
