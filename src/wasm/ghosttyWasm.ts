/**
 * Official `ghostty-vt.wasm` WebAssembly loader and `GhosttyWasmSession` wrapper
 * implementing the `libghostty-vt` 1.0.1 C/WASM ABI (`include/ghostty/vt/wasm.h`
 * + `terminal.h`, `formatter.h`, `paste.h`, `build_info.h`).
 *
 * Works in Web browsers, Bun, Deno, Node 20+, Cloudflare Workers, and WebViews
 * with zero DOM-only dependencies, and provides an automatic pure-TS VT fallback
 * (`GhosttyWasmSession.createFallback(...)`) when no `.wasm` binary is loaded.
 */

// ---- Official libghostty-vt 1.0.1 C/WASM ABI constants ---------------------

export const GHOSTTY_RESULT = {
  SUCCESS: 0,
  OUT_OF_MEMORY: -1,
  INVALID_VALUE: -2,
  OUT_OF_SPACE: -3,
  NO_VALUE: -4,
  UNSUPPORTED: -5,
} as const;

export const GHOSTTY_TERMINAL_DATA = {
  COLS: 1,
  ROWS: 2,
  CURSOR_X: 3,
  CURSOR_Y: 4,
  CURSOR_PENDING_WRAP: 5,
  ACTIVE_SCREEN: 6,
  CURSOR_VISIBLE: 7,
  KITTY_KEYBOARD_FLAGS: 8,
  MOUSE_TRACKING: 11,
  TITLE: 12,
  PWD: 13,
  TOTAL_ROWS: 14,
  SCROLLBACK_ROWS: 15,
  VIEWPORT_ACTIVE: 32,
  CURSOR_AT_PROMPT: 39,
} as const;

export const GHOSTTY_FORMATTER_OPTION = {
  EMIT: 1,
  UNWRAP: 2,
  TRIM: 3,
  EXTRAS: 5,
} as const;

export const GHOSTTY_FORMATTER_FORMAT = {
  PLAIN: 0,
  VT: 1,
  HTML: 2,
} as const;

/** Structural WebAssembly linear memory type (avoids requiring DOM `WebAssembly` lib). */
export interface WasmMemoryLike {
  readonly buffer: ArrayBuffer;
}

/** Structural compiled WebAssembly module marker (compatible with `WebAssembly.Module`). */
export interface WasmModuleLike {
  readonly __wasmModuleBrand?: unknown;
}

/** Structural WebAssembly instance (compatible with `WebAssembly.Instance`). */
export interface WasmInstanceLike {
  readonly exports: Record<string, unknown>;
}

/** Structural WebAssembly imports map (compatible with `WebAssembly.Imports`). */
export type WasmImportsLike = Record<string, Record<string, unknown>>;

/** Structural URL-like input (compatible with WHATWG `URL`). */
export interface WasmUrlLike {
  readonly href: string;
  toString(): string;
}

/** Structural HTTP Response-like input (compatible with Fetch `Response`). */
export interface WasmResponseLike {
  readonly ok: boolean;
  readonly status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface WebAssemblyGlobalLike {
  Module?: new (...args: unknown[]) => WasmModuleLike;
  instantiate(
    source: ArrayBuffer | Uint8Array | WasmModuleLike,
    imports?: WasmImportsLike,
  ): Promise<WasmInstanceLike | { readonly instance: WasmInstanceLike }>;
  instantiateStreaming?(
    source: WasmResponseLike | Promise<WasmResponseLike>,
    imports?: WasmImportsLike,
  ): Promise<{ readonly instance: WasmInstanceLike }>;
}

interface TextEncoderLike {
  encode(input: string): Uint8Array;
}

interface TextDecoderLike {
  decode(input: Uint8Array): string;
}

interface GlobalRuntimeLike {
  WebAssembly?: WebAssemblyGlobalLike;
  fetch?: (input: string | WasmUrlLike) => Promise<WasmResponseLike>;
  TextEncoder?: new () => TextEncoderLike;
  TextDecoder?: new () => TextDecoderLike;
}

function getGlobalRuntime(): GlobalRuntimeLike {
  return globalThis as unknown as GlobalRuntimeLike;
}

/** Raw WebAssembly exports of `ghostty-vt.wasm` (matching `include/ghostty/vt/wasm.h`). */
export interface GhosttyWasmExports {
  readonly memory: WasmMemoryLike;

