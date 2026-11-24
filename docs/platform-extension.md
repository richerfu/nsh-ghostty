# Multi-Platform GPU Rendering & Surface Extensibility (`nsh-ghostty`)

`nsh-ghostty` separates **terminal emulation** (`libghostty-vt` / `VtEmulator`) and **GPU scene compilation** (`GpuScene` + `GHFR` binary wire protocol) from **platform GPU presentation**. As a result, every `nshm` platform — macOS, iOS, Windows, Linux, Android, **HarmonyOS (`nsh-platform-harmonyos`)**, Web, and **Mini-Programs (微信小程序 / 支付宝小程序)** — plugs into the exact same 2-draw-call GPU pipeline with zero changes to `nsh-ghostty`'s core engine.

---

## Architecture Overview

```mermaid
flowchart TD
    VT["GhosttyEngine (libghostty-vt 1.0.1 / wasm32 VtEmulator)"]
    FRAME["TerminalFrame (Arc&lt;FrameRow&gt; dirty-row cache)"]
    SCENE["build_gpu_scene() -> GpuScene (QuadInstance[] + GpuGlyphRun[])"]
    REG["Global SurfaceRegistry (session_id -> Arc&lt;GpuScene&gt;, rev)"]
    PKT["GHFR Binary Packet (64B header + 48B packed QuadInstance + UTF-8 runs)"]

    VT --> FRAME --> SCENE
    SCENE --> REG
    SCENE --> PKT
    REG -->|"Rust direct Arc&lt;GpuScene&gt;"| WGPU["wgpu 29 (Metal / Vulkan / DX12 / GLES)"]
    REG -->|"C-ABI: nsh_ghostty_surface_packet_encode()"| HMOS["HarmonyOS XComponent (GLES 3.0 / Vulkan)"]
    PKT -->|"GhosttySession.gpuPacket() / WebSocket"| MP["Mini-Program (&lt;canvas type='webgl2'&gt; / 2D fallback)"]
    PKT -->|"decodeGpuFramePacket()"| WEB["Browser WebGL 2 (WebGL2TerminalRenderer)"]
    FRAME -->|"Fallback when renderer='canvas' or no native surface"| NSHCANVAS["NSH Canvas Painter (Universal Fallback)"]
```

### Key Extension Primitives

1. **Canonical Native Surface Name**:
   - `nsh_ghostty::gpu::registry::NATIVE_SURFACE_COMPONENT = "nsh-ghostty.surface"`
   - When `<GhosttyTerminal renderer="auto" />` mounts and a platform host has registered a GPU backend via `register_surface_backend(...)` (or the C-ABI `nsh_ghostty_surface_register_backend`), `<GhosttyTerminal>` mounts `native("nsh-ghostty.surface")` passing props `sessionId`, `frameRev`, `width`, `height`, `fontFamily`, `fontSize`, `lineHeight`, `padding`, `theme`, `focused`.
   - When no platform native surface is registered (or `renderer="canvas"` is selected), `<GhosttyTerminal>` falls back seamlessly to NSH's batched Canvas `Painter` with zero errors.
2. **2-Draw-Call Instanced GPU Pipeline**:
   - **Pass 1 (`QUAD_WGSL` / `QUAD_VERT_GLES3` + `QUAD_FRAG_GLES3`)**: Renders all cell backgrounds, search & selection highlights, 5 underline kinds (including **analytic anti-aliased sine-wave curly underlines**), hollow cursor borders, IME boxes, and rounded scrollbar pills in **1 instanced draw call**.
   - **Pass 2 (`GLYPH_WGSL` / `GLYPH_VERT_GLES3` + `GLYPH_FRAG_GLES3`)**: Renders all glyphs from a shelf-packed alpha atlas in **1 instanced draw call**.
3. **Zero-JSON Binary `GHFR` Wire Format**:
   - Fixed 64-byte little-endian header (`magic = "GHFR"`, `version = 1`), followed by `quad_count * 48` bytes matching the exact GPU vertex buffer stride of `QuadInstance` (enabling zero-copy `gl.bufferSubData` / `queue.write_buffer` uploads!), followed by UTF-8 `GpuGlyphRun` entries.
