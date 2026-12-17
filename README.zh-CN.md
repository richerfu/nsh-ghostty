# nsh-ghostty

[English](README.md) | [简体中文](README.zh-CN.md)

[![CI](https://github.com/richerfu/nsh-ghostty/actions/workflows/ci.yml/badge.svg)](https://github.com/richerfu/nsh-ghostty/actions/workflows/ci.yml)
[![NSH](https://img.shields.io/badge/NSH-0.10%2B-61afef)](https://nsh.dev)
[![libghostty-vt](https://img.shields.io/badge/libghostty--vt-1.0.1-7aa2f7)](https://ghostty.org)
[![License](https://img.shields.io/badge/license-Apache--2.0-9ece6a)](LICENSE)

`nsh-ghostty` 为 [Native Shell (NSH 0.10+)](https://nsh.dev) 接入 Ghostty 官方 **`libghostty-vt` 1.0.1** 终端引擎，提供 **Rust + TSX 一等支持的 `nshm` 组件**。内置多 Pass `wgpu` GPU 渲染管线与 NSH Canvas 备选路径，支持彩色 Emoji、OpenType 编程连字、Kitty Graphics 内联图像、OSC 133 语义提示符，并覆盖桌面端、移动端、鸿蒙 HarmonyOS、Web 与小程序等多平台渲染。

---

## 核心特性

- **Rust（RS）与 TSX 双端一等公民**：Rust 下使用 `ghostty_terminal()` / `ghostty_provider()`，TSX 下使用 `<GhosttyTerminal>` / `<GhosttyProvider>`，共享同一套 `libghostty-vt` 引擎与渲染管线。
- **多 Pass `wgpu` GPU 管线与 Canvas 回退**：支持实例化四边形与解析式波浪下划线、`R8Unorm` 灰度字形 + `Rgba8Unorm` 彩色 Emoji 双图集、`swash` OpenType 连字与感知 sRGB 混合、3 层 Z-order Kitty Graphics 内联图像，以及可选自定义 WGSL 后处理着色器；同时保留 NSH 批量 Canvas 渲染路径（`renderer?: "auto" | "gpu" | "canvas"`）。
- **完整现代终端协议**：支持 16/256/24-bit 真彩色、5 种下划线样式（`4:1`–`4:5`）与 SGR 58 自定义颜色、CJK/ZWJ 宽字符对齐与缩放重排（Reflow）、Kitty 键盘协议（`CSI > u`）、SGR 鼠标上报、括号粘贴、焦点上报（Mode 1004）、DEC 2026 同步输出、OSC 2/7/8/9/9;4/52（读写）/133/777、URL 与文件路径自动识别、滚动历史搜索及 CRC 校验二进制状态快照。
- **内置 UI 组件与运行时主题**：提供 8 套预设主题与运行时 `customTheme` JSON 补丁，内置 `<TerminalSearchBar>`、`<TerminalStatusBar>`、`<TerminalTouchBar>` 和 `<TerminalContextMenu>`。
- **零改造替换内置 `<Terminal>`**：将 `nsh/base` 的 `<Terminal>` 包裹在 `<GhosttyProvider>`（或 Rust 中使用 `ghostty_provider()` / `provide_ghostty_emulator()`）中，即可无缝切换至 `libghostty-vt` 引擎。
- **全平台渲染扩展能力**：提供统一六端原生窗口句柄封装 `PlatformSurface`（macOS / iOS / Windows / Linux / Android）、基于 `nsh-platform-harmonyos` `register_gpu_surface` 的纯 Rust HarmonyOS GPU Surface、独立 macOS Metal PTY 示例应用（`examples/macos/`）、紧凑二进制 `GHFR v2` GPU 帧包与跨平台 C-ABI、适用于浏览器和小程序的 WebGL 2 渲染器，以及官方 `ghostty-vt.wasm` 加载器。

---

## 安装

需要 **NSH 0.10.0+**。

```sh
nsh add nsh-ghostty                        # 从 crates.io 安装
nsh add github:richerfu/nsh-ghostty        # 从 GitHub 安装
nsh add --path ../nsh-ghostty              # 本地路径开发
```

在纯 Rust NSH 工程中添加依赖（`Cargo.toml`）：

```toml
[dependencies]
nsh-ghostty = "0.10.0"
# 可选特性：
#   default = ["gpu"]   # 启用 wgpu 29 Metal/Vulkan/DX12/GLES + swash 连字 + 彩色 Emoji 图集
#   pty                 # 启用 portable-pty 桌面本地伪终端（GhosttyPty）
# nsh-ghostty = { version = "0.10.0", features = ["pty"] }
# nsh-ghostty = { version = "0.10.0", default-features = false } # 仅保留 Canvas 最小构建
```

---

## 快速开始

### 1. `<GhosttyTerminal>` / `ghostty_terminal()`

**TSX：**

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
        onHyperlinkClick={({ url }) => console.log("打开链接:", url)}
        style={{ flex: 1 }}
      />
    </View>
  );
}

mount(App);
```

**Rust（`use nsh_ghostty::*;`）：**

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

### 2. 零改造替换 `<GhosttyProvider>` / `ghostty_provider()`

**TSX：**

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

**Rust：**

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

### 3. 无头会话 `GhosttySession`、`GHFR v2` 与 `ghostty-vt.wasm`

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

const packet = session.gpuPacket(); // 二进制 GHFR v2 Uint8Array
const scene = decodeGpuFramePacket(packet);
session.dispose();

// 浏览器 / WebAssembly：加载官方 ghostty-vt.wasm（libghostty-vt 1.0.1 C/WASM ABI）
const wasmSession = await createGhosttyWasmSession("/ghostty-vt.wasm", 80, 24);
wasmSession.write("Hello from WebAssembly!\r\n");
wasmSession.dispose();
```

### 4. 独立 macOS Metal PTY 应用（`examples/macos/`）

基于本地真实 Shell（`GhosttyPty` / `$SHELL`）与 Apple Metal（`#[native_components(macos)]` + `PlatformSurface::attach_macos_ns_view`）构建并运行原生 macOS 终端应用：

```sh
nsh check examples/macos && nsh test examples/macos/App.test.tsx
nsh package examples/macos --target macos
open "examples/macos/.nsh/out/Ghostty NSH.app"
```

---

## 特性对比

| 能力 | `nsh/base`（`VtEmulator`） | `nsh-ghostty`（`libghostty-vt` 1.0.1） |
| --- | --- | --- |
| 16 / 256 / 24-bit 真彩色 | 支持 | 支持 |
| 下划线样式（`4:1`–`4:5`）与 SGR 58 颜色 | 仅单下划线 | 单线、双线、波浪线（GPU 解析正弦波）、点线、虚线 + 自定义颜色 |
| 彩色 Emoji（`🎨🚀🔥`） | 平台文本渲染 | GPU + Canvas 双通道图集（`R8Unorm` + `Rgba8Unorm` 彩色 Emoji） |
| OpenType 编程连字（`-> => != ===`） | 不支持 | `swash::shape::ShapeContext` + 4096 项 LRU 缓存 |
| Kitty Graphics 协议（内联图像） | 不支持 | 3 层 Z-order GPU 纹理（`BelowBackground` / `BelowText` / `AboveText`）+ Canvas + `GHFR v2` |
| OSC 133 语义提示符 | 不支持 | 提示符边栏标记、`jumpToPrevPrompt()`、`jumpToNextPrompt()`、`selectCommandOutput()` |
| URL 与文件路径自动识别 | 不支持 | 悬停下划线 + Cmd/Ctrl 点击打开 OSC 8、`https://`、`file://`、`path:line:col` |
| 运行时自定义主题与后处理着色器 | 静态主题 Token | 运行时 JSON 主题补丁（`customTheme`）+ 自定义 WGSL 片段着色器（`postProcessShader` / 自适应 CRT） |
| Kitty 键盘协议（`CSI > u`）与 SGR 鼠标 | 不支持 | 原生 `libghostty-vt` 键盘与鼠标编码器 |
| OSC 2 / 7 / 8 / 9 / 9;4 / 52（读写）/ 777 | 仅支持 OSC 0/2 | 完整类型化 NSH 事件 + `replyClipboardRead()` |
| 同步输出（DEC 2026） | 不支持 | 帧缓冲保持与防撕裂刷新 |
| 历史搜索、滚动条拖拽与右键菜单 | 不支持 | 全历史搜索、滚动条滑块拖拽、`<TerminalSearchBar>`、`<TerminalContextMenu>`、`<TerminalTouchBar>` |
| 二进制 VT 状态快照 | 不支持 | 带 CRC 校验的 `snapshot()` / `restoreSnapshot()` |
| 桌面本地 PTY（`GhosttyPty`） | 不支持 | 可选 `pty` Cargo 特性（`portable-pty` 非阻塞读取，见 `examples/macos/`） |

---

## 平台支持

| 平台 | VT 引擎 | GPU / 渲染路径 | 集成方式 |
| --- | --- | --- | --- |
| **macOS**（Apple Silicon & Intel） | `libghostty-vt 1.0.1`（预编译 XCFramework） | `wgpu 29` Metal（`Bgra8Unorm` 感知 sRGB）+ Canvas | 统一 `PlatformSurface::attach_macos_ns_view` + 独立 Metal PTY 应用（[examples/macos/](examples/macos/)） |
| **iOS** | `libghostty-vt 1.0.1`（预编译 XCFramework） | `wgpu 29` Metal（`UiKitWindowHandle`）+ Canvas | 触摸滚动、双指缩放、`<TerminalTouchBar>` |
| **Windows** | `libghostty-vt 1.0.1` | `wgpu 29` DX12 / Vulkan（`Win32WindowHandle`）+ Canvas | 支持可选 `pty` 特性 |
| **Linux** | `libghostty-vt 1.0.1` | `wgpu 29` Vulkan（`Wayland` / `Xlib`）+ Canvas | 支持可选 `pty` 特性 |
| **Android** | `libghostty-vt 1.0.1`（通过 `scripts/build-libghostty-android.sh` + `GHOSTTY_VT_LIB_DIR` 链接） | `wgpu 29` Vulkan（`AndroidNdkWindowHandle`）+ Canvas | 触摸滚动与 `<TerminalTouchBar>` |
| **HarmonyOS（鸿蒙）** | `libghostty-vt 1.0.1`（通过 `scripts/build-libghostty-ohos.sh` + `GHOSTTY_VT_LIB_DIR` 链接） | 纯 Rust `native/src/gpu/ohos_host.rs`（`register_gpu_surface` + `wgpu 29` GLES/Vulkan `XComponent`）+ ArkUI Canvas | 详见 [examples/harmonyos/](examples/harmonyos/) |
| **微信 / 支付宝小程序** | 远端 `GhosttySession.gpuPacket()` 或 `ghostty-vt.wasm` | WebGL 2 GPU（`<canvas type="webgl2">`，`GHFR v2`） | 可直接导入示例见 [examples/miniprogram/](examples/miniprogram/) |
| **Web（`wasm32`）** | 官方 `ghostty-vt.wasm`（`src/wasm/ghosttyWasm.ts`） | `WebGL2TerminalRenderer` / NSH Web Canvas | 浏览器 WASM + WebGL 2 |

鸿蒙应用若未在项目中声明平台依赖，可用 `cargo binstall nsh-platform-harmonyos@0.10.0` 安装预编译 CLI。[鸿蒙示例](examples/harmonyos/README.md#prerequisites) 已在 `nsh.lock` 中锁定平台版本，无需额外安装。

HarmonyOS、macOS Metal、小程序、WebGL 2 与自定义 `nshm` Surface 扩展指南请参阅 **[docs/platform-extension.md](docs/platform-extension.md)**。

---

## 架构与目录结构

```mermaid
flowchart LR
  VT["GhosttyEngine (libghostty-vt 1.0.1)"] -->|"Arc FrameRow 缓存 + Kitty 图片 + OSC 133"| FRAME["TerminalFrame"]
  FRAME -->|"build_gpu_scene()"| SCENE["GpuScene IR (Quads, GlyphRuns, Images, WGSL)"]
  FRAME -->|"NSH Canvas"| CANVAS["NSH 批量 Canvas Painter"]
  SCENE -->|"PlatformSurface"| WGPU["wgpu 29 渲染器 (Metal / Vulkan / DX12 / GLES)"]
  SCENE -->|"ohos_host.rs -> register_gpu_surface"| HMOS["HarmonyOS XComponent (wgpu GLES/Vulkan)"]
  SCENE -->|"GHFR v2 二进制帧包"| MP["WebGL 2 / 小程序 (src/gpu, examples/miniprogram)"]
  WASM["官方 ghostty-vt.wasm (src/wasm/ghosttyWasm.ts)"] --> MP
```

### 目录结构

```text
nsh.json                        nshm 清单（"nsh-ghostty" -> src/index.ts，要求 nsh >=0.10.0）
Cargo.toml                      注册 #[native_module("nsh-ghostty/native")] 的 Rust Crate
LICENSE / NOTICE / THIRD_PARTY_LICENSES.md
native/src/
  lib.rs                        Crate 导出与 #[native_module("nsh-ghostty/native")] 入口
  engine.rs                     libghostty-vt 1.0.1 + Arc<FrameRow> 缓存、Kitty 图片、OSC 133、自动链接、OSC 52
  painter.rs                    批量 NSH Canvas 绘制器（5 种下划线、OSC 133 边栏、悬停链接、内联图片）
  component.rs                  <GhosttyTerminal> / ghostty_terminal()（GPU Surface + Canvas、IME、滚动条拖拽、触摸）
  emulator.rs                   实现 nsh_base::TerminalEmulator 的 GhosttyEmulator 与 <GhosttyProvider>
  input.rs                      NSH KeyEvent -> Kitty/xterm 按键编码器与 IME SinkText 辅助
  theme.rs                      8 套内置主题与 CustomThemePatch 运行时 JSON 覆盖
  session.rs                    GhosttySession、Ghostty（含 capabilities()）及可选 GhosttyPty（pty 特性）
  gpu/                          scene.rs、packet.rs（GHFR v2）、registry.rs、shaders.rs、atlas.rs（R8+RGBA8）、
                                shaper.rs（swash 连字）、wgpu_renderer.rs、surfaces.rs、ohos_host.rs、cabi.rs
src/
  types.ts / themes.ts          完整 TypeScript 类型定义与 UI 面板配色 Token
  controller.ts                 响应式 TerminalController 与 createTerminalController()
  GhosttyTerminal.tsx           集成控制器、搜索栏、右键菜单、虚拟键条与状态栏的 TSX 组件
  TerminalSearchBar.tsx         随主题联动的悬浮搜索栏
  TerminalStatusBar.tsx         随主题联动的状态栏（标题、工作目录、OSC 9;4 进度、响铃、网格、渲染器）
  TerminalTouchBar.tsx          移动端虚拟快捷键条（ESC、TAB、粘滞 CTRL、^C、方向键、滚至顶/底）
  TerminalContextMenu.tsx       开箱即用的右键上下文菜单与菜单项构建器
  gpu/                          零拷贝 GHFR v2 解码器、WebGL2TerminalRenderer、MiniProgramTerminalAdapter
  wasm/ghosttyWasm.ts           官方 ghostty-vt.wasm 加载器与 GhosttyWasmSession（libghostty-vt 1.0.1 C/WASM ABI）
  index.ts                      顶层导出入口
scripts/                        build-libghostty-ohos.sh 与 build-libghostty-android.sh（Zig 0.17 交叉编译）
docs/platform-extension.md      HarmonyOS、macOS Metal、小程序、WebGL 2 与自定义 nshm Surface 扩展指南
example/                        跨平台 TSX 演示应用与 E2E 测试套件
examples/rust_terminal.rs       纯 Rust（RS）独立示例（涵盖 ghostty_terminal() 与 ghostty_provider()）
examples/macos/                 独立 macOS Metal PTY 应用（GhosttyPty + #[native_components(macos)]）
examples/harmonyos/             HarmonyOS 集成示例
examples/miniprogram/           微信小程序 GHFR v2 WebGL 2 示例工程
```

---

## API 参考

### `<GhosttyTerminal>` Props

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `controller` | `TerminalController` | — | 响应式控制器，将终端事件同步到信号并转发命令调用。 |
| `renderer` | `"auto" \| "gpu" \| "canvas"` | `"auto"` | 注册原生 GPU Surface 时优先使用 GPU（否则回退 Canvas），也可强制 GPU 或 Canvas。 |
| `theme` | `TerminalThemeName` | `"auto"` | `"auto"`、`"ghostty-dark"`、`"ghostty-light"`、`"tokyo-night"`、`"catppuccin-mocha"`、`"solarized-dark"`、`"solarized-light"` 或 `"gruvbox-dark"`。 |
| `customTheme` | `string \| CustomThemeConfig \| null` | `null` | 运行时 JSON 主题补丁，可覆盖背景、前景、光标、选区、搜索高亮或调色板。 |
| `ligatures` | `boolean` | `true` | 通过 `swash` 启用 OpenType 编程连字（`->`、`=>`、`!=`、`===`）。 |
| `autoDetectLinks` | `boolean` | `true` | 自动识别并在悬停时下划线标记 URL（`https://...`、`file://...`）与 `path:line:col` 路径。 |
| `clipboardRead` | `boolean` | `false` | 允许程序通过 OSC 52 `?` 查询剪贴板（触发 `onClipboardRead`）。 |
| `clipboardWrite` | `boolean` | `true` | 允许程序通过 OSC 52 写入剪贴板（触发 `onClipboardWrite`）。 |
| `postProcessShader` | `string \| null` | `null` | 自定义 WGSL 后处理片段函数（`fn post_process(uv, color, time) -> vec4<f32>`）。 |
| `showSearchBar` | `boolean` | `true` | 当 `controller.searchOpen()` 为 `true` 时自动渲染 `<TerminalSearchBar>`。 |
| `showStatusBar` | `boolean` | `false` | 提供 `controller` 时在底部渲染 `<TerminalStatusBar>`。 |
| `showTouchBar` | `boolean \| "auto"` | `false` | 渲染移动端 `<TerminalTouchBar>` 快捷键条（`"auto"` 在触摸设备上自动启用）。 |
| `showContextMenu` | `boolean` | `false` | 提供 `controller` 时在右键点击后自动渲染 `<TerminalContextMenu>`。 |
| `scrollback` | `number` | `10000` | 最大保留的历史回滚行数。 |
| `fontFamily` / `fontSize` / `lineHeight` / `padding` | `string \| null` / `number` | mono / `13` / `18` / `8` | 字体配置与视口内边距。 |
| `cursorStyle` / `cursorBlink` | `"block" \| "bar" \| "underline" \| "hollow"` / `boolean` | `"block"` / `false` | 光标形状与聚焦时的 530ms 闪烁开关。 |
| `macosOptionAsAlt` / `mouseReporting` | `"false" \| "true" \| "left" \| "right"` / `boolean` | `"false"` / `true` | macOS Option 键映射策略与 VT 鼠标上报开关。 |

### 事件列表

`onData({ data })`、`onResize({ cols, rows })`、`onTitleChange({ title })`、`onPwdChange({ pwd })`、`onBell()`、`onClipboardWrite({ text })`、`onClipboardRead({ location })`、`onNotification({ title, body })`、`onProgress({ state, progress })`、`onSelectionChange({ text })`、`onHyperlinkClick({ url })`、`onContextMenu({ x, y, selection })`。

### `GhosttyTerminalRef` 与 `TerminalController`

- **响应式信号（`TerminalController`）**：`title()`、`pwd()`、`size()`、`bellCount()`、`progress()`、`selection()`、`lastNotification()`、`searchOpen()`、`searchQuery()`、`searchMatches()`、`theme()`、`renderer()`、`ligatures()`、`customTheme()`、`postProcessShader()`、`contextMenu()`、`fontSize()`、`lineHeight()`。
- **命令式方法（`GhosttyTerminalRef` & `TerminalController`）**：`write(data)`、`writeRaw(bytes)`（Controller 上为 `writeBytes(bytes)`）、`reset()`、`clearScrollback()`、`focus()`、`blur()`、`paste(text)`、`replyClipboardRead(text)`、`scrollLines(delta)`、`scrollToTop()`、`scrollToBottom()`、`search(query)`、`findNext()`、`findPrev()`、`clearSearch()`、`selectAll()`、`clearSelection()`、`selectionText()`、`screenText()`、`text()`、`snapshot()`、`restoreSnapshot(data)`、`gpuPacket()`、`sessionId()`、`rendererBackend()`、`setCustomTheme(json)`、`jumpToPrevPrompt()`、`jumpToNextPrompt()`、`selectCommandOutput(col, row)`、`linkAt(col, row)`。
- **额外异步状态读取（`GhosttyTerminalRef`）**：`title()`、`pwd()`、`cols()`、`rows()`、`isAlternateScreen()`、`isMouseTracking()`。
- **Controller 便捷方法**：`openSearch()`、`closeSearch()`、`openContextMenu()`、`closeContextMenu()`、`setTheme()`、`setRenderer()`、`setLigatures()`、`setPostProcessShader()`、`setFontSize()`、`zoomIn()`、`zoomOut()`、`resetZoom()`。

---

## 开发与测试

```sh
# Rust 单元、导出、GPU、无头 RS 与特性测试
cargo test
cargo test --test gpu -- --nocapture
cargo test --no-default-features
cargo test --features pty
cargo check --examples && cargo run --example rust_terminal

# 格式、Clippy 静态检查与 crates.io 打包清单检查
cargo fmt --all -- --check
cargo fmt --manifest-path examples/macos/native/Cargo.toml --all -- --check
cargo clippy --all-targets -- -D warnings
cargo clippy --manifest-path examples/macos/native/Cargo.toml --all-targets -- -D warnings
cargo package --list --allow-dirty

# 多平台交叉编译检查（HarmonyOS 与 Android 通过 Zig 0.17 交叉编译官方 libghostty-vt 1.0.1）
cargo check --lib --target wasm32-unknown-unknown
./scripts/build-libghostty-ohos.sh
GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-ohos-arm64" cargo check --lib --target aarch64-unknown-linux-ohos
./scripts/build-libghostty-android.sh
GHOSTTY_VT_LIB_DIR="$(pwd)/target/libghostty-vt-android-arm64-v8a" cargo check --lib --target aarch64-linux-android

# NSH 0.10.0 TSX 类型检查、无头 E2E 测试与 macOS 原生应用打包
nsh check example && nsh test example/App.test.tsx
nsh check examples/harmonyos && nsh test examples/harmonyos/App.test.tsx
nsh check examples/macos && nsh test examples/macos/App.test.tsx
nsh package examples/macos --target macos
nsh run example
```

---

## 开源许可与第三方致谢

- 本项目采用 **[Apache License 2.0](LICENSE)** 协议开源，详见 **[NOTICE](NOTICE)**。
- 完整的上游开源组件与许可证归属（Ghostty / `libghostty-vt 1.0.1` MIT、`ghostty-vt` Apache-2.0/MIT、Native Shell `nsh 0.10.0` 与 `nsh-platform-harmonyos 0.10.0` Apache-2.0、`wgpu`、`swash`、`portable-pty` 等）均列于 **[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)**。
