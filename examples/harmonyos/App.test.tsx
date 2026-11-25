import { describe, expect, open, test } from "nsh/test";
import { decodeGpuFramePacket, Ghostty, GhosttySession } from "nsh-ghostty";

describe("nsh-ghostty HarmonyOS integration & performance regression", () => {
  test("native Ghostty diagnostics and GHFR binary packet work on target runtime", () => {
    expect(Ghostty.backend().length).toBeGreaterThan(0);
    expect(Ghostty.version().length).toBeGreaterThan(0);
    expect(Ghostty.gpuBackend().length).toBeGreaterThan(0);
    expect(Ghostty.isPasteSafe("ls -la")).toBe(true);
    expect(Ghostty.isPasteSafe("bad\x1b[201~inject")).toBe(false);

    const session = new GhosttySession(80, 24, 1000);
    try {
      session.write("\x1b]2;HMOS Unit\x07\x1b[32mHarmonyOS 鸿蒙终端\x1b[0m\r\n");
      expect(session.title()).toBe("HMOS Unit");
      expect(session.screenText()).toContain("HarmonyOS");
      const pkt = session.gpuPacket();
      expect(pkt.byteLength).toBeGreaterThan(64);
      const scene = decodeGpuFramePacket(pkt);
      expect(scene.cols).toBe(80);
      expect(scene.rows).toBe(24);
      expect(scene.glyphRuns.length).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  });

  test("mounts HarmonyOS showcase and completes the full in-device performance suite", async () => {
    const app = await open("./App.tsx");
    await app.waitFor("id:ghostty-terminal");

    expect(app.shows("id:app-title")).toBe(true);
    expect(app.shows("id:backend-badge")).toBe(true);
    expect(app.shows("id:run-perf")).toBe(true);
    expect(app.shows("id:terminal-touch-bar")).toBe(true);

    // Run full 6-phase benchmark (VT throughput, 10K line, 5K scrollback, 120f anim, GHFR, reflow)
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

  test("handles touch accessory bar, OSC events, theme switching, and GhosttyProvider toggle", async () => {
    const app = await open("./App.tsx");
    await app.waitFor("id:ghostty-terminal");

    // Touch accessory keys
    await app.press("id:touch-key-esc");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Key: ESC")));
    await app.press("id:touch-key-ctrl");
    await app.waitFor("id:touch-key-ctrl-c");
    await app.press("id:touch-key-ctrl-c");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Key: Ctrl+C")));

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