4. **Stable C-ABI Symbols** (`native/src/gpu/cabi.rs`):
   - `nsh_ghostty_surface_revision(session_id: u64) -> u64`
   - `nsh_ghostty_surface_packet_encode(session_id: u64, out_ptr: *mut *mut u8, out_len: *mut usize) -> bool`
   - `nsh_ghostty_surface_packet_free(ptr: *mut u8, len: usize)`
   - `nsh_ghostty_surface_register_backend(name_ptr: *const u8, name_len: usize) -> bool`
   - Direct HarmonyOS `XComponent` `wgpu` surface lifecycle (`feature = "gpu"`):
     - `nsh_ghostty_wgpu_ohos_create(native_window: *mut c_void, width_px: u32, height_px: u32, scale: f32) -> *mut c_void`
     - `nsh_ghostty_wgpu_ohos_resize(handle: *mut c_void, width_px: u32, height_px: u32, scale: f32)`
     - `nsh_ghostty_wgpu_ohos_render_session(handle: *mut c_void, session_id: u64) -> i32`
     - `nsh_ghostty_wgpu_ohos_destroy(handle: *mut c_void)`

---

## 1. HarmonyOS (`nsh-platform-harmonyos`) Integration

HarmonyOS / OpenHarmony (API 20+, `arm64-v8a`) embeds NSH apps via `NshSurface` (`@nsh/harmonyos`) and renders GPU views into native `XComponent` surfaces driven by `NativeVSync` (see `nsh-platform-harmonyos/docs/embedding.md` and `docs/architecture.md`).

`nsh-ghostty` supports **two** clean integration paths on HarmonyOS:

### Path A: Rust `wgpu` + `OhosNdkWindowHandle` (Direct Zero-Copy `Arc<GpuScene>`)

If your HarmonyOS native runner crate (`libnsh_platform_harmonyos.so`) links `nsh-ghostty` with the default `gpu` feature on `aarch64-unknown-linux-ohos`, attach `WgpuTerminalRenderer` directly to the `XComponent`'s `OHNativeWindow*` using `raw_window_handle::OhosNdkWindowHandle` (Vulkan / GLES 3):

```rust
use std::ffi::c_void;
use std::ptr::NonNull;

use nsh_ghostty::gpu::registry::{
    acquire_scene, register_surface_backend, session_revision, NATIVE_SURFACE_COMPONENT,
};
use nsh_ghostty::gpu::wgpu_renderer::WgpuTerminalRenderer;
use raw_window_handle::{
    OhosDisplayHandle, OhosNdkWindowHandle, RawDisplayHandle, RawWindowHandle,
};

pub struct HarmonyGhosttySurface {
    renderer: WgpuTerminalRenderer,
    last_rev: u64,
    scale: f32,
}

impl HarmonyGhosttySurface {
    /// Call once when initializing your HarmonyOS NSH runner.
    pub fn register_backend() {
        register_surface_backend("harmony-xcomponent-wgpu");
    }

    /// Attach inside `OH_NativeXComponent_Callback::OnSurfaceCreated`.
    ///
    /// # Safety
    /// `native_window` must be a valid `OHNativeWindow*` owned by the `XComponent`.
    pub unsafe fn from_ohos_window(
        native_window: *mut c_void,
        width_px: u32,
        height_px: u32,
        scale: f32,
    ) -> Result<Self, String> {
        // Uses OhosNdkWindowHandle + low-latency 120Hz Mailbox/FifoRelaxed/Fifo swapchain!
        let renderer = unsafe {
            WgpuTerminalRenderer::from_ohos_window(native_window, width_px, height_px)?
        };
        Ok(Self {
            renderer,
            last_rev: 0,
            scale,
        })
    }

    /// Call on `NativeVSync` or when ArkUI prop `frameRev` updates.
    pub fn draw_session(&mut self, session_id: u64) -> Result<bool, String> {
        let rev = session_revision(session_id);
        if rev == 0 || rev == self.last_rev {
            return Ok(false);
        }
        let Some(scene) = acquire_scene(session_id) else {
            return Ok(false);
        };
        self.renderer.render_to_surface(&scene, self.scale)?;
        self.last_rev = rev;
        Ok(true)
    }
}
```