  // Generic allocator (libghostty-vt 1.0.1)
  ghostty_alloc?(allocator: number, len: number): number;
  ghostty_free?(allocator: number, ptr: number, len: number): void;

  // Official wasm.h allocation helpers
  ghostty_wasm_alloc_opaque?(): number;
  ghostty_wasm_free_opaque?(ptr: number): void;
  ghostty_wasm_alloc_u8_array?(len: number): number;
  ghostty_wasm_free_u8_array?(ptr: number, len: number): void;
  ghostty_wasm_alloc_u16?(): number;
  ghostty_wasm_free_u16?(ptr: number): void;
  ghostty_wasm_alloc_usize?(): number;
  ghostty_wasm_free_usize?(ptr: number): void;

  // Library metadata & paste safety
  ghostty_version?(): number;
  ghostty_paste_is_safe?(ptr: number, len: number): number | boolean;

  // Terminal lifecycle & I/O
  ghostty_terminal_new(allocator: number, outPtr: number, cols: number, rows: number): number;
  ghostty_terminal_free(terminal: number): void;
  ghostty_terminal_reset(terminal: number): void;
  ghostty_terminal_resize(
    terminal: number,
    cols: number,
    rows: number,
    cellWidthPx: number,
    cellHeightPx: number,
  ): number;
  ghostty_terminal_vt_write(terminal: number, dataPtr: number, len: number): void;
  ghostty_terminal_get?(terminal: number, data: number, outPtr: number): number;

  // Formatter (plain / VT / HTML extraction)
  ghostty_formatter_terminal_new?(
    allocator: number,
    outPtr: number,
    terminal: number,
  ): number;
  ghostty_formatter_set?(formatter: number, option: number, valuePtr: number): number;
  ghostty_formatter_format_buf?(
    formatter: number,
    bufPtr: number,
    bufLen: number,
    outWrittenPtr: number,
  ): number;
  ghostty_formatter_format_alloc?(
    formatter: number,
    allocator: number,
    outPtr: number,
    outLenPtr: number,
  ): number;
  ghostty_formatter_free?(formatter: number): void;
}

/** Input sources accepted by `loadGhosttyWasm()`. */
export type GhosttyWasmSource =
  | string
  | WasmUrlLike
  | ArrayBuffer
  | Uint8Array
  | WasmModuleLike
  | WasmResponseLike;

/** Cursor snapshot returned by `GhosttyWasmSession.cursor()`. */
export interface GhosttyWasmCursor {
  col: number;
  row: number;
  visible: boolean;
}

/** Options for `loadGhosttyWasm()`. */
export interface LoadGhosttyWasmOptions {
  /** Additional WebAssembly imports merged with the default `env` shim. */
  imports?: WasmImportsLike;
  /** Optional custom `fetch` implementation for non-browser runtimes. */
  fetcher?: (input: string | WasmUrlLike) => Promise<WasmResponseLike>;
}

let cachedEncoder: TextEncoderLike | null | undefined;
let cachedDecoder: TextDecoderLike | null | undefined;

/** Encodes a JS string into UTF-8 bytes without relying on DOM `TextEncoder` types. */
function encodeUtf8(text: string): Uint8Array {
  if (cachedEncoder === undefined) {
    const Ctor = getGlobalRuntime().TextEncoder;
    cachedEncoder = typeof Ctor === "function" ? new Ctor() : null;
  }
  if (cachedEncoder) {
    return cachedEncoder.encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i) ?? 0;
    if (cp > 0xffff) i += 1;
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

/** Decodes UTF-8 bytes without relying on DOM `TextDecoder` types. */
function decodeUtf8(bytes: Uint8Array): string {
  if (cachedDecoder === undefined) {
    const Ctor = getGlobalRuntime().TextDecoder;
    cachedDecoder = typeof Ctor === "function" ? new Ctor() : null;
  }
  if (cachedDecoder) {
    return cachedDecoder.decode(bytes);
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      out += String.fromCodePoint(cp);
    }
  }
  return out;
}

/**
 * Loaded `ghostty-vt.wasm` module exposing allocator helpers, version info,
 * paste safety checks, and `createSession()`.
 */
export class GhosttyWasmModule {
  readonly exports: GhosttyWasmExports;

  constructor(exports: GhosttyWasmExports) {
    this.exports = exports;
  }

