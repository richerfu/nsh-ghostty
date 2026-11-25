import { colorScheme, mount, platform, signal, Text, View } from "nsh";
import { Button, Terminal, type TerminalRef } from "nsh/base";
import {
  createTerminalController,
  Ghostty,
  GhosttyProvider,
  GhosttyTerminal,
  resolveTerminalTheme,
  TerminalTouchBar,
  type CustomThemeConfig,
  type ResolvedTerminalThemeName,
} from "nsh-ghostty";
import {
  buildKittyBadgeApc,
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

const CUSTOM_CYBER_THEME: CustomThemeConfig = {
  background: "#13111c",
  foreground: "#f4f0ff",
  cursor: "#ff79c6",
  selectionBackground: "#3b2f5c",
  palette: {
    "1": "#ff6b9d",
    "2": "#50fa7b",
    "4": "#8be9fd",
    "6": "#bd93f9",
  },
};

const CRT_POST_PROCESS_WGSL = `
fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32> {
    let scan = 0.92 + 0.08 * sin(uv.y * 960.0 + time * 1.5);
    let centered = uv * 2.0 - vec2<f32>(1.0, 1.0);
    let vig = clamp(1.0 - dot(centered, centered) * 0.14, 0.72, 1.0);
    let tint = vec3<f32>(1.02, 1.0, 0.97);
    let rgb = clamp(color.rgb * scan * vig * tint, vec3<f32>(0.0), vec3<f32>(1.0));
    return vec4<f32>(rgb, color.a);
}
`;

const ESC = "\x1b";
const CSI = `${ESC}[`;
const OSC = `${ESC}]`;
const BEL = "\x07";

function welcomeBanner(platformLabel: string): string {
  const backend = `${Ghostty.backend()} (${Ghostty.version()})`;
  const gpu = Ghostty.gpuBackend();
  const kittyBadge = buildKittyBadgeApc(4, 2);
  const gradient = Array.from({ length: 24 }, (_, i) => {
    const r = Math.round(90 + (i / 23) * 140);
    const g = Math.round(160 + Math.sin(i * 0.25) * 60);
    const b = Math.round(255 - (i / 23) * 90);
    return `${CSI}48;2;${r};${g};${b}m  `;
  }).join("");

  return [
    `${OSC}2;nsh-ghostty · HarmonyOS 120Hz GPU${BEL}`,
    `${OSC}7;file://harmonyos/workspace/nsh-ghostty/examples/harmonyos${BEL}`,
    "",
    `  ${CSI}1;36m👻 nsh-ghostty${CSI}0m ${CSI}90m×${CSI}0m ${CSI}1;35mHarmonyOS (${platformLabel})${CSI}0m`,
    `  ${CSI}90mVT Engine : ${CSI}0m${CSI}32m${backend}${CSI}0m`,
    `  ${CSI}90mGPU Wire  : ${CSI}0m${CSI}36m${gpu} · GHFR v2 · 120Hz${CSI}0m`,
    `  ${CSI}90mEmoji/CJK : ${CSI}0m鸿蒙终端渲染引擎 · 🎨 🚀 🔥 ✨`,
    `  ${CSI}90mLigatures : ${CSI}0m${CSI}36m-> => != === <= >= |> ::${CSI}0m`,
    `  ${CSI}90mAuto Link : ${CSI}0mhttps://github.com/richerfu/nsh-ghostty · native/src/engine.rs:42:5`,
    `  ${CSI}90mKitty Img : ${CSI}0m${kittyBadge}  ${CSI}32m24×24 RGBA Pass-3 GPU Image${CSI}0m`,
    "",
    `  ${gradient}${CSI}0m`,
    `  ${CSI}90mTap ${CSI}1;33mRun Perf Suite${CSI}0;90m for 120Hz GPU perf, or toggle ${CSI}1;35mCRT${CSI}0;90m / ${CSI}1;36mCustom Theme${CSI}0;90m.${CSI}0m`,
    "",
    `${OSC}133;A${BEL}${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ ${OSC}133;B${BEL}`,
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
  const crtEnabled = signal(false);
  const customThemeActive = signal(false);

  const controller = createTerminalController({
    theme: "tokyo-night",
    renderer: "auto",
    fontSize: 13,
    ligatures: true,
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

  controller.write(welcomeBanner(platformLabel()));

  const handleInputData = (data: string) => {
    if (!data) return;
    if (data === "\r" || data === "\n") {
      const cmd = inputEchoLine().trim();
      inputEchoLine.set("");
      writeActive(`\r\n${OSC}133;C${BEL}`);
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
        `${OSC}133;D;0${BEL}${OSC}133;A${BEL}${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ ${OSC}133;B${BEL}`,
      );
      return;
    }
    if (data === "\x03") {
      inputEchoLine.set("");
      writeActive(
        `^C\r\n${OSC}133;A${BEL}${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ ${OSC}133;B${BEL}`,
      );
      lastEvent.set("Key: Ctrl+C");
      return;
    }
    if (data === "\x0c") {
      writeActive(
        `${CSI}2J${CSI}H${OSC}133;A${BEL}${CSI}1;32mharmony@ghostty${CSI}0m:${CSI}1;34m~/nsh-ghostty${CSI}0m$ ${OSC}133;B${BEL}${inputEchoLine()}`,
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
    lastEvent.set("Running HarmonyOS 120Hz GPU regression...");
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
          ? `Perf PASS: ${fmt(report.vtThroughputMBps)} MB/s · ${fmt(report.animFps)} FPS (${report.rendererBackend}) · GHFR v${report.ghfrVersion} ${fmt(report.ghfrAvgMs, 2)}ms`
          : `Perf FAIL: ${report.error ?? "unknown error"}`,
      );
    } finally {
      runningPerf.set(false);
    }
  };

  const runColorsDemo = () => {
    const kittyBadge = buildKittyBadgeApc(4, 2);
    const rows = [
      "",
      `${OSC}133;A${BEL}${CSI}1;36mTrueColor + Emoji + Ligatures + Kitty Graphics${CSI}0m${OSC}133;B${BEL}`,
      `${OSC}133;C${BEL}  ${CSI}1mBold${CSI}0m  ${CSI}2mFaint${CSI}0m  ${CSI}3mItalic${CSI}0m  ${CSI}7mInverse${CSI}0m  ${CSI}9mStrike${CSI}0m  ${CSI}53mOverline${CSI}0m`,
      `  ${CSI}4:1mSingle${CSI}0m  ${CSI}4:2mDouble${CSI}0m  ${CSI}4:3;58;2;247;118;142mCurly Wave${CSI}0m  ${CSI}4:4;58;2;125;207;255mDotted${CSI}0m  ${CSI}4:5;58;2;158;206;106mDashed${CSI}0m`,
      `  Color Emoji : 🎨 🚀 🔥 ✨ 👻  ·  Ligatures : ${CSI}36m-> => != === <= >= |> ::${CSI}0m`,
      `  Auto Links  : https://github.com/richerfu/nsh-ghostty · native/src/gpu/wgpu_renderer.rs:1:1`,
      `  Kitty Image : ${kittyBadge}  ${CSI}32m24×24 RGBA GPU texture${CSI}0m`,
      "",
      `${OSC}133;D;0${BEL}`,
    ];
    writeActive(rows.join("\r\n"));
    lastEvent.set("Rendered Emoji + Ligatures + Kitty Image + Auto Links");
  };

  const runOscDemo = () => {
    writeActive(
      `${OSC}2;HarmonyOS OSC Active${BEL}` +
        `${OSC}7;file://harmonyos/data/nsh-ghostty/perf${BEL}` +
        `${OSC}9;4;1;85${BEL}` +
        `${OSC}777;notify;nsh-ghostty;HarmonyOS OSC 0/2/7/9/52/133/777 verified${BEL}` +
        `${OSC}52;c;bmNoLWdob3N0dHkgaGFybW9ueW9z${BEL}` +
        `${BEL}` +
        `\r\n${OSC}133;A${BEL}${CSI}32m✓ OSC 2/7/9;4/52/133/777 + BEL emitted.${CSI}0m${OSC}133;B${BEL}\r\n`,
    );
  };

  const runScrollDemo = () => {
    const lines: string[] = [
      "",
      `${OSC}133;A${BEL}${CSI}1;33mGenerating 300 scrollback lines...${CSI}0m${OSC}133;B${BEL}`,
    ];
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

  const toggleCrt = () => {
    const next = !crtEnabled();
    crtEnabled.set(next);
    controller.setPostProcessShader(next ? CRT_POST_PROCESS_WGSL : null);
    lastEvent.set(next ? "CRT Shader: ON (WGSL Post-Process)" : "CRT Shader: OFF");
  };

  const toggleCustomTheme = () => {
    const next = !customThemeActive();
    customThemeActive.set(next);
    if (next) {
      void controller.setCustomTheme(CUSTOM_CYBER_THEME);
      lastEvent.set("Custom Theme: Cyber Violet");
    } else {
      void controller.setCustomTheme(null);
      lastEvent.set(`Theme: ${controller.theme()}`);
    }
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
      {/* Top Header: Brand, Mode Switcher, Themes */}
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
            const active = () => !customThemeActive() && controller.theme() === item.id;
            return (
              <Button
                testID={`theme-${item.id}`}
                selected={active()}
                onPress={() => {
                  customThemeActive.set(false);
                  controller.setTheme(item.id);
                }}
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

          <Button
            testID="theme-custom"
            selected={customThemeActive()}
            onPress={toggleCustomTheme}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: customThemeActive() ? palette().accent : palette().border,
              backgroundColor: customThemeActive()
                ? palette().surfaceElevated
                : palette().background,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                color: customThemeActive() ? palette().accent : palette().muted,
              }}
            >
              Cyber
            </Text>
          </Button>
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
            <Text style={{ fontSize: 10, color: palette().foreground }}>GPU Showcase</Text>
          </Button>

          <Button
            testID="btn-crt"
            disabled={mode() !== "canvas"}
            selected={crtEnabled()}
            onPress={toggleCrt}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: crtEnabled() ? palette().accent : palette().border,
              backgroundColor: crtEnabled()
                ? palette().accent
                : palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                fontWeight: crtEnabled() ? "bold" : "normal",
                color: crtEnabled() ? palette().accentText : palette().foreground,
              }}
            >
              {crtEnabled() ? "CRT: ON" : "CRT"}
            </Text>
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
            testID="btn-prev-prompt"
            disabled={mode() !== "canvas"}
            onPress={() => {
              void controller.jumpToPrevPrompt().then((ok) => {
                lastEvent.set(ok ? "Jumped to previous OSC 133 prompt" : "No earlier prompt");
              });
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
            <Text style={{ fontSize: 10, color: palette().foreground }}>↑Prompt</Text>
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
            label={`VT (${perfReport()!.vtBackend}) + 10K + 5K SB`}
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
            label={`GHFR v${perfReport()!.ghfrVersion} GPU Packet`}
            value={`${fmt(perfReport()!.ghfrAvgMs, 3)} ms`}
            sub={`${perfReport()!.ghfrPacketBytes} B · ${perfReport()!.ghfrQuads}q/${perfReport()!.ghfrGlyphRuns}r/${perfReport()!.ghfrImages}img`}
            accentColor={palette().warning}
            bg={palette().surfaceElevated}
            border={palette().border}
            fg={palette().foreground}
            muted={palette().muted}
          />
          <MetricCard
            testID="perf-reflow"
            label="Reflow · OSC133 · Links · Kitty"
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
          showContextMenu
          showTouchBar={touchBarOpen()}
          autoDetectLinks
          clipboardRead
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
          onClipboardRead={(e) => {
            lastEvent.set(`OSC 52 Read (${e.location})`);
            controller.replyClipboardRead("nsh-ghostty-harmonyos");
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
