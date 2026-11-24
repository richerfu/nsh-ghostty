import type { ComponentHostProps, JSX, StyleProp, ViewRef, ViewStyle } from "nsh";
import type { TerminalController } from "./controller";
import type { TerminalRendererMode } from "./gpu/packet";

export type { TerminalRendererMode };

/** Built-in Ghostty terminal color theme presets. */
export type TerminalThemeName =
  | "auto"
  | "ghostty-dark"
  | "ghostty-light"
  | "tokyo-night"
  | "catppuccin-mocha"
  | "solarized-dark"
  | "solarized-light"
  | "gruvbox-dark";

/** Concrete (non-auto) terminal theme preset identifier. */
export type ResolvedTerminalThemeName = Exclude<TerminalThemeName, "auto">;

/** Terminal cursor shape. */
export type CursorStyle = "block" | "bar" | "underline" | "hollow";

/** How the macOS Option key behaves as Alt/Meta. */
export type OptionAsAltMode = "false" | "true" | "left" | "right";

/** Terminal grid dimensions in character cells. */
export interface TerminalSize {
  cols: number;
  rows: number;
}

/** Progress bar state reported via OSC 9;4 (ConEmu / Ghostty progress sequences). */
export interface TerminalProgress {
  /** Progress state string (e.g. `"normal"`, `"error"`, `"indeterminate"`, `"paused"`, `"remove"`). */
  state: string;
  /** Progress percentage `0..100`, or `-1` when omitted / indeterminate. */
  progress: number;
}

/** Desktop / terminal notification payload reported via OSC 9 / OSC 777. */
export interface TerminalNotification {
  title: string;
  body: string;
}

/** UI chrome color tokens matching a native terminal canvas theme. */
export interface TerminalThemePreset {
  id: ResolvedTerminalThemeName;
  name: string;
  mode: "dark" | "light";
  background: string;
  foreground: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  muted: string;
  accent: string;
  accentText: string;
  cursor: string;
  selection: string;
  searchMatch: string;
  searchActive: string;
  danger: string;
  warning: string;
  success: string;
}

/** Payload for `onData`: bytes encoded as UTF-8 text to write to the PTY / remote session. */
export interface TerminalDataEvent {
  data: string;
}

/** Payload for `onResize`: updated grid dimensions in columns and rows. */
export interface TerminalResizeEvent {
  cols: number;
  rows: number;
}

/** Payload for `onTitleChange`: terminal window title set via OSC 0 / OSC 2. */
export interface TerminalTitleEvent {
  title: string;
}

/** Payload for `onPwdChange`: working directory set via OSC 7. */
export interface TerminalPwdEvent {
  pwd: string;
}

/** Payload for `onClipboardWrite`: text written via OSC 52. */
export interface TerminalClipboardWriteEvent {
  text: string;
}

/** Payload for `onNotification`: notification emitted via OSC 9 / OSC 777. */
export interface TerminalNotificationEvent {
  title: string;
  body: string;
}

/** Payload for `onProgress`: progress bar update emitted via OSC 9;4. */
export interface TerminalProgressEvent {
  state: string;
  progress: number;
}

/** Payload for `onSelectionChange`: currently selected text (empty string when cleared). */
export interface TerminalSelectionChangeEvent {
  text: string;
}

/** Payload for `onHyperlinkClick`: URL activated via Cmd/Ctrl+click on an OSC 8 hyperlink. */
export interface TerminalHyperlinkClickEvent {
  url: string;
}

