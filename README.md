# nsh-ghostty

Ghostty's official **`libghostty-vt` 1.0.1** terminal emulation engine for [Native Shell (NSH)](https://nsh.dev), packaged as a hybrid Rust + TSX **`nshm`** (`nsh add nsh-ghostty`) with a **2-draw-call `wgpu` GPU renderer** and multi-platform surface extensibility for **macOS, iOS, Windows, Linux, Android, Web, HarmonyOS (`nsh-platform-harmonyos`), and Mini-Programs (微信小程序 / 支付宝小程序)**.

`nsh-ghostty` gives every NSH application three complementary integration layers:

1. **`<GhosttyTerminal>` (GPU + Canvas)** — Hardware-accelerated terminal component powered by `libghostty-vt` 1.0.1 and a 2-draw-call instanced `wgpu` pipeline (Metal / Vulkan / DX12) with seamless NSH Canvas fallback (`renderer?: "auto" | "gpu" | "canvas"`). Full Ghostty fidelity: 16/256/24-bit TrueColor, all 5 underline styles (single, double, curly analytic GPU sine wave, dotted, dashed) with SGR 58 colors, CJK/emoji ZWJ grapheme alignment, Kitty keyboard protocol, SGR mouse reporting, bracketed paste, synchronized output (DEC 2026), OSC 2/7/8/9/9;4/52 events, scrollback search, text selection, binary VT snapshots, reactive `TerminalController`, and theme-matched `<TerminalSearchBar>` / `<TerminalStatusBar>`.
2. **`<GhosttyProvider>` (Drop-in for `nsh/base`)** — Zero-refactor backend provider for `nsh/base`'s built-in `<Terminal>`. Wrap any subtree in `<GhosttyProvider>` (or call `nsh_ghostty::provide_ghostty_emulator()` in Rust) and every `<Terminal>` inside it runs on `libghostty-vt` instead of the default `VtEmulator`.
3. **Cross-Platform GPU Surface Protocol (`GHFR` Binary Packets + C-ABI + WebGL 2 / Mini-Program)** — Platform-agnostic `GpuScene` IR, compact zero-JSON `GHFR` binary `GpuFramePacket` (`GhosttySession.gpuPacket()` / `controller.gpuPacket()`), global `SurfaceRegistry` (`"nsh-ghostty.surface"`), stable C-ABI (`nsh_ghostty_surface_packet_encode`), and zero-DOM pure-TypeScript `WebGL2TerminalRenderer` & `createMiniProgramTerminal` adapters. See **[docs/platform-extension.md](docs/platform-extension.md)** for full HarmonyOS and Mini-Program integration guides.

## Architecture

