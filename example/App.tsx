import { colorScheme, mount, signal, Text, View } from "nsh";
import { Button, Terminal, type TerminalRef } from "nsh/base";
import {
  createTerminalController,
  Ghostty,
  GhosttyProvider,
  GhosttyTerminal,
  resolveTerminalTheme,
  TERMINAL_THEMES,
  TerminalTouchBar,
  type CustomThemeConfig,
  type ResolvedTerminalThemeName,
} from "nsh-ghostty";
import { DemoShell } from "./DemoShell";

type DemoMode = "canvas" | "provider";

const PICKER_THEMES: readonly ResolvedTerminalThemeName[] = [
  "tokyo-night",
  "ghostty-dark",
  "ghostty-light",
  "catppuccin-mocha",
  "gruvbox-dark",
];

const SYNTHWAVE_CUSTOM_THEME: CustomThemeConfig = {
  background: "#1b1433",
  foreground: "#f4ecff",
  cursor: "#ff7edb",
  selectionBackground: "#453175",
  searchMatchBackground: "#61428a",
  searchActiveBackground: "#fede5d",
  palette: {
    "2": "#72f1b8",
    "4": "#36f9f6",
    "5": "#ff7edb",
    "6": "#36f9f6",
  },
};

function App() {
  const mode = signal<DemoMode>("canvas");
  const touchBarOpen = signal(false);
  const customThemeActive = signal(false);
  const lastEvent = signal("");
  const providerTitle = signal("nsh/base Terminal");
  const providerSize = signal({ cols: 80, rows: 24 });

  const controller = createTerminalController({
    theme: "tokyo-night",
    fontSize: 13,
    ligatures: true,
  });

  const backendSummary = () =>
    `${Ghostty.backend()} (${Ghostty.version()}) · ${Ghostty.gpuBackend()}`;

  const canvasShell = new DemoShell({
    write: (data) => controller.write(data),
    snapshot: () => controller.snapshot(),
    restoreSnapshot: (bytes) => controller.restoreSnapshot(bytes),
    backendInfo: backendSummary,
  });

  let providerRef: TerminalRef | null = null;
  const providerShell = new DemoShell({
    write: (data) => providerRef?.write(data),
    backendInfo: () => `${backendSummary()} via <GhosttyProvider>`,
  });

  const activeShell = () => (mode() === "canvas" ? canvasShell : providerShell);
  const palette = () => resolveTerminalTheme(controller.theme(), colorScheme());

  const runDemo = (command: string) => {
    activeShell().runCommand(command);
  };

  const resetActive = () => {
    if (mode() === "canvas") {
      controller.reset();
      lastEvent.set("");
      canvasShell.start();
    } else {
      providerRef?.reset();
      providerTitle.set("nsh/base Terminal");
      lastEvent.set("");
      providerShell.start();
    }
  };

  const toggleCustomTheme = async () => {
    if (customThemeActive()) {
      await controller.setCustomTheme(null);
      customThemeActive.set(false);
      lastEvent.set("Custom theme cleared");
    } else {
      const ok = await controller.setCustomTheme(SYNTHWAVE_CUSTOM_THEME);
      customThemeActive.set(ok);
      lastEvent.set(ok ? "Custom Theme: Synthwave" : "Custom Theme failed");
    }
  };

  // Seed initial welcome banner immediately; controller buffers until mounted.
  canvasShell.start();

  return (
    <View
      testID="app-root"
      style={{
        flex: 1,
        backgroundColor: palette().surface,
      }}
    >
      {/* Header: Brand, Mode Switcher, Theme Picker */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderColor: palette().border,
          backgroundColor: palette().surface,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text
            testID="app-title"
            style={{
              fontSize: 15,
              fontWeight: "bold",
              color: palette().foreground,
            }}
          >
            nsh-ghostty
          </Text>
          <View
            testID="backend-badge"
            style={{
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: palette().surfaceElevated,
              borderWidth: 1,
              borderColor: palette().border,
            }}
          >
            <Text style={{ fontSize: 11, color: palette().accent }}>
              {backendSummary()}
            </Text>
          </View>
        </View>

        {/* Mode Toggle */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button
            testID="mode-canvas"
            selected={mode() === "canvas"}
            onPress={() => {
              if (mode() !== "canvas") {
                mode.set("canvas");
                canvasShell.start();
              }
            }}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 6,
              borderWidth: 1,
              borderColor:
                mode() === "canvas" ? palette().accent : palette().border,
              backgroundColor:
                mode() === "canvas"
                  ? palette().accent
                  : palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "bold",
                color:
                  mode() === "canvas"
                    ? palette().accentText
                    : palette().foreground,
              }}
            >
              Ghostty Canvas
            </Text>
          </Button>

          <Button
            testID="mode-provider"
            selected={mode() === "provider"}
            onPress={() => {
              if (mode() !== "provider") {
                mode.set("provider");
              }
            }}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 6,
              borderWidth: 1,
              borderColor:
                mode() === "provider" ? palette().accent : palette().border,
              backgroundColor:
                mode() === "provider"
                  ? palette().accent
                  : palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: "bold",
                color:
                  mode() === "provider"
                    ? palette().accentText
                    : palette().foreground,
              }}
            >
              Drop-in Provider
            </Text>
          </Button>
        </View>

        {/* Theme Chips */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 5,
          }}
        >
          {PICKER_THEMES.map((id) => {
            const preset = TERMINAL_THEMES[id];
            const active = () => !customThemeActive() && controller.theme() === id;
            return (
              <Button
                testID={`theme-${id}`}
                selected={active()}
                onPress={() => {
                  customThemeActive.set(false);
                  controller.setTheme(id);
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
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
                    fontSize: 11,
                    color: active() ? palette().accent : palette().muted,
                  }}
                >
                  {preset.name}
                </Text>
              </Button>
            );
          })}

          <Button
            testID="btn-custom-theme"
            selected={customThemeActive()}
            disabled={mode() !== "canvas"}
            onPress={() => {
              void toggleCustomTheme();
            }}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: customThemeActive()
                ? palette().accent
                : palette().border,
              backgroundColor: customThemeActive()
                ? palette().accent
                : palette().background,
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: "bold",
                color: customThemeActive()
                  ? palette().accentText
                  : palette().muted,
              }}
            >
              Custom JSON
            </Text>
          </Button>
        </View>
      </View>

      {/* Action Toolbar (Row 1: VT/Graphics Demos, Row 2: Navigation & Controls) */}
      <View
        style={{
          flexDirection: "column",
          gap: 6,
          paddingHorizontal: 14,
          paddingVertical: 7,
          borderBottomWidth: 1,
          borderColor: palette().border,
          backgroundColor: palette().surface,
        }}
      >
        {/* Row 1: Protocol & Rendering Demos */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          <Button
            testID="btn-colors"
            onPress={() => runDemo("colors")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Run Colors
            </Text>
          </Button>

          <Button
            testID="btn-emoji-ligatures"
            onPress={() => {
              runDemo("emoji");
              runDemo("ligatures");
            }}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Emoji & Ligatures
            </Text>
          </Button>

          <Button
            testID="btn-kitty-image"
            onPress={() => runDemo("image")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Kitty Image
            </Text>
          </Button>

          <Button
            testID="btn-links"
            onPress={() => runDemo("links")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Links
            </Text>
          </Button>

          <Button
            testID="btn-cjk"
            onPress={() => runDemo("cjk")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Run CJK
            </Text>
          </Button>

          <Button
            testID="btn-osc"
            onPress={() => runDemo("osc")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Run OSC
            </Text>
          </Button>

          <Button
            testID="btn-scroll"
            onPress={() => runDemo("scroll")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Run Scroll
            </Text>
          </Button>

          <Button
            testID="btn-long"
            onPress={() => runDemo("long")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Long Text
            </Text>
          </Button>

          <Button
            testID="btn-stress"
            onPress={() => runDemo("stress")}
            style={{
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 12, color: palette().foreground }}>
              Scroll Stress
            </Text>
          </Button>
        </View>

        {/* Row 2: Prompt Navigation, Overlays, Ligatures, Zoom, Renderer & Event Banner */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Button
              testID="btn-prev-prompt"
              disabled={mode() !== "canvas"}
              onPress={() => {
                void controller.jumpToPrevPrompt().then((jumped) => {
                  lastEvent.set(jumped ? "Jumped to previous prompt" : "At first prompt");
                });
              }}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().foreground }}>
                Prev ⌘↑
              </Text>
            </Button>

            <Button
              testID="btn-next-prompt"
              disabled={mode() !== "canvas"}
              onPress={() => {
                void controller.jumpToNextPrompt().then((jumped) => {
                  lastEvent.set(jumped ? "Jumped to next prompt" : "At latest prompt");
                });
              }}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().foreground }}>
                Next ⌘↓
              </Text>
            </Button>

            <Button
              testID="btn-touch-bar"
              selected={touchBarOpen()}
              onPress={() => touchBarOpen.update((v) => !v)}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: touchBarOpen() ? palette().accent : palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: touchBarOpen() ? palette().accent : palette().foreground,
                }}
              >
                Touch Keys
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
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: controller.searchOpen()
                  ? palette().accent
                  : palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: controller.searchOpen()
                    ? palette().accent
                    : palette().foreground,
                }}
              >
                Search
              </Text>
            </Button>

            <Button
              testID="btn-context-menu"
              disabled={mode() !== "canvas"}
              onPress={() => {
                if (controller.contextMenu()) {
                  controller.closeContextMenu();
                } else {
                  controller.openContextMenu({ x: 32, y: 24 });
                }
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: controller.contextMenu()
                  ? palette().accent
                  : palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().foreground }}>
                Menu
              </Text>
            </Button>

            <Button
              testID="btn-ligatures-toggle"
              disabled={mode() !== "canvas"}
              selected={controller.ligatures()}
              onPress={() => {
                const next = !controller.ligatures();
                controller.setLigatures(next);
                lastEvent.set(`Ligatures: ${next ? "on" : "off"}`);
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: controller.ligatures()
                  ? palette().accent
                  : palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().foreground }}>
                {controller.ligatures() ? "Lig: ON" : "Lig: OFF"}
              </Text>
            </Button>

            <Button
              testID="btn-zoom-out"
              onPress={() => controller.zoomOut()}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().foreground }}>
                Zoom -
              </Text>
            </Button>

            <Button
              testID="btn-zoom-in"
              onPress={() => controller.zoomIn()}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().foreground }}>
                Zoom +
              </Text>
            </Button>

            <Button
              testID="btn-renderer-toggle"
              disabled={mode() !== "canvas"}
              onPress={() => {
                const order = ["auto", "gpu", "canvas"] as const;
                const next =
                  order[(order.indexOf(controller.renderer()) + 1) % order.length];
                controller.setRenderer(next);
                lastEvent.set(`Renderer mode: ${next}`);
              }}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().accent }}>
                {`Renderer: ${controller.renderer()}`}
              </Text>
            </Button>

            <Button
              testID="btn-reset"
              onPress={resetActive}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette().border,
                backgroundColor: palette().surfaceElevated,
              }}
            >
              <Text style={{ fontSize: 12, color: palette().danger }}>Reset</Text>
            </Button>
          </View>

          <If when={lastEvent().length > 0}>
            <Text
              testID="event-banner"
              style={{
                fontSize: 11,
                color: palette().success,
                numberOfLines: 1,
              }}
            >
              {lastEvent()}
            </Text>
          </If>
        </View>
      </View>

      {/* Main Terminal Viewport */}
      <If when={mode() === "canvas"}>
        <GhosttyTerminal
          testID="ghostty-terminal"
          controller={controller}
          showStatusBar
          showContextMenu
          showTouchBar={touchBarOpen()}
          autoDetectLinks
          clipboardRead
          cursorStyle="block"
          cursorBlink={false}
          macosOptionAsAlt="left"
          mouseReporting
          clipboardWrite
          accessibilityLabel="Ghostty Terminal Demo"
          onData={(e) => canvasShell.receive(e.data)}
          onNotification={(e) => {
            const summary = [e.title, e.body].filter(Boolean).join(" — ");
            lastEvent.set(`Notification: ${summary || "Received"}`);
          }}
          onClipboardWrite={(e) => {
            if (!lastEvent()) {
              lastEvent.set(`OSC 52 clipboard: ${e.text}`);
            }
          }}
          onClipboardRead={(e) => {
            controller.replyClipboardRead("nsh-ghostty-clipboard");
            lastEvent.set(`OSC 52 read (${e.location}) replied`);
          }}
          onCopy={(text) => {
            lastEvent.set(`Copied ${text.length} chars`);
          }}
          onPasteRequest={() => {
            controller.paste("echo pasted");
            lastEvent.set("Pasted via context menu");
          }}
          onHyperlinkClick={(e) => {
            lastEvent.set(`Hyperlink: ${e.url}`);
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
              accessibilityLabel="Drop-in NSH Terminal via GhosttyProvider"
              ref={(ref) => {
                providerRef = ref;
                providerShell.start();
              }}
              onData={(e) => providerShell.receive(e.data)}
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
              onSendKey={(seq) => providerShell.receive(seq)}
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
              style={{
                fontSize: 11,
                fontWeight: "bold",
                color: palette().foreground,
              }}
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