### Path B: ArkTS `NshSurface.registerComponent("nsh-ghostty.surface", ...)` + C-API `XComponent` (GLES 3.0)

When embedding NSH in an ArkTS HarmonyOS app (zero Rust coupling in the host UI layer), register `"nsh-ghostty.surface"` on `NshSurface` and drive an `XComponent` via EGL/GLES 3.0 using `QUAD_VERT_GLES3`, `QUAD_FRAG_GLES3`, `GLYPH_VERT_GLES3`, `GLYPH_FRAG_GLES3`, and `nsh_ghostty`'s C-ABI symbols:

```ts
// entry/src/main/ets/pages/TerminalPage.ets
import { NshSurface } from '@nsh/harmonyos';
import ghosttyNative from 'libghostty_xcomponent.so'; // C++ N-API wrapper around XComponent + GLES 3

@Entry
@Component
struct TerminalPage {
  private surface: NshSurface = new NshSurface(this.getUIContext());

  aboutToAppear(): void {
    // 1. Tell nsh-ghostty that HarmonyOS XComponent GPU surface is available
    ghosttyNative.registerGhosttyBackend('harmony-xcomponent-gles3');

    // 2. Register the native component matching NATIVE_SURFACE_COMPONENT
    this.surface.registerComponent('nsh-ghostty.surface', (handle: number) => {
      return ghosttyNative.createTerminalXComponentController(handle, {
        onPropUpdate: (props: Record<string, Object>) => {
          const sessionId = Number(props['sessionId'] ?? 0);
          const frameRev = Number(props['frameRev'] ?? 0);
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

On the C++ `XComponent` compositor thread (`libghostty_xcomponent.so`), pull the `GHFR` binary frame only when `nsh_ghostty_surface_revision(session_id)` advances and upload the packed 48-byte `QuadInstance` slice directly to GLES 3.0:

```cpp
// C++ HarmonyOS XComponent GLES 3.0 draw callback
extern "C" {
  uint64_t nsh_ghostty_surface_revision(uint64_t session_id);
  bool     nsh_ghostty_surface_packet_encode(uint64_t session_id, uint8_t** out_ptr, size_t* out_len);
  void     nsh_ghostty_surface_packet_free(uint8_t* ptr, size_t len);
  bool     nsh_ghostty_surface_register_backend(const uint8_t* name, size_t len);
}

void draw_frame_gles3(uint64_t session_id, uint64_t& last_rev, Gles3State& gl) {
  uint64_t rev = nsh_ghostty_surface_revision(session_id);
  if (rev == 0 || rev == last_rev) return;

  uint8_t* ptr = nullptr;
  size_t len = 0;
  if (!nsh_ghostty_surface_packet_encode(session_id, &ptr, &len)) return;

  // Header is 64 bytes; packed 48-byte QuadInstance array starts at ptr + 64!
  uint32_t quad_count = 0;
  memcpy(&quad_count, ptr + 56, sizeof(uint32_t));
  glBindBuffer(GL_ARRAY_BUFFER, gl.quad_vbo);
  glBufferData(GL_ARRAY_BUFFER, quad_count * 48, ptr + 64, GL_STREAM_DRAW);
  glDrawArraysInstanced(GL_TRIANGLES, 0, 6, quad_count);

  // Pass 2: upload & draw UTF-8 glyph runs starting at ptr + 64 + quad_count * 48
  // using OH_Drawing_Typography or a GLES3 R8/RGBA glyph atlas...

  nsh_ghostty_surface_packet_free(ptr, len);
  last_rev = rev;
}
```

---

## 2. Mini-Program Integration (微信小程序 / 支付宝小程序)

Mini-Programs run JavaScript without native Rust threads, connecting either to:
- a remote terminal server / edge worker running `nsh-ghostty` (`GhosttySession.gpuPacket()` streamed over binary WebSocket frames), or
- an embedded WASM build of `nsh-ghostty` producing binary `GHFR` `Uint8Array` packets.

`nsh-ghostty` ships a zero-DOM TypeScript GPU pipeline (`src/gpu/`):
- `createMiniProgramTerminal(...)` auto-selects **`<canvas type="webgl2">`** (2 instanced GPU draw calls via `WebGL2TerminalRenderer`) and falls back automatically to **`<canvas type="2d">`** on older runtimes!

### WeChat Mini-Program (微信小程序) Example

**`pages/terminal/index.wxml`**:
```xml
<view class="term-shell">
  <canvas
    id="ghostty-canvas"
    type="webgl2"
    class="term-canvas"
    bindtouchstart="onTouch"
    bindtouchmove="onTouch"
    bindtouchend="onTouch"
    bindtap="onTouch"
  />
  <!-- Hidden soft-keyboard sink triggered on canvas tap -->
  <input
    class="hidden-input"
    focus="{{inputFocused}}"
    value="{{inputBuffer}}"
    confirm-type="send"
    bindinput="onSoftInput"
    bindconfirm="onSoftConfirm"
  />
