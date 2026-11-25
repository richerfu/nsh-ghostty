# `nsh-ghostty` HarmonyOS Integration Example

A real-device [Native Shell (NSH)](https://github.com/longbridge/nsh) HarmonyOS / OpenHarmony integration showcase and on-device performance regression suite for `nsh-ghostty`, built on [`nsh-platform-harmonyos`](https://github.com/huacnlee/nsh-platform-harmonyos).

## What This Example Demonstrates

1. **Both `nsh-ghostty` integration modes on HarmonyOS (ArkUI)**:
   - `<GhosttyTerminal renderer="auto" showStatusBar showSearchBar showTouchBar />` with `createTerminalController()`
   - Drop-in `<GhosttyProvider><Terminal /></GhosttyProvider>` compatibility mode
2. **Mobile & 2-in-1 HarmonyOS UX**:
   - Interactive `<TerminalTouchBar>` (`ESC`, `TAB`, sticky `CTRL`, arrows, scroll-top / scroll-bottom)
   - Smooth touch scrollback, full TrueColor / 5 underline styles / CJK & Emoji rendering, theme switching, and OSC 0/2/7/9;4/52/777 events
3. **Built-in 6-Phase On-Device Performance Regression Runner (`Run Perf Suite` / `testID="run-perf"`)**:
   - **VT Throughput**: 2,000 lines of TrueColor ANSI + CJK + Emoji stream (MB/s & ms)
   - **Ultra-Long Line**: 10,000-character single line wrap & integrity check
   - **Scrollback Stress**: 5,000-line scrollback burst + full-history search latency
   - **120-Frame Live Stream + Scroll Animation**: Measures real device FPS, avg / p50 / p95 / max frame interval (ms)
   - **`GHFR` Binary GPU Packet**: 60-iteration binary GPU scene encode + zero-copy `DataView` decode latency, byte size, quad & glyph-run counts (`O(viewport)`)
   - **Touch Scroll & Resize Reflow**: Narrow portrait (`42×36`) → wide landscape (`120×34`) → `80×24` reflow check

---

## Prerequisites

1. **Rust OHOS target**:
   ```sh
   rustup target add aarch64-unknown-linux-ohos
   ```
2. **DevEco Studio** (or OpenHarmony NDK API 20+ with `OHOS_NDK_HOME` and `hdc` / `hvigorw` / `ohpm`).
3. **`nsh-platform-harmonyos`**:
   - Via NSH nightly: `nsh add github:huacnlee/nsh-platform-harmonyos`
   - Or put a locally built `nsh-platform-harmonyos` binary on `PATH` (and optionally set `NSH_HARMONYOS_SOURCE=/path/to/nsh-platform-harmonyos`).

---

## Running & Signing on a Real HarmonyOS Device

### 1. Generate the DevEco project & native library (`libnsh_platform_harmonyos.so`)

```sh
# From the repository root:
nsh package examples/harmonyos --target harmonyos --no-hap -o examples/harmonyos/.nsh/harmonyos/project
```

### 2. Wire the 120 FPS HarmonyOS `XComponent` GPU Surface (`Maleoon 916` / `wgpu-gles`)

By default, `<GhosttyTerminal renderer="auto" />` falls back to ArkUI CPU `Canvas` (`OH_Drawing_Typography`). To unlock true **120 FPS** zero-copy hardware GPU rendering (`2 instanced draw calls/frame` via `WgpuTerminalRenderer::from_ohos_window` on `OHNativeWindow*` with `OH_NativeXComponent_SetExpectedFrameRateRange(120)`), run the bundled surface bridge helper:

```sh
node examples/harmonyos/scripts/wire-gpu-surface.mjs \
  --project examples/harmonyos/.nsh/harmonyos/project
```

This compiles [`surface/nsh_ghostty_ohos_surface.c`](./surface/nsh_ghostty_ohos_surface.c) with the OHOS NDK into `entry/libs/arm64-v8a/libnsh_ghostty_ohos_surface.so`, stages [`surface/GhosttyGpuSurface.ets`](./surface/GhosttyGpuSurface.ets), and registers `"nsh-ghostty.surface"` (`harmony-xcomponent-wgpu`) on `NshSurface` inside the generated project.

> **HarmonyOS 120Hz Display Note**: On HarmonyOS PC / tablets with LTPO displays (e.g., HUAWEI MateBook Pro), `Settings → Display & Brightness → Screen Refresh Rate` defaults to **Smart (`智能`, `xmlModeId = -1`)**, where `render_service/hgm` enforces `LTPO-DEFAULT PACKAGES 60` on unlisted third-party bundle IDs. Switch to **High (`高 · 120Hz`, `xmlModeId = 2`)** to benchmark full 120Hz hardware VSync (`8.33 ms/frame`).

### 3. Configure signing locally (never commit keys!)

HarmonyOS devices require a Huawei-issued debug or release signing profile whose `.p7b` includes the target device's UDID (`hdc shell bm get -u`). Choose either:

- **Option A — DevEco Studio UI**:
  Open `examples/harmonyos/.nsh/harmonyos/project` in DevEco Studio → **File → Project Structure → Signing Configs** → **Automatically generate signature**. Subsequent `nsh run` / `nsh package` invocations automatically preserve `signingConfigs`.
- **Option B — Reuse an existing local DevEco signing profile**:
  ```sh
  node examples/harmonyos/scripts/apply-local-signing.mjs \
    --from /path/to/your/existing/ohos-project/build-profile.json5 \
    --project examples/harmonyos/.nsh/harmonyos/project
  ```
  (This copies `signingConfigs` into the gitignored `.nsh/harmonyos/project/build-profile.json5` and aligns `AppScope/app.json5` with the `.p7b`'s bundle name.)
- **Option C — OpenHarmony device / emulator (`--runtime-os openharmony`)**:
  No manual signing needed — `nsh-platform-harmonyos` automatically signs with the OpenHarmony SDK's debug keys!

### 4. Build, install & launch on a connected device

```sh
# List connected devices
hdc list targets

# Build signed HAP with DevEco's bundled JDK 17 & install on device
cd examples/harmonyos/.nsh/harmonyos/project
ohpm install --all
hvigorw assembleHap --mode module -p product=default -p buildMode=release --no-daemon
hdc -t <DEVICE_ID> install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc -t <DEVICE_ID> shell aa start -b <YOUR_BUNDLE_NAME> -a EntryAbility
```

### 5. Run Automated Device Tests (`App.test.tsx`)

```sh
# Headless on host (macOS/Linux/Windows)
nsh test examples/harmonyos/App.test.tsx

# On a real HarmonyOS / OpenHarmony device
nsh test examples/harmonyos --target harmonyos --device <DEVICE_ID>
```

---

## Architecture: HarmonyOS `XComponent` GPU Surface (`harmony-xcomponent-wgpu`)

[`surface/nsh_ghostty_ohos_surface.c`](./surface/nsh_ghostty_ohos_surface.c) + [`surface/GhosttyGpuSurface.ets`](./surface/GhosttyGpuSurface.ets) demonstrate the production HarmonyOS native surface integration documented in [`../../docs/platform-extension.md`](../../docs/platform-extension.md):

1. Registers `"nsh-ghostty.surface"` on `NshSurface` with an ArkUI `BuilderNode` wrapping `XComponent({ type: XComponentType.SURFACE, libraryname: "nsh_ghostty_ohos_surface" })`.
2. Dynamically resolves `nsh_ghostty_wgpu_ohos_{create,resize,render_session,render_session_force,destroy,surface_info,last_error}` and `nsh_ghostty_surface_{register_backend,revision}` from `libnsh_platform_harmonyos.so` (`dlopen(..., RTLD_NOLOAD)`).
3. Retains `OHNativeWindow*` (`OH_NativeWindow_NativeObjectReference`), calls `OH_NativeXComponent_SetExpectedFrameRateRange(120)`, and runs `WgpuTerminalRenderer::from_ohos_window` on a dedicated GPU `pthread` (preserving EGL context thread affinity and keeping ArkUI main-thread overhead under `0.05 ms/frame`).
4. Renders every terminal frame in **2 instanced GLES 3.2 draw calls** on HUAWEI Maleoon 916 with HarmonyOS `/system/fonts/NotoSansMono[wdth,wght].ttf` + `/system/fonts/HarmonyOS_Sans_SC.ttf` cached in the GPU glyph atlas.
