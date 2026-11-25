import { colorScheme, mount, platform, signal, Text, View } from "nsh";
import { Button, Terminal, type TerminalRef } from "nsh/base";
import {
  createTerminalController,
  Ghostty,
  GhosttyProvider,
  GhosttyTerminal,
  resolveTerminalTheme,
  TerminalTouchBar,
  type ResolvedTerminalThemeName,
} from "nsh-ghostty";
import {
  runHarmonyPerfSuite,
  type HarmonyPerfReport,
} from "./Benchmark";

type TerminalMode = "canvas" | "provider";

const THEMES: readonly { id: ResolvedTerminalThemeName; short: string }[] = [
  { id: "tokyo-night", short: "Tokyo" },
  { id: "ghostty-dark", short: "Dark" },
  { id: "ghostty-light", short: "Light" },
  { id: "catppuccin-mocha", short: "Mocha" },
  { id: "gruvbox-dark", short: "Gruvbox" },
];

const ESC = "\x1b";
const CSI = `${ESC}[`;
const OSC = `${ESC}]`;
const BEL = "\x07";

function welcomeBanner(platformLabel: string): string {
  const backend = `${Ghostty.backend()} (${Ghostty.version()})`;
  const gpu = Ghostty.gpuBackend();
  const gradient = Array.from({ length: 24 }, (_, i) => {
    const r = Math.round(90 + (i / 23) * 140);
    const g = Math.round(160 + Math.sin(i * 0.25) * 60);
    const b = Math.round(255 - (i / 23) * 90);
    return `${CSI}48;2;${r};${g};${b}m  `;
  }).join("");

  return [
    `${OSC}2;nsh-ghostty · HarmonyOS${BEL}`,
    `${OSC}7;file://harmonyos/workspace/nsh-ghostty/examples/harmonyos${BEL}`,
    "",
    `  ${CSI}1;36m👻 nsh-ghostty${CSI}0m ${CSI}90m×${CSI}0m ${CSI}1;35mHarmonyOS (${platformLabel})${CSI}0m`,
    `  ${CSI}90mVT Engine : ${CSI}0m${CSI}32m${backend}${CSI}0m`,
    `  ${CSI}90mGPU Wire  : ${CSI}0m${CSI}36m${gpu} · GHFR v1${CSI}0m`,
    `  ${CSI}90mCJK/Emoji : ${CSI}0m鸿蒙终端渲染引擎 · 全角对齐测试 🚀🔥✨`,
    `  ${gradient}${CSI}0m`,
    `  ${CSI}90mTap ${CSI}1;33mRun Perf Suite${CSI}0;90m to benchmark VT, 120f animation, GHFR & reflow on-device.${CSI}0m`,
    "",
    `${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ `,
  ].join("\r\n");
}

function fmt(n: number, digits = 1): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

function MetricCard(props: {
  testID: string;
  label: string;
  value: string;
  sub?: string;
  accentColor: string;
  bg: string;
  border: string;
  fg: string;
  muted: string;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        flexGrow: 1,
        minWidth: 148,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: props.border,
        backgroundColor: props.bg,
        gap: 2,
      }}
    >
      <Text style={{ fontSize: 10, color: props.muted }}>{props.label}</Text>
      <Text
        style={{
          fontSize: 13,
          fontWeight: "bold",
          color: props.accentColor,
          numberOfLines: 1,
        }}
      >
        {props.value}
      </Text>
      <If when={Boolean(props.sub)}>
        <Text style={{ fontSize: 10, color: props.fg, numberOfLines: 1 }}>
          {props.sub ?? ""}
        </Text>
      </If>
    </View>
  );
}

