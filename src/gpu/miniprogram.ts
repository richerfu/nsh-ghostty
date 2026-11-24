/**
 * Mini-Program (微信小程序 / 支付宝小程序 / 字节小程序) terminal adapter.
 *
 * Accepts either a `<canvas type="webgl2">` node (preferred GPU path via
 * {@link WebGL2TerminalRenderer}) OR a `<canvas type="2d">` node (automatic fallback for older
 * Mini-Program runtimes lacking WebGL 2). Consumes binary `GHFR` packets from
 * `GhosttySession.gpuPacket()` or a WebSocket stream, and translates Mini-Program touch, scroll,
 * and soft-keyboard events into structured terminal actions.
 */

import {
  GLYPH_FLAG,
  QUAD_KIND,
  decodeGpuFramePacket,
  type DecodedGpuScene,
} from "./packet";
import {
  WebGL2TerminalRenderer,
  isWideChar,
  type Canvas2DContextLike,
  type Offscreen2DCanvasFactory,
  type WebGL2ContextLike,
} from "./webgl2";

/** Minimal duck-typed Mini-Program `<canvas>` node obtained via `SelectorQuery.node()`. */
export interface MiniProgramCanvasLike {
  width: number;
  height: number;
  getContext(type: "webgl2" | "2d", attrs?: Record<string, unknown>): unknown;
}

/** Configuration options for {@link createMiniProgramTerminal}. */
export interface MiniProgramTerminalOptions {
  /** Mini-Program `<canvas type="webgl2">` or `<canvas type="2d">` node. */
  canvas: MiniProgramCanvasLike;
  /** Prefer WebGL 2 GPU path when supported by the canvas (default `true`). */
  preferWebGL2?: boolean;
  /** Device pixel ratio (`wx.getWindowInfo().pixelRatio` / `my.getSystemInfoSync().pixelRatio`). */
  pixelRatio?: number;
  /** Monospace font family for glyph rasterization. */
  fontFamily?: string;
  /**
   * Host offscreen 2D canvas factory required by WebGL 2 glyph atlas on Mini-Programs:
   * - WeChat: `(w, h) => wx.createOffscreenCanvas({ type: "2d", width: w, height: h })`
   * - Alipay: `(w, h) => my.createOffscreenCanvas(w, h)`
   */
  createOffscreenCanvas?: Offscreen2DCanvasFactory;
  /** Callback invoked when user touch / tap / scroll / soft-keyboard input emits an action. */
  onAction?: (action: MiniProgramTerminalAction) => void;
}

/** Minimal normalized touch/tap event payload from Mini-Program WXML / AXML handlers. */
export interface MiniProgramTouchEvent {
  type: "touchstart" | "touchmove" | "touchend" | "tap";
  touches?: Array<{ x?: number; y?: number; clientX?: number; clientY?: number }>;
  changedTouches?: Array<{ x?: number; y?: number; clientX?: number; clientY?: number }>;
  detail?: { x?: number; y?: number };
}

/** Terminal interaction action produced by {@link MiniProgramTerminalAdapter}. */
export type MiniProgramTerminalAction =
  | { type: "focus"; col: number; row: number }
  | { type: "scroll"; deltaLines: number }
  | { type: "zoom"; scale: number }
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number; width: number; height: number };

/** Active rendering backend chosen by {@link MiniProgramTerminalAdapter}. */
export type MiniProgramRenderBackend = "webgl2" | "canvas2d";

/** Render summary returned after drawing a frame on a Mini-Program canvas. */
export interface MiniProgramRenderResult {
  backend: MiniProgramRenderBackend;
  revision: number;
  quadCount: number;
  glyphRunCount: number;
  drawCalls: number;
}

/**
 * Mini-Program terminal surface adapter supporting WebGL 2 GPU acceleration with automatic
 * Canvas 2D fallback and touch/keyboard input translation.
 */