  /** Allocates `len` bytes inside linear WASM memory using `wasm.h` or `ghostty_alloc`. */
  allocBytes(len: number): number {
    const size = Math.max(1, len | 0);
    if (this.exports.ghostty_wasm_alloc_u8_array) {
      const ptr = this.exports.ghostty_wasm_alloc_u8_array(size);
      if (ptr !== 0) return ptr;
    }
    if (this.exports.ghostty_alloc) {
      const ptr = this.exports.ghostty_alloc(0, size);
      if (ptr !== 0) return ptr;
    }
    throw new Error(`ghostty-vt.wasm: failed to allocate ${size} bytes`);
  }

  /** Frees `len` bytes previously allocated via `allocBytes`. */
  freeBytes(ptr: number, len: number): void {
    if (!ptr) return;
    const size = Math.max(1, len | 0);
    if (this.exports.ghostty_wasm_free_u8_array) {
      this.exports.ghostty_wasm_free_u8_array(ptr, size);
      return;
    }
    if (this.exports.ghostty_free) {
      this.exports.ghostty_free(0, ptr, size);
    }
  }

  /** Allocates a single pointer/handle slot (4 bytes on wasm32). */
  allocHandleSlot(): number {
    if (this.exports.ghostty_wasm_alloc_opaque) {
      const ptr = this.exports.ghostty_wasm_alloc_opaque();
      if (ptr !== 0) return ptr;
    }
    return this.allocBytes(4);
  }

  /** Frees a pointer/handle slot allocated via `allocHandleSlot`. */
  freeHandleSlot(ptr: number): void {
    if (!ptr) return;
    if (this.exports.ghostty_wasm_free_opaque) {
      this.exports.ghostty_wasm_free_opaque(ptr);
      return;
    }
    this.freeBytes(ptr, 4);
  }

  /** Allocates a `usize` (4 bytes on wasm32) output slot. */
  allocUsizeSlot(): number {
    if (this.exports.ghostty_wasm_alloc_usize) {
      const ptr = this.exports.ghostty_wasm_alloc_usize();
      if (ptr !== 0) return ptr;
    }
    return this.allocBytes(4);
  }

  /** Frees a `usize` output slot allocated via `allocUsizeSlot`. */
  freeUsizeSlot(ptr: number): void {
    if (!ptr) return;
    if (this.exports.ghostty_wasm_free_usize) {
      this.exports.ghostty_wasm_free_usize(ptr);
      return;
    }
    this.freeBytes(ptr, 4);
  }

  /** Reads a NUL-terminated UTF-8 C string from WASM linear memory. */
  readCString(ptr: number): string {
    if (!ptr) return "";
    const mem = new Uint8Array(this.exports.memory.buffer);
    let end = ptr;
    while (end < mem.length && mem[end] !== 0) {
      end += 1;
    }
    return decodeUtf8(mem.subarray(ptr, end));
  }

  /** Returns the linked `libghostty-vt` version string. */
  version(): string {
    if (!this.exports.ghostty_version) return "1.0.1-wasm";
    const ptr = this.exports.ghostty_version();
    return this.readCString(ptr) || "1.0.1-wasm";
  }

  /** Checks whether `text` is safe to paste using `ghostty_paste_is_safe`. */
  isPasteSafe(text: string): boolean {
    if (!this.exports.ghostty_paste_is_safe) {
      return isPasteSafeFallback(text);
    }
    const bytes = encodeUtf8(text);
    if (bytes.byteLength === 0) return true;
    const ptr = this.allocBytes(bytes.byteLength);
    try {
      new Uint8Array(this.exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
      return Boolean(this.exports.ghostty_paste_is_safe(ptr, bytes.byteLength));
    } finally {
      this.freeBytes(ptr, bytes.byteLength);
    }
  }

  /** Creates a WASM-backed `GhosttyWasmSession`. */
  createSession(cols = 80, rows = 24): GhosttyWasmSession {
    return GhosttyWasmSession.fromModule(this, cols, rows);
  }
}

/** Pure-JS paste safety check matching `ghostty_paste_is_safe`. */
export function isPasteSafeFallback(text: string): boolean {
  return !text.includes("\n") && !text.includes("\x1b[201~");
}

function isResponseLike(value: unknown): value is WasmResponseLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as WasmResponseLike).arrayBuffer === "function"
  );
}

function isUrlLike(value: unknown): value is WasmUrlLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as WasmUrlLike).href === "string"
  );
}