```
nsh.json                nshm package manifest ("nsh-ghostty" -> src/index.ts)
Cargo.toml              Rust crate registering #[native_module("nsh-ghostty/native")]
native/src/
  lib.rs                Native module registry (GhosttyTerminal, GhosttyProvider, GhosttySession, Ghostty)
  engine.rs             Persistent libghostty-vt RenderState + Arc<FrameRow> dirty-row cache (wasm32 fallback)
  painter.rs            Batched NSH Canvas Painter (merged bg spans, batched ASCII runs, grapheme wide glyphs, 5 underlines)
  component.rs          <GhosttyTerminal> NSH Rust component (GPU surface mount + Canvas fallback, IME SinkText, 80ms resize)
  emulator.rs           GhosttyEmulator implementing nsh_base::TerminalEmulator + <GhosttyProvider>
  input.rs              NSH KeyEvent -> libghostty-vt key encoder + IME SinkText helper
  theme.rs              8 built-in color themes (auto, ghostty-dark/light, tokyo-night, catppuccin-mocha, solarized, gruvbox)
  session.rs            Headless GhosttySession (incl. gpuPacket()), Ghostty module (incl. gpuBackend()), optional GhosttyPty
  gpu/
    scene.rs            Platform-agnostic GpuScene, QuadInstance, GpuGlyphRun, TerminalRendererMode, build_gpu_scene()
    packet.rs           Compact GHFR binary GpuFramePacket encoder / decoder (compiles everywhere incl. wasm32)
    registry.rs         Global SurfaceRegistry for "nsh-ghostty.surface" third-party platform nshm hosts
    shaders.rs          WGSL + GLSL ES 3.00 instanced quad (analytic curly underline) & glyph atlas shaders
    atlas.rs            Shelf-packed swash + fontdb glyph atlas with embedded 8x16 bitmap fallback
    wgpu_renderer.rs    2-draw-call wgpu Metal/Vulkan/DX12 renderer (headless RGBA + raw-window-handle surface)
    macos_surface.rs    macOS Metal surface adapter over AppKitWindowHandle
    cabi.rs             C-ABI exports for HarmonyOS XComponent / ArkTS N-API / Swift / Android JNI embedders
src/
  types.ts              Complete TypeScript definitions
  themes.ts             UI chrome palettes synchronized pixel-for-pixel with native canvas themes
  controller.ts         Reactive TerminalController + createTerminalController()
  GhosttyTerminal.tsx   Ergonomic TSX wrapper binding controller, renderer mode, search overlay, touch bar, and status bar
  TerminalSearchBar.tsx Theme-matched floating search bar overlay
  TerminalStatusBar.tsx Theme-matched status footer (title, pwd, OSC 9;4 progress, bell, grid size, renderer)
  TerminalTouchBar.tsx  Reusable mobile & touch keyboard accessory bar (ESC, TAB, sticky CTRL, ^C, arrows, scroll top/bottom)
  gpu/
    packet.ts           Zero-copy DataView GHFR GpuFramePacket decoder
    webgl2.ts           Zero-DOM WebGL 2 instanced renderer + shelf glyph atlas (Web & Mini-Programs)
    miniprogram.ts      WeChat / Alipay Mini-Program adapter (WebGL 2 preferred, 2D canvas fallback)
    index.ts            GPU TypeScript barrel exports
  index.ts              Top-level barrel exports
docs/
  platform-extension.md Multi-platform GPU extensibility guide (HarmonyOS, Mini-Programs, custom nshm hosts)
example/                Interactive cross-platform TSX demo app (pure-TS DemoShell, no PTY required) + E2E tests
examples/
  rust_terminal.rs      Standalone pure-Rust (RS) example exercising ghostty_terminal() and ghostty_provider()
  harmonyos/            HarmonyOS (nsh-platform-harmonyos) real-device showcase & performance benchmark app
```

## Installation

Requires **NSH 0.6.1+**.

```sh
nsh add nsh-ghostty                        # from crates.io
nsh add github:southorange/nsh-ghostty     # or directly from GitHub
```

For local development with `--path`:

```sh
nsh add --path ../nsh-ghostty
```

In a pure Rust NSH app (`Cargo.toml`):

```toml
[dependencies]
nsh-ghostty = "0.1"
# Optional features:
# - default = ["gpu"]       (wgpu Metal/Vulkan/DX12 renderer + swash/fontdb atlas on non-wasm32)
# - pty                     (portable-pty desktop shell integration via GhosttyPty)
# nsh-ghostty = { version = "0.1", features = ["pty"] }
# nsh-ghostty = { version = "0.1", default-features = false } # Canvas-only minimal footprint
```

## Quick Start (TSX & Rust First-Class)

Every component in `nsh-ghostty` is first-class in **both TSX and Rust** — backed by the exact same `libghostty-vt` engine and GPU/Canvas renderer.

### 1. `<GhosttyTerminal>` / `ghostty_terminal()`

**TSX:**

