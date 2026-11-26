const terminal = require("../../utils/terminal");

const THEME_ORDER = ["tokyo-night", "catppuccin-mocha", "gruvbox-dark", "ghostty-light"];

const VIRTUAL_KEY_MAP = {
  ESC: "\x1b",
  TAB: "\t",
  CTRL_C: "\x03",
  UP: "\x1b[A",
  DOWN: "\x1b[B",
  LEFT: "\x1b[D",
  RIGHT: "\x1b[C",
};

Page({
  data: {
    backendLabel: "WebGL 2 GPU",
    fpsLabel: "Ready",
    streamMode: "demo",
    themeIndex: 0,
    themeName: "Tokyo Night",
    wsUrl: "wss://your-terminal-gateway.example/ghfr",
    wsConnected: false,
    ctrlArmed: false,
    inputFocused: false,
    inputDraft: "",
    statusText: "GHFR v2 Demo Ready",
    gridLabel: "44×20",
    packetBytes: 0,
  },

  onReady() {
    this._revision = 1;
    this._userLines = [];
    this._socket = null;
    this._renderer = null;
    this._canvas = null;
    this._touchStartY = 0;
    this._mountCanvas();
  },

  onUnload() {
    this._closeSocket();
    if (this._renderer) {
      this._renderer.dispose();
      this._renderer = null;
    }
  },

  _mountCanvas() {
    const query = wx.createSelectorQuery();
    query
      .select("#ghosttyCanvas")
      .fields({ node: true, size: true })
      .exec((res) => {
        const entry = res && res[0];
        if (!entry || !entry.node) {
          this.setData({
            backendLabel: "WebGL 2 Unavailable",
            statusText: "Failed to acquire <canvas type=\"webgl2\"> node",
          });
          return;
        }
        const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2;
        const canvas = entry.node;
        canvas.width = Math.max(1, Math.floor(entry.width * dpr));
        canvas.height = Math.max(1, Math.floor(entry.height * dpr));
        this._canvas = canvas;
        this._cols = Math.max(20, Math.floor((entry.width - 20) / 8));
        this._rows = Math.max(10, Math.floor((entry.height - 20) / 18));

        try {
          const renderer = terminal.createMiniProgramRenderer(canvas, {
            dpr,
            fontSize: 13,
            createOffscreenCanvas:
              typeof wx.createOffscreenCanvas === "function"
                ? (w, h) => wx.createOffscreenCanvas({ type: "2d", width: w, height: h })
                : null,
          });
          this._renderer = renderer;
          this.setData({
            backendLabel: "WebGL 2 GPU",
            gridLabel: `${this._cols}×${this._rows}`,
          });
          this._renderDemoFrame();
        } catch (err) {
          this.setData({
            backendLabel: "WebGL 2 Unavailable",
            statusText: err && err.message ? err.message : "WebGL 2 initialization failed",
          });
        }
      });
  },

  _renderDemoFrame() {
    if (!this._renderer) return;
    const themeKey = THEME_ORDER[this.data.themeIndex];
    const packet = terminal.createDemoPacket(
      this._cols || 44,
      this._rows || 20,
      this._revision++,
      themeKey,
      this._userLines,
    );
    const scene = this._renderer.renderPacket(packet);
    this.setData({
      packetBytes: packet.byteLength,
      gridLabel: `${scene.cols}×${scene.rows}`,
      statusText: `GHFR v${scene.version} · ${scene.quads.length}q/${scene.glyphRuns.length}r/${scene.images.length}img`,
    });
  },

  _sendTerminalInput(seq) {
    if (this.data.streamMode === "ws" && this._socket && this.data.wsConnected) {
      this._socket.send({ data: seq });
      return;
    }
    if (seq === "\x03") {
      this._userLines.push("^C");
    } else if (seq === "\x1b") {
      this._userLines.push("[ESC]");
    } else if (seq === "\t") {
      this._userLines.push("[TAB]");
    } else if (seq.startsWith("\x1b[")) {
      this._userLines.push(`[KEY ${seq.slice(2)}]`);
    } else {
      this._userLines.push(`$ ${seq}`);
    }
    this._renderDemoFrame();
  },

  onToggleStreamMode() {
    const next = this.data.streamMode === "demo" ? "ws" : "demo";
    if (next === "demo") {
      this._closeSocket();
      this.setData({ streamMode: "demo", statusText: "Demo GHFR Mode" });
      this._renderDemoFrame();
    } else {
      this.setData({ streamMode: "ws", statusText: "Enter GHFR WebSocket URL" });
    }
  },

  onWsUrlInput(e) {
    this.setData({ wsUrl: e.detail.value });
  },

  onConnectWs() {
    if (this.data.wsConnected) {
      this._closeSocket();
      return;
    }
    const task = wx.connectSocket({ url: this.data.wsUrl });
    this._socket = task;
    task.onOpen(() => {
      this.setData({ wsConnected: true, statusText: "WebSocket Connected" });
    });
    task.onMessage((msg) => {
      if (msg.data instanceof ArrayBuffer && this._renderer) {
        const bytes = new Uint8Array(msg.data);
        const scene = this._renderer.renderPacket(bytes);
        this.setData({
          packetBytes: bytes.byteLength,
          gridLabel: `${scene.cols}×${scene.rows}`,
          statusText: `Live GHFR rev #${scene.revision}`,
        });
      }
    });
    task.onClose(() => {
      this.setData({ wsConnected: false, statusText: "WebSocket Disconnected" });
    });
    task.onError(() => {
      this.setData({ wsConnected: false, statusText: "WebSocket Error" });
    });
  },

  _closeSocket() {
    if (this._socket) {
      try {
        this._socket.close({});
      } catch (_) {}
      this._socket = null;
      this.setData({ wsConnected: false });
    }
  },

  onCycleTheme() {
    const nextIdx = (this.data.themeIndex + 1) % THEME_ORDER.length;
    const key = THEME_ORDER[nextIdx];
    this.setData({
      themeIndex: nextIdx,
      themeName: terminal.THEMES[key].name,
    });
    this._renderDemoFrame();
  },

  onRunBench() {
    if (!this._renderer) return;
    const totalFrames = 60;
    const start = Date.now();
    let count = 0;
    const step = () => {
      this._renderDemoFrame();
      count += 1;
      if (count < totalFrames) {
        if (this._canvas && typeof this._canvas.requestAnimationFrame === "function") {
          this._canvas.requestAnimationFrame(step);
        } else {
          setTimeout(step, 16);
        }
      } else {
        const elapsed = Math.max(1, Date.now() - start);
        const fps = ((totalFrames * 1000) / elapsed).toFixed(1);
        this.setData({
          fpsLabel: `${fps} FPS`,
          statusText: `60f bench: ${fps} FPS (${elapsed} ms)`,
        });
      }
    };
    step();
  },

  onClear() {
    this._userLines = [];
    this._renderDemoFrame();
  },

  onTouchStart(e) {
    const touch = e.touches && e.touches[0];
    this._touchStartY = touch ? touch.y : 0;
    this._moved = false;
  },

  onTouchMove(e) {
    const touch = e.touches && e.touches[0];
    if (!touch) return;
    const dy = touch.y - this._touchStartY;
    if (Math.abs(dy) >= 18) {
      this._moved = true;
      this._touchStartY = touch.y;
      this._sendTerminalInput(dy > 0 ? "\x1b[A" : "\x1b[B");
    }
  },

  onTouchEnd() {
    if (!this._moved) {
      this.setData({ inputFocused: true });
    }
  },

  onTextInput(e) {
    this.setData({ inputDraft: e.detail.value });
  },

  onTextConfirm(e) {
    const val = (e.detail.value || "").trim();
    if (val) {
      this._sendTerminalInput(`${val}\r`);
    }
    this.setData({ inputDraft: "" });
  },

  onInputBlur() {
    this.setData({ inputFocused: false });
  },

  onToggleCtrl() {
    this.setData({ ctrlArmed: !this.data.ctrlArmed });
  },

  onVirtualKey(e) {
    const key = e.currentTarget.dataset.seq;
    let seq = VIRTUAL_KEY_MAP[key] || "";
    if (this.data.ctrlArmed && (key === "UP" || key === "DOWN" || key === "LEFT" || key === "RIGHT")) {
      const suffix = seq.slice(-1);
      seq = `\x1b[1;5${suffix}`;
      this.setData({ ctrlArmed: false });
    }
    if (seq) {
      this._sendTerminalInput(seq);
    }
  },
});
