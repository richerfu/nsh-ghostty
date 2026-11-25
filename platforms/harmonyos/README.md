# `platforms/harmonyos` — Reusable 120Hz HarmonyOS `XComponent` GPU Surface for `nsh-ghostty`

Drop-in HarmonyOS / OpenHarmony (`arm64-v8a`, API 20+) native GPU surface package for any [Native Shell (NSH)](https://github.com/longbridge/nsh) app embedding `nsh-ghostty`.

Upgrades `<GhosttyTerminal renderer="auto" />` from ArkUI CPU `Canvas` (`OH_Drawing_Typography`, ~60–65 FPS) to live hardware **OpenGL ES 3.2 (`wgpu-gles`) on HUAWEI Maleoon GPUs** at a locked **120 FPS (`8.33 ms/frame`, `~3.4 ms` GPU render time)** with:

- **2-draw-call instanced Pass 1 (Quads) + Pass 2 (Dual-Channel Grayscale + Color Emoji Atlas)**
- **Pass 3 Kitty Graphics Inline Images** across all 3 Z-layers (`BelowBackground`, `BelowText`, `AboveText`)
- **OpenType Ligatures** (`->`, `=>`, `!=`, `===`, `|>`, `::`) via `swash` shaping cache
- **Custom WGSL Post-Process Shaders** (`postProcessShader` prop / `setPostProcess()` — e.g. CRT scanlines)
- **Dedicated GPU Render Thread (`pthread`)** preserving EGL context thread affinity and keeping ArkUI main-thread overhead `< 0.05 ms/frame`
- **120Hz Frame-Rate Voting** via `OH_NativeXComponent_SetExpectedFrameRateRange({ 120, 120, 120 })`

---

## Contents

| File | Purpose |
| --- | --- |
| [`c/nsh_ghostty_ohos_surface.c`](./c/nsh_ghostty_ohos_surface.c) | ~380-line zero-dependency HarmonyOS NDK N-API + `OH_NativeXComponent` bridge (`~15 KB` stripped `.so`). Resolves `nsh_ghostty_wgpu_ohos_*` symbols from `libnsh_platform_harmonyos.so` via `dlopen(..., RTLD_NOLOAD)`. |
| [`ets/GhosttyGpuSurface.ets`](./ets/GhosttyGpuSurface.ets) | ArkTS `BuilderNode` wrapping `XComponent({ type: XComponentType.SURFACE, libraryname: "nsh_ghostty_ohos_surface" })` + `registerGhosttyGpuSurface(surface, uiContext)`. |
| [`types/libnsh_ghostty_ohos_surface/`](./types/libnsh_ghostty_ohos_surface/index.d.ts) | Strict ArkTS/TypeScript declarations & `oh-package.json5`. |
| [`wire-gpu-surface.mjs`](./wire-gpu-surface.mjs) | One-command NDK compiler & DevEco project installer. |

---

## Quick Integration (2 Minutes)

### Step 1: Package your NSH HarmonyOS project

```sh
nsh package <your-app> --target harmonyos --arch arm64 --release --no-hap -o <ohos-project>
```

### Step 2: Compile & wire the 120Hz `XComponent` GPU surface

```sh
node platforms/harmonyos/wire-gpu-surface.mjs \
  --project <ohos-project> \
  --ndk "$OHOS_NDK_HOME"
```

### Step 3 (or manual ArkTS registration)

If your HarmonyOS host manages its own `Index.ets`, copy `ets/GhosttyGpuSurface.ets` and `libnsh_ghostty_ohos_surface.so` into your `entry` module and call `registerGhosttyGpuSurface` in `aboutToAppear()` before loading your NSH bundle:

```ts
import { NshSurface } from "@nsh/harmonyos";
import { registerGhosttyGpuSurface } from "./GhosttyGpuSurface";

@Entry
@Component
struct Index {
  private surface: NshSurface = new NshSurface(this.getUIContext());

  aboutToAppear(): void {
    registerGhosttyGpuSurface(this.surface, this.getUIContext());
    this.surface.loadResource("bundle.js");
  }
}
```

### Step 4: Optional — Cross-Compile Official `libghostty-vt 1.0.1` for HarmonyOS

By default, `aarch64-unknown-linux-ohos` builds use the zero-Zig pure-Rust VT fallback so builds require only the OHOS NDK. To enable full native `libghostty-vt 1.0.1` (SIMD parser + native Kitty Graphics PNG decode + Ghostty OSC 133) on HarmonyOS:

```sh
# 1. Cross-compile libghostty-vt.a with Zig 0.17.x
./scripts/build-libghostty-ohos.sh --out target/libghostty-vt-ohos-arm64

# 2. Build with libghostty-cross feature + GHOSTTY_VT_LIB_DIR
export GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64"
cargo check --lib --target aarch64-unknown-linux-ohos --features libghostty-cross
```

---

## HarmonyOS 120Hz LTPO Note

On HarmonyOS PC / tablets with LTPO panels (such as HUAWEI MateBook Pro `HAD-W32`), **Settings → Display & Brightness → Screen Refresh Rate** defaults to **Smart (`智能`, `xmlModeId = -1`)**, where `render_service/hgm` applies `LTPO-DEFAULT PACKAGES 60` to unlisted third-party bundle IDs. Switch to **High (`高 · 120Hz`, `xmlModeId = 2`)** to benchmark sustained 120Hz VSync (`8.33 ms/frame`).