```tsx
import { mount, View } from "nsh";
import { createTerminalController, GhosttyTerminal } from "nsh-ghostty";

function App() {
  const controller = createTerminalController({
    theme: "tokyo-night",
    renderer: "auto", // "auto" | "gpu" | "canvas"
    fontSize: 13,
  });

  // Connect to any byte stream (WebSocket, SSH, local PTY, etc.)
  const socket = new WebSocket("wss://example.com/shell");
  socket.onmessage = (event) => controller.write(String(event.data));

  return (
    <View style={{ flex: 1 }}>
      <GhosttyTerminal
        controller={controller}
        showStatusBar
        showTouchBar="auto"
        cursorStyle="block"
        macosOptionAsAlt="left"
        onData={({ data }) => socket.send(data)}
        onResize={({ cols, rows }) =>
          socket.send(JSON.stringify({ type: "resize", cols, rows }))
        }
        onHyperlinkClick={({ url }) => console.log("Clicked link:", url)}
        style={{ flex: 1 }}
      />
    </View>
  );
}

mount(App);
```

**Rust (`use nsh_ghostty::*;`):**

```rust
use nsh_core::prelude::*;
use nsh_ghostty::*;

#[component]
pub fn NativeTerminalView() -> impl IntoElement {
    let term_ref = component_ref::<GhosttyTerminal>();

    ghostty_terminal()
        .component_ref(&term_ref)
        .theme(TerminalThemeName::TokyoNight)
        .renderer(TerminalRendererMode::Auto)
        .scrollback(10_000)
        .cursor_style(GhosttyCursorStyle::Block)
        .on_data(move |data: &SharedString| {
            // Forward bytes to your PTY / SSH stream, or echo back via Rust API:
            if let Some(api) = term_ref.api::<GhosttyTerminalApi>() {
                api.write_bytes(data.as_bytes());
            }
        })
        .on_resize(|e: &GhosttyTerminalEvent| {
            if let GhosttyTerminalEvent::Resize(cols, rows) = e {
                let _ = (cols, rows);
            }
        })
        .flex_1()
}
```

### 2. Drop-in `<GhosttyProvider>` / `ghostty_provider()` for `nsh/base`'s `<Terminal>`

**TSX:**

```tsx
import { mount } from "nsh";
import { Terminal, type TerminalRef } from "nsh/base";
import { GhosttyProvider } from "nsh-ghostty";

function App() {
  let term: TerminalRef | undefined;

  return (
    <GhosttyProvider>
      <Terminal
        ref={(r) => {
          term = r;
          term.write("\x1b[1;36mPowered by libghostty-vt!\x1b[0m\r\n");
        }}
        onData={({ data }) => term?.write(data)}
        class="flex-1 bg-card px-3 py-2"
      />
    </GhosttyProvider>
  );
}

mount(App);
```

**Rust (wrapper component or context helper):**

```rust
use nsh_core::prelude::*;
use nsh_ghostty::*;

#[component]
pub fn DropInWrapperView() -> impl IntoElement {
    // Declarative wrapper matching TSX's <GhosttyProvider>
    ghostty_provider()
        .child(nsh_base::terminal().flex_1())
}

#[component]
pub fn DropInContextView() -> impl IntoElement {
    // Or install the factory directly into the current reactive scope
    provide_ghostty_emulator();
    nsh_base::terminal().flex_1()
}
```

### 3. Headless `GhosttySession`, `GHFR` GPU Frame Packets & Mini-Programs

```ts
import {
  createMiniProgramTerminal,
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
} from "nsh-ghostty";

console.log(Ghostty.backend(), Ghostty.version(), Ghostty.gpuBackend());
console.log("Safe paste:", Ghostty.isPasteSafe("git status"));
console.log("Parsed color:", Ghostty.parseColor("rgb:1a/1b/26"));

const session = new GhosttySession(80, 24, 5000);
session.write("\x1b]2;Build Log\x07\x1b[32mPASS\x1b[0m all tests\r\n");
console.log(session.title());      // "Build Log"
console.log(session.screenText()); // "PASS all tests"

// Encode a compact binary GHFR GPU frame packet for WebGL 2 / Mini-Program / HarmonyOS
const packet = session.gpuPacket();
const scene = decodeGpuFramePacket(packet);
console.log(scene.cols, scene.rows, scene.quads.length, scene.glyphRuns.length);

// Capture and restore full binary VT state
const snap = session.snapshot();
session.reset();
session.restoreSnapshot(snap);
session.dispose();
```