</view>
```

**`pages/terminal/index.ts`**:
```ts
import { createMiniProgramTerminal, type MiniProgramTerminalAdapter } from "nsh-ghostty";

Page({
  data: { inputFocused: false, inputBuffer: "" },
  terminal: null as MiniProgramTerminalAdapter | null,
  socket: null as WechatMiniprogram.SocketTask | null,

  onReady() {
    const pixelRatio = wx.getWindowInfo().pixelRatio;

    wx.createSelectorQuery()
      .select("#ghostty-canvas")
      .fields({ node: true, size: true })
      .exec((res) => {
        const { node: canvas, width, height } = res[0];
        this.terminal = createMiniProgramTerminal({
          canvas,
          preferWebGL2: true,
          pixelRatio,
          createOffscreenCanvas: (w, h) =>
            wx.createOffscreenCanvas({ type: "2d", width: w, height: h }),
          onAction: (action) => {
            if (action.type === "focus") {
              this.setData({ inputFocused: true });
            } else if (action.type === "input") {
              this.socket?.send({ data: JSON.stringify({ type: "input", data: action.data }) });
            } else if (action.type === "scroll") {
              this.socket?.send({ data: JSON.stringify({ type: "scroll", delta: action.deltaLines }) });
            } else if (action.type === "resize") {
              this.socket?.send({
                data: JSON.stringify({ type: "resize", cols: action.cols, rows: action.rows }),
              });
            }
          },
        });

        this.terminal.resize(width, height, pixelRatio);

        // Stream binary GHFR packets from a backend running GhosttySession.gpuPacket()
        this.socket = wx.connectSocket({ url: "wss://terminal.example.com/ghfr" });
        this.socket.onMessage(({ data }) => {
          if (data instanceof ArrayBuffer) {
            this.terminal?.renderPacket(new Uint8Array(data));
          }
        });
      });
  },

  onTouch(e: any) {
    this.terminal?.handleTouch(e);
  },

  onSoftInput(e: any) {
    const text = e.detail?.value ?? "";
    if (text) {
      this.terminal?.handleKeyboardInput(text);
      this.setData({ inputBuffer: "" });
    }
  },

  onSoftConfirm() {
    this.terminal?.handleVirtualKey("Enter");
  },

  onUnload() {
    this.socket?.close({});
    this.terminal?.dispose();
  },
});
```

### Alipay Mini-Program (支付宝小程序) Notes

Use `my.createSelectorQuery().select("#ghostty-canvas").node().exec(...)`, `my.getSystemInfoSync().pixelRatio`, and `createOffscreenCanvas: (w, h) => my.createOffscreenCanvas(w, h)`. If a given Alipay runtime version does not expose `"webgl2"`, pass `<canvas type="2d">` or leave `preferWebGL2: true` — `createMiniProgramTerminal` automatically detects the missing WebGL 2 context and renders identically via its Canvas 2D fallback!

---

## 3. macOS, iOS, Windows, Linux & Android (`nshm` Platforms)

Any `nshm` platform backend plugs into `nsh-ghostty` in 3 steps:

1. **Register the backend name at startup**:
   ```rust
   nsh_ghostty::gpu::registry::register_surface_backend("wgpu-metal-nsview");
   // or "wgpu-vulkan-android", "wgpu-dx12-hwnd", "wgpu-wayland", "wgpu-uikit"
   ```
2. **Register the `"nsh-ghostty.surface"` native component**:
   - **macOS (`#[native_components(macos)]`)**: attach `nsh_ghostty::gpu::macos_surface::MacOsMetalSurface::attach_ns_view(ns_view, width_px, height_px, scale)` and call `surface.render_session(session_id)` whenever prop `frameRev` changes.
   - **iOS (`UIView` / `CAMetalLayer`)**: pass `RawWindowHandle::UiKit(UiKitWindowHandle::new(ui_view))` + `RawDisplayHandle::UiKit(UiKitDisplayHandle::new())` to `WgpuTerminalRenderer::from_raw_window_handle(...)`.
   - **Windows (`HWND`)**: pass `RawWindowHandle::Win32(Win32WindowHandle::new(hwnd))` + `RawDisplayHandle::Windows(...)` to `WgpuTerminalRenderer::from_raw_window_handle(...)` (uses DX12 / Vulkan).
   - **Linux (Wayland / X11)**: pass `WaylandWindowHandle` / `XlibWindowHandle` / `XcbWindowHandle` to `WgpuTerminalRenderer::from_raw_window_handle(...)` (uses Vulkan / GLES).
   - **Android (`ANativeWindow` / `SurfaceView`)**: pass `AndroidNdkWindowHandle` to `WgpuTerminalRenderer::from_raw_window_handle(...)` (uses Vulkan / GLES) OR pull `GHFR` binary packets over JNI via `nsh_ghostty_surface_packet_encode`.