function App() {
  const mode = signal<TerminalMode>("canvas");
  const touchBarOpen = signal(true);
  const runningPerf = signal(false);
  const perfStage = signal("Ready");
  const perfReport = signal<HarmonyPerfReport | null>(null);
  const lastEvent = signal("");
  const providerTitle = signal("nsh/base Terminal");
  const providerSize = signal({ cols: 80, rows: 24 });
  const inputEchoLine = signal("");

  const controller = createTerminalController({
    theme: "tokyo-night",
    renderer: "auto",
    fontSize: 13,
  });

  const palette = () => resolveTerminalTheme(controller.theme(), colorScheme());
  const platformLabel = () => `${platform.name}/${platform.os}`;
  const backendBadge = () =>
    `${platform.name} · ${Ghostty.backend()} · ${Ghostty.gpuBackend()}`;

  let providerRef: TerminalRef | null = null;

  const writeActive = (data: string) => {
    if (mode() === "canvas") {
      controller.write(data);
    } else {
      providerRef?.write(data);
    }
  };

  // Seed initial welcome screen immediately (controller buffers until mounted).
  controller.write(welcomeBanner(platformLabel()));

  const handleInputData = (data: string) => {
    if (!data) return;
    if (data === "\r" || data === "\n") {
      const cmd = inputEchoLine().trim();
      inputEchoLine.set("");
      writeActive("\r\n");
      if (cmd === "perf") {
        void runPerf();
        return;
      }
      if (cmd === "clear") {
        writeActive(`${CSI}2J${CSI}H`);
      } else if (cmd.length > 0) {
        writeActive(`${CSI}36mecho:${CSI}0m ${cmd}\r\n`);
      }
      writeActive(
        `${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ `,
      );
      return;
    }
    if (data === "\x03") {
      inputEchoLine.set("");
      writeActive(
        `^C\r\n${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ `,
      );
      lastEvent.set("Key: Ctrl+C");
      return;
    }
    if (data === "\x0c") {
      writeActive(
        `${CSI}2J${CSI}H${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ ${inputEchoLine()}`,
      );
      lastEvent.set("Key: Ctrl+L");
      return;
    }
    if (data === "\x1b") {
      lastEvent.set("Key: ESC");
      return;
    }
    if (data.startsWith(CSI)) {
      lastEvent.set(`Seq: ${data.replace(ESC, "ESC")}`);
      return;
    }
    if (data === "\x7f" || data === "\x08") {
      const cur = inputEchoLine();
      if (cur.length > 0) {
        inputEchoLine.set(cur.slice(0, -1));
        writeActive("\b \b");
      }
      return;
    }
    inputEchoLine.update((s) => s + data);
    writeActive(data);
  };

  const runPerf = async () => {
    if (runningPerf()) return;
    if (mode() !== "canvas") {
      mode.set("canvas");
    }
    runningPerf.set(true);
    perfStage.set("Starting...");
    lastEvent.set("Running HarmonyOS perf regression...");
    try {
      const report = await runHarmonyPerfSuite({
        controller,
        platformName: platformLabel(),
        onProgress: (stage) => perfStage.set(stage),
      });
      perfReport.set(report);
      perfStage.set(report.status === "PASS" ? "PASS" : "FAIL");
      lastEvent.set(
        report.status === "PASS"
          ? `Perf PASS: ${fmt(report.vtThroughputMBps)} MB/s · ${fmt(report.animFps)} FPS (${report.rendererBackend}) · GHFR ${fmt(report.ghfrAvgMs, 2)}ms`
          : `Perf FAIL: ${report.error ?? "unknown error"}`,
      );
    } finally {
      runningPerf.set(false);
    }
  };

  const runColorsDemo = () => {
    const rows = [
      "",
      `${CSI}1;36mTrueColor + SGR Underlines (HarmonyOS Canvas / GPU)${CSI}0m`,
      `  ${CSI}1mBold${CSI}0m  ${CSI}2mFaint${CSI}0m  ${CSI}3mItalic${CSI}0m  ${CSI}7mInverse${CSI}0m  ${CSI}9mStrike${CSI}0m  ${CSI}53mOverline${CSI}0m`,
      `  ${CSI}4:1mSingle${CSI}0m  ${CSI}4:2mDouble${CSI}0m  ${CSI}4:3;58;2;247;118;142mCurly Wave${CSI}0m  ${CSI}4:4;58;2;125;207;255mDotted${CSI}0m  ${CSI}4:5;58;2;158;206;106mDashed${CSI}0m`,
      `  鸿蒙系统 HarmonyOS NEXT · 宽字符网格对齐测试 · ターミナル · 터미널 🎉`,
      "",
    ];
    writeActive(rows.join("\r\n"));
    lastEvent.set("Rendered TrueColor + SGR + CJK showcase");
  };

  const runOscDemo = () => {
    writeActive(
      `${OSC}2;HarmonyOS OSC Active${BEL}` +
        `${OSC}7;file://harmonyos/data/nsh-ghostty/perf${BEL}` +
        `${OSC}9;4;1;85${BEL}` +
        `${OSC}777;notify;nsh-ghostty;HarmonyOS OSC 0/2/7/9/52/777 verified${BEL}` +
        `${OSC}52;c;bmNoLWdob3N0dHkgaGFybW9ueW9z${BEL}` +
        `${BEL}` +
        `\r\n${CSI}32m✓ OSC 2 title, OSC 7 pwd, OSC 9;4 progress (85%), OSC 777 notify, OSC 52 clipboard, BEL emitted.${CSI}0m\r\n`,
    );
  };

  const runScrollDemo = () => {
    const lines: string[] = ["", `${CSI}1;33mGenerating 300 scrollback lines...${CSI}0m`];
    for (let i = 1; i <= 300; i++) {
      const tag = i === 150 ? " [HARMONY_NEEDLE]" : "";
      lines.push(
        `${CSI}38;5;${(i % 200) + 16}m[${String(i).padStart(3, "0")}]${CSI}0m ` +
          `HarmonyOS touch-scroll & reflow verification line #${i}${tag}`,
      );
    }
    writeActive(lines.join("\r\n") + "\r\n");
    lastEvent.set("Wrote 300 scrollback lines");
  };

  const resetAll = () => {
    if (mode() === "canvas") {
      controller.reset();
      controller.write(welcomeBanner(platformLabel()));
    } else {
      providerRef?.reset();
      providerRef?.write(welcomeBanner(`${platformLabel()} Provider`));
      providerTitle.set("nsh/base Terminal");
    }
    inputEchoLine.set("");
    lastEvent.set("Terminal reset");
  };

  return (
    <View
      testID="app-root"
      style={{
        flex: 1,
        backgroundColor: palette().surface,
      }}
    >
      {/* Top Header: Brand, Mode Switcher, Themes (responsive wrap for phone & PC) */}
      <View
        style={{
          flexDirection: "column",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderColor: palette().border,
          backgroundColor: palette().surface,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text
              testID="app-title"
              style={{
                fontSize: 14,
                fontWeight: "bold",
                color: palette().foreground,
              }}
            >
              nsh-ghostty · HarmonyOS
            </Text>
            <View
              testID="backend-badge"
              style={{
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                backgroundColor: palette().surfaceElevated,
                borderWidth: 1,
                borderColor: palette().border,
              }}
            >
              <Text style={{ fontSize: 10, color: palette().accent }}>
                {backendBadge()}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <Button
              testID="mode-canvas"
              selected={mode() === "canvas"}
              onPress={() => mode.set("canvas")}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: mode() === "canvas" ? palette().accent : palette().border,
                backgroundColor:
                  mode() === "canvas" ? palette().accent : palette().surfaceElevated,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "bold",
                  color:
                    mode() === "canvas" ? palette().accentText : palette().foreground,
                }}
              >
                GhosttyTerminal
              </Text>
            </Button>

            <Button
              testID="mode-provider"
              selected={mode() === "provider"}
              onPress={() => mode.set("provider")}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: mode() === "provider" ? palette().accent : palette().border,
                backgroundColor:
                  mode() === "provider" ? palette().accent : palette().surfaceElevated,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "bold",
                  color:
                    mode() === "provider" ? palette().accentText : palette().foreground,
                }}
              >
                GhosttyProvider
              </Text>
            </Button>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
          {THEMES.map((item) => {
            const active = () => controller.theme() === item.id;
            return (
              <Button
                testID={`theme-${item.id}`}
                selected={active()}
                onPress={() => controller.setTheme(item.id)}
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: active() ? palette().accent : palette().border,
                  backgroundColor: active()
                    ? palette().surfaceElevated
                    : palette().background,
                }}
              >
                <Text
                  style={{
                    fontSize: 10,
                    color: active() ? palette().accent : palette().muted,
                  }}
                >
                  {item.short}
                </Text>
              </Button>
            );
          })}
        </View>
      </View>

      {/* Action & Benchmark Controls */}
      <View
        style={{
          flexDirection: "column",
          gap: 5,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderColor: palette().border,
          backgroundColor: palette().surface,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
          <Button
            testID="run-perf"
            disabled={runningPerf()}
            onPress={() => void runPerf()}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().accent,
              backgroundColor: palette().accent,
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: "bold",
                color: palette().accentText,
              }}
            >
              {runningPerf() ? "Benchmarking..." : "Run Perf Suite"}
            </Text>
          </Button>

          <Button
            testID="btn-colors"
            onPress={runColorsDemo}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().foreground }}>Colors</Text>
          </Button>

          <Button
            testID="btn-osc"
            onPress={runOscDemo}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().foreground }}>OSC</Text>
          </Button>

          <Button
            testID="btn-scroll"
            onPress={runScrollDemo}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().foreground }}>Scroll</Text>
          </Button>

          <Button
            testID="btn-touch-bar"
            selected={touchBarOpen()}
            onPress={() => touchBarOpen.update((v) => !v)}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: touchBarOpen() ? palette().accent : palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                color: touchBarOpen() ? palette().accent : palette().foreground,
              }}
            >
              Keys
            </Text>
          </Button>

          <Button
            testID="btn-search"
            disabled={mode() !== "canvas"}
            onPress={() => {
              if (controller.searchOpen()) {
                controller.closeSearch();
              } else {
                controller.openSearch();
              }
            }}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: controller.searchOpen() ? palette().accent : palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().foreground }}>Search</Text>
          </Button>

          <Button
            testID="btn-renderer"
            disabled={mode() !== "canvas"}
            onPress={() => {
              const order = ["auto", "gpu", "canvas"] as const;
              const next = order[(order.indexOf(controller.renderer()) + 1) % order.length];
              controller.setRenderer(next);
              lastEvent.set(`Renderer: ${next}`);
            }}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().accent }}>
              {`Renderer: ${controller.renderer()}`}
            </Text>
          </Button>

          <Button
            testID="btn-reset"
            onPress={resetAll}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().danger }}>Reset</Text>
          </Button>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Text
            testID="perf-status"
            style={{
              fontSize: 11,
              fontWeight: "bold",
              color:
                perfStage() === "PASS"
                  ? palette().success
                  : perfStage() === "FAIL"
                    ? palette().danger
                    : palette().warning,
            }}
          >
            {`Perf: ${perfStage()}`}
          </Text>
          <If when={lastEvent().length > 0}>
            <Text
              testID="event-banner"
              style={{ fontSize: 11, color: palette().muted, numberOfLines: 1 }}
            >
              {lastEvent()}
            </Text>
          </If>
        </View>
      </View>

      {/* Live On-Device Benchmark Telemetry Strip */}
      <If when={perfReport() !== null}>
        <View
          testID="perf-panel"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderColor: palette().border,
            backgroundColor: palette().background,
          }}
        >
          <MetricCard
            testID="perf-vt"
            label="VT Throughput + 10K Line + 5K SB"
            value={`${fmt(perfReport()!.vtThroughputMBps, 2)} MB/s`}
            sub={`10K: ${fmt(perfReport()!.longLineMs, 2)}ms · 5K SB: ${fmt(perfReport()!.scrollbackWriteMs, 1)}ms`}
            accentColor={palette().success}
            bg={palette().surfaceElevated}
            border={palette().border}
            fg={palette().foreground}
            muted={palette().muted}
          />
          <MetricCard
            testID="perf-fps"
            label={`${perfReport()!.animFrames}f Live (${perfReport()!.rendererBackend})`}
            value={`${fmt(perfReport()!.animFps, 1)} FPS`}
            sub={`VSync ${fmt(perfReport()!.vsyncFps, 0)}Hz · avg ${fmt(perfReport()!.animAvgFrameMs, 2)}ms · p95 ${fmt(perfReport()!.animP95FrameMs, 2)}ms`}
            accentColor={palette().accent}
            bg={palette().surfaceElevated}
            border={palette().border}
            fg={palette().foreground}
            muted={palette().muted}
          />
          <MetricCard
            testID="perf-ghfr"
            label="GHFR GPU Packet (Enc+Dec)"
            value={`${fmt(perfReport()!.ghfrAvgMs, 3)} ms`}
            sub={`${perfReport()!.ghfrPacketBytes} B · ${perfReport()!.ghfrQuads}q/${perfReport()!.ghfrGlyphRuns}r`}
            accentColor={palette().warning}
            bg={palette().surfaceElevated}
            border={palette().border}
            fg={palette().foreground}
            muted={palette().muted}
          />
          <MetricCard
            testID="perf-reflow"
            label="Touch Scroll & Resize Reflow"
            value={perfReport()!.reflowOk ? "PASS" : "FAIL"}
            sub={perfReport()!.reflowDetail}
            accentColor={perfReport()!.reflowOk ? palette().success : palette().danger}
            bg={palette().surfaceElevated}
            border={palette().border}
            fg={palette().foreground}
            muted={palette().muted}
          />
        </View>
      </If>

      {/* Main Terminal Surface */}
      <If when={mode() === "canvas"}>
        <GhosttyTerminal
          testID="ghostty-terminal"
          controller={controller}
          renderer={controller.renderer()}
          scrollback={8000}
          showStatusBar
          showSearchBar
          showTouchBar={touchBarOpen()}
          cursorStyle="block"
          cursorBlink={false}
          mouseReporting
          clipboardWrite
          accessibilityLabel="HarmonyOS Ghostty Terminal"
          onData={(e) => handleInputData(e.data)}
          onNotification={(e) => {
            lastEvent.set(`OSC Notify: ${e.title} — ${e.body}`);
          }}
          onClipboardWrite={(e) => {
            lastEvent.set(`OSC 52: ${e.text}`);
          }}
          onHyperlinkClick={(e) => {
            lastEvent.set(`Link: ${e.url}`);
          }}
          style={{ flex: 1 }}
        />
      </If>

      <If when={mode() === "provider"}>
        <View testID="provider-container" style={{ flex: 1 }}>
          <GhosttyProvider>
            <Terminal
              testID="provider-terminal"
              scrollback={5000}
              fontSize={controller.fontSize()}
              lineHeight={controller.lineHeight()}
              accessibilityLabel="HarmonyOS Drop-in Terminal via GhosttyProvider"
              ref={(ref) => {
                providerRef = ref;
                ref.write(welcomeBanner(`${platformLabel()} Provider`));
              }}
              onData={(e) => handleInputData(e.data)}
              onResize={(e) => providerSize.set({ cols: e.cols, rows: e.rows })}
              onTitleChange={(e) => providerTitle.set(e.title)}
              style={{
                flex: 1,
                padding: 10,
                backgroundColor: palette().background,
              }}
            />
          </GhosttyProvider>
          <If when={touchBarOpen()}>
            <TerminalTouchBar
              theme={controller.theme()}
              onSendKey={(seq) => handleInputData(seq)}
            />
          </If>
          <View
            testID="provider-status-bar"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 12,
              paddingVertical: 5,
              borderTopWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surface,
            }}
          >
            <Text
              testID="provider-status-label"
              style={{ fontSize: 11, fontWeight: "bold", color: palette().foreground }}
            >
              {`GhosttyProvider · ${providerTitle()}`}
            </Text>
            <Text style={{ fontSize: 11, color: palette().muted }}>
              {`${providerSize().cols}×${providerSize().rows}`}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

mount(App);
