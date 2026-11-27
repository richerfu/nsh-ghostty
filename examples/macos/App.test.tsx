import { describe, expect, open, test } from "nsh/test";
import { Ghostty } from "nsh-ghostty";
import { GhosttyPty } from "nsh-ghostty/native";
import { MacHost } from "nsh-ghostty-macos/native";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function encodeAsciiUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text);
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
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

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder().decode(bytes);
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

describe("nsh-ghostty macOS real-TTY app", () => {
  test("reports native libghostty-vt + pty capability and valid macOS host env", () => {
    const caps = Ghostty.capabilities() as Record<string, unknown>;
    expect(caps.vtBackend).toBe("libghostty-vt");
    expect(caps.pty).toBe(true);
    expect(MacHost.defaultShell().length).toBeGreaterThan(0);
    expect(MacHost.homeDir().length).toBeGreaterThan(0);
  });

  test("spawns real PTY, executes echo NSH_MACOS_TTY_OK, handles resize and UTF-8, and shuts down cleanly", async () => {
    const pty = GhosttyPty.spawn(
      "/bin/sh",
      [
        "-c",
        "printf 'NSH_MACOS_TTY_OK\\n'; read line; printf 'ECHO:%s\\n' \"$line\"",
      ],
      80,
      24,
      MacHost.homeDir(),
    );

    pty.resize(110, 32);

    let output = "";
    let sentReply = false;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const chunk = pty.read();
      if (chunk.byteLength > 0) {
        output += decodeUtf8(chunk);
        if (!sentReply && output.includes("NSH_MACOS_TTY_OK")) {
          sentReply = true;
          pty.write(encodeAsciiUtf8("你好-macOS\n"));
        }
        if (output.includes("ECHO:你好-macOS")) {
          break;
        }
      }
      await sleep(15);
    }

    pty.kill();
    expect(output).toContain("NSH_MACOS_TTY_OK");
    expect(output).toContain("ECHO:你好-macOS");
    expect(pty.isAlive()).toBe(false);
  });

  test("mounts macOS terminal app, toggles theme/CRT/search/restart, and cleans up", async () => {
    const app = await open("./App.tsx", { width: 1080, height: 700 });

    await app.waitFor("id:app-root");
    await app.waitFor("id:top-bar");
    await app.waitFor("id:ghostty-terminal");
    await app.waitFor("id:btn-restart-shell");

    // Toggle theme, CRT shader, search bar, font zoom, and restart shell cleanly.
    await app.press("id:theme-catppuccin-mocha");
    await app.waitUntil(() => app.texts().includes("Catppuccin Mocha"));

    await app.press("id:btn-crt");
    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("CRT Shader: ON")),
    );
    await app.press("id:btn-crt");
    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("CRT Shader: OFF")),
    );

    await app.press("id:btn-search");
    await app.waitFor("id:terminal-search-bar");
    await app.press("id:btn-search");
    await app.waitFor("id:terminal-search-bar", { state: "gone" });

    expect(app.texts()).toContain("13pt");
    await app.press("id:btn-font-plus");
    await app.waitUntil(() => app.texts().includes("14pt"));
    await app.press("id:btn-font-minus");
    await app.waitUntil(() => app.texts().includes("13pt"));

    await app.press("id:btn-restart-shell");
    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("Restarted")),
    );
    expect(app.shows("id:ghostty-terminal")).toBe(true);
  });
});
