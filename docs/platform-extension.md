# Multi-Platform GPU Rendering & Surface Extensibility (`nsh-ghostty`)

`nsh-ghostty` separates **terminal emulation** (`libghostty-vt 1.0.1` / `VtEmulator`) and **GPU scene compilation** (`GpuScene` + `GHFR` v2 binary wire protocol) from **platform GPU presentation**. As a result, every `nshm` platform — macOS (including the standalone Real-TTY Metal app in `examples/macos/`), iOS, Windows, Linux (Wayland/X11), Android, **HarmonyOS (`nsh-platform-harmonyos` pure-Rust `register_gpu_surface`)**, Web, and **Mini-Programs (微信小程序 / 支付宝小程序)** — plugs into the exact same hardware GPU pipeline (with perceptual sRGB blending, dual-channel Color Emoji, OpenType ligatures, 3-layer Kitty Graphics inline images, and optional custom WGSL post-processing) with zero changes to `nsh-ghostty`'s core engine.

---

## Architecture Overview

```mermaid
flowchart TD
    VT["GhosttyEngine (libghostty-vt 1.0.1 + Kitty Graphics / wasm32 VtEmulator)"]
    FRAME["TerminalFrame (Arc&lt;FrameRow&gt; + FrameImagePlacement + FrameImageData)"]
    SCENE["build_gpu_scene() -> GpuScene (Quads + GlyphRuns + Kitty Images + Post-Process)"]
    REG["Global SurfaceRegistry (session_id -> Arc&lt;GpuScene&gt;, rev)"]
    PKT["GHFR v2 Binary Packet (64B header + 48B Quads + Runs + Kitty Images + WGSL)"]

    VT --> FRAME --> SCENE
    SCENE --> REG
    SCENE --> PKT
    REG -->|"PlatformSurface / #[native_components(macos)]"| WGPU["wgpu 29 (Metal / Vulkan / DX12 / GLES)"]
    REG -->|"ohos_host.rs -> register_gpu_surface (Zero C/ArkTS)"| HMOS["HarmonyOS XComponent (119.8 FPS Maleoon GPU)"]
    PKT -->|"GhosttySession.gpuPacket() / WebSocket"| MP["Mini-Program (&lt;canvas type='webgl2'&gt; WebGL 2 GPU)"]
    PKT -->|"decodeGpuFramePacket()"| WEB["Browser WebGL 2 (WebGL2TerminalRenderer)"]
    FRAME -->|"renderer='canvas' or no native surface"| NSHCANVAS["NSH Canvas Painter (119.4 FPS Cached OHOS Canvas)"]
```

### Multi-Pass Hardware GPU Pipeline

1. **Canonical Native Surface Name**:
   - `nsh_ghostty::gpu::registry::NATIVE_SURFACE_COMPONENT = "nsh-ghostty.surface"`
   - When `<GhosttyTerminal renderer="auto" />` mounts and a platform host has registered a GPU backend via `register_surface_backend(...)`, `PlatformSurfaceKind::register_backend()`, or the C-ABI `nsh_ghostty_surface_register_backend`, `<GhosttyTerminal>` mounts `native("nsh-ghostty.surface")` passing props `sessionId`, `frameRev`, `width`, `height`, `fontFamily`, `fontSize`, `lineHeight`, `padding`, `theme`, `focused`, `ligatures`, and `postProcessShader`.
   - When no platform native surface is registered (or `renderer="canvas"` is selected), `<GhosttyTerminal>` falls back seamlessly to NSH's batched Canvas `Painter` (including Kitty Graphics inline images, OSC 133 prompt gutters, and link hover underlines).
