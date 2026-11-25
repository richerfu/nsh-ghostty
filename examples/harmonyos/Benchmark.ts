import {
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
  type TerminalController,
} from "nsh-ghostty";

const ESC = "\x1b";
const CSI = `${ESC}[`;
const OSC = `${ESC}]`;
const APC = `${ESC}_`;
const BEL = "\x07";
const ST = `${ESC}\\`;

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(n >> 18) & 63];
    out += BASE64_CHARS[(n >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_CHARS[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_CHARS[n & 63] : "=";
  }
  return out;
}

/** Builds a crisp 24×24 RGBA HarmonyOS × Ghostty badge encoded as a Kitty Graphics APC sequence. */
export function buildKittyBadgeRgba(size = 24): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const border = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      const dx = (x - size * 0.5) / (size * 0.42);
      const dy = (y - size * 0.46) / (size * 0.42);
      const inBody = dx * dx + dy * dy <= 1.0 || (y >= size * 0.46 && Math.abs(dx) <= 0.92 && y < size - 2);
      const leftEye = Math.hypot(x - size * 0.36, y - size * 0.42) < 2.2;
      const rightEye = Math.hypot(x - size * 0.64, y - size * 0.42) < 2.2;
      if (border) {
        rgba[idx] = 122;
        rgba[idx + 1] = 162;
        rgba[idx + 2] = 247;
        rgba[idx + 3] = 255;
      } else if (leftEye || rightEye) {
        rgba[idx] = 26;
        rgba[idx + 1] = 27;
        rgba[idx + 2] = 38;
        rgba[idx + 3] = 255;
      } else if (inBody) {
        rgba[idx] = Math.round(115 + (x / size) * 125);
        rgba[idx + 1] = Math.round(165 + (y / size) * 75);
        rgba[idx + 2] = Math.round(255 - (x / size) * 65);
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 30;
        rgba[idx + 1] = 32;
        rgba[idx + 2] = 48;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

export function buildKittyBadgeApc(cols = 4, rows = 2): string {
  const size = 24;
  const b64 = toBase64(buildKittyBadgeRgba(size));
  return `${APC}Ga=T,f=32,s=${size},v=${size},c=${cols},r=${rows};${b64}${ST}`;
}

export interface HarmonyPerfReport {
  status: "PASS" | "FAIL";
  error?: string;
  platformName: string;
  vtBackend: string;
  vtVersion: string;
  gpuBackend: string;
  rendererBackend: string;
  /** Phase 1: ANSI TrueColor + CJK + Color Emoji + Ligatures VT throughput */
  vtBytes: number;
  vtMs: number;
  vtThroughputMBps: number;
  /** Phase 2: 10,000-char ultra-long single line */
  longLineChars: number;
  longLineMs: number;
  longLineVerified: boolean;
  /** Phase 3: 5,000-line scrollback burst + search */
  scrollbackLines: number;
  scrollbackWriteMs: number;
  scrollbackSearchMs: number;
  scrollbackMatches: number;
  /** Phase 4A: Raw DisplaySync / rAF hardware VSync cadence */
  vsyncFps: number;
  vsyncAvgMs: number;
  vsyncP50Ms: number;
  /** Phase 4B: Continuous 120-frame live terminal streaming + scroll animation */
  animFrames: number;
  animTotalMs: number;
  animFps: number;
  animAvgFrameMs: number;
  animP50FrameMs: number;
  animP95FrameMs: number;
  animMaxFrameMs: number;
  animSlowFrames: number;
  writeAvgMs: number;
  writeP95Ms: number;
  /** Phase 5: GHFR v2 binary GPU packet encode + decode (incl. Kitty Graphics image) */
  ghfrIterations: number;
  ghfrAvgMs: number;
  ghfrP95Ms: number;
  ghfrVersion: number;
  ghfrPacketBytes: number;
  ghfrQuads: number;
  ghfrGlyphRuns: number;
  ghfrImages: number;
  /** Phase 6: Reflow + OSC 133 + Auto Links + Custom Theme */
  osc133Ok: boolean;
  autoLinkOk: boolean;
  customThemeOk: boolean;
  kittyImageOk: boolean;
  reflowOk: boolean;
  reflowDetail: string;
}

export interface BenchmarkCallbacks {
  controller: TerminalController;
  platformName: string;
  onProgress?: (stage: string) => void;
  /** Number of live animated frames to measure (default 120). */
  animFrames?: number;
}

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf && typeof perf.now === "function") {
    return perf.now();
  }
  return Date.now();
}

