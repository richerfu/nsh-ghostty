# Multi-Platform GPU Rendering & Surface Extensibility (`nsh-ghostty`)

`nsh-ghostty` separates **terminal emulation** (`libghostty-vt 1.0.1` / `VtEmulator`) and **GPU scene compilation** (`GpuScene` + `GHFR` v2 binary wire protocol) from **platform GPU presentation**. As a result, every `nshm` platform — macOS, iOS, Windows, Linux (Wayland/X11), Android, **HarmonyOS (`nsh-platform-harmonyos`)**, Web, and **Mini-Programs (微信小程序 / 支付宝小程序)** — plugs into the exact same hardware GPU pipeline (with dual-channel Color Emoji, OpenType ligatures, 3-layer Kitty Graphics inline images, and optional custom WGSL post-processing) with zero changes to `nsh-ghostty`'s core engine.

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
    REG -->|"PlatformSurface (all 6 native OSes)"| WGPU["wgpu 29 (Metal / Vulkan / DX12 / GLES)"]
    REG -->|"C-ABI: nsh_ghostty_wgpu_ohos_* / packet_encode"| HMOS["HarmonyOS XComponent (120Hz Maleoon GPU)"]
    PKT -->|"GhosttySession.gpuPacket() / WebSocket"| MP["Mini-Program (&lt;canvas type='webgl2'&gt; WebGL 2 GPU)"]
    PKT -->|"decodeGpuFramePacket()"| WEB["Browser WebGL 2 (WebGL2TerminalRenderer)"]
    FRAME -->|"Fallback when renderer='canvas' or no native surface"| NSHCANVAS["NSH Canvas Painter (Universal Fallback)"]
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
   - **Pass 2 (`GLYPH_WGSL` / `GLYPH_*_GLES3`)**: OpenType-shaped glyphs (`swash::shape::ShapeContext` with `liga`/`calt`/`clig` + 4,096-entry LRU cache) sampled from a **dual-channel shelf-packed atlas** (`R8Unorm` monochrome text/CJK + `Rgba8Unorm` untinted full-color Color Emoji 🎨🚀🔥) in **1 instanced draw call**.
   - **Pass 3c (`IMAGE_WGSL` / `IMAGE_*_GLES3`)**: Kitty Graphics inline images in `AboveText` Z-layer (`z >= 0`).
   - **Pass 4 (Optional Custom WGSL Post-Process)**: Fullscreen-triangle shader wrapping user `fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32>` (including built-in `POST_PROCESS_CRT_WGSL` / `"crt"` preset), safely validated via `wgpu`'s `ErrorScopeGuard` with **zero overhead when disabled**.
3. **Zero-JSON Binary `GHFR` v2 Wire Format**:
   - Fixed 64-byte little-endian header (`magic = "GHFR"`, `version = 2`), followed by `quad_count * 48` bytes matching the exact GPU vertex buffer stride of `QuadInstance`, followed by UTF-8 `GpuGlyphRun` entries, plus **optional** Kitty Graphics image textures/placements and post-process WGSL snippet (zero extra bytes emitted on text-only frames!).
4. **Stable C-ABI Symbols** (`native/src/gpu/cabi.rs`):
   - `nsh_ghostty_surface_revision(session_id: u64) -> u64`
   - `nsh_ghostty_surface_packet_encode(session_id: u64, out_ptr: *mut *mut u8, out_len: *mut usize) -> bool`
   - `nsh_ghostty_surface_packet_free(ptr: *mut u8, len: usize)`
   - `nsh_ghostty_surface_register_backend(name_ptr: *const u8, name_len: usize) -> bool`
   - Direct HarmonyOS `XComponent` `wgpu` surface lifecycle (`feature = "gpu"`):
     - `nsh_ghostty_wgpu_ohos_create(native_window: *mut c_void, width_px: u32, height_px: u32, scale: f32) -> *mut c_void`
     - `nsh_ghostty_wgpu_ohos_resize(handle: *mut c_void, width_px: u32, height_px: u32, scale: f32)`
     - `nsh_ghostty_wgpu_ohos_set_post_process(handle: *mut c_void, wgsl_ptr: *const u8, wgsl_len: usize) -> i32`
     - `nsh_ghostty_wgpu_ohos_render_session(handle: *mut c_void, session_id: u64) -> i32`
     - `nsh_ghostty_wgpu_ohos_render_session_force(handle: *mut c_void, session_id: u64) -> i32`
     - `nsh_ghostty_wgpu_ohos_surface_info(handle: *mut c_void, out_buf: *mut u8, cap: usize) -> usize`
     - `nsh_ghostty_wgpu_ohos_last_error(out_buf: *mut u8, cap: usize) -> usize`
     - `nsh_ghostty_wgpu_ohos_destroy(handle: *mut c_void)`