2. **4-Pass Z-Ordered GPU Pipeline (2 draw calls for text-only 120Hz frames)**:
   - **Pass 3a (`IMAGE_WGSL` / `IMAGE_*_GLES3`)**: Kitty Graphics inline RGBA images in `BelowBackground` Z-layer (`z < i32::MIN / 2`).
   - **Pass 1 (`QUAD_WGSL` / `QUAD_*_GLES3`)**: Cell backgrounds, OSC 133 prompt gutter pills, search & selection highlights, 5 underline kinds (including **analytic anti-aliased sine-wave curly underlines**), hovered link underlines, hollow cursor borders, IME preedit boxes, and rounded scrollbar pills in **1 instanced draw call**.
   - **Pass 3b (`IMAGE_WGSL` / `IMAGE_*_GLES3`)**: Kitty Graphics inline images in `BelowText` Z-layer (`i32::MIN / 2 <= z < 0`).
   - **Pass 2 (`GLYPH_WGSL` / `GLYPH_*_GLES3`)**: OpenType-shaped glyphs (`swash::shape::ShapeContext` with `liga`/`calt`/`clig` + 4,096-entry LRU cache) sampled from a **dual-channel shelf-packed atlas** (`R8Unorm` monochrome text/CJK + `Rgba8Unorm` untinted full-color Color Emoji 🎨🚀🔥) in **1 instanced draw call**, rendered onto perceptual sRGB (`Bgra8Unorm` / `Rgba8Unorm`) + `CompositeAlphaMode::Opaque` surfaces so both Dark and Light themes keep crisp native stroke weight.
   - **Pass 3c (`IMAGE_WGSL` / `IMAGE_*_GLES3`)**: Kitty Graphics inline images in `AboveText` Z-layer (`z >= 0`).
   - **Pass 4 (Optional Custom WGSL Post-Process)**: Fullscreen-triangle shader wrapping user `fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32>` (including built-in luminance-adaptive `POST_PROCESS_CRT_WGSL` / `"crt"` preset), safely validated via `wgpu`'s `ErrorScopeGuard` with **zero overhead when disabled**.
3. **Zero-JSON Binary `GHFR` v2 Wire Format**:
   - Fixed 64-byte little-endian header (`magic = "GHFR"`, `version = 2`), followed by `quad_count * 48` bytes matching the exact GPU vertex buffer stride of `QuadInstance`, followed by UTF-8 `GpuGlyphRun` entries, plus **optional** Kitty Graphics image textures/placements and post-process WGSL snippet (zero extra bytes emitted on text-only frames!).
4. **Platform-Agnostic C-ABI Symbols** (`native/src/gpu/cabi.rs`, for iOS Swift, Android JNI & custom C/C++ embedders):
   - `nsh_ghostty_surface_revision(session_id: u64) -> u64`
   - `nsh_ghostty_surface_packet_encode(session_id: u64, out_ptr: *mut *mut u8, out_len: *mut usize) -> bool`
   - `nsh_ghostty_surface_packet_free(ptr: *mut u8, len: usize)`
   - `nsh_ghostty_surface_register_backend(name_ptr: *const u8, name_len: usize) -> bool`

---

## 1. Unified All-6-Platform Native Surfaces (`PlatformSurface`)

`nsh_ghostty::gpu::surfaces::PlatformSurface` provides one consistent zero-SDK Rust wrapper over `raw-window-handle 0.6` and `WgpuTerminalRenderer` for **all 6 native operating systems**:

| Platform            | Window Handle                           | Constructor                                                          | Default Backend Name           |
| ------------------- | --------------------------------------- | -------------------------------------------------------------------- | ------------------------------ |
| **macOS**           | `AppKit` `NSView*`                      | `PlatformSurface::attach_macos_ns_view(ns_view, w, h, scale)`        | `"wgpu-metal-nsview"`          |
| **iOS**             | `UIKit` `UIView*` (`CAMetalLayer`)      | `PlatformSurface::attach_ios_ui_view(ui_view, w, h, scale)`          | `"wgpu-metal-uiview"`          |
| **Windows**         | `Win32` `HWND` (+ optional `HINSTANCE`) | `PlatformSurface::attach_windows_hwnd(hwnd, hinst, w, h, scale)`     | `"wgpu-dx12-hwnd"`             |
| **Linux (Wayland)** | `wl_surface*` + `wl_display*`           | `PlatformSurface::attach_linux_wayland(surf, disp, w, h, scale)`     | `"wgpu-vulkan-wayland"`        |
| **Linux (X11)**     | `Xlib` `Window` + `Display*`            | `PlatformSurface::attach_linux_xlib(win, disp, screen, w, h, scale)` | `"wgpu-vulkan-xlib"`           |
| **Android**         | `ANativeWindow*`                        | `PlatformSurface::attach_android_native_window(win, w, h, scale)`    | `"wgpu-android-native-window"` |
| **HarmonyOS**       | `XComponent` `OHNativeWindow*`          | `PlatformSurface::attach_harmonyos_native_window(win, w, h, scale)`  | `"harmony-xcomponent-wgpu"`    |