export class MiniProgramTerminalAdapter {
  readonly backend: MiniProgramRenderBackend;
  private readonly canvas: MiniProgramCanvasLike;
  private readonly webgl2: WebGL2TerminalRenderer | null;
  private readonly ctx2d: Canvas2DContextLike | null;
  private readonly fontFamily: string;
  private readonly onAction?: (action: MiniProgramTerminalAction) => void;

  private pixelRatio: number;
  private lastScene: DecodedGpuScene | null = null;
  private touchStartY = 0;
  private touchAccumY = 0;
  private touchMoved = false;
  private pinchStartDist = 0;

  constructor(options: MiniProgramTerminalOptions) {
    this.canvas = options.canvas;
    this.pixelRatio = Math.max(0.5, Math.min(4, options.pixelRatio ?? 1));
    this.fontFamily = options.fontFamily ?? "Menlo, Consolas, monospace";
    this.onAction = options.onAction;

    const preferWebGL2 = options.preferWebGL2 ?? true;
    let glRenderer: WebGL2TerminalRenderer | null = null;
    if (preferWebGL2) {
      const gl = tryGetWebGL2(options.canvas);
      if (gl) {
        glRenderer = new WebGL2TerminalRenderer(gl, {
          fontFamily: this.fontFamily,
          devicePixelRatio: this.pixelRatio,
          createOffscreenCanvas: options.createOffscreenCanvas,
        });
      }
    }

    if (glRenderer) {
      this.backend = "webgl2";
      this.webgl2 = glRenderer;
      this.ctx2d = null;
    } else {
      const ctx2d = options.canvas.getContext("2d") as Canvas2DContextLike | null;
      if (!ctx2d) {
        throw new Error(
          "MiniProgramTerminalAdapter: canvas provided neither a webgl2 nor a 2d rendering context",
        );
      }
      this.backend = "canvas2d";
      this.webgl2 = null;
      this.ctx2d = ctx2d;
    }
  }

  /** Update canvas dimensions in logical points and emit a `resize` grid calculation action. */
  resize(logicalWidth: number, logicalHeight: number, pixelRatio?: number): void {
    if (pixelRatio !== undefined) {
      this.pixelRatio = Math.max(0.5, Math.min(4, pixelRatio));
      this.webgl2?.setDevicePixelRatio(this.pixelRatio);
    }
    const w = Math.max(1, logicalWidth);
    const h = Math.max(1, logicalHeight);
    this.canvas.width = Math.max(1, Math.round(w * this.pixelRatio));
    this.canvas.height = Math.max(1, Math.round(h * this.pixelRatio));

    const cellW = this.lastScene?.cellWidth || 8;
    const lineH = this.lastScene?.lineHeight || 18;
    const pad = this.lastScene?.padding ?? 8;
    const cols = Math.max(1, Math.floor((w - pad * 2) / cellW));
    const rows = Math.max(1, Math.floor((h - pad * 2) / lineH));
    this.onAction?.({ type: "resize", cols, rows, width: w, height: h });
  }

  /** Decode and render a binary `GHFR` GPU frame packet (from `GhosttySession.gpuPacket()` or WebSocket). */
  renderPacket(packetBytes: Uint8Array): MiniProgramRenderResult {
    const scene = decodeGpuFramePacket(packetBytes);
    return this.renderScene(scene);
  }

  /** Render a decoded {@link DecodedGpuScene} via WebGL 2 or Canvas 2D fallback. */
  renderScene(scene: DecodedGpuScene): MiniProgramRenderResult {
    this.lastScene = scene;

    // Ensure backing store matches logical dimensions * pixelRatio
    const targetW = Math.max(1, Math.round(scene.width * this.pixelRatio));
    const targetH = Math.max(1, Math.round(scene.height * this.pixelRatio));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    if (this.webgl2) {
      const stats = this.webgl2.renderScene(scene);
      return {
        backend: "webgl2",
        revision: scene.revision,
        quadCount: stats.quadCount,
        glyphRunCount: scene.glyphRuns.length,
        drawCalls: stats.drawCalls,
      };
    }

    const ctx = this.ctx2d!;
    renderSceneCanvas2D(ctx, scene, this.pixelRatio, this.fontFamily);
    return {
      backend: "canvas2d",
      revision: scene.revision,
      quadCount: scene.quadCount,
      glyphRunCount: scene.glyphRuns.length,
      drawCalls: scene.quadCount + scene.glyphRuns.length + 1,
    };
  }

