import { describe, expect, open, test } from "nsh/test";
import {
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
  GhosttyWasmSession,
  type GhosttyCapabilities,
} from "nsh-ghostty";

describe("nsh-ghostty native module (GhosttySession, Ghostty, GHFR v2 & WASM)", () => {
  test("Ghostty utility module reports backend, version, GPU backend, capabilities, paste safety, and color parsing", () => {
    const backend = Ghostty.backend();
    expect(backend.length).toBeGreaterThan(0);
    expect(Ghostty.version().length).toBeGreaterThan(0);
    expect(Ghostty.gpuBackend().length).toBeGreaterThan(0);

    const caps = Ghostty.capabilities() as GhosttyCapabilities;
    expect(caps.vtBackend).toBe(backend);
    expect(caps.osc133Prompts).toBe(true);
    expect(caps.autoLinks).toBe(true);
    expect(caps.clipboardRead).toBe(true);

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

  test("GhosttySession supports OSC 133 prompts, auto links, custom themes, Kitty inline images, and OSC 52 read reply", () => {
    const session = new GhosttySession(80, 12, 1000);
    try {
      expect(
        session.setCustomTheme(
          JSON.stringify({ background: "#111222", foreground: "#eeeeee" }),
        ),
      ).toBe(true);
      expect(session.setCustomTheme("{invalid")).toBe(false);

      // Write multiple OSC 133 prompts + auto-detectable URL & file path
      for (let i = 0; i < 6; i++) {
        session.write(`\x1b]133;A\x07$ \x1b]133;B\x07cmd-${i}\r\n`);
        session.write(
          `\x1b]133;C\x07out-${i} https://github.com/richerfu/nsh-ghostty native/src/engine.rs:42:5\r\n`,
        );
        session.write(`\x1b]133;D;0\x07`);
      }

      const jumpedPrev = session.jumpToPrevPrompt();
      expect(typeof jumpedPrev).toBe("boolean");
      const jumpedNext = session.jumpToNextPrompt();
      expect(typeof jumpedNext).toBe("boolean");
      session.scrollToBottom();

      // Auto-detect link on visible screen
      const lines = session.screenText().split("\n");
      const linkRow = lines.findIndex((l) => l.includes("https://github.com/richerfu/nsh-ghostty"));
      expect(linkRow).toBeGreaterThanOrEqual(0);
      const urlCol = lines[linkRow].indexOf("https://");
      expect(session.linkAt(urlCol + 4, linkRow)).toBe(
        "https://github.com/richerfu/nsh-ghostty",
      );

      // Inject 2x2 RGBA Kitty inline image and verify GHFR v2 packet carries it
      const rgba = new Uint8Array(2 * 2 * 4).fill(255);
      const imageId = session.injectInlineImageRgba(0, 0, 2, 1, 2, 2, rgba);
      expect(imageId).toBeGreaterThan(0);
      expect(session.kittyImageCount()).toBeGreaterThanOrEqual(1);
      const pkt = session.gpuPacket();
      const decoded = decodeGpuFramePacket(pkt);
      expect(decoded.cols).toBe(80);
      expect(decoded.images.length).toBeGreaterThanOrEqual(1);
      expect(decoded.imageTextures.length).toBeGreaterThanOrEqual(1);

      // OSC 52 clipboard read reply encoding
      const reply = session.replyClipboardRead("hello");
      expect(reply instanceof Uint8Array).toBe(true);
      expect(reply.byteLength).toBeGreaterThan(0);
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
      expect(scene.glyphRuns.length).toBeLessThan(200);
      expect(scene.quads.length).toBeLessThan(400);
    } finally {
      session.dispose();
    }
  });

  test("GhosttyWasmSession pure-TS fallback handles VT write, OSC 2/7, resize, and reset", () => {
    const wasm = GhosttyWasmSession.createFallback(80, 24);
    try {
      wasm.write("\x1b]2;WASM Demo\x07\x1b]7;file:///wasm\x07Hello WASM\r\n");
      expect(wasm.isWasm).toBe(false);
      expect(wasm.title()).toBe("WASM Demo");
      expect(wasm.pwd()).toBe("file:///wasm");
      expect(wasm.screenText()).toContain("Hello WASM");
      wasm.resize(100, 30);
      expect(wasm.cols()).toBe(100);
      expect(wasm.rows()).toBe(30);
      wasm.reset();
      expect(wasm.screenText()).toBe("");
    } finally {
      wasm.dispose();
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
    expect(app.shows("id:btn-emoji-ligatures")).toBe(true);
    expect(app.shows("id:btn-kitty-image")).toBe(true);
    expect(app.shows("id:btn-links")).toBe(true);
    expect(app.shows("id:btn-osc")).toBe(true);
    expect(app.shows("id:btn-search")).toBe(true);
    expect(app.shows("id:btn-reset")).toBe(true);

    await app.waitUntil(() => app.texts().includes("nsh-ghostty"));
    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("/workspace/nsh-ghostty")),
    );
  });

  test("switches presets, custom runtime JSON theme, ligatures, and renderer modes", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    await app.press("id:theme-ghostty-light");
    await app.waitUntil(() => app.texts().includes("Ghostty Light"));

    await app.press("id:theme-catppuccin-mocha");
    await app.waitUntil(() => app.texts().includes("Catppuccin Mocha"));

    await app.press("id:theme-gruvbox-dark");
    await app.waitUntil(() => app.texts().includes("Gruvbox Dark"));

    // Apply & clear runtime custom JSON theme
    await app.press("id:btn-custom-theme");
    await app.waitUntil(() => app.texts().includes("Custom Theme: Synthwave"));
    await app.press("id:btn-custom-theme");
    await app.waitUntil(() => app.texts().includes("Custom theme cleared"));

    // Toggle ligatures
    await app.press("id:btn-ligatures-toggle");
    await app.waitUntil(() => app.texts().includes("Lig: OFF"));
    await app.press("id:btn-ligatures-toggle");
    await app.waitUntil(() => app.texts().includes("Lig: ON"));

    // Cycle renderer mode: auto -> gpu -> canvas -> auto
    await app.press("id:btn-renderer-toggle");
    await app.waitUntil(() => app.texts().includes("Renderer: gpu"));
    await app.press("id:btn-renderer-toggle");
    await app.waitUntil(() => app.texts().includes("Renderer: canvas"));
    await app.press("id:btn-renderer-toggle");
    await app.waitUntil(() => app.texts().includes("Renderer: auto"));
  });

  test("showcases Color Emoji, Ligatures, Kitty Graphics image, Auto Links, OSC 133 prompts, and Context Menu", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    await app.press("id:btn-emoji-ligatures");
    await app.press("id:btn-kitty-image");
    await app.press("id:btn-links");

    // Navigate OSC 133 prompts
    await app.press("id:btn-prev-prompt");
    await app.waitFor("id:event-banner");
    await app.press("id:btn-next-prompt");

    // Open & act on built-in <TerminalContextMenu>
    await app.press("id:btn-context-menu");
    await app.waitFor("id:terminal-context-menu");
    expect(app.shows("id:ctx-find")).toBe(true);
    expect(app.shows("id:ctx-prev-prompt")).toBe(true);
    expect(app.shows("id:ctx-next-prompt")).toBe(true);
    await app.press("id:ctx-find");
    await app.waitFor("id:terminal-context-menu", { state: "gone" });
    await app.waitFor("id:terminal-search-bar");
    await app.press("id:terminal-search-close");
    await app.waitFor("id:terminal-search-bar", { state: "gone" });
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
    await app.waitUntil(() => app.texts().some((t) => /^\d+ match/.test(t)));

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

    await app.press("id:mode-provider");
    await app.waitFor("id:provider-terminal");
    await app.waitFor("id:provider-status-bar");
    expect(app.shows("id:ghostty-terminal")).toBe(false);

    await app.press("id:btn-colors");
    await app.press("id:btn-reset");
    expect(app.shows("id:provider-terminal")).toBe(true);

    await app.press("id:mode-canvas");
    await app.waitFor("id:ghostty-terminal");
    await app.press("id:btn-reset");
    await app.waitUntil(() => app.texts().includes("nsh-ghostty"));
  });

  test("handles ultra-long lines, scroll stress, and mobile TerminalTouchBar accessory keys", async () => {
    const app = await open("./App.tsx", { width: 1100, height: 720 });
    await app.waitFor("id:ghostty-terminal");

    await app.press("id:btn-long");
    await app.press("id:btn-stress");

    await app.press("id:btn-search");
    await app.waitFor("id:terminal-search-bar");
    await app.type("id:terminal-search-input", "STRESS_END");
    await app.waitFor("id:terminal-search-count");
    await app.waitUntil(() => app.texts().some((t) => /^\d+ match/.test(t)));
    await app.press("id:terminal-search-close");
    await app.waitFor("id:terminal-search-bar", { state: "gone" });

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