```rust
use nsh_ghostty::gpu::{PlatformSurface, PlatformSurfaceKind, POST_PROCESS_CRT_WGSL};

// 1. Call once during platform startup so <GhosttyTerminal renderer="auto" /> mounts GPU mode
PlatformSurfaceKind::MacOsAppKit.register_backend();

// 2. Attach inside your platform's native component mount callback
let mut surface = unsafe {
    PlatformSurface::attach_macos_ns_view(ns_view_ptr, width_px, height_px, scale)?
};

// 3. Optional: enable built-in CRT post-process or custom WGSL
surface.set_post_process_wgsl(Some("crt"))?; // or Some(POST_PROCESS_CRT_WGSL), or None to disable

// 4. Drive from VSync / frameRev prop updates
surface.render_session(session_id)?;
```

### Reference macOS Metal App (`examples/macos/`)

See [`examples/macos/native/src/lib.rs`](../examples/macos/native/src/lib.rs) for a complete production `#[native_components(macos)]` implementation that registers `"nsh-ghostty.surface"` on a hit-test-passthrough `NSView` (`PlatformSurface::attach_macos_ns_view`) alongside `GhosttyPty` real local shells and packages cleanly via:

```sh
nsh package examples/macos --target macos
```

### Props Delivered to `"nsh-ghostty.surface"`

| Prop                                              | Type                  | Description                                                                                |
| ------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------ |
| `sessionId`                                       | `number` (`u64`)      | Registry session ID for `acquire_scene(id)` / `nsh_ghostty_surface_packet_encode(id, ...)` |
| `frameRev`                                        | `number` (`u64`)      | Monotonic frame counter bumped every time a new `GpuScene` is published                    |
| `width`, `height`                                 | `number`              | Logical surface size in points                                                             |
| `fontFamily`, `fontSize`, `lineHeight`, `padding` | `string` / `number`   | Typography and cell layout metrics                                                         |
| `theme`                                           | `string`              | Active terminal theme preset name                                                          |
| `focused`                                         | `boolean`             | Focus state for cursor style & keyboard capture                                            |
| `ligatures`                                       | `boolean`             | Enable/disable OpenType ligatures (`liga`/`calt`/`clig`)                                   |
| `postProcessShader`                               | `string \| undefined` | Optional `"crt"` preset or custom WGSL `post_process()` snippet                            |

---

## 2. HarmonyOS (`nsh-platform-harmonyos`) Zero-Glue 120Hz Integration

HarmonyOS / OpenHarmony (API 20+, `arm64-v8a`) integrates `nsh-ghostty` **100% in pure Rust** — with zero C files, zero ArkTS `BuilderNode` glue, zero `dlsym`, zero extra `.so` libraries, and zero post-build DevEco project patching.

### Path A (Default, Automatic): Pure-Rust `GpuSurfaceRenderer` (`native/src/gpu/ohos_host.rs`)

When compiled for `target_env = "ohos"` with the default `gpu` feature:

1. `nsh-ghostty`'s `#[native_module("nsh-ghostty/native")]` automatically invokes `ohos_host::register_harmonyos_gpu_surface()`.
2. `ohos_host.rs` registers `"nsh-ghostty.surface"` via `nsh_platform_harmonyos::register_gpu_surface_with_options(...)` with `hit_test_passthrough = true`, `clip = true`, and `preferred_frame_rate = 0` (panel max, e.g. 120Hz).
3. `nsh-platform-harmonyos` creates the ArkUI `XComponent` directly in Rust, runs every `GpuSurfaceRenderer` callback (`on_surface_created`, `on_surface_resized`, `on_props`, `on_frame`, `on_surface_destroyed`, and `Drop`) on a dedicated per-surface `"nsh-gpu-<id>"` render thread (preserving EGL / `wgpu-gles` thread affinity), and votes 120Hz via `OH_NativeXComponent_SetExpectedFrameRateRange` + shared `FrameRate::vote()` during streaming bursts while idling at 0% CPU/GPU when no new `frameRev` arrives.
4. `OhosGhosttySurface` attaches directly via `PlatformSurface::attach_harmonyos_native_window(native_window, w, h, scale)` and renders `acquire_scene(session_id)` with full Color Emoji, OpenType ligatures, 3-layer Kitty Graphics, and live WGSL post-processing (`postProcessShader`).

Build `libghostty-vt.a` via `scripts/build-libghostty-ohos.sh` and package directly:

```sh
./scripts/build-libghostty-ohos.sh --out target/libghostty-vt-ohos-arm64
export GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64"
nsh package examples/harmonyos --target harmonyos --arch arm64 --release --no-hap -o examples/harmonyos/.nsh/harmonyos/project
```

The resulting project contains **only** `entry/libs/arm64-v8a/libnsh_platform_harmonyos.so` and stock `Index.ets`. On **HUAWEI MateBook Pro (`HAD-W32`, Maleoon 916, `3120×2080@120Hz`)**, this path delivers **`119.8 FPS`** (`avg 8.35 ms`, `p95 8.92 ms`, `0` slow frames, **`86.95 MB/s`** VT throughput).

### Cached ArkUI Canvas Path (`renderer="canvas"`)

When `renderer="canvas"` is explicitly requested (or in `<GhosttyProvider><Terminal /></GhosttyProvider>` compatibility mode), `nsh-platform-harmonyos`'s cross-frame `OH_Drawing_Typography` LRU cache and burst-triggered 120Hz `FrameRate` voting deliver **`119.4 FPS`** (`+98.7%` over the `60.1 FPS` uncached baseline, `0` slow frames, **`68.52 MB/s`** VT throughput) on MateBook Pro with `0` `XComponent` nodes.

### Path B: Custom C/ArkTS / GLES 3.0 Embedder (`GHFR v2` C-ABI)

Custom non-`wgpu` embedders (iOS Swift, Android JNI, or bespoke GLES 3.0 hosts) can still integrate via the 4 platform-agnostic C-ABI symbols in `native/src/gpu/cabi.rs`:

```c
extern "C" {
  bool     nsh_ghostty_surface_register_backend(const uint8_t* name_ptr, size_t name_len);
  uint64_t nsh_ghostty_surface_revision(uint64_t session_id);
  bool     nsh_ghostty_surface_packet_encode(uint64_t session_id, uint8_t** out_ptr, size_t* out_len);
  void     nsh_ghostty_surface_packet_free(uint8_t* ptr, size_t len);
}
```

Pull `GHFR` v2 binary frames only when `nsh_ghostty_surface_revision(session_id)` advances, render using `QUAD_*_GLES3`, `GLYPH_*_GLES3` (with `a_is_color` for Color Emoji), and `IMAGE_*_GLES3` (for Kitty Graphics), and free each buffer with `nsh_ghostty_surface_packet_free(ptr, len)`.

---

## 3. Custom WGSL Post-Process Shaders

Pass any WGSL snippet defining `fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32>` to `<GhosttyTerminal postProcessShader={...} />`, `WgpuTerminalRenderer::set_post_process_wgsl`, or `PlatformSurface::set_post_process_wgsl`:

```wgsl
// Example: retro green phosphor CRT with subtle scanlines
fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32> {
    let luma = dot(color.rgb, vec3<f32>(0.299, 0.587, 0.114));
    let scan = 0.90 + 0.10 * sin(uv.y * 900.0 + time * 2.0);
    return vec4<f32>(0.12 * luma, clamp(luma * 1.15 * scan, 0.0, 1.0), 0.18 * luma, color.a);
}
```

- `color` is delivered in intuitive sRGB `0.0..=1.0` regardless of whether the target swapchain is perceptual non-sRGB (`Bgra8Unorm` / `Rgba8Unorm`) or sRGB (`Bgra8UnormSrgb` / `Rgba8UnormSrgb`).
- The built-in `"crt"` preset (`POST_PROCESS_CRT_WGSL`) adapts scanline and vignette strength to local scene luminance so both dark and light themes stay crisp and legible.
- Invalid WGSL is caught cleanly inside `wgpu`'s validation `ErrorScopeGuard` — it returns `Err(...)` without panicking or corrupting subsequent frames.

---

## 4. Mini-Program Integration (微信小程序 / 支付宝小程序)

Mini-Programs consume strict binary `GHFR` v2 packets (including Color Emoji and Kitty Graphics inline images) via `src/gpu/`:

- `createMiniProgramTerminal(...)` mounts directly onto **`<canvas type="webgl2">`** (`WebGL2TerminalRenderer` with Pass 1 Quads, Pass 2 Text + Color Emoji, Pass 3 Kitty Graphics) and throws a clear error if a WebGL 2 context is unavailable.
- See the complete ready-to-open WeChat Mini-Program template in `examples/miniprogram/`.