function unwrapInstance(
  result: WasmInstanceLike | { readonly instance: WasmInstanceLike },
): WasmInstanceLike {
  return "instance" in result ? result.instance : result;
}

/**
 * Loads and instantiates an official `ghostty-vt.wasm` module from a URL,
 * `Response`, `ArrayBuffer`, `Uint8Array`, or pre-compiled `WebAssembly.Module`.
 */
export async function loadGhosttyWasm(
  source: GhosttyWasmSource,
  options: LoadGhosttyWasmOptions = {},
): Promise<GhosttyWasmModule> {
  const runtime = getGlobalRuntime();
  const wasm = runtime.WebAssembly;
  if (!wasm || typeof wasm.instantiate !== "function") {
    throw new Error("WebAssembly is not available in this JavaScript runtime");
  }

  const imports: WasmImportsLike = {
    env: {
      // Optional log hook exported by freestanding Zig builds
      log: () => {},
      ...(options.imports?.env ?? {}),
    },
    ...(options.imports ?? {}),
  };

  let instance: WasmInstanceLike;

  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    const bytes =
      source instanceof Uint8Array
        ? source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
        : source;
    instance = unwrapInstance(await wasm.instantiate(bytes as ArrayBuffer, imports));
  } else if (isResponseLike(source)) {
    if (typeof wasm.instantiateStreaming === "function") {
      try {
        instance = unwrapInstance(await wasm.instantiateStreaming(source, imports));
      } catch {
        const buf = await source.arrayBuffer();
        instance = unwrapInstance(await wasm.instantiate(buf, imports));
      }
    } else {
      const buf = await source.arrayBuffer();
      instance = unwrapInstance(await wasm.instantiate(buf, imports));
    }
  } else if (typeof source === "string" || isUrlLike(source)) {
    const fetcher =
      options.fetcher ??
      (typeof runtime.fetch === "function"
        ? (u: string | WasmUrlLike) => runtime.fetch!(u)
        : undefined);
    if (!fetcher) {
      throw new Error(
        "loadGhosttyWasm: no fetch implementation available; pass ArrayBuffer, Uint8Array, or options.fetcher",
      );
    }
    const resp = await fetcher(source);
    if (!resp.ok) {
      throw new Error(`loadGhosttyWasm: HTTP ${resp.status} fetching ${String(source)}`);
    }
    const buf = await resp.arrayBuffer();
    instance = unwrapInstance(await wasm.instantiate(buf, imports));
  } else {
    // Pre-compiled WebAssembly.Module (or structural WasmModuleLike)
    instance = unwrapInstance(await wasm.instantiate(source, imports));
  }

  const exports = instance.exports as unknown as GhosttyWasmExports;
  if (!exports || !exports.memory || typeof exports.ghostty_terminal_new !== "function") {
    throw new Error("loadGhosttyWasm: invalid ghostty-vt.wasm module (missing terminal exports)");
  }
  return new GhosttyWasmModule(exports);
}

/**
 * Lightweight pure-JS VT screen fallback used when `GhosttyWasmSession.createFallback`
 * is used (or when `.wasm` cannot be loaded in constrained environments).
 */
class FallbackVtScreen {
  cols: number;
  rows: number;
  cursorCol = 0;
  cursorRow = 0;
  cursorVisible = true;
  titleText = "";
  pwdText = "";
  private lines: string[];

  constructor(cols: number, rows: number) {
    this.cols = Math.max(1, cols | 0);
    this.rows = Math.max(1, rows | 0);
    this.lines = Array.from({ length: this.rows }, () => "");
  }

  reset(): void {
    this.cursorCol = 0;
    this.cursorRow = 0;
    this.cursorVisible = true;
    this.titleText = "";
    this.pwdText = "";
    this.lines = Array.from({ length: this.rows }, () => "");
  }

  resize(cols: number, rows: number): void {
    this.cols = Math.max(1, cols | 0);
    this.rows = Math.max(1, rows | 0);
    while (this.lines.length < this.rows) {
      this.lines.push("");
    }
    if (this.cursorRow >= this.rows) {
      this.cursorRow = this.rows - 1;
    }
    if (this.cursorCol >= this.cols) {
      this.cursorCol = this.cols - 1;
    }
  }

