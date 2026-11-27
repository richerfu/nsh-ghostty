# nsh-ghostty

[English](README.md) | [简体中文](README.zh-CN.md)

[![CI](https://github.com/richerfu/nsh-ghostty/actions/workflows/ci.yml/badge.svg)](https://github.com/richerfu/nsh-ghostty/actions/workflows/ci.yml)
[![NSH](https://img.shields.io/badge/NSH-0.7%2B-61afef)](https://nsh.dev)
[![libghostty-vt](https://img.shields.io/badge/libghostty--vt-1.0.1-7aa2f7)](https://ghostty.org)
[![License](https://img.shields.io/badge/license-Apache--2.0-9ece6a)](LICENSE)

Ghostty's official **`libghostty-vt` 1.0.1** terminal emulation engine for [Native Shell (NSH 0.7+)](https://nsh.dev), packaged as a first-class **Rust + TSX hybrid `nshm`** with a **120Hz `wgpu` GPU renderer**, Color Emoji RGBA atlas, OpenType programming ligatures, 3-layer Kitty Graphics inline images, OSC 133 semantic prompts, auto URL & file-path detection, custom runtime themes, custom WGSL post-process shaders, and multi-platform surface extensibility across **macOS (incl. standalone Real-TTY Metal app `examples/macos/`), iOS, Windows, Linux, Android, HarmonyOS (zero-glue pure-Rust `nsh-platform-harmonyos` 120Hz GPU surface — verified 119.8 FPS Pure-Rust GPU & 119.4 FPS Cached ArkUI Canvas on Maleoon 916), WeChat/Alipay Mini-Programs (WebGL 2), and Web (`ghostty-vt.wasm` + WebGL 2)**.

---

## Highlights

- **First-Class Rust (`RS`) & TSX**: Identical capabilities via `ghostty_terminal()` / `ghostty_provider()` in Rust and `<GhosttyTerminal>` / `<GhosttyProvider>` in TSX.
- **120Hz Instanced `wgpu` GPU Pipeline**: 2–3 draw calls/frame (Pass 1 instanced quads with analytic GPU sine-wave curly underlines, Pass 2 dual-channel `R8Unorm` alpha + `Rgba8Unorm` Color Emoji atlas with `swash` OpenType ligatures & perceptual sRGB blending, Pass 3 Kitty Graphics Z-ordered inline images, plus optional fullscreen custom WGSL post-process shader pass), alongside NSH's batched Canvas renderer (`renderer?: "auto" | "gpu" | "canvas"`).
- **Zero-Glue Pure-Rust HarmonyOS 120Hz Integration**: On `target_env = "ohos"`, `native/src/gpu/ohos_host.rs` registers `"nsh-ghostty.surface"` directly with `nsh-platform-harmonyos`'s `register_gpu_surface` extension point inside `#[native_module("nsh-ghostty/native")]` — zero C files, zero ArkTS `BuilderNode` wrappers, zero `dlsym` shims, zero extra `.so` libraries, and zero post-build project patching.
- **Standalone macOS Real-TTY Metal App (`examples/macos/`)**: Ready-to-package desktop terminal app combining `GhosttyPty` (real login shell via `portable-pty`) with Apple Metal via `#[native_components(macos)]` (`PlatformSurface::attach_macos_ns_view`), built with `nsh package examples/macos --target macos`.
- **Complete Modern VT Fidelity**: 16/256/24-bit TrueColor, all 5 underline styles (`4:1`–`4:5`) + SGR 58 color, CJK/ZWJ grapheme cluster alignment, resize reflow, Kitty Keyboard Protocol (`CSI > u`), SGR mouse reporting, bracketed paste, focus reporting (mode 1004), DEC 2026 synchronized output, OSC 2/7/8/9/9;4/52 (read & write)/133/777, full scrollback search, interactive scrollbar drag, right-click `<TerminalContextMenu>`, mobile `<TerminalTouchBar>`, and CRC-protected binary VT snapshots.
- **Zero-Refactor Drop-In Provider**: Wrap `nsh/base`'s built-in `<Terminal>` in `<GhosttyProvider>` (or `ghostty_provider()` / `provide_ghostty_emulator()` in Rust) to upgrade any existing NSH terminal to `libghostty-vt`.
- **Universal Surface Protocol (`GHFR v2` + C-ABI + WASM + Mini-Program)**: Compact binary `GHFR v2` GPU frame packets (`GhosttySession.gpuPacket()`), platform-agnostic C-ABI (`nsh_ghostty_surface_packet_encode` / `nsh_ghostty_surface_revision` / `nsh_ghostty_surface_register_backend`) for iOS Swift / Android JNI / custom embedders, pure-TS WebGL 2 renderer (`src/gpu/` & `examples/miniprogram/`), and official `ghostty-vt.wasm` loader (`src/wasm/ghosttyWasm.ts`).

---

## Architecture

```mermaid
flowchart LR
  VT["GhosttyEngine<br/>(libghostty-vt 1.0.1)"] -->|"Arc&lt;FrameRow&gt; dirty cache<br/>+ Kitty Graphics + OSC 133"| FRAME["TerminalFrame"]
  FRAME -->|"build_gpu_scene()<br/>strictly O(viewport)"| SCENE["GpuScene IR<br/>(Quads + GlyphRuns + Images + WGSL)"]
  FRAME -->|"NSH Canvas"| CANVAS["NSH Batched Canvas Painter<br/>(119.4 FPS Cached OHOS Canvas)"]
  SCENE -->|"PlatformSurface (2-3 draws/frame)"| WGPU["wgpu 29 Renderer<br/>(Metal / Vulkan / DX12 / GLES)"]
  SCENE -->|"ohos_host.rs -> register_gpu_surface<br/>(Zero C/ArkTS)"| HMOS["HarmonyOS 120Hz XComponent<br/>(119.8 FPS Maleoon 916)"]
  SCENE -->|"GHFR v2 binary packet"| MP["WebGL 2 / Mini-Program<br/>(src/gpu/ + examples/miniprogram/)"]
  WASM["Official ghostty-vt.wasm<br/>(src/wasm/ghosttyWasm.ts)"] --> MP
```

### Repository Layout

```text
nsh.json                        nshm manifest ("nsh-ghostty" -> src/index.ts, nsh >=0.7.0)
Cargo.toml                      Rust crate registering #[native_module("nsh-ghostty/native")]
LICENSE / NOTICE / THIRD_PARTY_LICENSES.md
native/src/
  lib.rs                        Crate root re-exports & #[native_module("nsh-ghostty/native")]
  engine.rs                     libghostty-vt 1.0.1 + RowId Arc<FrameRow> cache, Kitty Graphics, OSC 133, auto links, OSC 52
  painter.rs                    Batched NSH Canvas Painter (5 underlines, OSC 133 gutter, hover links, inline images)
  component.rs                  <GhosttyTerminal> / ghostty_terminal() (GPU surface + Canvas, IME, scrollbar drag, touch)
  emulator.rs                   GhosttyEmulator implementing nsh_base::TerminalEmulator + <GhosttyProvider>
  input.rs                      NSH KeyEvent -> Kitty/xterm key encoder + IME SinkText helper
  theme.rs                      8 built-in themes + CustomThemePatch runtime JSON overrides
  session.rs                    GhosttySession, Ghostty (incl. capabilities()), optional GhosttyPty (feature = "pty")
  gpu/                          scene.rs, packet.rs (strict GHFR v2), registry.rs, shaders.rs, atlas.rs (R8+RGBA8),
                                shaper.rs (swash ligatures), wgpu_renderer.rs (4-pass perceptual sRGB + WGSL post-process),
                                surfaces.rs (unified all-6-OS handles), ohos_host.rs (pure-Rust HarmonyOS GPU surface),
                                cabi.rs (platform-agnostic GHFR v2 C-ABI)
src/
  types.ts / themes.ts          Complete TS types & pixel-matched UI chrome palettes
  controller.ts                 Reactive TerminalController + createTerminalController()
  GhosttyTerminal.tsx           TSX component binding controller, search, context menu, touch bar & status bar
  TerminalSearchBar.tsx         Theme-matched floating search overlay
  TerminalStatusBar.tsx         Theme-matched status bar (title, pwd, OSC 9;4 progress, bell, grid, renderer)
  TerminalTouchBar.tsx          Mobile accessory keys (ESC, TAB, sticky CTRL, ^C, arrows, scroll top/bottom)
  TerminalContextMenu.tsx       Ready-to-use right-click context menu & action builder
  gpu/                          Zero-copy strict GHFR v2 decoder, WebGL2TerminalRenderer, MiniProgramTerminalAdapter (WebGL 2)
  wasm/ghosttyWasm.ts           Official ghostty-vt.wasm loader & GhosttyWasmSession (libghostty-vt 1.0.1 C/WASM ABI)
  index.ts                      Top-level barrel exports
scripts/                        build-libghostty-ohos.sh & build-libghostty-android.sh (Zig 0.17 cross-compile)
docs/platform-extension.md      HarmonyOS, macOS Metal, Mini-Program, WebGL 2 & custom nshm surface integration guide
example/                        Cross-platform TSX showcase app (pure-TS DemoShell) + E2E test suite
examples/rust_terminal.rs       Standalone pure-Rust (RS) example exercising ghostty_terminal() & ghostty_provider()
examples/macos/                 Standalone macOS Real-TTY Metal app (GhosttyPty + #[native_components(macos)] + nsh package)
examples/harmonyos/             Zero-glue HarmonyOS 120Hz Maleoon 916 real-device showcase & dual-path benchmark app
examples/miniprogram/           Ready-to-import WeChat Mini-Program GHFR v2 WebGL 2 GPU demo
```

---

## Installation

Requires **NSH 0.7.0+**.

```sh
nsh add nsh-ghostty                            # from crates.io
nsh add github:richerfu/nsh-ghostty            # directly from GitHub
nsh add --path ../nsh-ghostty                  # local checkout
```

In a pure Rust NSH app (`Cargo.toml`):

```toml
[dependencies]
nsh-ghostty = "0.1"
# Features:
#   default = ["gpu"]   # wgpu 29 Metal/Vulkan/DX12/GLES + swash ligatures + Color Emoji atlas
#   pty                 # portable-pty non-blocking desktop PTY handle (GhosttyPty)
# nsh-ghostty = { version = "0.1", features = ["pty"] }
# nsh-ghostty = { version = "0.1", default-features = false } # minimal Canvas-only build
```

---

## Quick Start (TSX & Rust First-Class)

### 1. `<GhosttyTerminal>` / `ghostty_terminal()`

**TSX:**

```tsx
import { mount, View } from "nsh";
import { createTerminalController, GhosttyTerminal } from "nsh-ghostty";

function App() {
  const controller = createTerminalController({
    theme: "tokyo-night",
    renderer: "auto", // "auto" | "gpu" | "canvas"
    ligatures: true,
    fontSize: 13,
  });

  const socket = new WebSocket("wss://example.com/shell");
  socket.onmessage = (event) => controller.write(String(event.data));

  return (
    <View style={{ flex: 1 }}>
      <GhosttyTerminal
        controller={controller}
        showStatusBar
        showContextMenu
        showTouchBar="auto"
        autoDetectLinks
        clipboardRead
        cursorStyle="block"
        macosOptionAsAlt="left"
        onData={({ data }) => socket.send(data)}
        onResize={({ cols, rows }) =>
          socket.send(JSON.stringify({ type: "resize", cols, rows }))
        }
        onClipboardRead={() => controller.replyClipboardRead("clipboard text")}
        onHyperlinkClick={({ url }) => console.log("Open:", url)}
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
        .ligatures(true)
        .auto_detect_links(true)
        .scrollback(10_000)
        .cursor_style(GhosttyCursorStyle::Block)
        .on_data(move |data: &SharedString| {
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

**Rust:**

```rust
use nsh_core::prelude::*;
use nsh_ghostty::*;

#[component]
pub fn DropInWrapperView() -> impl IntoElement {
    ghostty_provider().child(nsh_base::terminal().flex_1())
}

#[component]
pub fn DropInContextView() -> impl IntoElement {
    provide_ghostty_emulator();
    nsh_base::terminal().flex_1()
}
```

### 3. Headless `GhosttySession`, `GHFR v2` GPU Packets & Official `ghostty-vt.wasm`

```ts
import {
  createGhosttyWasmSession,
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
} from "nsh-ghostty";

console.log(Ghostty.capabilities());

const session = new GhosttySession(80, 24, 5000);
session.setCustomTheme(JSON.stringify({ background: "#1b1433", cursor: "#ff7edb" }));
session.write("\x1b]133;A\x07$ \x1b]133;B\x07test\r\n\x1b]133;C\x07https://ghostty.org\r\n\x1b]133;D;0\x07");

const packet = session.gpuPacket(); // Strict GHFR v2 binary Uint8Array
const scene = decodeGpuFramePacket(packet);
session.dispose();

// Browser / WebAssembly: load official ghostty-vt.wasm (libghostty-vt 1.0.1 C/WASM ABI)
const wasmSession = await createGhosttyWasmSession("/ghostty-vt.wasm", 80, 24);
wasmSession.write("Hello from WebAssembly!\r\n");
wasmSession.dispose();
```

### 4. Standalone macOS Real-TTY Metal App (`examples/macos/`)

Build and launch a native macOS terminal app backed by a real local shell (`GhosttyPty` / `$SHELL`) and Apple Metal (`#[native_components(macos)]` + `PlatformSurface::attach_macos_ns_view`):

```sh
nsh check examples/macos && nsh test examples/macos/App.test.tsx
nsh package examples/macos --target macos
open "examples/macos/.nsh/out/Ghostty NSH.app"
```

---

## Feature Matrix

| Capability | `nsh/base` (`VtEmulator`) | `nsh-ghostty` (`libghostty-vt` 1.0.1) |
| --- | --- | --- |
| 16 / 256 / 24-bit TrueColor | Yes | Yes |
| Underline styles (`4:1`–`4:5`) & SGR 58 color | Single only | Single, Double, Curly (analytic GPU sine wave), Dotted, Dashed + custom color |
| Color Emoji (`🎨🚀🔥`) | Platform text | Dual-atlas (`R8Unorm` + `Rgba8Unorm` Color Emoji) in GPU + Canvas |
| OpenType Ligatures (`-> => != ===`) | No | `swash::shape::ShapeContext` with bounded 4096-entry LRU cache |
| Kitty Graphics Protocol (inline images) | No | Full 3-layer Z-ordered GPU textures (`BelowBackground` / `BelowText` / `AboveText`) + Canvas + `GHFR v2` |
| OSC 133 Semantic Prompts | No | Gutter markers, `jumpToPrevPrompt()`, `jumpToNextPrompt()`, `selectCommandOutput()` |
| Auto URL & File-Path Links | No | Hover underline + Cmd/Ctrl+click for OSC 8, `https://`, `file://`, `path:line:col` |
| Custom Runtime Themes & Post-Process Shaders | Static tokens | Runtime JSON theme patches (`customTheme`) + custom WGSL fragment shaders (`postProcessShader` / adaptive CRT) |
| Kitty Keyboard Protocol (`CSI > u`) & SGR Mouse | No | Native `libghostty-vt` key & mouse encoders |
| OSC 2 / 7 / 8 / 9 / 9;4 / 52 (Write & Read) / 777 | OSC 0/2 only | Full typed NSH events + `replyClipboardRead()` |
| Synchronized Output (DEC 2026) | No | Tear-free frame hold & flush |
| Scrollback Search, Scrollbar Drag & Context Menu | No | Full history search, interactive thumb drag, `<TerminalSearchBar>`, `<TerminalContextMenu>`, `<TerminalTouchBar>` |
| Binary VT State Snapshots | No | CRC-protected `snapshot()` / `restoreSnapshot()` |
| Desktop PTY (`GhosttyPty`) | No | Optional `pty` Cargo feature (`portable-pty` non-blocking reader, showcased in `examples/macos/`) |

---

## Multi-Platform Support

| Platform | VT Engine | GPU / Renderer | Integration |
| --- | --- | --- | --- |
| **macOS** (Apple Silicon & Intel) | `libghostty-vt 1.0.1` (prebuilt XCFramework) | `wgpu 29` Metal (perceptual sRGB `Bgra8Unorm`, 2–3 draws/frame) + Canvas | Unified `PlatformSurface::attach_macos_ns_view` + standalone Real-TTY Metal app ([examples/macos/](examples/macos/)) |
| **iOS** | `libghostty-vt 1.0.1` (prebuilt XCFramework) | `wgpu 29` Metal (`UiKitWindowHandle`) + Canvas | Touch scroll, pinch zoom, `<TerminalTouchBar>` |
| **Windows** | `libghostty-vt 1.0.1` | `wgpu 29` DX12 / Vulkan (`Win32WindowHandle`) + Canvas | Optional `pty` feature |
| **Linux** | `libghostty-vt 1.0.1` | `wgpu 29` Vulkan (`Wayland` / `Xlib`) + Canvas | Optional `pty` feature |
| **Android** | `libghostty-vt 1.0.1` (cross-compiled via `scripts/build-libghostty-android.sh` + `GHOSTTY_VT_LIB_DIR`) | `wgpu 29` Vulkan (`AndroidNdkWindowHandle`) + Canvas | Touch scroll & `<TerminalTouchBar>` |
| **HarmonyOS** (`nsh-platform-harmonyos`) | `libghostty-vt 1.0.1` (cross-compiled via `scripts/build-libghostty-ohos.sh` + `GHOSTTY_VT_LIB_DIR`) | Zero-glue pure-Rust `native/src/gpu/ohos_host.rs` (`register_gpu_surface` + `wgpu 29` GLES/Vulkan `XComponent`) + Cached 120Hz ArkUI Canvas | Verified **119.8 FPS** Pure-Rust GPU & **119.4 FPS** Cached Canvas on MateBook Pro Maleoon 916 ([examples/harmonyos/](examples/harmonyos/)) |
| **Mini-Programs** (WeChat / Alipay) | Remote `GhosttySession.gpuPacket()` or `ghostty-vt.wasm` | Pure WebGL 2 GPU (`<canvas type="webgl2">`, strict `GHFR v2`) | Ready-to-import demo in [examples/miniprogram/](examples/miniprogram/) |
| **Web (`wasm32`)** | Official `ghostty-vt.wasm` (`src/wasm/ghosttyWasm.ts`) | `WebGL2TerminalRenderer` / NSH Web Canvas | Zero native symbol leakage |

See **[docs/platform-extension.md](docs/platform-extension.md)** for full HarmonyOS, macOS Metal, Mini-Program, WebGL 2, and custom `nshm` surface integration guides.

---

## Measured Benchmarks

### Apple M2 Max (macOS, `wgpu-metal`, `cargo test --test perf -- --nocapture`)

| Benchmark | Measured Result | Budget / Target |
| --- | --- | --- |
| VT 2 MiB ANSI TrueColor stream | **396.7 MB/s** (`5.04 ms`) | > 20 MB/s |
| 120×40 single-row partial update (`frame` + `paint_frame`) | **avg 10 µs / p95 11 µs** (**97.5%** `Arc<FrameRow>` cache hit) | < 2,000 µs |
| 120Hz sustained 240 frames (`feed+frame+GpuScene+GHFR`) | **avg 42 µs / p95 179 µs** | < 8,333 µs (120Hz) |
| 10,000-line scrollback search / snapshot encode | **6.5 ms** search / **0.39 ms** snapshot (`398 KiB`) | Interactive |
| Real Metal GPU offscreen render (80×24 × 60f incl. readback) | **avg 1.45 ms / p95 1.62 ms** (**2 draw calls/frame**) | < 8.33 ms (120Hz) |
| Real Metal GPU: Ligatures + Color Emoji + Kitty Graphics inline image | **avg 1.47 ms / p95 1.65 ms** (**3 draw calls/frame**; CPU `GHFR v2` **13 µs**) | < 8.33 ms (120Hz) |

### HUAWEI MateBook Pro `HAD-W32` (HarmonyOS 7.0 API 26, Kirin X90 / Maleoon 916, `3120×2080@120Hz`)

Dual-path real-device verification with zero C/ArkTS glue (`libnsh_platform_harmonyos.so` + stock `Index.ets` only):

| Metric | Old Uncached ArkUI Canvas | Cached ArkUI Canvas + 120Hz Vote (`renderer="canvas"`) | Pure-Rust GPU `XComponent` (`ohos_host.rs`, `renderer="auto"`) |
| --- | --- | --- | --- |
| 120-Frame Live Stream + Scroll | `60.1 FPS` (`avg 16.63 ms`) | **`119.4 FPS`** (**+98.7%**, `avg 8.37 ms`, `p50 8.33 ms`, `p95 10.58 ms`, **`0` slow frames**) | **`119.8 FPS`** (`avg 8.35 ms`, `p50 8.32 ms`, `p95 8.92 ms`, `max 10.87 ms`, **`0` slow frames**) |
| Hardware `RenderService` 120Hz Proof | `60Hz` locked | **`+122` @ 120Hz / `+0` @ 60Hz** (`DisplaySync 120.1 Hz`) | **`+127` @ 120Hz / `+0` @ 60Hz** (`DisplaySync 120.0 Hz`) |
| VT Throughput (2K ANSI + CJK + Emoji + Ligatures) | — | **`68.52 MB/s`** (`3.89 ms`) | **`86.95 MB/s`** (`3.06 ms`) |
| 10,000-Char Long Line / 5K Scrollback Write | `0.13 ms` / `4.68 ms` | **`0.07 ms`** / **`2.53 ms`** | **`0.03 ms`** / **`2.30 ms`** |
| Steady Maleoon 916 GPU Cost / CRT WGSL | — | CPU `OH_Drawing` cached typography | **`avg 4.22 ms/frame`** (`2–3 draws/frame`), CRT compile **`14.88 ms`** |

---

## API Reference (Props, Events, Ref & Controller)

### `<GhosttyTerminal>` Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `controller` | `TerminalController` | — | Reactive controller syncing events into signals and forwarding imperative calls. |
| `renderer` | `"auto" \| "gpu" \| "canvas"` | `"auto"` | GPU surface when registered (else Canvas), forced GPU, or forced Canvas. |
| `theme` | `TerminalThemeName` | `"auto"` | `"auto"`, `"ghostty-dark"`, `"ghostty-light"`, `"tokyo-night"`, `"catppuccin-mocha"`, `"solarized-dark"`, `"solarized-light"`, or `"gruvbox-dark"`. |
| `customTheme` | `string \| CustomThemeConfig \| null` | `null` | Runtime JSON theme patch overriding background, foreground, cursor, selection, search, or palette entries. |
| `ligatures` | `boolean` | `true` | Enables OpenType programming ligatures (`->`, `=>`, `!=`, `===`) via `swash`. |
| `autoDetectLinks` | `boolean` | `true` | Detects and underlines URLs (`https://...`, `file://...`) and `path:line:col` links on hover. |
| `clipboardRead` | `boolean` | `false` | Allows OSC 52 `?` clipboard read queries (emitting `onClipboardRead`). |
| `clipboardWrite` | `boolean` | `true` | Allows OSC 52 clipboard write events (`onClipboardWrite`). |
| `postProcessShader` | `string \| null` | `null` | Custom WGSL fragment hook (`fn post_process(uv, color, time) -> vec4<f32>`). |
| `showSearchBar` | `boolean` | `true` | Renders `<TerminalSearchBar>` overlay automatically when `controller.searchOpen()` is `true`. |
| `showStatusBar` | `boolean` | `false` | Renders `<TerminalStatusBar>` footer when `controller` is provided. |
| `showTouchBar` | `boolean \| "auto"` | `false` | Renders `<TerminalTouchBar>` mobile accessory bar (`"auto"` enables on touch devices). |
| `showContextMenu` | `boolean` | `false` | Renders `<TerminalContextMenu>` automatically on right-click when `controller` is provided. |
| `scrollback` | `number` | `10000` | Maximum scrollback lines retained. |
| `fontFamily` / `fontSize` / `lineHeight` / `padding` | `string \| null` / `number` | mono / `13` / `18` / `8` | Typography and inner viewport padding. |
| `cursorStyle` / `cursorBlink` | `"block" \| "bar" \| "underline" \| "hollow"` / `boolean` | `"block"` / `false` | Cursor geometry and 530ms focused blink. |
| `macosOptionAsAlt` / `mouseReporting` | `"false" \| "true" \| "left" \| "right"` / `boolean` | `"false"` / `true` | Option-as-Alt behavior and VT mouse tracking. |

### Events

`onData({ data })`, `onResize({ cols, rows })`, `onTitleChange({ title })`, `onPwdChange({ pwd })`, `onBell()`, `onClipboardWrite({ text })`, `onClipboardRead({ location })`, `onNotification({ title, body })`, `onProgress({ state, progress })`, `onSelectionChange({ text })`, `onHyperlinkClick({ url })`, `onContextMenu({ x, y, selection })`.

### `GhosttyTerminalRef` & `TerminalController`

- **Reactive signals (`TerminalController`)**: `title()`, `pwd()`, `size()`, `bellCount()`, `progress()`, `selection()`, `lastNotification()`, `searchOpen()`, `searchQuery()`, `searchMatches()`, `theme()`, `renderer()`, `ligatures()`, `customTheme()`, `postProcessShader()`, `contextMenu()`, `fontSize()`, `lineHeight()`.
- **Imperative methods (`GhosttyTerminalRef` & `TerminalController`)**: `write(data)`, `writeRaw(bytes)` (`writeBytes(bytes)` on controller), `reset()`, `clearScrollback()`, `focus()`, `blur()`, `paste(text)`, `replyClipboardRead(text)`, `scrollLines(delta)`, `scrollToTop()`, `scrollToBottom()`, `search(query)`, `findNext()`, `findPrev()`, `clearSearch()`, `selectAll()`, `clearSelection()`, `selectionText()`, `screenText()`, `text()`, `snapshot()`, `restoreSnapshot(data)`, `gpuPacket()`, `sessionId()`, `rendererBackend()`, `setCustomTheme(json)`, `jumpToPrevPrompt()`, `jumpToNextPrompt()`, `selectCommandOutput(col, row)`, `linkAt(col, row)`.
- **Additional async getters (`GhosttyTerminalRef`)**: `title()`, `pwd()`, `cols()`, `rows()`, `isAlternateScreen()`, `isMouseTracking()`.
- **Controller convenience helpers**: `openSearch()`, `closeSearch()`, `openContextMenu()`, `closeContextMenu()`, `setTheme()`, `setRenderer()`, `setLigatures()`, `setPostProcessShader()`, `setFontSize()`, `zoomIn()`, `zoomOut()`, `resetZoom()`.

---

## Development & Testing

```sh
# Rust unit, export, GPU (real Metal offscreen render), headless RS, regression & 120Hz perf suites
cargo test
cargo test --test gpu -- --nocapture
cargo test --test perf -- --nocapture
cargo test --no-default-features
cargo test --features pty
cargo check --examples && cargo run --example rust_terminal

# Formatting, Clippy & package audit
cargo fmt --all -- --check
cargo fmt --manifest-path examples/macos/native/Cargo.toml --all -- --check
cargo clippy --all-targets -- -D warnings
cargo clippy --manifest-path examples/macos/native/Cargo.toml --all-targets -- -D warnings
cargo package --list --allow-dirty

# Multi-platform cross-checks (HarmonyOS & Android link official libghostty-vt 1.0.1 via Zig 0.17)
cargo check --lib --target wasm32-unknown-unknown
./scripts/build-libghostty-ohos.sh
GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64" cargo check --lib --target aarch64-unknown-linux-ohos
./scripts/build-libghostty-android.sh
GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-android-arm64-v8a" cargo check --lib --target aarch64-linux-android

# NSH 0.7.0 TSX type-checks, headless E2E suites & native macOS app packaging
nsh check example && nsh test example/App.test.tsx
nsh check examples/harmonyos && nsh test examples/harmonyos/App.test.tsx
nsh check examples/macos && nsh test examples/macos/App.test.tsx
nsh package examples/macos --target macos
nsh run example
```

---

## License & Third-Party Attributions

- Licensed under the **[Apache License, Version 2.0](LICENSE)** — see **[NOTICE](NOTICE)**.
- Complete upstream license attributions (Ghostty / `libghostty-vt 1.0.1` MIT, `ghostty-vt` Apache-2.0/MIT, Native Shell `nsh 0.7.0` & `nsh-platform-harmonyos 0.7.0` Apache-2.0, `wgpu`, `swash`, `portable-pty`, etc.) are documented in **[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)**.
