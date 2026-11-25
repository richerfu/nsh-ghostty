import { describe, expect, open, test } from "nsh/test";
import {
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
  type GhosttyCapabilities,
} from "nsh-ghostty";
import { buildKittyBadgeRgba } from "./Benchmark";

describe("nsh-ghostty HarmonyOS integration & performance regression", () => {
  test("native Ghostty diagnostics, capabilities, Kitty Graphics, OSC 133, links & GHFR v2 work", () => {
    expect(Ghostty.backend().length).toBeGreaterThan(0);
    expect(Ghostty.version().length).toBeGreaterThan(0);
    expect(Ghostty.gpuBackend().length).toBeGreaterThan(0);
    expect(Ghostty.isPasteSafe("ls -la")).toBe(true);
    expect(Ghostty.isPasteSafe("bad\x1b[201~inject")).toBe(false);

    const caps = Ghostty.capabilities() as GhosttyCapabilities;
    expect(caps.kittyGraphics).toBe(true);
    expect(caps.colorEmoji).toBe(true);
    expect(caps.ligatures).toBe(true);
    expect(caps.osc133Prompts).toBe(true);
    expect(caps.autoLinks).toBe(true);
    expect(caps.postProcessShader).toBe(true);

    const session = new GhosttySession(80, 24, 1000);
    try {
      session.write(
        "\x1b]2;HMOS Unit\x07\x1b]133;A\x07\x1b[32mHarmonyOS 鸿蒙终端 🎨🚀 -> =>\x1b[0m https://github.com/richerfu/nsh-ghostty\r\n",
      );
      expect(session.title()).toBe("HMOS Unit");
      expect(session.screenText()).toContain("HarmonyOS");
      expect(session.linkAt(40, 0)).toBe("https://github.com/richerfu/nsh-ghostty");
      expect(session.setCustomTheme(JSON.stringify({ background: "#101218" }))).toBe(true);

      const badge = buildKittyBadgeRgba(16);
      session.injectInlineImageRgba(1, 2, 4, 2, 16, 16, badge);
      expect(session.kittyImageCount()).toBeGreaterThan(0);

      const pkt = session.gpuPacket();
      expect(pkt.byteLength).toBeGreaterThan(64);
      const pktVersion = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength).getUint16(
        4,
        true,
      );
      expect(pktVersion).toBe(2);
      const scene = decodeGpuFramePacket(pkt);
      expect(scene.cols).toBe(80);
      expect(scene.rows).toBe(24);
      expect(scene.glyphRuns.length).toBeGreaterThan(0);
      expect(scene.images.length).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });

  test("mounts HarmonyOS showcase and completes the full in-device 120Hz performance suite", async () => {
    const app = await open("./App.tsx");
    await app.waitFor("id:ghostty-terminal");

    expect(app.shows("id:app-title")).toBe(true);
    expect(app.shows("id:backend-badge")).toBe(true);
    expect(app.shows("id:run-perf")).toBe(true);
    expect(app.shows("id:btn-crt")).toBe(true);
    expect(app.shows("id:theme-custom")).toBe(true);
    expect(app.shows("id:terminal-touch-bar")).toBe(true);

    // Run full 6-phase benchmark (VT, 10K line, 5K scrollback, 120f anim, GHFR v2, reflow/caps)
    await app.press("id:run-perf");
    await app.waitUntil(() => app.texts().includes("Perf: PASS"), {
      timeout: 30000,
    });

    await app.waitFor("id:perf-panel");
    expect(app.shows("id:perf-vt")).toBe(true);
    expect(app.shows("id:perf-fps")).toBe(true);
    expect(app.shows("id:perf-ghfr")).toBe(true);
    expect(app.shows("id:perf-reflow")).toBe(true);

    const allTexts = app.texts();
    expect(allTexts.some((t) => t.includes("MB/s"))).toBe(true);
    expect(allTexts.some((t) => t.includes("FPS"))).toBe(true);
    expect(allTexts.some((t) => t.includes("ms"))).toBe(true);
  });

  test("handles touch bar, OSC events, CRT shader, custom theme, and GhosttyProvider toggle", async () => {
    const app = await open("./App.tsx");
    await app.waitFor("id:ghostty-terminal");

    // Touch accessory keys
    await app.press("id:touch-key-esc");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Key: ESC")));
    await app.press("id:touch-key-ctrl");
    await app.waitFor("id:touch-key-ctrl-c");
    await app.press("id:touch-key-ctrl-c");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Key: Ctrl+C")));

    // CRT WGSL post-process toggle & custom runtime theme toggle
    await app.press("id:btn-crt");
    await app.waitUntil(() => app.texts().some((t) => t.includes("CRT Shader: ON")));
    await app.press("id:btn-crt");
    await app.waitUntil(() => app.texts().some((t) => t.includes("CRT Shader: OFF")));

    await app.press("id:theme-custom");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Custom Theme: Cyber Violet")));

    // OSC events (title, pwd, progress, notification, bell)
    await app.press("id:btn-osc");
    await app.waitUntil(() => app.texts().includes("HarmonyOS OSC Active"));
    await app.waitFor("id:terminal-status-progress");
    expect(app.shows("id:terminal-status-bell")).toBe(true);

    // Theme & renderer mode switching
    await app.press("id:theme-catppuccin-mocha");
    await app.waitUntil(() => app.texts().includes("Catppuccin Mocha"));
    await app.press("id:btn-renderer");
    await app.waitUntil(() => app.texts().includes("Renderer: gpu"));

    // Toggle to drop-in <GhosttyProvider><Terminal /></GhosttyProvider>
    await app.press("id:mode-provider");
    await app.waitFor("id:provider-terminal");
    await app.waitFor("id:provider-status-bar");
    expect(app.shows("id:ghostty-terminal")).toBe(false);

    await app.press("id:btn-colors");
    await app.press("id:mode-canvas");
    await app.waitFor("id:ghostty-terminal");
  });
});
