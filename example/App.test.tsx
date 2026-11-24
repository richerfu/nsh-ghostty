import { describe, expect, open, test } from "nsh/test";
import { decodeGpuFramePacket, Ghostty, GhosttySession } from "nsh-ghostty";

describe("nsh-ghostty native module (GhosttySession, Ghostty & GHFR GPU packets)", () => {
  test("Ghostty utility module reports backend, version, GPU backend, paste safety, and color parsing", () => {
    const backend = Ghostty.backend();
    expect(backend.length).toBeGreaterThan(0);
    expect(Ghostty.version().length).toBeGreaterThan(0);
    expect(Ghostty.gpuBackend().length).toBeGreaterThan(0);

    expect(Ghostty.isPasteSafe("ls -la")).toBe(true);
    expect(Ghostty.isPasteSafe("echo hi\nrm -rf /")).toBe(false);
    expect(Ghostty.isPasteSafe("bad\x1b[201~inject")).toBe(false);

    const color = Ghostty.parseColor("#ff8800");
    expect(color).not.toBeNull();
  });

  test("GhosttySession handles VT output, OSC events, search, GHFR GPU packet decode, and snapshot roundtrip", () => {
    const session = new GhosttySession(80, 24, 1000);
    try {
      session.write("\x1b]2;Headless Test\x07");
      session.write("\x1b]7;file://localhost/tmp/demo\x07");
      session.write("\x1b[32mHello Ghostty\x1b[0m\r\n");
      session.write("Line with needle marker\r\n");

      expect(session.title()).toBe("Headless Test");
      expect(session.pwd()).toContain("/tmp/demo");
      expect(session.screenText()).toContain("Hello Ghostty");
      expect(session.fullText()).toContain("needle marker");

      const packet = session.gpuPacket();
      expect(packet instanceof Uint8Array).toBe(true);
      expect(packet.byteLength).toBeGreaterThan(64);
      const scene = decodeGpuFramePacket(packet);
      expect(scene.cols).toBe(80);
      expect(scene.rows).toBe(24);
      expect(scene.glyphRuns.some((r) => r.text.includes("Hello Ghostty"))).toBe(true);

      const matches = session.search("needle");
      expect(Array.isArray(matches)).toBe(true);
      expect((matches as unknown[]).length).toBeGreaterThan(0);
      session.clearSearch();

      const events = session.drainEvents();
      expect(Array.isArray(events)).toBe(true);

      const snap = session.snapshot();
      expect(snap instanceof Uint8Array).toBe(true);
      expect(snap.byteLength).toBeGreaterThan(0);

      session.reset();
      expect(session.screenText()).not.toContain("Hello Ghostty");

      const restored = session.restoreSnapshot(snap);
      expect(restored).toBe(true);
      expect(session.screenText()).toContain("Hello Ghostty");
    } finally {
      session.dispose();
    }
  });

  test("GhosttySession handles 12,000-char single line and 5,000-line scrollback in O(viewport) GPU packets", () => {
    const session = new GhosttySession(80, 24, 5000);
    try {
      const longLine = "A".repeat(12_000) + " [LONG_SENTINEL]\r\n";
      session.write(longLine);
      expect(session.fullText()).toContain("[LONG_SENTINEL]");

      const lines: string[] = [];
      for (let i = 0; i < 2500; i++) {
        lines.push(`stress-row-${i} payload=abcdef0123456789\r\n`);
      }
      session.write(lines.join(""));

      const packet = session.gpuPacket();
      const scene = decodeGpuFramePacket(packet);
      expect(scene.cols).toBe(80);
      expect(scene.rows).toBe(24);
      // Strictly O(viewport): even with thousands of scrollback lines, GPU scene stays bounded to viewport rows.
      expect(scene.glyphRuns.length).toBeLessThan(200);
      expect(scene.quads.length).toBeLessThan(400);
    } finally {
      session.dispose();
    }
  });
});