/** Imperative ref handle exposed by the native `<GhosttyTerminal>` component. */
export interface GhosttyTerminalRef {
  /** Underlying NSH host view node. */
  readonly node: ViewRef;
  /** Feeds UTF-8 text / VT sequences into the terminal emulator. */
  write(data: string): void;
  /** Feeds raw bytes (arbitrary chunk boundaries) into the terminal emulator. */
  writeRaw(bytes: Uint8Array): void;
  /** Performs a full terminal reset (RIS), clearing screen, scrollback, and modes. */
  reset(): void;
  /** Clears only scrollback history while keeping the active screen. */
  clearScrollback(): void;
  /** Moves keyboard focus into the terminal. */
  focus(): void;
  /** Releases keyboard focus from the terminal. */
  blur(): void;
  /** Pastes text into the terminal (honoring bracketed paste mode 2004). */
  paste(text: string): void;
  /** Scrolls the viewport by `delta` lines (negative = up into history, positive = down). */
  scrollLines(delta: number): void;
  /** Scrolls viewport to the top of scrollback history. */
  scrollToTop(): void;
  /** Scrolls viewport to the live bottom row. */
  scrollToBottom(): void;
  /** Searches scrollback + screen for `query`; resolves with total match count. */
  search(query: string): Promise<number>;
  /** Advances to the next search match; resolves `true` if a match exists. */
  findNext(): Promise<boolean>;
  /** Moves to the previous search match; resolves `true` if a match exists. */
  findPrev(): Promise<boolean>;
  /** Clears active search query and highlights. */
  clearSearch(): void;
  /** Selects all visible and scrollback text. */
  selectAll(): void;
  /** Clears any active text selection. */
  clearSelection(): void;
  /** Resolves with the currently selected text (or empty string). */
  selectionText(): Promise<string>;
  /** Resolves with the text of the active visible screen. */
  screenText(): Promise<string>;
  /** Resolves with the full text across scrollback and active screen. */
  text(): Promise<string>;
  /** Resolves with the current terminal title. */
  title(): Promise<string>;
  /** Resolves with the current working directory reported via OSC 7. */
  pwd(): Promise<string>;
  /** Resolves with the current column count. */
  cols(): Promise<number>;
  /** Resolves with the current row count. */
  rows(): Promise<number>;
  /** Resolves `true` while the alternate screen buffer (`?1049h`) is active. */
  isAlternateScreen(): Promise<boolean>;
  /** Resolves `true` while any mouse tracking mode is active. */
  isMouseTracking(): Promise<boolean>;
  /** Captures a binary VT state snapshot of the terminal. */
  snapshot(): Promise<Uint8Array>;
  /** Restores a previously captured binary VT state snapshot. */
  restoreSnapshot(data: Uint8Array): Promise<boolean>;
  /** Encodes the current rendered terminal frame as a binary `GHFR` GPU frame packet. */
  gpuPacket(): Promise<Uint8Array>;
  /** Resolves with the globally unique `SurfaceRegistry` session ID for native GPU surfaces. */
  sessionId(): Promise<number>;
  /** Resolves with the active renderer backend label (e.g. `"wgpu-metal (...)"` or `"nsh-canvas"`). */
  rendererBackend(): Promise<string>;
}

/** Alias matching the native module's generated ref interface. */
export type NativeGhosttyTerminalRef = GhosttyTerminalRef;

/** Configuration options for `createTerminalController()`. */
export interface TerminalControllerOptions {
  /** Initial terminal color theme (default `"auto"`). */
  theme?: TerminalThemeName;
  /** Initial rendering backend mode (default `"auto"`). */
  renderer?: TerminalRendererMode;
  /** Initial font size in points (default `13`). */
  fontSize?: number;
  /** Minimum allowed font size when zooming out (default `9`). */
  minFontSize?: number;
  /** Maximum allowed font size when zooming in (default `28`). */
  maxFontSize?: number;
}