---

## 1. Unified All-6-Platform Native Surfaces (`PlatformSurface`)

`nsh_ghostty::gpu::surfaces::PlatformSurface` provides one consistent zero-SDK Rust wrapper over `raw-window-handle 0.6` and `WgpuTerminalRenderer` for **all 6 native operating systems**:

| Platform | Window Handle | Constructor | Default Backend Name |
|---|---|---|---|
| **macOS** | `AppKit` `NSView*` | `PlatformSurface::attach_macos_ns_view(ns_view, w, h, scale)` | `"wgpu-metal-nsview"` |
| **iOS** | `UIKit` `UIView*` (`CAMetalLayer`) | `PlatformSurface::attach_ios_ui_view(ui_view, w, h, scale)` | `"wgpu-metal-uiview"` |
| **Windows** | `Win32` `HWND` (+ optional `HINSTANCE`) | `PlatformSurface::attach_windows_hwnd(hwnd, hinst, w, h, scale)` | `"wgpu-dx12-hwnd"` |
| **Linux (Wayland)** | `wl_surface*` + `wl_display*` | `PlatformSurface::attach_linux_wayland(surf, disp, w, h, scale)` | `"wgpu-vulkan-wayland"` |
| **Linux (X11)** | `Xlib` `Window` + `Display*` | `PlatformSurface::attach_linux_xlib(win, disp, screen, w, h, scale)` | `"wgpu-vulkan-xlib"` |
| **Android** | `ANativeWindow*` | `PlatformSurface::attach_android_native_window(win, w, h, scale)` | `"wgpu-android-native-window"` |
| **HarmonyOS** | `XComponent` `OHNativeWindow*` | `PlatformSurface::attach_harmonyos_native_window(win, w, h, scale)` | `"harmony-xcomponent-wgpu"` |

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

### Props Delivered to `"nsh-ghostty.surface"`

| Prop | Type | Description |
|---|---|---|
| `sessionId` | `number` (`u64`) | Registry session ID for `acquire_scene(id)` / `nsh_ghostty_surface_packet_encode(id, ...)` |
| `frameRev` | `number` (`u64`) | Monotonic frame counter bumped every time a new `GpuScene` is published |
| `width`, `height` | `number` | Logical surface size in points |
| `fontFamily`, `fontSize`, `lineHeight`, `padding` | `string` / `number` | Typography and cell layout metrics |
| `theme` | `string` | Active terminal theme preset name |
| `focused` | `boolean` | Focus state for cursor style & keyboard capture |
| `ligatures` | `boolean` | Enable/disable OpenType ligatures (`liga`/`calt`/`clig`) |
| `postProcessShader` | `string \| undefined` | Optional `"crt"` preset or custom WGSL `post_process()` snippet |

---

## 2. HarmonyOS (`nsh-platform-harmonyos`) 120Hz Integration

HarmonyOS / OpenHarmony (API 20+, `arm64-v8a`) embeds NSH 0.7 apps via `NshSurface` (`@nsh/harmonyos`) and renders GPU views into native `XComponent` surfaces driven by `NativeVSync` (verified at **119.9 FPS** on MateBook Pro Maleoon 916 GPU).

### Path A: Reusable C-API `XComponent` Bridge (`platforms/harmonyos/` + `nsh_ghostty_wgpu_ohos_*`)

All native targets (including HarmonyOS and Android) compile directly against official `libghostty-vt 1.0.1` + Kitty Graphics. Build `libghostty-vt.a` via `scripts/build-libghostty-ohos.sh`, pass `GHOSTTY_VT_LIB_DIR` when compiling `libnsh_ghostty` with `--target aarch64-unknown-linux-ohos`, and wire the reusable surface into your DevEco Studio project with `platforms/harmonyos/wire-gpu-surface.mjs`:

```cpp
extern "C" {
  void*  nsh_ghostty_wgpu_ohos_create(void* native_window, uint32_t w, uint32_t h, float scale);
  void   nsh_ghostty_wgpu_ohos_resize(void* handle, uint32_t w, uint32_t h, float scale);
  int32_t nsh_ghostty_wgpu_ohos_set_post_process(void* handle, const uint8_t* wgsl, size_t len);
  int32_t nsh_ghostty_wgpu_ohos_render_session(void* handle, uint64_t session_id);
  int32_t nsh_ghostty_wgpu_ohos_render_session_force(void* handle, uint64_t session_id);
  size_t nsh_ghostty_wgpu_ohos_surface_info(void* handle, uint8_t* out_buf, size_t cap);
  size_t nsh_ghostty_wgpu_ohos_last_error(uint8_t* out_buf, size_t cap);
  void   nsh_ghostty_wgpu_ohos_destroy(void* handle);
}
```

