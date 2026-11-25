# `nsh-ghostty` HarmonyOS Integration Example

A real-device [Native Shell (NSH 0.7+)](https://github.com/longbridge/nsh) HarmonyOS / OpenHarmony integration showcase and 120Hz GPU performance regression suite for [`nsh-ghostty`](https://github.com/richerfu/nsh-ghostty), built on [`nsh-platform-harmonyos`](https://github.com/huacnlee/nsh-platform-harmonyos) and the reusable [`platforms/harmonyos/`](../../platforms/harmonyos/README.md) 120Hz `XComponent` GPU surface package.

## What This Example Demonstrates

1. **Both `nsh-ghostty` integration modes on HarmonyOS (ArkUI)**:
   - `<GhosttyTerminal renderer="auto" showStatusBar showSearchBar showContextMenu showTouchBar />` with `createTerminalController()`
   - Drop-in `<GhosttyProvider><Terminal /></GhosttyProvider>` compatibility mode
2. **Full Phase-2 GPU & Terminal Capabilities on HUAWEI Maleoon GPUs**:
   - **Color Emoji** (`🎨 🚀 🔥 ✨ 👻`) via dual-channel RGBA color atlas + **OpenType Ligatures** (`-> => != === <= >= |> ::`) via `swash` cached shaping
   - **Kitty Graphics Protocol** inline RGBA image rendering (`Pass 3` GPU textures across all 3 Z-layers)
   - **Custom WGSL Post-Process Shaders** (`CRT` scanline/vignette toggle via `postProcessShader` -> `nsh_ghostty_wgpu_ohos_set_post_process`)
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

1. **NSH `0.7.0+`** and **Rust OHOS target**:
   ```sh
   rustup target add aarch64-unknown-linux-ohos
   ```
2. **DevEco Studio** (or OpenHarmony NDK API 20+ with `OHOS_NDK_HOME` and `hdc` / `hvigorw` / `ohpm`).
3. **`nsh-platform-harmonyos`**:
   - Via NSH: `nsh add github:huacnlee/nsh-platform-harmonyos`
   - Or put a locally built `nsh-platform-harmonyos` binary on `PATH` (and optionally set `NSH_HARMONYOS_SOURCE=/path/to/nsh-platform-harmonyos`).

---

## Running & Signing on a Real HarmonyOS Device

### 1. Generate the DevEco project & native library (`libnsh_platform_harmonyos.so`)

```sh
# From the repository root (zero-Zig pure-Rust VT default):
nsh package examples/harmonyos --target harmonyos --arch arm64 --release --no-hap -o examples/harmonyos/.nsh/harmonyos/project
```

#### Optional: Link Official Cross-Compiled `libghostty-vt 1.0.1` (SIMD + Native Kitty PNG)

If Zig `0.17.x` is installed, you can cross-compile official `libghostty-vt 1.0.1` for `aarch64-linux-musl` (HarmonyOS) and link it via `--features libghostty-cross`:

```sh
./scripts/build-libghostty-ohos.sh --out target/libghostty-vt-ohos-arm64
export GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64"
cargo check --lib --target aarch64-unknown-linux-ohos --features libghostty-cross
```

### 2. Wire the 120 FPS HarmonyOS `XComponent` GPU Surface (`Maleoon` / `wgpu-gles`)

```sh
node platforms/harmonyos/wire-gpu-surface.mjs \
  --project examples/harmonyos/.nsh/harmonyos/project
```

(Or use the local convenience wrapper `node examples/harmonyos/scripts/wire-gpu-surface.mjs`.)

> **HarmonyOS 120Hz Display Note**: On HarmonyOS PC / tablets with LTPO displays (e.g., HUAWEI MateBook Pro), **Settings → Display & Brightness → Screen Refresh Rate** defaults to **Smart (`智能`, `xmlModeId = -1`)**, where `render_service/hgm` enforces `LTPO-DEFAULT PACKAGES 60` on unlisted third-party bundle IDs. Switch to **High (`高 · 120Hz`, `xmlModeId = 2`)** to benchmark full 120Hz hardware VSync (`8.33 ms/frame`).

### 3. Configure signing locally (never commit keys!)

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

### 4. Build, install & launch on a connected device

```sh
hdc list targets
cd examples/harmonyos/.nsh/harmonyos/project
ohpm install --all
hvigorw assembleHap --mode module -p product=default -p buildMode=release --no-daemon
hdc -t <DEVICE_ID> install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc -t <DEVICE_ID> shell aa start -b <YOUR_BUNDLE_NAME> -a EntryAbility
```

### 5. Run Automated Tests (`App.test.tsx`)

```sh
# Headless on host (NSH 0.7.0+)
nsh test examples/harmonyos/App.test.tsx

# On a real HarmonyOS / OpenHarmony device
nsh test examples/harmonyos --target harmonyos --device <DEVICE_ID>
```

---

## Verified Real-Device Benchmarks (HUAWEI MateBook Pro · Maleoon 916 · 120Hz)

Measured on **HUAWEI MateBook Pro (`HAD-W32`, HarmonyOS `7.0.0.115` API 26, Kirin X90, HUAWEI Maleoon 916 OpenGL ES 3.2, `3120×2080@120Hz`, scale `1.9`)** with NSH `0.7.0`, `platforms/harmonyos/` (`harmony-xcomponent-wgpu`), and official cross-compiled `libghostty-vt 1.0.1` (`--features libghostty-cross`):

| Metric | Measured Result |
| --- | --- |
| VT Engine | `libghostty-vt` (`1.0.1`, Zig `0.17.0` `-Doptimize=ReleaseFast -Dsimd=true`) |
| VT Throughput (2,000 lines ANSI + CJK + Color Emoji + Ligatures) | **`63.78 MB/s`** (`279,414 B` in `4.18 ms`) |
| 10,000-Char Ultra-Long Single Line | **`0.06 ms`** (verified intact) |
| 5,000-Line Scrollback Burst + Search | **`2.62 ms`** write · **`7.38 ms`** search |
| Hardware DisplaySync VSync | **`119.9 Hz`** (`avg 8.34 ms`, `p50 8.33 ms`, `RenderService` `+127` frames @ `120 Hz` / `+0` @ `60 Hz`) |
| 120-Frame Live Streaming + Scroll (`harmony-xcomponent-wgpu`) | **`120.5 FPS`** · `avg 8.30 ms` · `p50 8.34 ms` · `p95 9.08 ms` · `max 10.09 ms` · **`0` slow frames** |
| `GHFR v2` Packet (Encode + Decode + 24×24 Kitty RGBA Image) | **`0.592 ms` avg** / `0.939 ms` p95 · `6,450 B` (`1q / 64r / 1img`) |
| Maleoon 916 GPU Surface + CRT WGSL Post-Process | `2–3` draws/frame (`Pass 1–3`), CRT shader compiles in `13.5 ms` (`set_post_process active=1`, 0 errors) |
