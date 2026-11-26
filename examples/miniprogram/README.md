# nsh-ghostty WeChat Mini-Program Example (`examples/miniprogram`)

Ready-to-import WeChat Mini-Program (微信小程序) showcase demonstrating `nsh-ghostty`'s strict binary **`GHFR v2` GPU Frame Packet** renderer on hardware `<canvas type="webgl2">`, virtual touch accessory keys (`ESC`, `TAB`, sticky `CTRL`, `^C`, `↑`, `↓`, `←`, `→`), and live WebSocket binary `GHFR v2` streaming.

## Features

- **Pure WebGL 2 GPU Rendering (`<canvas type="webgl2">`)**: Instanced GLSL ES 3.00 quad shaders (solid rects, hollow cursor borders, analytic sine-wave curly/double/dotted/dashed underlines), GPU glyph texture compositing (Color Emoji & OpenType ligatures), and 3-layer Kitty Graphics inline RGBA textures (`BelowBackground` / `BelowText` / `AboveText`).
- **Strict `GHFR v2` Binary Wire Protocol**: Zero-copy `DataView` decoder matching `native/src/gpu/packet.rs` and `src/gpu/packet.ts` (rejects obsolete v1 packets).
- **Zero-Server Built-in Demo Mode**: Generates genuine `GHFR v2` binary packets locally (Tokyo Night / Catppuccin Mocha / Gruvbox Dark / Ghostty Light, Color Emoji, ligatures, curly underlines, Kitty inline image, and a 60-frame FPS benchmark).
- **Live WebSocket Streaming Mode**: Connects via `wx.connectSocket` to any backend running `nsh-ghostty` (`GhosttySession.gpuPacket()` or `nsh_ghostty::gpu::packet::encode_packet`) and streams binary `GHFR v2` `ArrayBuffer` frames directly to the WebGL 2 GPU canvas while sending touch/key input back as UTF-8 VT sequences.

## Quick Start in WeChat DevTools

1. Open **WeChat DevTools (微信开发者工具)**.
2. Choose **Import Project (导入项目)** and select this directory (`examples/miniprogram/`).
3. Use Test AppID (`touristappid`) or your own AppID with base library `>= 3.0.0` (WebGL 2 required).
4. The terminal opens immediately in **Demo GHFR** mode:
   - Tap the terminal canvas to summon the soft keyboard and type.
   - Use the bottom accessory bar (`CTRL`, `ESC`, `TAB`, `^C`, `↑↓←→`).
   - Tap **60f Bench** to measure live frame pacing on device.
   - Tap **Demo GHFR** to switch to **WebSocket** mode and enter your `wss://.../ghfr` server URL.

## Streaming From a Rust / NSH Backend

Any backend holding a `GhosttyEngine` or `GhosttySession` encodes `GHFR v2` frames in ~50 µs and sends the raw `Vec<u8>` (`GHFR` magic) over a binary WebSocket message:

```rust
let frame = engine.frame();
let scene = nsh_ghostty::gpu::scene::build_default_gpu_scene(&frame, engine.theme());
let packet: Vec<u8> = nsh_ghostty::gpu::packet::encode_packet(&scene);
ws.send_binary(packet).await?;
```

See [docs/platform-extension.md](../../docs/platform-extension.md) for the complete `GHFR v2` binary wire protocol specification and Alipay / ByteDance Mini-Program adaptation notes.