- Pass `"crt"` (`len = 3`) or a custom WGSL snippet to `nsh_ghostty_wgpu_ohos_set_post_process` (or pass `postProcessShader` prop on `<GhosttyTerminal>`, which automatically syncs via `GpuScene::post_process_wgsl`!).
- Pass `nullptr, 0` (or `"none"`) to disable post-processing with zero intermediate texture overhead.

### Path B: ArkTS `NshSurface.registerComponent("nsh-ghostty.surface", ...)` + Custom GLES 3.0 Renderer

Host apps that manage their own GLES 3.0 pipeline can pull `GHFR` v2 binary frames via `nsh_ghostty_surface_packet_encode` and use `QUAD_*_GLES3`, `GLYPH_*_GLES3` (with `a_is_color` for Color Emoji), and `IMAGE_*_GLES3` (for Kitty Graphics):

```ts
// entry/src/main/ets/pages/TerminalPage.ets
import { NshSurface } from '@nsh/harmonyos';
import ghosttyNative from 'libghostty_xcomponent.so';

@Entry
@Component
struct TerminalPage {
  private surface: NshSurface = new NshSurface(this.getUIContext());

  aboutToAppear(): void {
    ghosttyNative.registerGhosttyBackend('harmony-xcomponent-wgpu');
    this.surface.registerComponent('nsh-ghostty.surface', (handle: number) => {
      return ghosttyNative.createTerminalXComponentController(handle, {
        onPropUpdate: (props: Record<string, Object>) => {
          const sessionId = Number(props['sessionId'] ?? 0);
          const frameRev = Number(props['frameRev'] ?? 0);
          const shader = typeof props['postProcessShader'] === 'string' ? props['postProcessShader'] : '';
          ghosttyNative.setPostProcess(handle, shader);
          ghosttyNative.requestDraw(handle, sessionId, frameRev);
        },
        onDispose: () => ghosttyNative.destroyController(handle),
      });
    });
    this.surface.loadResource('bundle.js');
  }

  aboutToDisappear(): void {
    this.surface.dispose();
  }

  build() {
    Stack() {
      ContentSlot(this.surface.content)
    }
    .width('100%')
    .height('100%')
  }
}
```

---

## 3. Custom WGSL Post-Process Shaders

Pass any WGSL snippet defining `fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32>` to `<GhosttyTerminal postProcessShader={...} />`, `WgpuTerminalRenderer::set_post_process_wgsl`, `PlatformSurface::set_post_process_wgsl`, or `nsh_ghostty_wgpu_ohos_set_post_process`:

```wgsl
// Example: retro green phosphor CRT with subtle scanlines
fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32> {
    let luma = dot(color.rgb, vec3<f32>(0.299, 0.587, 0.114));
    let scan = 0.90 + 0.10 * sin(uv.y * 900.0 + time * 2.0);
    return vec4<f32>(0.12 * luma, clamp(luma * 1.15 * scan, 0.0, 1.0), 0.18 * luma, color.a);
}
```

- `color` is delivered in intuitive sRGB `0.0..=1.0` regardless of whether the target swapchain is `Rgba8UnormSrgb`, `Bgra8UnormSrgb`, or non-sRGB OpenGL ES `Rgba8Unorm`.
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

| Byte Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| `0` | 4 | `magic` | `[u8; 4]` | ASCII `"GHFR"` (`0x47 0x48 0x46 0x52`) |
| `4` | 2 | `version` | `u16` | `2` (strictly enforced; obsolete v1 packets are rejected) |
| `6` | 2 | `flags` | `u16` | Bit 0 `LIGATURES`, Bit 1 `HAS_IMAGES`, Bit 2 `HAS_POST_PROCESS` |
| `8` | 8 | `revision` | `u64` | Monotonic frame revision |
| `16` | 2 | `cols` | `u16` | Grid columns |
| `18` | 2 | `rows` | `u16` | Grid rows |
| `20` | 4 | `width` | `f32` | Logical surface width |
| `24` | 4 | `height` | `f32` | Logical surface height |
| `28` | 4 | `cell_width` | `f32` | Monospace cell width |
| `32` | 4 | `line_height` | `f32` | Row height |
| `36` | 4 | `padding` | `f32` | Inner surface padding |
| `40` | 16 | `clear_color` | `[f32; 4]` | Straight sRGB RGBA in `0.0..=1.0` |
| `56` | 4 | `quad_count` | `u32` | Number of 48-byte `QuadInstance` records at offset `64` |
| `60` | 4 | `glyph_run_count` | `u32` | Number of variable-length `GpuGlyphRun` records after quads |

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