3. **Read the props passed to `"nsh-ghostty.surface"`**:
   | Prop | Type | Description |
   |---|---|---|
   | `sessionId` | `number` (`u64`) | Registry session ID for `acquire_scene(id)` / `nsh_ghostty_surface_packet_encode(id, ...)` |
   | `frameRev` | `number` (`u64`) | Monotonic frame counter bumped every time a new `GpuScene` is published |
   | `width`, `height` | `number` | Logical surface size in points |
   | `fontFamily`, `fontSize`, `lineHeight`, `padding` | `string` / `number` | Typography and cell layout metrics |
   | `theme` | `string` | Active terminal theme preset name |
   | `focused` | `boolean` | Focus state for cursor style & keyboard capture |

---

## 4. `GHFR` Binary Wire Specification (v1, Little-Endian)

| Byte Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| `0` | 4 | `magic` | `[u8; 4]` | ASCII `"GHFR"` (`0x47 0x48 0x46 0x52`) |
| `4` | 2 | `version` | `u16` | `1` |
| `6` | 2 | `flags` | `u16` | Reserved (`0`) |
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

- **Quad record (48 bytes, 16-byte aligned start at offset 64)**:
  `rect: [f32; 4]` (0..16), `color: [f32; 4]` (16..32), `kind: u32` (32..36), `params: [f32; 3]` (36..48).
  - `kind`: `0` SolidRect, `1` HollowBorder, `2` SingleUnderline, `3` DoubleUnderline, `4` CurlyUnderline, `5` DottedUnderline, `6` DashedUnderline, `7` RoundedPill.
- **Glyph run record (`36 + text_byte_len` bytes)**:
  `col: u16` (0..2), `row: u16` (2..4), `x: f32` (4..8), `y: f32` (8..12), `color: [f32; 4]` (12..28), `flags: u32` (28..32), `text_byte_len: u32` (32..36), `utf8_bytes: [u8; text_byte_len]`.
  - `flags`: bit 0 = bold, bit 1 = italic, bit 2 = faint, bit 3 = wide, bit 4 = cursor_inverted.