function runRafLoop(
  totalFrames: number,
  onFrame: (frameIndex: number) => void,
): Promise<{ totalMs: number; intervals: number[]; workTimes: number[] }> {
  const g = globalThis as {
    requestAnimationFrame?: (cb: (t: number) => void) => number;
  };
  const schedule: (cb: () => void) => void =
    typeof g.requestAnimationFrame === "function"
      ? (cb) => {
          g.requestAnimationFrame!(() => cb());
        }
      : (cb) => {
          setTimeout(cb, 0);
        };

  return new Promise((resolve) => {
    const intervals: number[] = [];
    const workTimes: number[] = [];
    let frame = 0;
    let startedAt = 0;
    let prev = 0;

    // Warm-up tick aligns `startedAt` to an exact VSync edge, then arms the next
    // frame at the VERY TOP of every callback so HarmonyOS `DisplaySync` /
    // `NativeVSync` (`engine_wanted = true`) never misses an 8.33ms 120Hz edge.
    const step = () => {
      const now = nowMs();
      if (frame === 0) {
        startedAt = now;
        prev = now;
      } else {
        intervals.push(Math.max(0.01, now - prev));
        prev = now;
      }

      if (frame >= totalFrames) {
        resolve({
          totalMs: Math.max(0.01, now - startedAt),
          intervals,
          workTimes,
        });
        return;
      }

      const idx = frame;
      frame += 1;
      schedule(step);

      const tWork0 = nowMs();
      onFrame(idx);
      workTimes.push(Math.max(0.001, nowMs() - tWork0));
    };

    schedule(step);
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function fmt(n: number, digits = 2): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "0.00";
}

function buildAnsiColorStream(lineCount: number): string {
  const parts: string[] = [];
  for (let i = 0; i < lineCount; i++) {
    const r = (i * 19) % 256;
    const g = (80 + i * 11) % 256;
    const b = (200 + i * 7) % 256;
    parts.push(
      `${CSI}38;2;${r};${g};${b}m[${String(i).padStart(4, "0")}]${CSI}0m ` +
        `${CSI}1;36mHarmonyOS${CSI}0m -> => != === |> :: ` +
        `${CSI}4:3;58;2;247;118;142m终端性能回归${CSI}0m ` +
        `fps=120.0 payload=0x${((i * 2654435761) >>> 0).toString(16).padStart(8, "0")} 🎨🚀🔥\r\n`,
    );
  }
  return parts.join("");
}

function buildScrollbackBurst(lineCount: number): string {
  const parts: string[] = [];
  for (let i = 0; i < lineCount; i++) {
    const marker = i % 250 === 0 ? " [HMOS_NEEDLE]" : "";
    parts.push(
      `${CSI}38;5;${(i % 216) + 16}m#${String(i).padStart(5, "0")}${CSI}0m ` +
        `scrollback-entry ts=${100000 + i} module=nsh-ghostty${marker}\r\n`,
    );
  }
  return parts.join("");
}

/**
 * Runs the full HarmonyOS on-device 120Hz performance & capability regression suite:
 * 1. ANSI TrueColor + CJK + Color Emoji + Ligatures VT throughput
 * 2. 10,000-character ultra-long single line wrap & integrity
 * 3. 5,000-line scrollback burst + full-history search
 * 4. Raw DisplaySync VSync clock + 120-frame live `<GhosttyTerminal>` stream
 *    exercising Color Emoji, Ligatures, Kitty Graphics inline image & OSC 133
 * 5. `GHFR v2` binary GPU packet encode + decode (with Kitty Graphics placement)
 * 6. Touch scroll, resize reflow, OSC 133 prompt jump, auto URL/path link & custom theme
 */
export async function runHarmonyPerfSuite(
  opts: BenchmarkCallbacks,
): Promise<HarmonyPerfReport> {
  const { controller, platformName, onProgress } = opts;
  const animFrames = opts.animFrames ?? 120;

  const vtBackend = Ghostty.backend();
  const vtVersion = Ghostty.version();
  const gpuBackend = Ghostty.gpuBackend();
  const rendererBackend = await controller.rendererBackend();

  let session: GhosttySession | null = null;
  try {
    session = new GhosttySession(100, 32, 6000);
    session.setTheme("tokyo-night", true);

    // -----------------------------------------------------------------------
    // Phase 1: ANSI TrueColor + CJK + Color Emoji + Ligatures VT Throughput
    // -----------------------------------------------------------------------
    onProgress?.("1/6 VT throughput (ANSI + CJK + Emoji + Ligatures)...");
    const ansiStream = buildAnsiColorStream(2000);
    const vtBytes = ansiStream.length;
    const tVt0 = nowMs();
    session.write(ansiStream);
    const vtMs = Math.max(0.01, nowMs() - tVt0);
    const vtThroughputMBps = vtBytes / (1024 * 1024) / (vtMs / 1000);

    // -----------------------------------------------------------------------
    // Phase 2: 10,000-char Ultra-Long Single Line
    // -----------------------------------------------------------------------
    onProgress?.("2/6 Ultra-long line (10,000 chars)...");
    const longLineChars = 10_000;
    const longSentinel = "[HMOS_LONG_10K_OK]";
    const longPayload =
      `${CSI}38;2;125;207;255m` +
      "A".repeat(longLineChars - longSentinel.length) +
      longSentinel +
      `${CSI}0m\r\n`;
    const tLong0 = nowMs();
    session.write(longPayload);
    const longLineMs = Math.max(0.01, nowMs() - tLong0);
    const longLineVerified = session.fullText().includes(longSentinel);
    if (!longLineVerified) {
      throw new Error("10,000-char ultra-long line sentinel missing from VT buffer");
    }

    // -----------------------------------------------------------------------
    // Phase 3: 5,000-line Scrollback Burst + Search
    // -----------------------------------------------------------------------
    onProgress?.("3/6 Scrollback burst (5,000 lines)...");
    const scrollbackLines = 5000;
    const burst = buildScrollbackBurst(scrollbackLines);
    const tSb0 = nowMs();
    session.write(burst);
    const scrollbackWriteMs = Math.max(0.01, nowMs() - tSb0);

    const tSearch0 = nowMs();
    const matches = session.search("HMOS_NEEDLE");
    const scrollbackSearchMs = Math.max(0.01, nowMs() - tSearch0);
    const scrollbackMatches = Array.isArray(matches) ? matches.length : 0;
    session.clearSearch();

    // -----------------------------------------------------------------------
    // Phase 4A: Raw DisplaySync / VSync Clock Probe (60 frames, zero paint)
    // -----------------------------------------------------------------------
    onProgress?.("4/6 Probing display VSync & 120f live GPU stream...");
    const vsyncFrames = Math.min(60, animFrames);
    const vsyncRun = await runRafLoop(vsyncFrames, () => {});
    const sortedVsync = [...vsyncRun.intervals].sort((a, b) => a - b);
    const vsyncAvgMs =
      vsyncRun.intervals.reduce((acc, v) => acc + v, 0) /
      Math.max(1, vsyncRun.intervals.length);
    const vsyncP50Ms = percentile(sortedVsync, 50);
    const vsyncFps = (vsyncFrames / vsyncRun.totalMs) * 1000;

    // -----------------------------------------------------------------------
    // Phase 4B: Continuous 120-Frame Live Streaming (Emoji + Ligatures + CJK)
    // -----------------------------------------------------------------------
    controller.write(
      `\r\n${OSC}133;A${BEL}${CSI}1;36m━━━ HarmonyOS ${animFrames}-Frame 120Hz GPU Regression ━━━${CSI}0m${OSC}133;B${BEL}\r\n${OSC}133;C${BEL}`,
    );
    controller.write(`${OSC}2;nsh-ghostty · Benchmarking${BEL}`);
    controller.write(`${OSC}9;4;1;0${BEL}`);

    const payloads: string[] = [];
    for (let f = 0; f < animFrames; f++) {
      const pct = Math.round(((f + 1) / animFrames) * 100);
      const r = (f * 9) % 256;
      const g = (120 + f * 5) % 256;
      const b = 255 - ((f * 7) % 180);
      const barFilled = Math.floor((pct / 100) * 20);
      const bar = "█".repeat(barFilled) + "░".repeat(20 - barFilled);
      payloads.push(
        `${CSI}38;2;${r};${g};${b}mframe=${String(f + 1).padStart(3, "0")}/${animFrames}${CSI}0m ` +
          `${CSI}32m[${bar}]${CSI}0m ${pct}% ` +
          `${CSI}36m-> => != ===${CSI}0m ` +
          `${CSI}90m鸿蒙渲染帧${CSI}0m 🎨🚀🔥\r\n` +
          `  ${CSI}38;5;${(f % 200) + 16}m▸ batch #${f + 1} · https://github.com/richerfu/nsh-ghostty · GHFR v2${CSI}0m\r\n`,
      );
    }
    const scrollUpAt = Math.floor(animFrames * 0.45);
    const scrollDownAt = Math.floor(animFrames * 0.65);

    const animRun = await runRafLoop(animFrames, (f) => {
      controller.write(payloads[f]);
      if (f === scrollUpAt) {
        controller.scrollLines(-24);
      } else if (f === scrollDownAt) {
        controller.scrollToBottom();
      }
    });

    const frameIntervals = animRun.intervals;
    const animTotalMs = animRun.totalMs;
    const sortedIntervals = [...frameIntervals].sort((a, b) => a - b);
    const animAvgFrameMs =
      frameIntervals.reduce((acc, v) => acc + v, 0) / Math.max(1, frameIntervals.length);
    const animP50FrameMs = percentile(sortedIntervals, 50);
    const animP95FrameMs = percentile(sortedIntervals, 95);
    const animMaxFrameMs = sortedIntervals[sortedIntervals.length - 1] ?? 0;
    const animSlowFrames = frameIntervals.filter((dt) => dt > 33.34).length;
    const animFps = (animFrames / animTotalMs) * 1000;

    const sortedWork = [...animRun.workTimes].sort((a, b) => a - b);
    const writeAvgMs =
      animRun.workTimes.reduce((acc, v) => acc + v, 0) /
      Math.max(1, animRun.workTimes.length);
    const writeP95Ms = percentile(sortedWork, 95);

    controller.write(`${OSC}133;D;0${BEL}`);
    controller.write(`${OSC}9;4;0;0${BEL}`);
    controller.write(`${OSC}2;nsh-ghostty · HarmonyOS 120Hz Perf PASS${BEL}`);

    // -----------------------------------------------------------------------
    // Phase 5: GHFR v2 Binary GPU Packet Encode + Decode (with Kitty Image!)
    // -----------------------------------------------------------------------
    onProgress?.("5/6 GHFR v2 binary GPU packet + Kitty Graphics...");
    const badgeRgba = buildKittyBadgeRgba(24);
    session.injectInlineImageRgba(2, 1, 4, 2, 24, 24, badgeRgba);
    const kittyImageOk = session.kittyImageCount() >= 1;

    const ghfrIterations = 60;
    const ghfrTimes: number[] = [];
    let lastVersion = 1;
    let lastPacketBytes = 0;
    let lastQuads = 0;
    let lastGlyphRuns = 0;
    let lastImages = 0;

    for (let i = 0; i < ghfrIterations; i++) {
      const t0 = nowMs();
      const pkt = session.gpuPacket();
      const decoded = decodeGpuFramePacket(pkt);
      const dt = Math.max(0.001, nowMs() - t0);
      ghfrTimes.push(dt);
      lastVersion = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength).getUint16(4, true);
      lastPacketBytes = pkt.byteLength;
      lastQuads = decoded.quads.length;
      lastGlyphRuns = decoded.glyphRuns.length;
      lastImages = decoded.images.length;
    }

    const sortedGhfr = [...ghfrTimes].sort((a, b) => a - b);
    const ghfrAvgMs =
      ghfrTimes.reduce((acc, v) => acc + v, 0) / Math.max(1, ghfrTimes.length);
    const ghfrP95Ms = percentile(sortedGhfr, 95);

    // -----------------------------------------------------------------------
    // Phase 6: Reflow + OSC 133 Prompts + Auto URL/Path Links + Custom Theme
    // -----------------------------------------------------------------------
    onProgress?.("6/6 Reflow, OSC 133, Auto Links & Custom Theme...");
    // OSC 133 prompt + auto link verification on fresh screen
    session.reset();
    session.write(
      `${OSC}133;A${BEL}prompt1$ ${OSC}133;B${BEL}echo ok\r\n${OSC}133;C${BEL}` +
        `Visit https://github.com/richerfu/nsh-ghostty or native/src/engine.rs:42:5\r\n` +
        `${OSC}133;D;0${BEL}`,
    );
    for (let i = 0; i < 36; i++) {
      session.write(`scroll-pad-${i}\r\n`);
    }
    session.write(`${OSC}133;A${BEL}prompt2$ ${OSC}133;B${BEL}\r\n`);
    const jumpedPrev = session.jumpToPrevPrompt();
    const jumpedNext = session.jumpToNextPrompt();
    const osc133Ok = jumpedPrev && jumpedNext;

    // Auto link detection on row 0 after reset
    session.reset();
    session.write("Repo: https://github.com/richerfu/nsh-ghostty\r\n");
    const detectedUrl = session.linkAt(12, 0);
    const autoLinkOk = detectedUrl === "https://github.com/richerfu/nsh-ghostty";

    // Custom theme JSON runtime validation
    const customThemeOk = session.setCustomTheme(
      JSON.stringify({
        background: "#13111c",
        foreground: "#f4f0ff",
        cursor: "#ff79c6",
      }),
    );

    // Narrow -> Wide -> Desktop resize reflow check
    session.scroll(-30);
    session.scrollToTop();
    session.scrollToBottom();
    session.resize(42, 36, 9, 18);
    session.write("Reflow portrait 42x36 鸿蒙自适应重排 OK\r\n");
    session.resize(120, 34, 9, 18);
    session.write("Reflow wide 120x34 MateBook Pro OK\r\n");
    session.resize(80, 24, 9, 18);
    const reflowScreen = session.fullText();
    const reflowOk =
      reflowScreen.includes("Reflow portrait 42x36") &&
      reflowScreen.includes("Reflow wide 120x34") &&
      lastGlyphRuns < 400 &&
      kittyImageOk &&
      osc133Ok &&
      autoLinkOk &&
      customThemeOk;

    // Exercise live terminal scrollback top -> bottom
    controller.scrollLines(-20);
    controller.scrollToTop();
    controller.scrollToBottom();

    const report: HarmonyPerfReport = {
      status: reflowOk ? "PASS" : "FAIL",
      platformName,
      vtBackend,
      vtVersion,
      gpuBackend,
      rendererBackend,
      vtBytes,
      vtMs,
      vtThroughputMBps,
      longLineChars,
      longLineMs,
      longLineVerified,
      scrollbackLines,
      scrollbackWriteMs,
      scrollbackSearchMs,
      scrollbackMatches,
      vsyncFps,
      vsyncAvgMs,
      vsyncP50Ms,
      animFrames,
      animTotalMs,
      animFps,
      animAvgFrameMs,
      animP50FrameMs,
      animP95FrameMs,
      animMaxFrameMs,
      animSlowFrames,
      writeAvgMs,
      writeP95Ms,
      ghfrIterations,
      ghfrAvgMs,
      ghfrP95Ms,
      ghfrVersion: lastVersion,
      ghfrPacketBytes: lastPacketBytes,
      ghfrQuads: lastQuads,
      ghfrGlyphRuns: lastGlyphRuns,
      ghfrImages: lastImages,
      osc133Ok,
      autoLinkOk,
      customThemeOk,
      kittyImageOk,
      reflowOk,
      reflowDetail: reflowOk
        ? "Reflow + OSC133 + Links + Kitty OK"
        : `Reflow/Caps check failed (osc133=${osc133Ok}, link=${autoLinkOk}, theme=${customThemeOk}, kitty=${kittyImageOk})`,
    };

    // Print crisp GPU showcase summary + live Kitty Graphics badge right into the terminal
    controller.write(formatTerminalSummary(report));
    // Emit structured line for hilog / hdc capture during automated regression
    console.log(`[NSH_GHOSTTY_HMOS_PERF] ${JSON.stringify(report)}`);
    onProgress?.("Benchmark complete");
    return report;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    controller.write(`\r\n${CSI}1;31m[PERF FAIL] ${message}${CSI}0m\r\n`);
    console.error(`[NSH_GHOSTTY_HMOS_PERF_ERROR] ${message}`);
    return {
      status: "FAIL",
      error: message,
      platformName,
      vtBackend,
      vtVersion,
      gpuBackend,
      rendererBackend,
      vtBytes: 0,
      vtMs: 0,
      vtThroughputMBps: 0,
      longLineChars: 10_000,
      longLineMs: 0,
      longLineVerified: false,
      scrollbackLines: 5000,
      scrollbackWriteMs: 0,
      scrollbackSearchMs: 0,
      scrollbackMatches: 0,
      vsyncFps: 0,
      vsyncAvgMs: 0,
      vsyncP50Ms: 0,
      animFrames,
      animTotalMs: 0,
      animFps: 0,
      animAvgFrameMs: 0,
      animP50FrameMs: 0,
      animP95FrameMs: 0,
      animMaxFrameMs: 0,
      animSlowFrames: 0,
      writeAvgMs: 0,
      writeP95Ms: 0,
      ghfrIterations: 0,
      ghfrAvgMs: 0,
      ghfrP95Ms: 0,
      ghfrVersion: 0,
      ghfrPacketBytes: 0,
      ghfrQuads: 0,
      ghfrGlyphRuns: 0,
      ghfrImages: 0,
      osc133Ok: false,
      autoLinkOk: false,
      customThemeOk: false,
      kittyImageOk: false,
      reflowOk: false,
      reflowDetail: message,
    };
  } finally {
    session?.dispose();
  }
}

function formatTerminalSummary(r: HarmonyPerfReport): string {
  const kittyBadge = buildKittyBadgeApc(4, 2);
  const lines = [
    "",
    `${OSC}133;A${BEL}${CSI}1;36m╔══════════════════════════════════════════════════════════════════╗${CSI}0m${OSC}133;B${BEL}`,
    `${CSI}1;36m║  nsh-ghostty HarmonyOS 120Hz Maleoon GPU Summary                 ║${CSI}0m`,
    `${CSI}1;36m╠══════════════════════════════════════════════════════════════════╣${CSI}0m`,
    `  Platform / VT   : ${CSI}32m${r.platformName}${CSI}0m · ${CSI}1;33m${r.vtBackend} (${r.vtVersion})${CSI}0m`,
    `  GPU / Renderer  : ${CSI}35m${r.gpuBackend}${CSI}0m · active=${r.rendererBackend}`,
    `  VT Throughput   : ${CSI}1;33m${fmt(r.vtThroughputMBps)} MB/s${CSI}0m (${r.vtBytes} B in ${fmt(r.vtMs)} ms)`,
    `  10K Long Line   : ${CSI}32m${fmt(r.longLineMs)} ms${CSI}0m (${r.longLineChars} chars, verified=${r.longLineVerified})`,
    `  5K Scrollback   : ${CSI}32m${fmt(r.scrollbackWriteMs)} ms${CSI}0m write · search ${fmt(r.scrollbackSearchMs)} ms (${r.scrollbackMatches} hits)`,
    `  VSync Clock     : ${CSI}36m${fmt(r.vsyncFps, 1)} Hz${CSI}0m (avg ${fmt(r.vsyncAvgMs)} ms · p50 ${fmt(r.vsyncP50Ms)} ms)`,
    `  ${r.animFrames}f Live Stream : ${CSI}1;32m${fmt(r.animFps, 1)} FPS${CSI}0m · avg ${fmt(r.animAvgFrameMs)} ms · p50 ${fmt(r.animP50FrameMs)} ms · p95 ${fmt(r.animP95FrameMs)} ms`,
    `  GHFR v${r.ghfrVersion} Packet  : ${CSI}36m${fmt(r.ghfrAvgMs, 3)} ms${CSI}0m avg / ${fmt(r.ghfrP95Ms, 3)} ms p95 · ${r.ghfrPacketBytes} B (${r.ghfrQuads}q/${r.ghfrGlyphRuns}r/${r.ghfrImages}img)`,
    `  Color Emoji     : 🎨 🚀 🔥 ✨ 👻  ·  Ligatures : ${CSI}36m-> => != === <= >= |> ::${CSI}0m`,
    `  Auto Links      : ${CSI}4;34mhttps://github.com/richerfu/nsh-ghostty${CSI}0m · native/src/engine.rs:42:5`,
    `  Kitty Inline    : ${kittyBadge}  ${CSI}32m← 24×24 RGBA Kitty Graphics (Pass 3 GPU texture)${CSI}0m`,
    "",
    `  Capabilities    : ${CSI}32m${r.reflowDetail}${CSI}0m`,
    `${CSI}1;36m╚══════════════════════════════════════════════════════════════════╝${CSI}0m`,
    "",
  ];
  return lines.join("\r\n");
}
