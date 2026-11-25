import {
  decodeGpuFramePacket,
  Ghostty,
  GhosttySession,
  type TerminalController,
} from "nsh-ghostty";

const ESC = "\x1b";
const CSI = `${ESC}[`;
const OSC = `${ESC}]`;
const BEL = "\x07";

export interface HarmonyPerfReport {
  status: "PASS" | "FAIL";
  error?: string;
  platformName: string;
  vtBackend: string;
  vtVersion: string;
  gpuBackend: string;
  rendererBackend: string;
  /** Phase 1: ANSI TrueColor + CJK/Emoji VT throughput */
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
  /** Phase 5: GHFR binary GPU packet encode + decode */
  ghfrIterations: number;
  ghfrAvgMs: number;
  ghfrP95Ms: number;
  ghfrPacketBytes: number;
  ghfrQuads: number;
  ghfrGlyphRuns: number;
  /** Phase 6: Touch scroll & narrow/wide resize reflow */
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
      // Arm next VSync BEFORE executing terminal write + repaint work.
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
        `${CSI}1;36mHarmonyOS${CSI}0m ` +
        `${CSI}4:3;58;2;247;118;142m终端性能回归${CSI}0m ` +
        `fps=120.0 payload=0x${((i * 2654435761) >>> 0).toString(16).padStart(8, "0")} 🚀\r\n`,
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
 * Runs the full HarmonyOS on-device performance regression suite:
 * 1. ANSI TrueColor + CJK VT throughput
 * 2. 10,000-character ultra-long single line wrap & integrity
 * 3. 5,000-line scrollback burst + full-history search
 * 4. 120-frame live `<GhosttyTerminal>` streaming + scroll animation (FPS, avg, p95)
 * 5. `GHFR` binary GPU packet encode + decode latency & O(viewport) verification
 * 6. Touch scroll & narrow/wide resize reflow check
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
    // Phase 1: ANSI TrueColor + CJK/Emoji VT Throughput
    // -----------------------------------------------------------------------
    onProgress?.("1/6 VT throughput (ANSI + CJK)...");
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
    onProgress?.("4/6 Probing display VSync & 120f live stream...");
    const vsyncFrames = Math.min(60, animFrames);
    const vsyncRun = await runRafLoop(vsyncFrames, () => {});
    const sortedVsync = [...vsyncRun.intervals].sort((a, b) => a - b);
    const vsyncAvgMs =
      vsyncRun.intervals.reduce((acc, v) => acc + v, 0) /
      Math.max(1, vsyncRun.intervals.length);
    const vsyncP50Ms = percentile(sortedVsync, 50);
    const vsyncFps = (vsyncFrames / vsyncRun.totalMs) * 1000;

    // -----------------------------------------------------------------------
    // Phase 4B: Continuous 120-Frame Live Streaming + Scroll Animation
    // -----------------------------------------------------------------------
    controller.write(
      `\r\n${CSI}1;36m━━━ HarmonyOS ${animFrames}-Frame Live Performance Regression ━━━${CSI}0m\r\n`,
    );
    controller.write(`${OSC}2;nsh-ghostty · Benchmarking${BEL}`);
    controller.write(`${OSC}9;4;1;0${BEL}`);