```ts
import { createMiniProgramTerminal } from "nsh-ghostty";

const terminal = createMiniProgramTerminal({
  canvas,
  pixelRatio: wx.getWindowInfo().pixelRatio,
  createOffscreenCanvas: (w, h) =>
    wx.createOffscreenCanvas({ type: "2d", width: w, height: h }),
  onAction: (action) => {
    // Handles focus, scroll, zoom, input, and resize grid actions
  },
});

terminal.renderPacket(new Uint8Array(arrayBufferFromWebSocket));
```

---

## 5. `GHFR` Binary Wire Specification (v2, Little-Endian)

### Fixed 64-Byte Header

| Byte Offset | Size | Field             | Type       | Notes                                                           |
| ----------- | ---- | ----------------- | ---------- | --------------------------------------------------------------- |
| `0`         | 4    | `magic`           | `[u8; 4]`  | ASCII `"GHFR"` (`0x47 0x48 0x46 0x52`)                          |
| `4`         | 2    | `version`         | `u16`      | `2` (strictly enforced; obsolete v1 packets are rejected)       |
| `6`         | 2    | `flags`           | `u16`      | Bit 0 `LIGATURES`, Bit 1 `HAS_IMAGES`, Bit 2 `HAS_POST_PROCESS` |
| `8`         | 8    | `revision`        | `u64`      | Monotonic frame revision                                        |
| `16`        | 2    | `cols`            | `u16`      | Grid columns                                                    |
| `18`        | 2    | `rows`            | `u16`      | Grid rows                                                       |
| `20`        | 4    | `width`           | `f32`      | Logical surface width                                           |
| `24`        | 4    | `height`          | `f32`      | Logical surface height                                          |
| `28`        | 4    | `cell_width`      | `f32`      | Monospace cell width                                            |
| `32`        | 4    | `line_height`     | `f32`      | Row height                                                      |
| `36`        | 4    | `padding`         | `f32`      | Inner surface padding                                           |
| `40`        | 16   | `clear_color`     | `[f32; 4]` | Straight sRGB RGBA in `0.0..=1.0`                               |
| `56`        | 4    | `quad_count`      | `u32`      | Number of 48-byte `QuadInstance` records at offset `64`         |
| `60`        | 4    | `glyph_run_count` | `u32`      | Number of variable-length `GpuGlyphRun` records after quads     |

### Payload Sections

1. **Quad Records (`quad_count * 48` bytes, 16-byte aligned start at offset `64`)**:
   `rect: [f32; 4]` (0..16), `color: [f32; 4]` (16..32), `kind: u32` (32..36), `params: [f32; 3]` (36..48).
   - `kind`: `0` SolidRect, `1` HollowBorder, `2` SingleUnderline, `3` DoubleUnderline, `4` CurlyUnderline, `5` DottedUnderline, `6` DashedUnderline, `7` RoundedPill.
2. **Glyph Run Records (`glyph_run_count` entries, `36 + text_byte_len` bytes each)**:
   `col: u16` (0..2), `row: u16` (2..4), `x: f32` (4..8), `y: f32` (8..12), `color: [f32; 4]` (12..28), `flags: u32` (28..32), `text_byte_len: u32` (32..36), `utf8_bytes: [u8; text_byte_len]`.
   - `flags`: bit 0 = bold, bit 1 = italic, bit 2 = faint, bit 3 = wide, bit 4 = cursor_inverted.
3. **Optional Kitty Graphics Image Section (present iff `flags & (1 << 1) != 0`)**:
   - `texture_count: u32` (0..4), `placement_count: u32` (4..8).
   - `texture_count` textures (`24 + rgba_len` bytes each): `id: u32` (0..4), `generation: u64` (4..12), `width: u32` (12..16), `height: u32` (16..20), `rgba_len: u32` (20..24, must equal `width * height * 4`), `rgba_bytes: [u8; rgba_len]`.
   - `placement_count` placements (`52` bytes each): `image_id: u32` (0..4), `image_generation: u64` (4..12), `rect: [f32; 4]` (12..28), `uv_rect: [f32; 4]` (28..44), `layer: u8` (44: `0` BelowBackground, `1` BelowText, `2` AboveText), `pad: [u8; 3]` (45..48), `z_index: i32` (48..52).
4. **Optional Post-Process WGSL Section (present iff `flags & (1 << 2) != 0`)**:
   - `wgsl_byte_len: u32` (0..4), `wgsl_utf8: [u8; wgsl_byte_len]`.