  write(data: string): void {
    let i = 0;
    while (i < data.length) {
      const ch = data[i];
      if (ch === "\x1b") {
        const next = data[i + 1];
        if (next === "]") {
          // OSC sequence terminated by BEL (\x07) or ST (\x1b\\)
          let end = i + 2;
          let termLen = 1;
          while (end < data.length) {
            if (data[end] === "\x07") {
              termLen = 1;
              break;
            }
            if (data[end] === "\x1b" && data[end + 1] === "\\") {
              termLen = 2;
              break;
            }
            end += 1;
          }
          const osc = data.slice(i + 2, end);
          this.handleOsc(osc);
          i = end < data.length ? end + termLen : data.length;
          continue;
        }
        if (next === "[") {
          // CSI sequence: skip until final byte 0x40..0x7E
          let end = i + 2;
          while (end < data.length) {
            const code = data.charCodeAt(end);
            if (code >= 0x40 && code <= 0x7e) {
              this.handleCsi(data.slice(i + 2, end), data[end]);
              end += 1;
              break;
            }
            end += 1;
          }
          i = end;
          continue;
        }
        if (next === "c") {
          this.reset();
          i += 2;
          continue;
        }
        i += 2;
        continue;
      }

      if (ch === "\r") {
        this.cursorCol = 0;
      } else if (ch === "\n") {
        this.newline();
      } else if (ch === "\b") {
        this.cursorCol = Math.max(0, this.cursorCol - 1);
      } else if (ch === "\t") {
        this.cursorCol = Math.min(this.cols - 1, (Math.floor(this.cursorCol / 8) + 1) * 8);
      } else if (ch.charCodeAt(0) >= 0x20) {
        this.putChar(ch);
      }
      i += 1;
    }
  }

  screenText(): string {
    const start = Math.max(0, this.lines.length - this.rows);
    return this.lines
      .slice(start)
      .map((line) => line.trimEnd())
      .join("\n")
      .replace(/\n+$/, "");
  }

  private handleOsc(payload: string): void {
    const sep = payload.indexOf(";");
    if (sep < 0) return;
    const code = payload.slice(0, sep);
    const body = payload.slice(sep + 1);
    if (code === "0" || code === "2") {
      this.titleText = body;
    } else if (code === "7") {
      this.pwdText = body;
    }
  }

  private handleCsi(params: string, finalByte: string): void {
    if (finalByte === "J" && (params === "2" || params === "3")) {
      this.lines = Array.from({ length: this.rows }, () => "");
      this.cursorCol = 0;
      this.cursorRow = 0;
    } else if (finalByte === "H" || finalByte === "f") {
      const [rStr, cStr] = params.split(";");
      const r = Math.max(1, Number(rStr || "1")) - 1;
      const c = Math.max(1, Number(cStr || "1")) - 1;
      this.cursorRow = Math.min(this.rows - 1, r);
      this.cursorCol = Math.min(this.cols - 1, c);
    } else if (params === "?25" && (finalByte === "l" || finalByte === "h")) {
      this.cursorVisible = finalByte === "h";
    }
  }

  private newline(): void {
    if (this.cursorRow + 1 < this.rows) {
      this.cursorRow += 1;
    } else {
      this.lines.push("");
    }
  }

  private putChar(ch: string): void {
    if (this.cursorCol >= this.cols) {
      this.cursorCol = 0;
      this.newline();
    }
    const lineIdx = Math.max(0, this.lines.length - this.rows) + this.cursorRow;
    while (this.lines.length <= lineIdx) {
      this.lines.push("");
    }
    const prev = this.lines[lineIdx];
    if (this.cursorCol >= prev.length) {
      this.lines[lineIdx] = prev + " ".repeat(this.cursorCol - prev.length) + ch;
    } else {
      this.lines[lineIdx] =
        prev.slice(0, this.cursorCol) + ch + prev.slice(this.cursorCol + 1);
    }
    this.cursorCol += 1;
  }
}

/**
 * Browser / WebAssembly Ghostty terminal session backed by official
 * `ghostty-vt.wasm` (or pure-JS fallback when instantiated via `createFallback`).
 */
export class GhosttyWasmSession {
  private readonly mod: GhosttyWasmModule | null;
  private handle: number;
  private readonly fallback: FallbackVtScreen | null;
  private disposed = false;
  private _cols: number;
  private _rows: number;

  private constructor(
    mod: GhosttyWasmModule | null,
    handle: number,
    fallback: FallbackVtScreen | null,
    cols: number,
    rows: number,
  ) {
    this.mod = mod;
    this.handle = handle;
    this.fallback = fallback;
    this._cols = cols;
    this._rows = rows;
  }