    // Pre-build colored telemetry frame payloads so JS string formatting never
    // pollutes the 8.33ms 120Hz render budget.
    const payloads: string[] = [];
    for (let f = 0; f < animFrames; f++) {
      const pct = Math.round(((f + 1) / animFrames) * 100);
      const r = (f * 9) % 256;
      const g = (120 + f * 5) % 256;
      const b = 255 - ((f * 7) % 180);
      const barFilled = Math.floor((pct / 100) * 24);
      const bar = "█".repeat(barFilled) + "░".repeat(24 - barFilled);
      payloads.push(
        `${CSI}38;2;${r};${g};${b}mframe=${String(f + 1).padStart(3, "0")}/${animFrames}${CSI}0m ` +
          `${CSI}32m[${bar}]${CSI}0m ${pct}% ` +
          `${CSI}90m鸿蒙渲染帧${CSI}0m ` +
          `seq=${((f * 1337) & 0xffff).toString(16).padStart(4, "0")}\r\n` +
          `  ${CSI}38;5;${(f % 200) + 16}m▸ delta-batch #${f + 1} · cells=80x24 · dirty-arc=true · gpu-wire=GHFR${CSI}0m\r\n`,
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

    controller.write(`${OSC}9;4;0;0${BEL}`);
    controller.write(`${OSC}2;nsh-ghostty · HarmonyOS Perf PASS${BEL}`);

    // -----------------------------------------------------------------------
    // Phase 5: GHFR Binary GPU Packet Encode + Decode Benchmark
    // -----------------------------------------------------------------------
    onProgress?.("5/6 GHFR binary GPU packet encode/decode...");
    const ghfrIterations = 60;
    const ghfrTimes: number[] = [];
    let lastPacketBytes = 0;
    let lastQuads = 0;
    let lastGlyphRuns = 0;

    for (let i = 0; i < ghfrIterations; i++) {
      const t0 = nowMs();
      const pkt = session.gpuPacket();
      const decoded = decodeGpuFramePacket(pkt);
      const dt = Math.max(0.001, nowMs() - t0);
      ghfrTimes.push(dt);
      lastPacketBytes = pkt.byteLength;
      lastQuads = decoded.quads.length;
      lastGlyphRuns = decoded.glyphRuns.length;
    }

    // Also pull one live packet straight from the mounted <GhosttyTerminal> ref
    const livePacket = await controller.gpuPacket();
    if (livePacket.byteLength >= 64) {
      const liveDecoded = decodeGpuFramePacket(livePacket);
      lastPacketBytes = livePacket.byteLength;
      lastQuads = liveDecoded.quads.length;
      lastGlyphRuns = liveDecoded.glyphRuns.length;
    }

    const sortedGhfr = [...ghfrTimes].sort((a, b) => a - b);
    const ghfrAvgMs =
      ghfrTimes.reduce((acc, v) => acc + v, 0) / Math.max(1, ghfrTimes.length);
    const ghfrP95Ms = percentile(sortedGhfr, 95);

    // -----------------------------------------------------------------------
    // Phase 6: Touch Scroll & Narrow/Wide Resize Reflow Verification
    // -----------------------------------------------------------------------
    onProgress?.("6/6 Touch scroll & resize reflow...");
    session.scroll(-30);
    session.scrollToTop();
    session.scrollToBottom();
    // Simulate portrait narrow -> landscape wide -> desktop reflow
    session.resize(42, 36, 9, 18);
    session.write("Reflow portrait 42x36 鸿蒙自适应重排 OK\r\n");
    session.resize(120, 34, 9, 18);
    session.write("Reflow wide 120x34 MateBook Pro OK\r\n");
    session.resize(80, 24, 9, 18);
    const reflowScreen = session.fullText();
    const reflowOk =
      reflowScreen.includes("Reflow portrait 42x36") &&
      reflowScreen.includes("Reflow wide 120x34") &&
      lastGlyphRuns < 400;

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
      ghfrPacketBytes: lastPacketBytes,
      ghfrQuads: lastQuads,
      ghfrGlyphRuns: lastGlyphRuns,
      reflowOk,
      reflowDetail: reflowOk
        ? "42x36→120x34→80x24 + scroll OK"
        : "Reflow verification failed",
    };

    // Print a crisp summary table directly into the terminal viewport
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
      ghfrPacketBytes: 0,
      ghfrQuads: 0,
      ghfrGlyphRuns: 0,
      reflowOk: false,
      reflowDetail: message,
    };
  } finally {
    session?.dispose();
  }
}

function formatTerminalSummary(r: HarmonyPerfReport): string {
  const lines = [
    "",
    `${CSI}1;36m╔══════════════════════════════════════════════════════════════╗${CSI}0m`,
    `${CSI}1;36m║  nsh-ghostty HarmonyOS Real-Device Performance Summary      ║${CSI}0m`,
    `${CSI}1;36m╠══════════════════════════════════════════════════════════════╣${CSI}0m`,
    `  Platform / VT   : ${CSI}32m${r.platformName}${CSI}0m · ${r.vtBackend} (${r.vtVersion})`,
    `  GPU / Renderer  : ${CSI}35m${r.gpuBackend}${CSI}0m · active=${r.rendererBackend}`,
    `  VT Throughput   : ${CSI}1;33m${fmt(r.vtThroughputMBps)} MB/s${CSI}0m (${r.vtBytes} B in ${fmt(r.vtMs)} ms)`,
    `  10K Long Line   : ${CSI}32m${fmt(r.longLineMs)} ms${CSI}0m (${r.longLineChars} chars, verified=${r.longLineVerified})`,
    `  5K Scrollback   : ${CSI}32m${fmt(r.scrollbackWriteMs)} ms${CSI}0m write · search ${fmt(r.scrollbackSearchMs)} ms (${r.scrollbackMatches} hits)`,
    `  VSync Clock     : ${CSI}36m${fmt(r.vsyncFps, 1)} Hz${CSI}0m (avg ${fmt(r.vsyncAvgMs)} ms · p50 ${fmt(r.vsyncP50Ms)} ms)`,
    `  ${r.animFrames}f Live Stream : ${CSI}1;32m${fmt(r.animFps, 1)} FPS${CSI}0m · avg ${fmt(r.animAvgFrameMs)} ms · p50 ${fmt(r.animP50FrameMs)} ms · p95 ${fmt(r.animP95FrameMs)} ms (write ${fmt(r.writeAvgMs)} ms)`,
    `  GHFR GPU Packet : ${CSI}36m${fmt(r.ghfrAvgMs, 3)} ms${CSI}0m avg / ${fmt(r.ghfrP95Ms, 3)} ms p95 · ${r.ghfrPacketBytes} B (${r.ghfrQuads} quads, ${r.ghfrGlyphRuns} runs)`,
    `  Scroll & Reflow : ${CSI}32m${r.reflowDetail}${CSI}0m`,
    `${CSI}1;36m╚══════════════════════════════════════════════════════════════╝${CSI}0m`,
    "",
  ];
  return lines.join("\r\n");
}