  /** Forward Mini-Program `bindtouchstart` / `bindtouchmove` / `bindtouchend` / `bindtap` events. */
  handleTouch(event: MiniProgramTouchEvent): MiniProgramTerminalAction | null {
    const touches = event.touches ?? [];
    if (touches.length >= 2) {
      const dist = touchDistance(touches[0], touches[1]);
      if (event.type === "touchstart" || this.pinchStartDist <= 0) {
        this.pinchStartDist = dist;
        this.touchMoved = true;
        return null;
      }
      if (event.type === "touchmove" && dist > 0 && this.pinchStartDist > 0) {
        const scale = dist / this.pinchStartDist;
        if (Math.abs(scale - 1) >= 0.08) {
          this.pinchStartDist = dist;
          this.touchMoved = true;
          const action: MiniProgramTerminalAction = { type: "zoom", scale };
          this.onAction?.(action);
          return action;
        }
      }
      return null;
    }

    if (event.type === "touchend") {
      this.pinchStartDist = 0;
    }

    const pt = extractTouchPoint(event);
    const cellW = this.lastScene?.cellWidth || 8;
    const lineH = this.lastScene?.lineHeight || 18;
    const pad = this.lastScene?.padding ?? 8;

    if (event.type === "touchstart" && pt) {
      this.touchStartY = pt.y;
      this.touchAccumY = 0;
      this.touchMoved = false;
      this.pinchStartDist = 0;
      return null;
    }

    if (event.type === "touchmove" && pt) {
      const dy = pt.y - this.touchStartY;
      this.touchStartY = pt.y;
      this.touchAccumY += dy;
      if (Math.abs(this.touchAccumY) >= lineH) {
        const lines = Math.trunc(-this.touchAccumY / lineH);
        this.touchAccumY += lines * lineH;
        this.touchMoved = true;
        if (lines !== 0) {
          const action: MiniProgramTerminalAction = { type: "scroll", deltaLines: lines };
          this.onAction?.(action);
          return action;
        }
      }
      return null;
    }

    if ((event.type === "tap" || (event.type === "touchend" && !this.touchMoved)) && pt) {
      const col = Math.max(0, Math.floor((pt.x - pad) / cellW));
      const row = Math.max(0, Math.floor((pt.y - pad) / lineH));
      const action: MiniProgramTerminalAction = { type: "focus", col, row };
      this.onAction?.(action);
      return action;
    }

    return null;
  }

  /** Forward Mini-Program hidden `<input>` soft-keyboard text commits or special key sequences. */
  handleKeyboardInput(text: string): MiniProgramTerminalAction | null {
    if (!text) return null;
    const action: MiniProgramTerminalAction = { type: "input", data: text };
    this.onAction?.(action);
    return action;
  }

  /** Forward a Mini-Program virtual key bar button (e.g. `"Ctrl+C"`, `"Tab"`, `"Esc"`, `"Up"`). */
  handleVirtualKey(key: "Ctrl+C" | "Ctrl+D" | "Ctrl+L" | "Tab" | "Esc" | "Enter" | "Up" | "Down" | "Left" | "Right"): MiniProgramTerminalAction {
    const map: Record<typeof key, string> = {
      "Ctrl+C": "\x03",
      "Ctrl+D": "\x04",
      "Ctrl+L": "\x0c",
      Tab: "\t",
      Esc: "\x1b",
      Enter: "\r",
      Up: "\x1b[A",
      Down: "\x1b[B",
      Right: "\x1b[C",
      Left: "\x1b[D",
    };
    const action: MiniProgramTerminalAction = { type: "input", data: map[key] };
    this.onAction?.(action);
    return action;
  }