/** Props for the high-level `<GhosttyTerminal>` TSX component. */
export interface GhosttyTerminalProps extends Omit<ComponentHostProps, "ref"> {
  /** Optional reactive controller syncing events and forwarding imperative calls. */
  controller?: TerminalController;
  /** Imperative ref to the underlying native `<GhosttyTerminal>` instance. */
  ref?: GhosttyTerminalRef | ((ref: GhosttyTerminalRef) => void);
  /** Show built-in floating `<TerminalSearchBar>` overlay when `controller.searchOpen()` is true (default `true`). */
  showSearchBar?: boolean;
  /** Show built-in theme-matched `<TerminalStatusBar>` footer below the canvas (default `false`). */
  showStatusBar?: boolean;
  /** Show built-in mobile `<TerminalTouchBar>` accessory keys (`true`, `false`, or `"auto"` for touch/mobile devices; default `false`). */
  showTouchBar?: boolean | "auto";
  /** Optional extra element rendered on the right side of the built-in status bar. */
  statusBarExtra?: JSX.Element;
  /** Optional style applied directly to the inner native terminal canvas view. */
  terminalStyle?: StyleProp<ViewStyle>;
  /** Optional Tailwind classes applied directly to the inner native terminal canvas view. */
  terminalClass?: string;
  /** Maximum scrollback lines retained off-screen (default `10000`). */
  scrollback?: number;
  /** Monospace font family name (defaults to platform monospace). */
  fontFamily?: string | null;
  /** Font size in points (default `13`, or `controller.fontSize()`). */
  fontSize?: number;
  /** Row height in points (default `18`, or derived from `controller.fontSize()`). */
  lineHeight?: number;
  /** Terminal color preset (default `"auto"`, or `controller.theme()`). */
  theme?: TerminalThemeName;
  /** Rendering backend mode: `"auto"` (GPU when available), `"gpu"`, or `"canvas"` (default `"auto"`). */
  renderer?: TerminalRendererMode;
  /** Default cursor shape (default `"block"`). */
  cursorStyle?: CursorStyle;
  /** Whether the focused cursor blinks (default `false`). */
  cursorBlink?: boolean;
  /** How macOS Option acts as Alt/Meta (default `"false"`). */
  macosOptionAsAlt?: OptionAsAltMode;
  /** Enable VT mouse reporting when requested by applications (default `true`). */
  mouseReporting?: boolean;
  /** Allow applications to write clipboard data via OSC 52 (default `true`). */
  clipboardWrite?: boolean;
  /** Inner canvas padding in points (default `8`). */
  padding?: number;
  /** Accessibility label announced by screen readers. */
  accessibilityLabel?: string | null;
  /** Emitted when keyboard/mouse/paste input or VT device query replies produce bytes for the backend. */
  onData?: (event: TerminalDataEvent) => void;
  /** Emitted when the cell grid size changes (immediately on first layout, debounced during drags). */
  onResize?: (event: TerminalResizeEvent) => void;
  /** Emitted when the program updates the title via OSC 0 / OSC 2. */
  onTitleChange?: (event: TerminalTitleEvent) => void;
  /** Emitted when the program updates the working directory via OSC 7. */
  onPwdChange?: (event: TerminalPwdEvent) => void;
  /** Emitted when the program triggers BEL (`0x07`). */
  onBell?: () => void;
  /** Emitted when the program writes clipboard text via OSC 52. */
  onClipboardWrite?: (event: TerminalClipboardWriteEvent) => void;
  /** Emitted when the program posts a notification via OSC 9 / OSC 777. */
  onNotification?: (event: TerminalNotificationEvent) => void;
  /** Emitted when the program updates progress via OSC 9;4. */
  onProgress?: (event: TerminalProgressEvent) => void;
  /** Emitted when the user selection changes. */
  onSelectionChange?: (event: TerminalSelectionChangeEvent) => void;
  /** Emitted when the user Cmd/Ctrl+clicks an OSC 8 hyperlink. */
  onHyperlinkClick?: (event: TerminalHyperlinkClickEvent) => void;
}

/** Props for `<TerminalSearchBar>`. */
export interface TerminalSearchBarProps {
  /** Controller managing search state and native terminal forwarding. */
  controller: TerminalController;
  /** Optional theme override; defaults to `controller.theme()`. */
  theme?: TerminalThemeName;
  /** Optional container style overrides. */
  style?: StyleProp<ViewStyle>;
  /** Optional test identifier (defaults to `"terminal-search-bar"`). */
  testID?: string;
}

/** Props for `<TerminalStatusBar>`. */
export interface TerminalStatusBarProps {
  /** Controller supplying reactive terminal metadata. */
  controller: TerminalController;
  /** Optional theme override; defaults to `controller.theme()`. */
  theme?: TerminalThemeName;
  /** Optional container style overrides. */
  style?: StyleProp<ViewStyle>;
  /** Optional extra element placed in the right status cluster. */
  extra?: JSX.Element;
  /** Optional test identifier (defaults to `"terminal-status-bar"`). */
  testID?: string;
}

/** Props for `<TerminalTouchBar>`. */
export interface TerminalTouchBarProps {
  /** Callback receiving encoded VT key sequences (`ESC`, `TAB`, arrows, `Ctrl` combos). */
  onSendKey: (sequence: string) => void;
  /** Optional controller for theme synchronization, focus restoration, and scroll top/bottom shortcuts. */
  controller?: TerminalController;
  /** Optional theme override; defaults to `controller.theme()` or `"auto"`. */
  theme?: TerminalThemeName;
  /** Optional container style overrides. */
  style?: StyleProp<ViewStyle>;
  /** Optional test identifier (defaults to `"terminal-touch-bar"`). */
  testID?: string;
}