describe("nsh-ghostty example app E2E", () => {
  test("mounts with GhosttyTerminal, backend badge, toolbar, and status bar", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    expect(app.shows("id:app-title")).toBe(true);
    expect(app.shows("id:backend-badge")).toBe(true);
    expect(app.shows("id:terminal-status-bar")).toBe(true);
    expect(app.shows("id:btn-colors")).toBe(true);
    expect(app.shows("id:btn-osc")).toBe(true);
    expect(app.shows("id:btn-search")).toBe(true);
    expect(app.shows("id:btn-reset")).toBe(true);

    // Wait for initial DemoShell OSC 2 title & OSC 7 pwd to sync into status bar.
    await app.waitUntil(() => app.texts().includes("nsh-ghostty"));
    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("/workspace/nsh-ghostty")),
    );
  });

  test("switches themes and updates status bar theme label", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    await app.press("id:theme-ghostty-light");
    await app.waitUntil(() => app.texts().includes("Ghostty Light"));

    await app.press("id:theme-catppuccin-mocha");
    await app.waitUntil(() => app.texts().includes("Catppuccin Mocha"));

    await app.press("id:theme-gruvbox-dark");
    await app.waitUntil(() => app.texts().includes("Gruvbox Dark"));

    // Cycle renderer mode: auto -> gpu -> canvas -> auto
    await app.press("id:btn-renderer-toggle");
    await app.waitUntil(() => app.texts().includes("Renderer: gpu"));
    await app.press("id:btn-renderer-toggle");
    await app.waitUntil(() => app.texts().includes("Renderer: canvas"));
    await app.press("id:btn-renderer-toggle");
    await app.waitUntil(() => app.texts().includes("Renderer: auto"));
  });

  test("runs OSC demo and updates title, pwd, progress bar, and notification banner", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    await app.press("id:btn-osc");

    await app.waitUntil(() => app.texts().includes("nsh-ghostty — OSC Demo"));
    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("/workspace/nsh-ghostty/osc-demo")),
    );
    await app.waitFor("id:terminal-status-progress");
    expect(app.shows("id:terminal-status-bell")).toBe(true);
    await app.waitFor("id:event-banner");
  });

  test("opens search bar, finds scrollback matches, steps matches, and closes", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    await app.press("id:btn-scroll");
    await app.press("id:btn-search");
    await app.waitFor("id:terminal-search-bar");

    await app.type("id:terminal-search-input", "needle");
    await app.waitFor("id:terminal-search-count");
    await app.waitUntil(() =>
      app.texts().some((t) => /^\d+ match/.test(t)),
    );

    await app.press("id:terminal-search-next");
    await app.press("id:terminal-search-prev");
    await app.press("id:terminal-search-close");
    await app.waitFor("id:terminal-search-bar", { state: "gone" });
  });

  test("zooms font size in/out and switches to GhosttyProvider drop-in mode and resets", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    expect(app.texts()).toContain("13pt");
    await app.press("id:btn-zoom-in");
    await app.waitUntil(() => app.texts().includes("14pt"));
    await app.press("id:btn-zoom-out");
    await app.waitUntil(() => app.texts().includes("13pt"));

    // Switch to Drop-in Provider mode (<GhosttyProvider><Terminal /></GhosttyProvider>)
    await app.press("id:mode-provider");
    await app.waitFor("id:provider-terminal");
    await app.waitFor("id:provider-status-bar");
    expect(app.shows("id:ghostty-terminal")).toBe(false);

    // Run colors demo inside drop-in provider mode
    await app.press("id:btn-colors");
    await app.press("id:btn-reset");
    expect(app.shows("id:provider-terminal")).toBe(true);

    // Switch back to Ghostty Canvas mode and reset
    await app.press("id:mode-canvas");
    await app.waitFor("id:ghostty-terminal");
    await app.press("id:btn-reset");
    await app.waitUntil(() => app.texts().includes("nsh-ghostty"));
  });

  test("handles ultra-long lines, scroll stress, and mobile TerminalTouchBar accessory keys", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    // Ultra-long 10,000+ char single line & 2,000-line scroll stress
    await app.press("id:btn-long");
    await app.press("id:btn-stress");

    // Search for marker inside stressed scrollback
    await app.press("id:btn-search");
    await app.waitFor("id:terminal-search-bar");
    await app.type("id:terminal-search-input", "STRESS_END");
    await app.waitFor("id:terminal-search-count");
    await app.waitUntil(() => app.texts().some((t) => /^\d+ match/.test(t)));
    await app.press("id:terminal-search-close");
    await app.waitFor("id:terminal-search-bar", { state: "gone" });

    // Toggle mobile <TerminalTouchBar> and exercise accessory keys
    await app.press("id:btn-touch-bar");
    await app.waitFor("id:terminal-touch-bar");
    await app.press("id:touch-key-ctrl");
    await app.waitFor("id:touch-key-ctrl-l");
    await app.press("id:touch-key-up");
    await app.press("id:touch-key-esc");
    await app.press("id:touch-key-ctrl-c");
    await app.press("id:touch-key-top");
    await app.press("id:touch-key-bottom");
    await app.press("id:btn-touch-bar");
    await app.waitFor("id:terminal-touch-bar", { state: "gone" });
  });
});
