# `nsh-ghostty` HarmonyOS Integration Example

A real-device [Native Shell (NSH 0.10+)](https://github.com/longbridge/nsh) HarmonyOS / OpenHarmony integration showcase and 120Hz dual-path performance regression suite for [`nsh-ghostty`](https://github.com/richerfu/nsh-ghostty), powered by **zero-glue pure-Rust GPU surface registration** (`native/src/gpu/ohos_host.rs` + [`nsh-platform-harmonyos`](https://github.com/huacnlee/nsh-platform-harmonyos)'s `register_gpu_surface` extension point).

No C wrapper files, no ArkTS `BuilderNode` boilerplate, no `dlsym` shims, no secondary `.so`, and no post-build DevEco project patching are needed — `nsh-ghostty` auto-registers `"nsh-ghostty.surface"` directly inside `#[native_module("nsh-ghostty/native")]` on `target_env = "ohos"`.

## What This Example Demonstrates

1. **Both `nsh-ghostty` integration modes on HarmonyOS (ArkUI)**:
   - `<GhosttyTerminal renderer="auto" showStatusBar showSearchBar showContextMenu showTouchBar />` with `createTerminalController()` (live switcher between Pure-Rust 120Hz GPU `XComponent` and Cached 120Hz ArkUI Canvas)
   - Drop-in `<GhosttyProvider><Terminal /></GhosttyProvider>` compatibility mode
2. **Full Hardware GPU & Terminal Capabilities on HUAWEI Maleoon GPUs**:
   - **Color Emoji** (`🎨 🚀 🔥 ✨ 👻`) via dual-channel RGBA color atlas + **OpenType Ligatures** (`-> => != === <= >= |> ::`) via `swash` cached shaping
   - **Kitty Graphics Protocol** inline RGBA image rendering (`Pass 3` GPU textures across all 3 Z-layers)
   - **Custom WGSL Post-Process Shaders** (`CRT` scanline/vignette toggle via `postProcessShader` -> `OhosGhosttySurface::apply_post_process`)
   - **OSC 133 Semantic Prompts** (`↑Prompt` jump) + **Auto-Detected URLs & File Paths** + **Custom Runtime Theme JSON** (`Cyber` theme toggle)
   - Interactive `<TerminalTouchBar>` (`ESC`, `TAB`, sticky `CTRL`, arrows, `Top` / `Bottom`)
3. **Built-in 6-Phase On-Device 120Hz Performance Regression Runner (`Run Perf Suite` / `testID="run-perf"`)**:
   - **VT Throughput**: 2,000 lines of TrueColor ANSI + CJK + Color Emoji + Ligatures (MB/s & ms)
   - **Ultra-Long Line**: 10,000-character single line wrap & integrity check
   - **Scrollback Stress**: 5,000-line scrollback burst + full-history search latency
   - **DisplaySync VSync Probe + 120-Frame Live Stream**: Measures raw DisplaySync VSync Hz plus live 120-frame streaming FPS, avg / p50 / p95 / max frame interval (ms)
   - **`GHFR v2` Binary GPU Packet**: 60-iteration binary GPU scene encode + zero-copy `DataView` decode latency (including Kitty Graphics placement & texture payload)
   - **Capabilities & Reflow Check**: Narrow (`42×36`) → wide (`120×34`) → `80×24` reflow, OSC 133 prompt navigation, auto URL link detection, custom theme JSON, and Kitty image verification

---

## Prerequisites

1. **NSH `0.10.0+`** and **Rust OHOS target**:
   ```sh
   rustup target add aarch64-unknown-linux-ohos
   ```
2. **Zig `0.17.x`** (to cross-compile official `libghostty-vt 1.0.1` into `libghostty-vt.a` via `scripts/build-libghostty-ohos.sh`).
3. **DevEco Studio** (or OpenHarmony NDK API 20+ with `OHOS_NDK_HOME` and `hdc` / `hvigorw` / `ohpm`).
4. **`nsh-platform-harmonyos` 0.10.0**. This example already declares the platform in `nsh.json` and pins it in `nsh.lock`. NSH prefers the app's platform over a CLI on `PATH`.

   For apps without a platform dependency, [cargo-binstall](https://github.com/cargo-bins/cargo-binstall) can install the prebuilt CLI on `PATH`.

   ```sh
   cargo binstall nsh-platform-harmonyos@0.10.0
   ```

   To pin the platform in another app instead, run `nsh add nsh-platform-harmonyos@0.10.0` in that app's directory. For local backend development, set `NSH_HARMONYOS_SOURCE=/path/to/nsh-platform-harmonyos`.

---

## Running & Signing on a Real HarmonyOS Device

### 1. Cross-compile official `libghostty-vt 1.0.1` & package the DevEco project

HarmonyOS builds directly against official **`libghostty-vt 1.0.1`** (SIMD parser + native Kitty Graphics PNG decode + Ghostty OSC 133) and embeds the pure-Rust GPU `XComponent` host directly inside `libnsh_platform_harmonyos.so`:

```sh
# 1a. Cross-compile libghostty-vt.a for HarmonyOS (aarch64-linux-musl)
./scripts/build-libghostty-ohos.sh --out target/libghostty-vt-ohos-arm64
export GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64"

# 1b. Verify Rust OHOS compilation or generate the DevEco project directly (zero post-build patching!)
cargo check --lib --target aarch64-unknown-linux-ohos
nsh package examples/harmonyos --target harmonyos --arch arm64 --release --no-hap -o examples/harmonyos/.nsh/harmonyos/project
```

> **Zero-Glue Packaging**: `entry/libs/arm64-v8a/` contains only `libnsh_platform_harmonyos.so` and `entry/src/main/ets/pages/Index.ets` remains completely stock — no secondary C N-API `.so` or ArkTS surface wrapper is required.

> **HarmonyOS 120Hz Display Note**: On HarmonyOS PC / tablets with LTPO displays (e.g., HUAWEI MateBook Pro), **Settings → Display & Brightness → Screen Refresh Rate** defaults to **Smart (`智能`, `xmlModeId = -1`)**, where `render_service/hgm` enforces `LTPO-DEFAULT PACKAGES 60` on unlisted third-party bundle IDs. Switch to **High (`高 · 120Hz`, `xmlModeId = 2`)** to benchmark full 120Hz hardware VSync (`8.33 ms/frame`).

### 2. Configure signing locally (never commit keys!)

HarmonyOS devices require a Huawei-issued debug or release signing profile whose `.p7b` includes the target device's UDID (`hdc shell bm get -u`). Choose either:

- **Option A — DevEco Studio UI**:
  Open `examples/harmonyos/.nsh/harmonyos/project` in DevEco Studio → **File → Project Structure → Signing Configs** → **Automatically generate signature**.
- **Option B — Reuse an existing local DevEco signing profile**:
  ```sh
  node examples/harmonyos/scripts/apply-local-signing.mjs \
    --from /path/to/your/existing/ohos-project/build-profile.json5 \
    --project examples/harmonyos/.nsh/harmonyos/project
  ```
- **Option C — OpenHarmony device / emulator (`--runtime-os openharmony`)**:
  No manual signing needed — `nsh-platform-harmonyos` automatically signs with the OpenHarmony SDK's debug keys.

### 3. Build, install & launch on a connected device

```sh
hdc list targets
cd examples/harmonyos/.nsh/harmonyos/project
ohpm install --all
hvigorw assembleHap --mode module -p product=default -p buildMode=release --no-daemon
hdc -t <DEVICE_ID> install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc -t <DEVICE_ID> shell aa start -b <YOUR_BUNDLE_NAME> -a EntryAbility
```

### 4. Run Automated Tests (`App.test.tsx`)

```sh
# Headless on host (NSH 0.10.0+)
nsh test examples/harmonyos/App.test.tsx

# On a real HarmonyOS / OpenHarmony device
nsh test examples/harmonyos --target harmonyos --device <DEVICE_ID>
```

---

## Verified Real-Device Dual-Path Benchmarks (HUAWEI MateBook Pro · Maleoon 916 · 120Hz)

Measured on **HUAWEI MateBook Pro (`HAD-W32`, HarmonyOS `7.0.0.115` API 26, Kirin X90, HUAWEI Maleoon 916 OpenGL ES 3.2, `3120×2080@120Hz`, scale `1.90`)** with NSH `0.7.0`, zero-glue pure-Rust `native/src/gpu/ohos_host.rs` + `nsh-platform-harmonyos`, and official cross-compiled `libghostty-vt 1.0.1`:

| Metric | Old Uncached ArkUI Canvas | Cached ArkUI Canvas + 120Hz Vote (`renderer="canvas"`) | Pure-Rust GPU `XComponent` (`renderer="auto"`, zero C/ArkTS) |
| --- | --- | --- | --- |
| Active Renderer Backend | `canvas` (uncached, 60Hz) | `canvas` (`XComponent count = 0`) | `harmony-xcomponent-wgpu` (`wgpu-gles / Maleoon 916`) |
| VT Engine | `libghostty-vt 1.0.1` | `libghostty-vt 1.0.1` | `libghostty-vt 1.0.1` |
| VT Throughput (2K ANSI + CJK + Color Emoji + Ligatures) | — | **`68.52 MB/s`** (`3.89 ms`) | **`86.95 MB/s`** (`3.06 ms`) |
| 10,000-Char Ultra-Long Single Line | `0.13 ms` | **`0.07 ms`** | **`0.03 ms`** |
| 5,000-Line Scrollback Burst Write | `4.68 ms` | **`2.53 ms`** | **`2.30 ms`** |
| Hardware DisplaySync VSync | ~60 Hz | **`120.1 Hz`** (`avg 8.33 ms`, `p50 8.33 ms`) | **`120.0 Hz`** (`avg 8.34 ms`, `p50 8.35 ms`) |
| **120-Frame Live Streaming + Scroll** | `60.1 FPS` (`avg 16.63 ms`) | **`119.4 FPS`** (**+98.7%**, `avg 8.37 ms`, `p50 8.33 ms`, `p95 10.58 ms`, `max 17.52 ms`, **`0` slow frames**) | **`119.8 FPS`** (`avg 8.35 ms`, `p50 8.32 ms`, `p95 8.92 ms`, `max 10.87 ms`, **`0` slow frames**) |
| `RenderService RefreshRateCounts` Delta | `60 Hz` | **`+122` @ 120Hz / `+0` @ 60Hz** | **`+127` @ 120Hz / `+0` @ 60Hz** |
| `GHFR v2` Packet (60-iter avg / p95) | — | `0.408 ms` / `0.465 ms` (`6,450 B`) | `0.568 ms` / `0.861 ms` (`6,450 B`, `1q / 64r / 1img`) |
| Maleoon 916 GPU Cost & CRT WGSL | — | Cached `OH_Drawing_Typography` | `2–3` draws/frame (`avgGpuMs 4.22 ms`), CRT compiles in `14.88 ms` (`0` errors) |