## Multi-Platform GPU Extensibility (HarmonyOS & Mini-Programs)

`nsh-ghostty` separates VT emulation (`GhosttyEngine`), platform-agnostic GPU scene compilation (`GpuScene` + binary `GHFR` packets), and host GPU surface presentation (`"nsh-ghostty.surface"` + C-ABI + pure-TS WebGL 2):

- **HarmonyOS (`nsh-platform-harmonyos`)**: Plug in via either `wgpu`'s `OhosNdkWindowHandle` or ArkTS `XComponent` + OpenGL ES 3.0 (`QUAD_FRAG_GLES3` / `GLYPH_FRAG_GLES3`) pulling frames via `NshSurface.registerComponent("nsh-ghostty.surface", ...)` and `nsh_ghostty_surface_packet_encode` C-ABI.
- **Mini-Programs (微信小程序 / 支付宝小程序)**: Bind a `<canvas type="webgl2">` (or `<canvas type="2d">` fallback) to `createMiniProgramTerminal({ canvas, createOffscreenCanvas: wx.createOffscreenCanvas })` and feed `GHFR` packets streamed from `GhosttySession.gpuPacket()` or a backend WebSocket.
- **Custom `nshm` Platform Hosts**: Call `nsh_ghostty::gpu::registry::register_surface_backend(...)` and read `acquire_scene(session_id)` from your platform's `"nsh-ghostty.surface"` native component.

Read the complete integration walkthrough and architecture diagrams in **[docs/platform-extension.md](docs/platform-extension.md)**.

## API Reference

### `<GhosttyTerminal>` Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `controller` | `TerminalController` | — | Reactive controller syncing events into signals and forwarding imperative methods. |
| `renderer` | `TerminalRendererMode` | `"auto"` | `"auto"` (GPU surface when registered, else Canvas), `"gpu"`, or `"canvas"`. |
| `showSearchBar` | `boolean` | `true` | Renders `<TerminalSearchBar>` overlay automatically when `controller.searchOpen()` is `true`. |
| `showStatusBar` | `boolean` | `false` | Renders `<TerminalStatusBar>` footer below the viewport when `controller` is provided. |
| `showTouchBar` | `boolean \| "auto"` | `false` | Renders `<TerminalTouchBar>` mobile accessory keys (`ESC`, `TAB`, sticky `CTRL`, arrows, scroll top/bottom); `"auto"` enables on touch/mobile platforms. |
| `statusBarExtra` | `JSX.Element` | — | Optional extra element displayed in the right cluster of `<TerminalStatusBar>`. |
| `scrollback` | `number` | `10000` | Maximum off-screen scrollback lines retained. |
| `fontFamily` | `string \| null` | system mono | Monospace font family used by the renderer. |
| `fontSize` | `number` | `13` | Font size in points (falls back to `controller.fontSize()`). |
| `lineHeight` | `number` | `18` | Row height in points (auto-derived when zooming via controller). |
| `theme` | `TerminalThemeName` | `"auto"` | `"auto"`, `"ghostty-dark"`, `"ghostty-light"`, `"tokyo-night"`, `"catppuccin-mocha"`, `"solarized-dark"`, `"solarized-light"`, or `"gruvbox-dark"`. |
| `cursorStyle` | `CursorStyle` | `"block"` | `"block"`, `"bar"`, `"underline"`, or `"hollow"`. |
| `cursorBlink` | `boolean` | `false` | Enables 530ms cursor blink while focused. |
| `macosOptionAsAlt` | `OptionAsAltMode` | `"false"` | `"false"`, `"true"`, `"left"`, or `"right"`. |
| `mouseReporting` | `boolean` | `true` | Enables VT mouse tracking protocols (X10 / SGR 1006 / button-event / any-event). |
| `clipboardWrite` | `boolean` | `true` | Allows OSC 52 clipboard write events. |
| `padding` | `number` | `8` | Inner viewport padding in points. |
| `accessibilityLabel` | `string \| null` | — | Screen-reader label. |
| `style`, `class`, `testID`, `ref` | standard NSH props | — | Container layout styling, testing ID, and native ref callback. |

