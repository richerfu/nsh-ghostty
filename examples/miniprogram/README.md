# nsh-ghostty WeChat Mini-Program Example (`examples/miniprogram`)

Ready-to-import WeChat Mini-Program (微信小程序) showcase demonstrating `nsh-ghostty`'s binary **`GHFR` GPU Frame Packet** renderer on `<canvas type="webgl2">` with automatic `<canvas type="2d">` fallback, virtual touch accessory keys (`ESC`, `TAB`, sticky `CTRL`, `^C`, `↑`, `↓`, `←`, `→`), and live WebSocket binary `GHFR` streaming.

## Features

- **Hardware WebGL 2 Rendering (`<canvas type="webgl2">`)**: Instanced GLSL ES 3.00 quad & glyph atlas shaders (solid rects, hollow cursor borders, analytic sine-wave curly/double/dotted/dashed underlines, Color Emoji, and Kitty Graphics inline RGBA images) in **2–3 draw calls/frame**.
- **Automatic Canvas 2D Fallback**: Seamlessly falls back to `<canvas type="2d">` on older Mini-Program runtimes or simulators without WebGL 2.
- **Zero-Server Built-in Demo Mode**: Generates genuine `GHFR` binary packets locally (Tokyo Night / Catppuccin Mocha / Gruvbox Dark / Ghostty Light, Color Emoji, ligatures, curly underlines, Kitty inline image, and a 60-frame FPS benchmark).
- **Live WebSocket Streaming Mode**: Connects via `wx.connectSocket` to any backend running `nsh-ghostty` (`GhosttySession.gpuPacket()` or `nsh_ghostty::gpu::packet::encode_packet`) and streams binary `GHFR` `ArrayBuffer` frames directly to the GPU canvas while sending touch/key input back as UTF-8 VT sequences.

## Quick Start in WeChat DevTools

1. Open **WeChat DevTools (微信开发者工具)**.
2. Choose **Import Project (导入项目)** and select this directory (`examples/miniprogram/`).
3. Use Test AppID (`touristappid`) or your own AppID with base library `>= 3.0.0`.
4. The terminal opens immediately in **Demo GHFR** mode:
   - Tap the terminal canvas to summon the soft keyboard and type.
   - Use the bottom accessory bar (`CTRL`, `ESC`, `TAB`, `^C`, `↑↓←→`).
   - Tap **60f Bench** to measure live frame pacing on device.
   - Tap **Demo GHFR** to switch to **WebSocket** mode and enter your `wss://.../ghfr` server URL.

## Streaming From a Rust / NSH Backend

Any backend holding a `GhosttyEngine` or `GhosttySession` encodes frames in ~50 µs and sends the raw `Vec<u8>` (`GHFR` magic) over a binary WebSocket message:

```rust
let frame = engine.frame();
let scene = nsh_ghostty::gpu::scene::build_default_gpu_scene(&frame, engine.theme());
let packet: Vec<u8> = nsh_ghostty::gpu::packet::encode_packet(&scene);
ws.send_binary(packet).await?;
```

See [docs/platform-extension.md](../../docs/platform-extension.md) for the complete `GHFR` binary wire protocol specification and Alipay / ByteDance Mini-Program adaptation notes.
