# nsh-ghostty

[English](README.md) | [简体中文](README.zh-CN.md)

[![CI](https://github.com/richerfu/nsh-ghostty/actions/workflows/ci.yml/badge.svg)](https://github.com/richerfu/nsh-ghostty/actions/workflows/ci.yml)
[![NSH](https://img.shields.io/badge/NSH-0.7%2B-61afef)](https://nsh.dev)
[![libghostty-vt](https://img.shields.io/badge/libghostty--vt-1.0.1-7aa2f7)](https://ghostty.org)
[![License](https://img.shields.io/badge/license-Apache--2.0-9ece6a)](LICENSE)

为 [Native Shell (NSH 0.7+)](https://nsh.dev) 打造的 **Ghostty 官方 `libghostty-vt` 1.0.1** 终端引擎组件（Rust + TSX 混合 `nshm`），内置 **120Hz `wgpu` GPU 渲染管线**、彩色 Emoji RGBA 图集、OpenType 编程连字、3 层 Kitty Graphics 内联图片、OSC 133 语义提示符跳转、URL/文件路径自动识别与悬停高亮、运行时自定义主题 JSON、自定义 WGSL 后处理着色器，并完整覆盖 **macOS（含独立真机 TTY Metal 应用 `examples/macos/`）、iOS、Windows、Linux、Android、鸿蒙 HarmonyOS（零胶水纯 Rust `nsh-platform-harmonyos` 120Hz GPU Surface：MateBook Pro Maleoon 916 真机实测纯 Rust GPU 119.8 FPS / 缓存 ArkUI Canvas 119.4 FPS）、微信/支付宝小程序（WebGL 2）以及 Web（`ghostty-vt.wasm` + WebGL 2）**。

---

## 核心特性

- **Rust（RS）与 TSX 双端一等公民**：Rust 下使用 `ghostty_terminal()` / `ghostty_provider()`，TSX 下使用 `<GhosttyTerminal>` / `<GhosttyProvider>`，共享同一套 `libghostty-vt` 引擎与 GPU/Canvas 渲染管线。
- **120Hz 实例化 `wgpu` GPU 管线**：每帧仅 2–3 次 Draw Call（Pass 1 实例化四边形 + 解析式 GPU 波浪下划线；Pass 2 `R8Unorm` 灰度字形 + `Rgba8Unorm` 彩色 Emoji 双图集、`swash` OpenType 连字与感知 sRGB 混合；Pass 3 Kitty Graphics 三层 Z-order 内联图像；可选全屏自定义 WGSL 后处理如自适应 CRT 扫描线），同时保留 NSH 批量 Canvas 渲染路径（`renderer?: "auto" | "gpu" | "canvas"`）。
- **零胶水纯 Rust 鸿蒙 120Hz 集成**：在 `target_env = "ohos"` 下，`native/src/gpu/ohos_host.rs` 在 `#[native_module("nsh-ghostty/native")]` 中直接通过 `nsh-platform-harmonyos` 的 `register_gpu_surface` 注册 `"nsh-ghostty.surface"` —— 零 C 文件、零 ArkTS `BuilderNode` 封装、零 `dlsym` 胶水、零额外 `.so`、零打包后工程脚本修改。
- **独立 macOS 真机 TTY Metal 应用（`examples/macos/`）**：集成 `GhosttyPty`（`portable-pty` 本地真实登录 Shell）与 Apple Metal `#[native_components(macos)]`（`PlatformSurface::attach_macos_ns_view`），一条 `nsh package examples/macos --target macos` 即可打包原生 `.app`。
- **完整现代终端协议**：16/256/24-bit 真彩色、全部 5 种下划线样式（`4:1`–`4:5`）与 SGR 58 下划线颜色、CJK/Emoji ZWJ 宽字符零漂移对齐、窗口缩放自动重排（Reflow）、Kitty 键盘协议、SGR 鼠标上报、括号粘贴、焦点上报（Mode 1004）、DEC 2026 同步输出防撕裂、OSC 2/7/8/9/9;4/52（读写）/133/777、历史滚动搜索、交互式滚动条拖拽、右键 `<TerminalContextMenu>`、移动端 `<TerminalTouchBar>` 虚拟键条与二进制状态快照。
- **零改造替换内置 `<Terminal>`**：将 `nsh/base` 的 `<Terminal>` 包裹在 `<GhosttyProvider>`（或 Rust 中调用 `ghostty_provider()` / `provide_ghostty_emulator()`）中，即可无缝切换至 `libghostty-vt` 引擎。
- **全平台 GPU 扩展协议（严格 `GHFR v2` + 跨平台 C-ABI + WASM + 小程序）**：零 JSON 紧凑二进制 `GHFR v2` GPU 帧包（`GhosttySession.gpuPacket()`）、平台无关 C-ABI（`nsh_ghostty_surface_packet_encode` / `nsh_ghostty_surface_revision` / `nsh_ghostty_surface_register_backend`，面向 iOS Swift / Android JNI / 自定义宿主）、纯 WebGL 2 GPU 渲染器（`src/gpu/` 与 `examples/miniprogram/`）、以及官方 `ghostty-vt.wasm` 加载器（`src/wasm/ghosttyWasm.ts`）。

---

## 架构总览

```mermaid
flowchart LR
  VT["GhosttyEngine<br/>(libghostty-vt 1.0.1)"] -->|"Arc&lt;FrameRow&gt; 脏行缓存<br/>+ Kitty 图片 + OSC 133"| FRAME["TerminalFrame"]
  FRAME -->|"build_gpu_scene()<br/>严格 O(viewport)"| SCENE["GpuScene IR<br/>(Quads + GlyphRuns + Images + WGSL)"]
  FRAME -->|"NSH Canvas"| CANVAS["NSH 批量 Canvas Painter<br/>(鸿蒙缓存 Canvas 119.4 FPS)"]
  SCENE -->|"PlatformSurface (2-3 Draw Calls)"| WGPU["wgpu 29 渲染器<br/>(Metal / Vulkan / DX12 / GLES)"]
  SCENE -->|"ohos_host.rs -> register_gpu_surface<br/>(零 C/ArkTS 胶水)"| HMOS["HarmonyOS 120Hz XComponent<br/>(119.8 FPS Maleoon 916)"]
  SCENE -->|"GHFR v2 二进制帧包"| MP["WebGL 2 / 微信小程序<br/>(src/gpu/ + examples/miniprogram/)"]
  WASM["官方 ghostty-vt.wasm<br/>(src/wasm/ghosttyWasm.ts)"] --> MP
```

### 目录结构

- `native/src/`：`engine.rs`、`painter.rs`、`component.rs`、`emulator.rs`、`input.rs`、`theme.rs`、`session.rs`、`gpu/`（`scene`、`packet` 严格 GHFR v2、`registry`、`shaders`、`atlas` 双图集、`shaper` 连字、`wgpu_renderer`、`surfaces` 统一六端窗口句柄、`ohos_host` 纯 Rust 鸿蒙 120Hz GPU Surface、`cabi` 跨平台 C-ABI）。
- `src/`：TSX 组件套件（`GhosttyTerminal.tsx`、`TerminalSearchBar.tsx`、`TerminalStatusBar.tsx`、`TerminalTouchBar.tsx`、`TerminalContextMenu.tsx`、`controller.ts`、`themes.ts`、`gpu/`、`wasm/ghosttyWasm.ts`）。
- `scripts/`：`build-libghostty-ohos.sh` 与 `build-libghostty-android.sh`（Zig 0.17 交叉编译官方 `libghostty-vt 1.0.1` 静态库）。
- `example/`：跨平台 TSX 演示应用与 E2E 测试。
- `examples/rust_terminal.rs`：纯 Rust（RS）独立示例（覆盖 `ghostty_terminal()` 与 `ghostty_provider()`）。
- `examples/macos/`：独立 macOS 真机 TTY Metal 应用（`GhosttyPty` + Apple Metal `#[native_components(macos)]` + `nsh package examples/macos --target macos`）。
- `examples/harmonyos/`：零胶水鸿蒙 120Hz 真机演示与双路径性能回归工程。
- `examples/miniprogram/`：可直接导入微信开发者工具的微信小程序 `GHFR v2` WebGL 2 GPU 终端示例。
- `docs/platform-extension.md`：鸿蒙、macOS Metal、小程序、WebGL 2 及自定义 `nshm` 平台扩展详细指南。

---

## 安装

需要 **NSH 0.7.0+**。

```sh
nsh add nsh-ghostty                        # 从 crates.io 安装
nsh add github:richerfu/nsh-ghostty        # 从 GitHub 安装
nsh add --path ../nsh-ghostty              # 本地路径开发
```

Rust 工程直接依赖（`Cargo.toml`）：

```toml
[dependencies]
nsh-ghostty = "0.1"
# 可选特性：
#   default = ["gpu"]   # 启用 wgpu 29 GPU 管线 + swash 连字 + 彩色 Emoji 图集
#   pty                 # 启用 portable-pty 桌面本地伪终端（GhosttyPty）
```

---

## 快速开始（TSX & Rust）

### 1. TSX — `<GhosttyTerminal>` + `createTerminalController()`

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
  socket.onmessage = (e) => controller.write(String(e.data));

  return (
    <View style={{ flex: 1 }}>
      <GhosttyTerminal
        controller={controller}
        showStatusBar
        showContextMenu
        showTouchBar="auto"
        autoDetectLinks
        clipboardRead
        onData={({ data }) => socket.send(data)}
        onResize={({ cols, rows }) =>
          socket.send(JSON.stringify({ type: "resize", cols, rows }))
        }
        onClipboardRead={() => controller.replyClipboardRead("clipboard text")}
        onHyperlinkClick={({ url }) => console.log("打开链接:", url)}
        style={{ flex: 1 }}
      />
    </View>
  );
}

mount(App);
```

### 2. Rust — `ghostty_terminal()` 与 `ghostty_provider()`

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

#[component]
pub fn DropInProviderView() -> impl IntoElement {
    ghostty_provider().child(nsh_base::terminal().flex_1())
}
```

### 3. 浏览器 WASM（`ghostty-vt.wasm`）与严格 `GHFR v2` 帧包

```ts
import {
  createGhosttyWasmSession,
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
} from "nsh-ghostty";

console.log(Ghostty.capabilities());

const session = new GhosttySession(80, 24, 5000);
session.write("\x1b[1;36mHello Ghostty!\x1b[0m 🎨 -> =>\r\n");
const scene = decodeGpuFramePacket(session.gpuPacket());
session.dispose();

const wasm = await createGhosttyWasmSession("/ghostty-vt.wasm", 80, 24);
wasm.write("Running libghostty-vt in WebAssembly!\r\n");
wasm.dispose();
```

### 4. 独立 macOS 真机 TTY Metal 应用（`examples/macos/`）

通过 `GhosttyPty`（真实本地 `$SHELL`）+ Apple Metal `#[native_components(macos)]` 打包并运行原生 macOS 终端应用：

```sh
nsh check examples/macos && nsh test examples/macos/App.test.tsx
nsh package examples/macos --target macos
open "examples/macos/.nsh/out/Ghostty NSH.app"
```

---

## 平台支持矩阵

| 平台 | VT 引擎 | GPU / 渲染路径 | 说明 |
| --- | --- | --- | --- |
| **macOS** | `libghostty-vt 1.0.1`（预编译 XCFramework） | `wgpu 29` Metal（感知 sRGB `Bgra8Unorm`，2–3 Draw Calls）+ Canvas | 统一 `PlatformSurface::attach_macos_ns_view` + 独立真机 TTY Metal 应用（[examples/macos/](examples/macos/)） |
| **iOS** | `libghostty-vt 1.0.1`（预编译 XCFramework） | `wgpu 29` Metal + Canvas | 触摸滚动、双指缩放、`<TerminalTouchBar>` |
| **Windows** | `libghostty-vt 1.0.1` | `wgpu 29` DX12 / Vulkan + Canvas | 支持可选 `pty` 特性 |
| **Linux** | `libghostty-vt 1.0.1` | `wgpu 29` Vulkan（Wayland/Xlib）+ Canvas | 支持可选 `pty` 特性 |
| **Android** | `libghostty-vt 1.0.1`（通过 `scripts/build-libghostty-android.sh` + `GHOSTTY_VT_LIB_DIR` 链接） | `wgpu 29` Vulkan + Canvas | 支持触摸与虚拟快捷键条 |
| **HarmonyOS（鸿蒙）** | `libghostty-vt 1.0.1`（通过 `scripts/build-libghostty-ohos.sh` + `GHOSTTY_VT_LIB_DIR` 链接） | 零胶水纯 Rust `native/src/gpu/ohos_host.rs`（`register_gpu_surface` + `wgpu` GLES/Vulkan `XComponent`）+ 缓存 120Hz ArkUI Canvas | 真机 MateBook Pro Maleoon 916 实测：纯 Rust GPU **119.8 FPS** / 缓存 Canvas **119.4 FPS**（[examples/harmonyos/](examples/harmonyos/)） |
| **微信 / 支付宝小程序** | 远端 `GhosttySession.gpuPacket()` 或 `ghostty-vt.wasm` | 纯 WebGL 2 GPU（`<canvas type="webgl2">`，严格 `GHFR v2`） | 见 [examples/miniprogram/](examples/miniprogram/) |
| **Web（`wasm32`）** | 官方 `ghostty-vt.wasm`（`src/wasm/ghosttyWasm.ts`） | `WebGL2TerminalRenderer` / NSH Web Canvas | 零原生符号泄漏 |

---

## 真机与桌面性能实测

### Apple M2 Max（macOS，`wgpu-metal`）

- **2 MiB ANSI 真彩色流吞吐**：**396.7 MB/s**（`5.04 ms`）
- **120×40 单行增量更新**：**avg 10 µs / p95 11 µs**（`Arc<FrameRow>` 缓存命中率 **97.5%**）
- **120Hz 连续 240 帧（`feed + frame + GpuScene + GHFR`）**：**avg 42 µs / p95 179 µs**（远低于 `8.33 ms` 120Hz 预算）
- **Metal GPU 离屏实测（80×24 × 60 帧，含像素回读）**：**avg 1.45 ms / p95 1.62 ms**，**2 Draw Calls/帧**
- **Metal GPU 综合负载（连字 + 彩色 Emoji + Kitty Graphics 内联图片）**：**avg 1.47 ms / p95 1.65 ms**，**3 Draw Calls/帧**（CPU `GHFR v2` 打包仅 **13 µs**）

### 华为 MateBook Pro `HAD-W32`（HarmonyOS 7.0 API 26，Kirin X90 / Maleoon 916，3120×2080@120Hz）

零 C/ArkTS 胶水双路径实机对比（仅含 `libnsh_platform_harmonyos.so` 与原生 `Index.ets`）：

| 指标 | 旧版未缓存 ArkUI Canvas | 缓存 ArkUI Canvas + 120Hz 投票（`renderer="canvas"`） | 纯 Rust GPU `XComponent`（`ohos_host.rs`，`renderer="auto"`） |
| --- | --- | --- | --- |
| 120 帧实时流式滚动 | `60.1 FPS`（`avg 16.63 ms`） | **`119.4 FPS`**（**+98.7%**，`avg 8.37 ms`，`p50 8.33 ms`，`p95 10.58 ms`，**0 慢帧**） | **`119.8 FPS`**（`avg 8.35 ms`，`p50 8.32 ms`，`p95 8.92 ms`，`max 10.87 ms`，**0 慢帧**） |
| 硬件 `RenderService` 120Hz 计数实证 | `60Hz` 锁定 | **`+122` 帧 @ 120Hz / `+0` @ 60Hz**（`DisplaySync 120.1 Hz`） | **`+127` 帧 @ 120Hz / `+0` @ 60Hz**（`DisplaySync 120.0 Hz`） |
| VT 吞吐（2K ANSI + CJK + Emoji + 连字） | — | **`68.52 MB/s`**（`3.89 ms`） | **`86.95 MB/s`**（`3.06 ms`） |
| 10,000 字符超长行 / 5K 滚回写入 | `0.13 ms` / `4.68 ms` | **`0.07 ms`** / **`2.53 ms`** | **`0.03 ms`** / **`2.30 ms`** |
| Maleoon 916 稳态 GPU 耗时 / CRT WGSL | — | `OH_Drawing` 字形缓存 | **`avg 4.22 ms/帧`**（`2–3 Draw Calls`），CRT 编译 **`14.88 ms`** |

---

## 常用开发与验证命令

```sh
cargo test                                         # 默认 GPU 全套单元/集成/回归/性能测试
cargo test --no-default-features                   # 纯 Canvas 最小构建测试
cargo test --features pty                          # 桌面 PTY 测试
cargo clippy --all-targets -- -D warnings          # 零警告静态检查
cargo clippy --manifest-path examples/macos/native/Cargo.toml --all-targets -- -D warnings
cargo check --lib --target wasm32-unknown-unknown  # WebAssembly 交叉检查
./scripts/build-libghostty-ohos.sh                 # Zig 0.17 交叉编译官方 libghostty-vt 1.0.1（鸿蒙）
GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64" cargo check --lib --target aarch64-unknown-linux-ohos
cargo run --example rust_terminal                  # 运行纯 Rust 示例
nsh check example && nsh test example/App.test.tsx # NSH 0.7.0 TSX 类型检查与 E2E 测试
nsh check examples/harmonyos && nsh test examples/harmonyos/App.test.tsx
nsh check examples/macos && nsh test examples/macos/App.test.tsx
nsh package examples/macos --target macos          # 打包原生 macOS Metal 终端应用
```

---

## 开源许可与第三方致谢

- 本项目采用 **[Apache License 2.0](LICENSE)** 协议开源，详见 **[NOTICE](NOTICE)**。
- 所有上游开源组件与许可证归属（Ghostty / `libghostty-vt 1.0.1` MIT、`ghostty-vt` Apache-2.0/MIT、Native Shell `nsh 0.7.0` 与 `nsh-platform-harmonyos 0.7.0` Apache-2.0、`wgpu`、`swash`、`portable-pty` 等）均已完整列于 **[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)**。
