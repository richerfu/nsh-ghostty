import {
  cleanup,
  Clipboard,
  colorScheme,
  keymap,
  mount,
  openUrl,
  signal,
  Text,
  View,
} from "nsh";
import { Button } from "nsh/base";
import {
  createTerminalController,
  Ghostty,
  GhosttyTerminal,
  resolveTerminalTheme,
  type ResolvedTerminalThemeName,
} from "nsh-ghostty";
import { GhosttyPty } from "nsh-ghostty/native";
import { MacHost } from "nsh-ghostty-macos/native";

interface ThemeOption {
  id: ResolvedTerminalThemeName;
  label: string;
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  { id: "tokyo-night", label: "Tokyo" },
  { id: "ghostty-dark", label: "Dark" },
  { id: "ghostty-light", label: "Light" },
  { id: "catppuccin-mocha", label: "Mocha" },
  { id: "gruvbox-dark", label: "Gruvbox" },
];

/** Encode a JS UTF-16 string to RFC 3629 UTF-8 bytes (preserving CJK, Emoji, and VT escapes). */
function encodeUtf8(input: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let cp = input.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < input.length) {
      const low = input.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(
        0xe0 | (cp >> 12),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

/** Format an OSC 7 `file://host/path` or plain path cleanly for the header bar. */
function formatPwd(raw: string, homeDir: string): string {
  if (!raw) return "";
  let path = raw;
  if (path.startsWith("file://")) {
    const withoutScheme = path.slice("file://".length);
    const slashIdx = withoutScheme.indexOf("/");
    path = slashIdx >= 0 ? withoutScheme.slice(slashIdx) : withoutScheme;
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep raw path when percent-encoding is malformed.
    }
  }
  if (homeDir && path === homeDir) {
    return "~";
  }
  if (homeDir && path.startsWith(`${homeDir}/`)) {
    return `~${path.slice(homeDir.length)}`;
  }
  return path;
}

function shellDisplayName(shellPath: string): string {
  const parts = shellPath.split("/");
  return parts[parts.length - 1] || "zsh";
}

function App() {
  const shellPath = MacHost.defaultShell();
  const homeDir = MacHost.homeDir();
  const defaultShellName = shellDisplayName(shellPath);

  const envTheme = MacHost.initialTheme();
  const initialTheme = THEME_OPTIONS.some((t) => t.id === envTheme)
    ? (envTheme as ResolvedTerminalThemeName)
    : "tokyo-night";
  const envRenderer = MacHost.initialRenderer();
  const initialRenderer =
    envRenderer === "canvas" || envRenderer === "gpu" || envRenderer === "auto"
      ? envRenderer
      : "auto";
  const initialCommand = MacHost.initialCommand();
  const initialCrt = MacHost.initialCrt();

  const controller = createTerminalController({
    theme: initialTheme,
    renderer: initialRenderer,
    fontSize: 13,
    ligatures: true,
    postProcessShader: initialCrt ? "crt" : null,
  });

  const shellAlive = signal(false);
  const shellExited = signal(false);
  const crtEnabled = signal(initialCrt);
  const activeBackendLabel = signal(Ghostty.gpuBackend());
  const toastMessage = signal("");

  let pty: GhosttyPty | null = null;
  let pumpTimer: ReturnType<typeof setInterval> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let latestCols = 110;
  let latestRows = 32;

  const palette = () => resolveTerminalTheme(controller.theme(), colorScheme());

  const showToast = (msg: string) => {
    toastMessage.set(msg);
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(() => {
      toastMessage.set("");
      toastTimer = null;
    }, 2400);
  };

  const refreshBackendLabel = () => {
    void controller.rendererBackend().then((label) => {
      if (label && label !== "unmounted") {
        activeBackendLabel.set(label);
      }
    });
  };

  const stopPty = () => {
    if (pumpTimer !== null) {
      clearInterval(pumpTimer);
      pumpTimer = null;
    }
    if (pty) {
      try {
        pty.kill();
      } catch {
        // Ignore double-kill during teardown.
      }
      pty = null;
    }
  };

  const spawnLoginShell = (resetTerminal: boolean) => {
    stopPty();
    if (resetTerminal) {
      controller.reset();
    }
    shellExited.set(false);

    try {
      const spawned = GhosttyPty.spawn(
        shellPath,
        ["-l"],
        latestCols,
        latestRows,
        homeDir,
      );
      pty = spawned;
      shellAlive.set(true);

      // 120Hz non-blocking PTY output pump feeding raw bytes directly into libghostty-vt.
      pumpTimer = setInterval(() => {
        const current = pty;
        if (!current) return;
        const chunk = current.read();
        if (chunk.byteLength > 0) {
          controller.writeBytes(chunk);
          return;
        }
        if (!current.isAlive()) {
          if (pumpTimer !== null) {
            clearInterval(pumpTimer);
            pumpTimer = null;
          }
          pty = null;
          shellAlive.set(false);
          shellExited.set(true);
          controller.write(
            "\r\n\x1b[90m[Process exited — press Enter or click New Shell to restart]\x1b[0m\r\n",
          );
        }
      }, 8);

      controller.focus();
    } catch (err) {
      shellAlive.set(false);
      shellExited.set(true);
      const detail = err instanceof Error ? err.message : String(err);
      controller.write(
        `\r\n\x1b[31mFailed to spawn ${shellPath}: ${detail}\x1b[0m\r\n`,
      );
    }
  };

  // Standard macOS terminal keyboard shortcuts (Cmd+F, Cmd+C on selection, Cmd+K, Zoom).
  keymap.bind("mod+f", () => {
    if (controller.searchOpen()) {
      controller.closeSearch();
    } else {
      controller.openSearch();
    }
  });
  keymap.bind("mod+k", () => {
    controller.clearScrollback();
    showToast("Scrollback cleared");
  });
  keymap.bind("mod+plus", () => {
    controller.zoomIn();
  });
  keymap.bind("mod+minus", () => {
    controller.zoomOut();
  });
  keymap.bind("mod+0", () => {
    controller.resetZoom();
  });
  keymap.bind("mod+c", () => {
    const selected = controller.selection();
    if (selected.length > 0) {
      void Clipboard.writeText(selected);
      showToast(`Copied ${selected.length} chars`);
    }
  });

  cleanup(() => {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    stopPty();
  });

  // Start the live macOS login shell immediately; controller buffers early output until mount.
  spawnLoginShell(false);
  if (initialCommand.length > 0 && pty) {
    const cmdBytes = encodeUtf8(`${initialCommand}\n`);
    setTimeout(() => {
      pty?.write(cmdBytes);
    }, 350);
  }

  const toggleCrt = () => {
    const next = !crtEnabled();
    crtEnabled.set(next);
    controller.setPostProcessShader(next ? "crt" : null);
    if (next && controller.renderer() === "canvas") {
      controller.setRenderer("auto");
      refreshBackendLabel();
    }
    showToast(next ? "CRT Shader: ON (Metal WGSL)" : "CRT Shader: OFF");
  };

  const toggleRenderer = () => {
    const next = controller.renderer() === "canvas" ? "auto" : "canvas";
    controller.setRenderer(next);
    if (next === "canvas" && crtEnabled()) {
      crtEnabled.set(false);
      controller.setPostProcessShader(null);
    }
    setTimeout(refreshBackendLabel, 20);
  };

  const shortBackend = () => {
    const b = activeBackendLabel();
    if (b.includes("metal")) return "Metal GPU";
    if (b.includes("canvas")) return "Canvas";
    return b || "Auto";
  };

  const displayTitle = () => controller.title() || defaultShellName;
  const displayPwd = () => formatPwd(controller.pwd(), homeDir);

  return (
    <View
      testID="app-root"
      style={{
        flex: 1,
        backgroundColor: palette().background,
      }}
    >
      {/* Sleek macOS Terminal Top Bar */}
      <View
        testID="top-bar"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderBottomWidth: 1,
          borderColor: palette().border,
          backgroundColor: palette().surface,
        }}
      >
        {/* Left: Live shell indicator, title, CWD, grid size, backend badge */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            flexShrink: 1,
          }}
        >
          <View
            testID="shell-status-dot"
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: shellAlive()
                ? palette().success
                : palette().warning,
            }}
          />

          <Text
            testID="terminal-title"
            style={{
              fontSize: 12,
              fontWeight: "bold",
              color: palette().foreground,
              numberOfLines: 1,
            }}
          >
            {displayTitle()}
          </Text>

          <If when={displayPwd().length > 0}>
            <View
              testID="terminal-pwd-badge"
              style={{
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: 4,
                backgroundColor: palette().surfaceElevated,
                borderWidth: 1,
                borderColor: palette().border,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  color: palette().muted,
                  numberOfLines: 1,
                }}
              >
                {displayPwd()}
              </Text>
            </View>
          </If>

          <Text
            testID="terminal-grid-size"
            style={{ fontSize: 11, color: palette().muted }}
          >
            {`${controller.size().cols}×${controller.size().rows}`}
          </Text>

          <Button
            testID="btn-backend-toggle"
            onPress={toggleRenderer}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().accent }}>
              {`${Ghostty.backend()} · ${shortBackend()}`}
            </Text>
          </Button>

          <If when={toastMessage().length > 0}>
            <Text
              testID="toast-label"
              style={{
                fontSize: 11,
                color: palette().success,
                numberOfLines: 1,
              }}
            >
              {toastMessage()}
            </Text>
          </If>
        </View>

        {/* Right: Compact Theme Pills, Ligatures, CRT, Search, Font -/+, New Shell */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
          }}
        >
          {THEME_OPTIONS.map((opt) => {
            const active = () => controller.theme() === opt.id;
            return (
              <Button
                testID={`theme-${opt.id}`}
                selected={active()}
                onPress={() => {
                  controller.setTheme(opt.id);
                  controller.focus();
                }}
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 3,
                  borderRadius: 5,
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
                    fontWeight: active() ? "bold" : "normal",
                    color: active() ? palette().accent : palette().muted,
                  }}
                >
                  {opt.label}
                </Text>
              </Button>
            );
          })}

          <View
            style={{
              width: 1,
              height: 14,
              backgroundColor: palette().border,
              marginHorizontal: 2,
            }}
          />

          <Button
            testID="btn-ligatures"
            selected={controller.ligatures()}
            onPress={() => {
              const next = !controller.ligatures();
              controller.setLigatures(next);
              controller.focus();
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: controller.ligatures()
                ? palette().accent
                : palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                color: controller.ligatures()
                  ? palette().accent
                  : palette().muted,
              }}
            >
              Lig
            </Text>
          </Button>

          <Button
            testID="btn-crt"
            selected={crtEnabled()}
            onPress={() => {
              toggleCrt();
              controller.focus();
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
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
                color: crtEnabled() ? palette().accentText : palette().muted,
              }}
            >
              CRT
            </Text>
          </Button>

          <Button
            testID="btn-search"
            selected={controller.searchOpen()}
            onPress={() => {
              if (controller.searchOpen()) {
                controller.closeSearch();
              } else {
                controller.openSearch();
              }
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: controller.searchOpen()
                ? palette().accent
                : palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                color: controller.searchOpen()
                  ? palette().accent
                  : palette().foreground,
              }}
            >
              ⌘F
            </Text>
          </Button>

          <Button
            testID="btn-font-minus"
            onPress={() => {
              controller.zoomOut();
              controller.focus();
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().foreground }}>
              A-
            </Text>
          </Button>

          <Button
            testID="btn-font-plus"
            onPress={() => {
              controller.zoomIn();
              controller.focus();
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: palette().border,
              backgroundColor: palette().surfaceElevated,
            }}
          >
            <Text style={{ fontSize: 10, color: palette().foreground }}>
              A+
            </Text>
          </Button>

          <Button
            testID="btn-restart-shell"
            onPress={() => {
              spawnLoginShell(true);
              showToast(`Restarted ${defaultShellName}`);
            }}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: shellExited() ? palette().accent : palette().border,
              backgroundColor: shellExited()
                ? palette().accent
                : palette().surfaceElevated,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                fontWeight: "bold",
                color: shellExited()
                  ? palette().accentText
                  : palette().foreground,
              }}
            >
              New Shell
            </Text>
          </Button>
        </View>
      </View>

      {/* Full-Bleed Real-TTY Ghostty Terminal */}
      <GhosttyTerminal
        testID="ghostty-terminal"
        controller={controller}
        ref={(ref) => {
          ref.focus();
          setTimeout(() => {
            controller.focus();
            refreshBackendLabel();
          }, 50);
        }}
        fontFamily="JetBrains Mono, SF Mono, Menlo, Monaco, monospace"
        cursorStyle="block"
        cursorBlink
        macosOptionAsAlt="left"
        mouseReporting
        autoDetectLinks
        clipboardWrite
        clipboardRead
        showSearchBar
        showStatusBar
        showContextMenu
        accessibilityLabel="Ghostty NSH macOS Terminal"
        onData={(e) => {
          if (shellExited()) {
            if (e.data === "\r" || e.data === "\n") {
              spawnLoginShell(true);
            }
            return;
          }
          const current = pty;
          if (!current) return;
          const bytes = encodeUtf8(e.data);
          if (bytes.byteLength > 0) {
            current.write(bytes);
          }
        }}
        onResize={(e) => {
          latestCols = e.cols;
          latestRows = e.rows;
          pty?.resize(e.cols, e.rows);
        }}
        onClipboardWrite={(e) => {
          void Clipboard.writeText(e.text);
        }}
        onClipboardRead={() => {
          void Clipboard.readText().then((text) => {
            controller.replyClipboardRead(text);
          });
        }}
        onCopy={(text) => {
          void Clipboard.writeText(text);
          showToast(`Copied ${text.length} chars`);
        }}
        onPasteRequest={() => {
          void Clipboard.readText().then((text) => {
            if (text.length > 0) {
              controller.paste(text);
            }
          });
        }}
        onHyperlinkClick={(e) => {
          if (
            e.url.startsWith("http://") ||
            e.url.startsWith("https://") ||
            e.url.startsWith("mailto:")
          ) {
            void openUrl(e.url);
          } else {
            showToast(`Link: ${e.url}`);
          }
        }}
        style={{ flex: 1 }}
      />
    </View>
  );
}

mount(App);