  /** Creates a session backed by a loaded `GhosttyWasmModule`. */
  static fromModule(
    mod: GhosttyWasmModule,
    cols = 80,
    rows = 24,
  ): GhosttyWasmSession {
    const safeCols = Math.max(1, Math.min(0xffff, cols | 0));
    const safeRows = Math.max(1, Math.min(0xffff, rows | 0));
    const outPtr = mod.allocHandleSlot();
    try {
      const res = mod.exports.ghostty_terminal_new(0, outPtr, safeCols, safeRows);
      if (res !== GHOSTTY_RESULT.SUCCESS) {
        throw new Error(`ghostty_terminal_new failed with result code ${res}`);
      }
      const handle = new DataView(mod.exports.memory.buffer).getUint32(outPtr, true);
      if (!handle) {
        throw new Error("ghostty_terminal_new returned a null terminal handle");
      }
      return new GhosttyWasmSession(mod, handle, null, safeCols, safeRows);
    } finally {
      mod.freeHandleSlot(outPtr);
    }
  }

  /**
   * Creates a pure-TS fallback session with the exact same API surface for
   * web/test environments where `ghostty-vt.wasm` is not yet bundled.
   */
  static createFallback(cols = 80, rows = 24): GhosttyWasmSession {
    const safeCols = Math.max(1, Math.min(0xffff, cols | 0));
    const safeRows = Math.max(1, Math.min(0xffff, rows | 0));
    return new GhosttyWasmSession(
      null,
      0,
      new FallbackVtScreen(safeCols, safeRows),
      safeCols,
      safeRows,
    );
  }

  /** Whether this session is running on real `ghostty-vt.wasm` (`true`) or pure-TS fallback (`false`). */
  get isWasm(): boolean {
    return this.mod !== null;
  }

  /** Active backend identifier (`"libghostty-vt-wasm"` or `"wasm-js-fallback"`). */
  backend(): string {
    return this.mod ? "libghostty-vt-wasm" : "wasm-js-fallback";
  }

  /** Active `libghostty-vt` version string. */
  version(): string {
    return this.mod ? this.mod.version() : "fallback";
  }

  /** Current grid column count. */
  cols(): number {
    this.ensureOpen();
    if (this.mod) {
      return this.readU16(GHOSTTY_TERMINAL_DATA.COLS) ?? this._cols;
    }
    return this.fallback!.cols;
  }

  /** Current grid row count. */
  rows(): number {
    this.ensureOpen();
    if (this.mod) {
      return this.readU16(GHOSTTY_TERMINAL_DATA.ROWS) ?? this._rows;
    }
    return this.fallback!.rows;
  }

  /** Feeds UTF-8 text / VT escape sequences into the terminal. */
  write(data: string): void {
    this.ensureOpen();
    if (!data) return;
    if (this.fallback) {
      this.fallback.write(data);
      return;
    }
    this.writeBytes(encodeUtf8(data));
  }

