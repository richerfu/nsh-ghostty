import { describe, expect, open, test } from "nsh/test";
import {
  createGhosttyWasmSession,
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
  GhosttyWasmModule,
  GHOSTTY_FORMATTER_FORMAT,
  GHOSTTY_RESULT,
  GHOSTTY_TERMINAL_DATA,
  type GhosttyCapabilities,
  type WasmInstanceLike,
} from "nsh-ghostty";

/** Inline ABI-accurate mock of `ghostty-vt.wasm` (`libghostty-vt 1.0.1` C/WASM ABI). */
function createMockGhosttyWasmInstance(): {
  instance: WasmInstanceLike;
  stats: { freedTerminals: number; freedFormatters: number; pasteChecks: number };
} {
  const memory = { buffer: new ArrayBuffer(65536) };
  const memBytes = new Uint8Array(memory.buffer);
  const view = new DataView(memory.buffer);
  let heap = 64;

  const alloc = (len: number): number => {
    const ptr = (heap + 7) & ~7;
    heap = ptr + Math.max(1, len);
    return ptr;
  };
  const writeAscii = (text: string): { ptr: number; len: number } => {
    const ptr = alloc(text.length + 1);
    for (let i = 0; i < text.length; i += 1) {
      memBytes[ptr + i] = text.charCodeAt(i) & 0xff;
    }
    memBytes[ptr + text.length] = 0;
    return { ptr, len: text.length };
  };
  const readAscii = (ptr: number, len: number): string => {
    let out = "";
    for (let i = 0; i < len; i += 1) {
      out += String.fromCharCode(memBytes[ptr + i]);
    }
    return out;
  };

  const versionPtr = writeAscii("1.0.1").ptr;
  const stats = { freedTerminals: 0, freedFormatters: 0, pasteChecks: 0 };

  interface TermState {
    cols: number;
    rows: number;
    cursorX: number;
    cursorY: number;
    cursorVisible: boolean;
    title: string;
    pwd: string;
    text: string;
  }
  const terminals = new Map<number, TermState>();
  const formatters = new Map<number, { terminal: number; emit: number }>();
  let nextHandle = 1;

  const instance: WasmInstanceLike = {
    exports: {
      memory,
      ghostty_wasm_alloc_u8_array: (len: number) => alloc(len),
      ghostty_wasm_free_u8_array: () => {},
      ghostty_wasm_alloc_opaque: () => alloc(4),
      ghostty_wasm_free_opaque: () => {},
      ghostty_wasm_alloc_u16: () => alloc(2),
      ghostty_wasm_free_u16: () => {},
      ghostty_wasm_alloc_usize: () => alloc(4),
      ghostty_wasm_free_usize: () => {},
      ghostty_version: () => versionPtr,
      ghostty_paste_is_safe: (ptr: number, len: number) => {
        stats.pasteChecks += 1;
        const s = readAscii(ptr, len);
        return !s.includes("\n") && !s.includes("\x1b[201~") ? 1 : 0;
      },
      ghostty_terminal_new: (_alloc: number, outPtr: number, cols: number, rows: number) => {
        const handle = nextHandle++;
        terminals.set(handle, {
          cols,
          rows,
          cursorX: 0,
          cursorY: 0,
          cursorVisible: true,
          title: "",
          pwd: "",
          text: "",
        });
        view.setUint32(outPtr, handle, true);
        return GHOSTTY_RESULT.SUCCESS;
      },
      ghostty_terminal_free: (handle: number) => {
        if (terminals.delete(handle)) {
          stats.freedTerminals += 1;
        }
      },
      ghostty_terminal_reset: (handle: number) => {
        const t = terminals.get(handle);
        if (!t) return;
        t.cursorX = 0;
        t.cursorY = 0;
        t.cursorVisible = true;
        t.title = "";
        t.pwd = "";
        t.text = "";
      },
      ghostty_terminal_resize: (handle: number, cols: number, rows: number) => {
        const t = terminals.get(handle);
        if (!t) return GHOSTTY_RESULT.INVALID_VALUE;
        t.cols = cols;
        t.rows = rows;
        return GHOSTTY_RESULT.SUCCESS;
      },
      ghostty_terminal_vt_write: (handle: number, ptr: number, len: number) => {
        const t = terminals.get(handle);
        if (!t) return;
        const raw = readAscii(ptr, len);
        const titleMatch = raw.match(/\x1b\]2;([^\x07]*)\x07/);
        if (titleMatch) t.title = titleMatch[1];
        const pwdMatch = raw.match(/\x1b\]7;([^\x07]*)\x07/);
        if (pwdMatch) t.pwd = pwdMatch[1];
        const visible = raw.replace(/\x1b\][^\x07]*\x07/g, "").replace(/\r/g, "");
        t.text += visible;
        const lines = t.text.split("\n");
        t.cursorY = Math.max(0, lines.length - 1);
        t.cursorX = lines[lines.length - 1].length;
      },
      ghostty_terminal_get: (handle: number, key: number, outPtr: number) => {
        const t = terminals.get(handle);
        if (!t) return GHOSTTY_RESULT.INVALID_VALUE;
        switch (key) {
          case GHOSTTY_TERMINAL_DATA.COLS:
            view.setUint16(outPtr, t.cols, true);
            return GHOSTTY_RESULT.SUCCESS;
          case GHOSTTY_TERMINAL_DATA.ROWS:
            view.setUint16(outPtr, t.rows, true);
            return GHOSTTY_RESULT.SUCCESS;
          case GHOSTTY_TERMINAL_DATA.CURSOR_X:
            view.setUint16(outPtr, t.cursorX, true);
            return GHOSTTY_RESULT.SUCCESS;
          case GHOSTTY_TERMINAL_DATA.CURSOR_Y:
            view.setUint16(outPtr, t.cursorY, true);
            return GHOSTTY_RESULT.SUCCESS;
          case GHOSTTY_TERMINAL_DATA.CURSOR_VISIBLE:
            memBytes[outPtr] = t.cursorVisible ? 1 : 0;
            return GHOSTTY_RESULT.SUCCESS;
          case GHOSTTY_TERMINAL_DATA.TITLE: {
            const s = writeAscii(t.title);
            view.setUint32(outPtr, s.ptr, true);
            view.setUint32(outPtr + 4, s.len, true);
            return GHOSTTY_RESULT.SUCCESS;
          }
          case GHOSTTY_TERMINAL_DATA.PWD: {
            const s = writeAscii(t.pwd);
            view.setUint32(outPtr, s.ptr, true);
            view.setUint32(outPtr + 4, s.len, true);
            return GHOSTTY_RESULT.SUCCESS;
          }
          default:
            return GHOSTTY_RESULT.NO_VALUE;
        }
      },
      ghostty_formatter_terminal_new: (_alloc: number, outPtr: number, terminal: number) => {
        const handle = nextHandle++;
        formatters.set(handle, { terminal, emit: GHOSTTY_FORMATTER_FORMAT.PLAIN });
        view.setUint32(outPtr, handle, true);
        return GHOSTTY_RESULT.SUCCESS;
      },
      ghostty_formatter_set: (fmtHandle: number, _option: number, valPtr: number) => {
        const f = formatters.get(fmtHandle);
        if (!f) return GHOSTTY_RESULT.INVALID_VALUE;
        f.emit = view.getInt32(valPtr, true);
        return GHOSTTY_RESULT.SUCCESS;
      },
      ghostty_formatter_format_buf: (
        fmtHandle: number,
        bufPtr: number,
        bufLen: number,
        outWrittenPtr: number,
      ) => {
        const f = formatters.get(fmtHandle);
        const t = f ? terminals.get(f.terminal) : undefined;
        if (!t) return GHOSTTY_RESULT.INVALID_VALUE;
        const payload = t.text.trimEnd();
        view.setUint32(outWrittenPtr, payload.length, true);
        if (payload.length === 0) return GHOSTTY_RESULT.SUCCESS;
        if (bufLen < payload.length) return GHOSTTY_RESULT.OUT_OF_SPACE;
        for (let i = 0; i < payload.length; i += 1) {
          memBytes[bufPtr + i] = payload.charCodeAt(i) & 0xff;
        }
        return GHOSTTY_RESULT.SUCCESS;
      },
      ghostty_formatter_free: (fmtHandle: number) => {
        if (formatters.delete(fmtHandle)) {
          stats.freedFormatters += 1;
        }
      },
    },
  };
  return { instance, stats };
}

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

  test("GhosttyWasmModule.fromInstance & GhosttyWasmSession exercise libghostty-vt C/WASM ABI", async () => {
    const { instance, stats } = createMockGhosttyWasmInstance();
    const mod = GhosttyWasmModule.fromInstance(instance);
    expect(mod.version()).toBe("1.0.1");
    expect(mod.isPasteSafe("ls -la")).toBe(true);
    expect(mod.isPasteSafe("echo hi\nrm -rf /")).toBe(false);
    expect(mod.isPasteSafe("bad\x1b[201~inject")).toBe(false);
    expect(stats.pasteChecks).toBe(3);

    const wasm = await createGhosttyWasmSession(mod, 80, 24);
    try {
      expect(wasm.backend()).toBe("libghostty-vt-wasm");
      expect(wasm.version()).toBe("1.0.1");
      wasm.write("\x1b]2;WASM Demo\x07\x1b]7;file:///wasm\x07Hello WASM\r\n");
      expect(wasm.title()).toBe("WASM Demo");
      expect(wasm.pwd()).toBe("file:///wasm");
      expect(wasm.screenText()).toContain("Hello WASM");
      expect(wasm.cursor().visible).toBe(true);
      wasm.resize(100, 30);
      expect(wasm.cols()).toBe(100);
      expect(wasm.rows()).toBe(30);
      wasm.reset();
      expect(wasm.screenText()).toBe("");
    } finally {
      wasm.dispose();
    }
    expect(stats.freedTerminals).toBe(1);
    expect(stats.freedFormatters).toBeGreaterThanOrEqual(2);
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