  /** Clean up GPU resources when the Mini-Program page unmounts (`onUnload`). */
  dispose(): void {
    this.webgl2?.dispose();
    this.lastScene = null;
  }
}

/** Ergonomic factory creating a {@link MiniProgramTerminalAdapter}. */
export function createMiniProgramTerminal(
  options: MiniProgramTerminalOptions,
): MiniProgramTerminalAdapter {
  return new MiniProgramTerminalAdapter(options);
}

function tryGetWebGL2(canvas: MiniProgramCanvasLike): WebGL2ContextLike | null {
  try {
    const ctx = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: false,
    }) as WebGL2ContextLike | null;
    if (ctx && typeof ctx.drawArraysInstanced === "function") {
      return ctx;
    }
  } catch {
    // Older Mini-Program runtimes throw on unknown context type "webgl2"
  }
  return null;
}

function extractTouchPoint(event: MiniProgramTouchEvent): { x: number; y: number } | null {
  const first = event.touches?.[0] ?? event.changedTouches?.[0];
  if (first) {
    const x = first.x ?? first.clientX;
    const y = first.y ?? first.clientY;
    if (typeof x === "number" && typeof y === "number") return { x, y };
  }
  if (event.detail && typeof event.detail.x === "number" && typeof event.detail.y === "number") {
    return { x: event.detail.x, y: event.detail.y };
  }
  return null;
}

function touchDistance(
  a: { x?: number; y?: number; clientX?: number; clientY?: number },
  b: { x?: number; y?: number; clientX?: number; clientY?: number },
): number {
  const ax = a.x ?? a.clientX ?? 0;
  const ay = a.y ?? a.clientY ?? 0;
  const bx = b.x ?? b.clientX ?? 0;
  const by = b.y ?? b.clientY ?? 0;
  return Math.hypot(bx - ax, by - ay);
}

function rgbaCss(c: [number, number, number, number], alphaScale = 1): string {
  const r = Math.round(Math.max(0, Math.min(1, c[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2])) * 255);
  const a = Math.max(0, Math.min(1, c[3] * alphaScale));
  return `rgba(${r},${g},${b},${a.toFixed(4)})`;
}