### Events

| Event | Payload | Description |
| --- | --- | --- |
| `onData` | `{ data: string }` | Encoded keystrokes, paste payloads, mouse reports, focus events, and VT device replies. |
| `onResize` | `{ cols: number; rows: number }` | Grid cell dimensions changed (immediate on first layout, 80ms debounced on drag). |
| `onTitleChange` | `{ title: string }` | Window title changed via OSC 0 / OSC 2. |
| `onPwdChange` | `{ pwd: string }` | Working directory updated via OSC 7. |
| `onBell` | `()` | Terminal bell (`0x07`) triggered. |
| `onClipboardWrite` | `{ text: string }` | Application wrote clipboard text via OSC 52. |
| `onNotification` | `{ title: string; body: string }` | Application sent desktop notification via OSC 9 / OSC 777. |
| `onProgress` | `{ state: string; progress: number }` | Progress state updated via OSC 9;4 (`progress === -1` when indeterminate/omitted). |
| `onSelectionChange` | `{ text: string }` | Active text selection updated or cleared. |
| `onHyperlinkClick` | `{ url: string }` | User Cmd/Ctrl+clicked an OSC 8 hyperlink. |

### Ref & `TerminalController`

**Reactive signals on `TerminalController`:**
`title()`, `pwd()`, `size()`, `bellCount()`, `progress()`, `selection()`, `lastNotification()`, `searchOpen()`, `searchQuery()`, `searchMatches()`, `theme()`, `renderer()`, `fontSize()`, `lineHeight()`.

**Imperative methods (on both `GhosttyTerminalRef` and `TerminalController`):**
`write(data)`, `writeRaw(bytes)` (`writeBytes(bytes)` on controller), `reset()`, `clearScrollback()`, `focus()`, `blur()`, `paste(text)`, `scrollLines(delta)`, `scrollToTop()`, `scrollToBottom()`, `search(query)` → `Promise<number>`, `findNext()` → `Promise<boolean>`, `findPrev()` → `Promise<boolean>`, `clearSearch()`, `selectAll()`, `clearSelection()`, `selectionText()` → `Promise<string>`, `screenText()` → `Promise<string>`, `text()` → `Promise<string>`, `snapshot()` → `Promise<Uint8Array>`, `restoreSnapshot(data)` → `Promise<boolean>`, `gpuPacket()` → `Promise<Uint8Array>`, `sessionId()` → `Promise<number>`, `rendererBackend()` → `Promise<string>`.

**Additional async getters on `GhosttyTerminalRef`:**
`title()` → `Promise<string>`, `pwd()` → `Promise<string>`, `cols()` → `Promise<number>`, `rows()` → `Promise<number>`, `isAlternateScreen()` → `Promise<boolean>`, `isMouseTracking()` → `Promise<boolean>`.

**Controller-only convenience helpers:**
`openSearch(initialQuery?)`, `closeSearch()`, `setTheme(theme)`, `setRenderer(mode)`, `setFontSize(size)`, `zoomIn(step?)`, `zoomOut(step?)`, `resetZoom()`.

## Comparison vs Built-in `VtEmulator`