  /** Feeds raw VT bytes into the terminal. */
  writeBytes(bytes: Uint8Array): void {
    this.ensureOpen();
    if (bytes.byteLength === 0) return;
    if (this.fallback) {
      this.fallback.write(decodeUtf8(bytes));
      return;
    }
    const mod = this.mod!;
    const ptr = mod.allocBytes(bytes.byteLength);
    try {
      new Uint8Array(mod.exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
      mod.exports.ghostty_terminal_vt_write(this.handle, ptr, bytes.byteLength);
    } finally {
      mod.freeBytes(ptr, bytes.byteLength);
    }
  }

  /** Resizes the terminal grid and optional pixel cell dimensions. */
  resize(cols: number, rows: number, cellWidthPx = 8, cellHeightPx = 16): void {
    this.ensureOpen();
    const safeCols = Math.max(1, Math.min(0xffff, cols | 0));
    const safeRows = Math.max(1, Math.min(0xffff, rows | 0));
    this._cols = safeCols;
    this._rows = safeRows;
    if (this.fallback) {
      this.fallback.resize(safeCols, safeRows);
      return;
    }
    this.mod!.exports.ghostty_terminal_resize(
      this.handle,
      safeCols,
      safeRows,
      Math.max(1, cellWidthPx | 0),
      Math.max(1, cellHeightPx | 0),
    );
  }

  /** Performs a full terminal reset (RIS). */
  reset(): void {
    this.ensureOpen();
    if (this.fallback) {
      this.fallback.reset();
      return;
    }
    this.mod!.exports.ghostty_terminal_reset(this.handle);
  }

  /** Returns the current terminal title set via OSC 0 / OSC 2. */
  title(): string {
    this.ensureOpen();
    if (this.fallback) return this.fallback.titleText;
    return this.readGhosttyString(GHOSTTY_TERMINAL_DATA.TITLE);
  }

  /** Returns the current working directory set via OSC 7. */
  pwd(): string {
    this.ensureOpen();
    if (this.fallback) return this.fallback.pwdText;
    return this.readGhosttyString(GHOSTTY_TERMINAL_DATA.PWD);
  }

  /** Returns the current cursor position and visibility. */
  cursor(): GhosttyWasmCursor {
    this.ensureOpen();
    if (this.fallback) {
      return {
        col: this.fallback.cursorCol,
        row: this.fallback.cursorRow,
        visible: this.fallback.cursorVisible,
      };
    }
    return {
      col: this.readU16(GHOSTTY_TERMINAL_DATA.CURSOR_X) ?? 0,
      row: this.readU16(GHOSTTY_TERMINAL_DATA.CURSOR_Y) ?? 0,
      visible: this.readBool(GHOSTTY_TERMINAL_DATA.CURSOR_VISIBLE) ?? true,
    };
  }

  /** Formats the active screen as plain text (`PLAIN`), VT (`VT`), or HTML (`HTML`). */
  format(
    emit: (typeof GHOSTTY_FORMATTER_FORMAT)[keyof typeof GHOSTTY_FORMATTER_FORMAT] = GHOSTTY_FORMATTER_FORMAT.PLAIN,
  ): string {
    this.ensureOpen();
    if (this.fallback) {
      return this.fallback.screenText();
    }
    const mod = this.mod!;
    if (
      !mod.exports.ghostty_formatter_terminal_new ||
      !mod.exports.ghostty_formatter_free
    ) {
      return "";
    }

    const fmtSlot = mod.allocHandleSlot();
    let fmtHandle = 0;
    try {
      const res = mod.exports.ghostty_formatter_terminal_new(0, fmtSlot, this.handle);
      if (res !== GHOSTTY_RESULT.SUCCESS) return "";
      fmtHandle = new DataView(mod.exports.memory.buffer).getUint32(fmtSlot, true);
      if (!fmtHandle) return "";

      if (emit !== GHOSTTY_FORMATTER_FORMAT.PLAIN && mod.exports.ghostty_formatter_set) {
        const valPtr = mod.allocBytes(4);
        try {
          new DataView(mod.exports.memory.buffer).setInt32(valPtr, emit, true);
          mod.exports.ghostty_formatter_set(fmtHandle, GHOSTTY_FORMATTER_OPTION.EMIT, valPtr);
        } finally {
          mod.freeBytes(valPtr, 4);
        }
      }

      if (mod.exports.ghostty_formatter_format_buf) {
        const lenSlot = mod.allocUsizeSlot();
        try {
          const probe = mod.exports.ghostty_formatter_format_buf(fmtHandle, 0, 0, lenSlot);
          const needed = new DataView(mod.exports.memory.buffer).getUint32(lenSlot, true);
          if (probe === GHOSTTY_RESULT.SUCCESS || needed === 0) return "";
          if (probe !== GHOSTTY_RESULT.OUT_OF_SPACE) return "";

          const bufPtr = mod.allocBytes(needed);
          try {
            const fill = mod.exports.ghostty_formatter_format_buf(
              fmtHandle,
              bufPtr,
              needed,
              lenSlot,
            );
            if (fill !== GHOSTTY_RESULT.SUCCESS) return "";
            const written = new DataView(mod.exports.memory.buffer).getUint32(lenSlot, true);
            const slice = new Uint8Array(mod.exports.memory.buffer, bufPtr, written);
            return decodeUtf8(slice);
          } finally {
            mod.freeBytes(bufPtr, needed);
          }
        } finally {
          mod.freeUsizeSlot(lenSlot);
        }
      }

      if (mod.exports.ghostty_formatter_format_alloc) {
        const ptrSlot = mod.allocHandleSlot();
        const lenSlot = mod.allocUsizeSlot();
        try {
          const rc = mod.exports.ghostty_formatter_format_alloc(
            fmtHandle,
            0,
            ptrSlot,
            lenSlot,
          );
          if (rc !== GHOSTTY_RESULT.SUCCESS) return "";
          const dv = new DataView(mod.exports.memory.buffer);
          const outPtr = dv.getUint32(ptrSlot, true);
          const outLen = dv.getUint32(lenSlot, true);
          if (!outPtr || outLen === 0) return "";
          try {
            return decodeUtf8(new Uint8Array(mod.exports.memory.buffer, outPtr, outLen));
          } finally {
            mod.freeBytes(outPtr, outLen);
          }
        } finally {
          mod.freeHandleSlot(ptrSlot);
          mod.freeUsizeSlot(lenSlot);
        }
      }

      return "";
    } finally {
      if (fmtHandle) {
        mod.exports.ghostty_formatter_free(fmtHandle);
      }
      mod.freeHandleSlot(fmtSlot);
    }
  }

  /** Returns the plain text currently visible on the active screen. */
  screenText(): string {
    return this.format(GHOSTTY_FORMATTER_FORMAT.PLAIN);
  }

  /** Releases all native WASM memory held by this session. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.mod && this.handle) {
      this.mod.exports.ghostty_terminal_free(this.handle);
      this.handle = 0;
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  private ensureOpen(): void {
    if (this.disposed) {
      throw new Error("GhosttyWasmSession has been disposed");
    }
  }

  private readU16(dataKey: number): number | null {
    const mod = this.mod!;
    if (!mod.exports.ghostty_terminal_get) return null;
    const ptr = mod.exports.ghostty_wasm_alloc_u16
      ? mod.exports.ghostty_wasm_alloc_u16()
      : mod.allocBytes(2);
    try {
      const res = mod.exports.ghostty_terminal_get(this.handle, dataKey, ptr);
      if (res !== GHOSTTY_RESULT.SUCCESS) return null;
      return new DataView(mod.exports.memory.buffer).getUint16(ptr, true);
    } finally {
      if (mod.exports.ghostty_wasm_free_u16) {
        mod.exports.ghostty_wasm_free_u16(ptr);
      } else {
        mod.freeBytes(ptr, 2);
      }
    }
  }

  private readBool(dataKey: number): boolean | null {
    const mod = this.mod!;
    if (!mod.exports.ghostty_terminal_get) return null;
    const ptr = mod.allocBytes(1);
    try {
      const res = mod.exports.ghostty_terminal_get(this.handle, dataKey, ptr);
      if (res !== GHOSTTY_RESULT.SUCCESS) return null;
      return new Uint8Array(mod.exports.memory.buffer, ptr, 1)[0] !== 0;
    } finally {
      mod.freeBytes(ptr, 1);
    }
  }

  private readGhosttyString(dataKey: number): string {
    const mod = this.mod!;
    if (!mod.exports.ghostty_terminal_get) return "";
    // GhosttyString on wasm32: { ptr: u32 (offset 0), len: u32 (offset 4) }
    const structPtr = mod.allocBytes(8);
    try {
      const res = mod.exports.ghostty_terminal_get(this.handle, dataKey, structPtr);
      if (res !== GHOSTTY_RESULT.SUCCESS) return "";
      const dv = new DataView(mod.exports.memory.buffer);
      const ptr = dv.getUint32(structPtr, true);
      const len = dv.getUint32(structPtr + 4, true);
      if (!ptr || len === 0) return "";
      return decodeUtf8(new Uint8Array(mod.exports.memory.buffer, ptr, len));
    } finally {
      mod.freeBytes(structPtr, 8);
    }
  }
}

/**
 * Convenience loader that tries `loadGhosttyWasm(source)` when `source` is provided
 * and gracefully falls back to `GhosttyWasmSession.createFallback(cols, rows)` on
 * failure when `allowFallback` is `true` (default `true`).
 */
export async function createGhosttyWasmSession(options: {
  source?: GhosttyWasmSource;
  cols?: number;
  rows?: number;
  allowFallback?: boolean;
  loadOptions?: LoadGhosttyWasmOptions;
} = {}): Promise<GhosttyWasmSession> {
  const cols = options.cols ?? 80;
  const rows = options.rows ?? 24;
  if (options.source !== undefined) {
    try {
      const mod = await loadGhosttyWasm(options.source, options.loadOptions);
      return mod.createSession(cols, rows);
    } catch (error) {
      if (options.allowFallback === false) {
        throw error;
      }
    }
  }
  return GhosttyWasmSession.createFallback(cols, rows);
}