/** Automatic Canvas 2D fallback renderer for Mini-Program runtimes without WebGL 2. */
function renderSceneCanvas2D(
  ctx: Canvas2DContextLike,
  scene: DecodedGpuScene,
  pixelRatio: number,
  fontFamily: string,
): void {
  ctx.save?.();
  ctx.scale?.(pixelRatio, pixelRatio);

  // Clear background
  ctx.fillStyle = rgbaCss(scene.clearColor);
  ctx.fillRect?.(0, 0, scene.width, scene.height);

  // Pass 1: Quads
  for (let i = 0; i < scene.quads.length; i++) {
    const q = scene.quads[i];
    const [x, y, w, h] = q.rect;
    const css = rgbaCss(q.color);

    switch (q.kind) {
      case QUAD_KIND.SOLID_RECT:
        ctx.fillStyle = css;
        ctx.fillRect?.(x, y, w, h);
        break;
      case QUAD_KIND.HOLLOW_BORDER: {
        const lw = Math.max(1, q.params[0] || 1.5);
        ctx.strokeStyle = css;
        ctx.lineWidth = lw;
        ctx.strokeRect?.(x + lw * 0.5, y + lw * 0.5, Math.max(0, w - lw), Math.max(0, h - lw));
        break;
      }
      case QUAD_KIND.SINGLE_UNDERLINE: {
        const t = Math.max(1, q.params[0] || 1.25);
        ctx.fillStyle = css;
        ctx.fillRect?.(x, y + (h - t) * 0.5, w, t);
        break;
      }
      case QUAD_KIND.DOUBLE_UNDERLINE: {
        const t = Math.max(1, q.params[0] || 1);
        ctx.fillStyle = css;
        ctx.fillRect?.(x, y, w, t);
        ctx.fillRect?.(x, y + Math.max(t + 1, h - t), w, t);
        break;
      }
      case QUAD_KIND.CURLY_UNDERLINE: {
        const lw = Math.max(1, q.params[0] || 1.2);
        const wave = Math.max(4, q.params[1] || 6);
        const halfWave = wave * 0.5;
        const midY = y + h * 0.5;
        const amp = Math.max(0.75, (h - lw) * 0.45);
        ctx.strokeStyle = css;
        ctx.lineWidth = lw;
        ctx.beginPath?.();
        ctx.moveTo?.(x, midY);
        let cx = x;
        let dir = 1;
        while (cx < x + w) {
          const next = Math.min(x + w, cx + halfWave);
          ctx.quadraticCurveTo?.((cx + next) * 0.5, midY + dir * amp * 1.4, next, midY);
          cx = next;
          dir = -dir;
        }
        ctx.stroke?.();
        break;
      }
      case QUAD_KIND.DOTTED_UNDERLINE: {
        const period = Math.max(3, q.params[1] || 3.5);
        const r = Math.max(0.7, (q.params[0] || 1.4) * 0.5);
        ctx.fillStyle = css;
        for (let dx = period * 0.5; dx < w; dx += period) {
          ctx.beginPath?.();
          ctx.arc?.(x + dx, y + h * 0.5, r, 0, Math.PI * 2);
          ctx.fill?.();
        }
        break;
      }
      case QUAD_KIND.DASHED_UNDERLINE: {
        const t = Math.max(1, q.params[0] || 1.25);
        const period = Math.max(4, q.params[1] || 6);
        const duty = q.params[2] > 0 ? q.params[2] : 0.58;
        const dash = period * duty;
        ctx.fillStyle = css;
        for (let dx = 0; dx < w; dx += period) {
          ctx.fillRect?.(x + dx, y + (h - t) * 0.5, Math.min(dash, w - dx), t);
        }
        break;
      }
      case QUAD_KIND.ROUNDED_PILL: {
        const r = Math.min(w * 0.5, h * 0.5, q.params[0] > 0 ? q.params[0] : Math.min(w, h) * 0.5);
        ctx.fillStyle = css;
        ctx.beginPath?.();
        ctx.moveTo?.(x + r, y);
        ctx.lineTo?.(x + w - r, y);
        ctx.quadraticCurveTo?.(x + w, y, x + w, y + r);
        ctx.lineTo?.(x + w, y + h - r);
        ctx.quadraticCurveTo?.(x + w, y + h, x + w - r, y + h);
        ctx.lineTo?.(x + r, y + h);
        ctx.quadraticCurveTo?.(x, y + h, x, y + h - r);
        ctx.lineTo?.(x, y + r);
        ctx.quadraticCurveTo?.(x, y, x + r, y);
        ctx.closePath?.();
        ctx.fill?.();
        break;
      }
      default:
        ctx.fillStyle = css;
        ctx.fillRect?.(x, y, w, h);
    }
  }

  // Pass 2: Glyph runs
  const fontPx = Math.max(8, Math.round(scene.lineHeight * 0.74));
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (let i = 0; i < scene.glyphRuns.length; i++) {
    const run = scene.glyphRuns[i];
    const bold = (run.flags & GLYPH_FLAG.BOLD) !== 0;
    const italic = (run.flags & GLYPH_FLAG.ITALIC) !== 0;
    const faint = (run.flags & GLYPH_FLAG.FAINT) !== 0;
    const wide = (run.flags & GLYPH_FLAG.WIDE) !== 0;

    ctx.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}${fontPx}px ${fontFamily}`;
    ctx.fillStyle = rgbaCss(run.color, faint ? 0.55 : 1);
    const cy = run.y + scene.lineHeight * 0.52;

    if (!wide) {
      ctx.fillText(run.text, run.x, cy);
    } else {
      let colOffset = 0;
      for (const ch of run.text) {
        if (ch !== " ") {
          ctx.fillText(ch, run.x + colOffset * scene.cellWidth, cy);
        }
        colOffset += isWideChar(ch) ? 2 : 1;
      }
    }
  }

  ctx.restore?.();
}