| Capability | `nsh/base` (`VtEmulator`) | `nsh-ghostty` (`libghostty-vt` 1.0.1) |
| --- | --- | --- |
| 16 / 256 / 24-bit TrueColor | Yes | Yes |
| Underline styles (`4:1`..`4:5`) & SGR 58 color | Single only | Single, Double, Curly (analytic GPU wave), Dotted, Dashed + custom color |
| Resize line reflow (wrap & unwrap) | Basic | Full Ghostty reflow engine |
| Wide CJK & emoji ZWJ grapheme clusters | Basic | Full Unicode grapheme cluster & spacer handling |
| Kitty Keyboard Protocol (`CSI > u`) | No | Yes (native `ghostty_vt::key::Encoder`) |
| SGR Mouse Reporting (`?1000..1006h`) | No | Yes (native `ghostty_vt::mouse::Encoder`) |
| Synchronized Output (DEC 2026) | No | Yes (frame hold & flush) |
| OSC 7 (PWD), OSC 8 (Hyperlinks), OSC 9;4 (Progress), OSC 9/777 (Notifications), OSC 52 (Clipboard) | OSC 0/2 only | Full support with typed NSH events |
| Full scrollback search & highlights | No | Yes (`search`, `findNext`, `findPrev`) |
| Binary state snapshots (`snapshot` / `restoreSnapshot`) | No | Yes |
| 2-draw-call `wgpu` GPU renderer & `GHFR` binary GPU packets | Virtualized text rows | Yes (Metal/Vulkan/DX12, WebGL 2, HarmonyOS GLES 3, Canvas fallback) |
| Drop-in `<Terminal>` compatibility | Native | Via `<GhosttyProvider>` |

## Multi-Platform Support

| Platform | VT Backend | GPU / Renderer Path | Notes |
| --- | --- | --- | --- |
| **macOS** (Apple Silicon & Intel) | `libghostty-vt` 1.0.1 (prebuilt XCFramework) | `wgpu` Metal (2 draw calls) + NSH Canvas fallback | Zero-setup build; full IME, Option-as-Alt, optional `pty` feature |
| **iOS** | `libghostty-vt` 1.0.1 (prebuilt XCFramework) | `wgpu` Metal / NSH Canvas | Touch & software keyboard support via hidden IME sink |
| **Windows** | `libghostty-vt` 1.0.1 | `wgpu` DX12 / Vulkan + NSH Canvas | Prebuilt GNU archive or Zig source build; optional `pty` feature |
| **Linux** | `libghostty-vt` 1.0.1 | `wgpu` Vulkan + NSH Canvas | Built via `ghostty-vt` crate; optional `pty` feature |
| **Android** | `vte-fallback` (pure Rust; or `libghostty-vt` via Zig) | `wgpu` Vulkan (`ANativeWindow`) + NSH Canvas | Touch, `<TerminalTouchBar>` & IME composition support |
| **HarmonyOS** (`nsh-platform-harmonyos`) | `vte-fallback` (pure Rust) + C-ABI | `wgpu` `OhosNdkWindowHandle` or `XComponent` GLES 3 (`GHFR`) | Plugs into `NshSurface.registerComponent("nsh-ghostty.surface", ...)` |
| **Mini-Programs** (微信 / 支付宝) | Remote `GhosttySession.gpuPacket()` or WASM | `createMiniProgramTerminal` (`WebGL2TerminalRenderer` + 2D fallback) | Zero DOM globals; uses `wx.createOffscreenCanvas` |
| **Web (`wasm32-unknown-unknown`)** | Automatic `VtEmulator` fallback | `WebGL2TerminalRenderer` / NSH Web Canvas | Zero native-only symbol leakage; full TSX + `GHFR` compatibility |

## Development & Testing

```sh
# Rust unit, export, GPU (real Metal offscreen render), headless, regression & perf suites
cargo test
cargo test --test gpu -- --nocapture
cargo test --test perf -- --nocapture
cargo check --examples
cargo run --example rust_terminal

# Minimal Canvas-only build (without wgpu)
cargo test --no-default-features

# Optional desktop PTY support
cargo test --features pty

# Static analysis & formatting
cargo clippy --all-targets -- -D warnings
cargo fmt --check

# WebAssembly multi-platform check
cargo check --target wasm32-unknown-unknown

# NSH TSX type-check (generates .nsh/types/nsh-ghostty/native.d.ts) & E2E tests
nsh check example
nsh test example

# Run the interactive showcase app locally
nsh run example
```

## License

[Apache License 2.0](LICENSE)
