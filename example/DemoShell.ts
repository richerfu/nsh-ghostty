/**
 * Interactive simulated terminal shell written in pure TypeScript.
 *
 * Needs no OS PTY so the example app works identically across macOS, iOS,
 * Windows, Linux, Android, web (`wasm32`), and headless `nsh test` runs.
 */

export interface DemoShellIO {
  /** Writes VT output to the attached terminal. */
  write(data: string): void;
  /** Optional terminal snapshot capture callback. */
  snapshot?: () => Promise<Uint8Array>;
  /** Optional terminal snapshot restore callback. */
  restoreSnapshot?: (data: Uint8Array) => Promise<boolean>;
  /** Optional backend banner label (e.g. `"libghostty-vt 1.0.1"`). */
  backendInfo?: () => string;
}

const ESC = "\x1b";
const BEL = "\x07";
const CSI = `${ESC}[`;
const OSC = `${ESC}]`;

const RESET = `${CSI}0m`;
const BOLD = `${CSI}1m`;
const FAINT = `${CSI}2m`;
const ITALIC = `${CSI}3m`;
const INVERSE = `${CSI}7m`;
const STRIKE = `${CSI}9m`;
const OVERLINE = `${CSI}53m`;

const FG_CYAN = `${CSI}36m`;
const FG_GREEN = `${CSI}32m`;
const FG_YELLOW = `${CSI}33m`;
const FG_MAGENTA = `${CSI}35m`;
const FG_BLUE = `${CSI}34m`;
const FG_RED = `${CSI}31m`;
const FG_GRAY = `${CSI}90m`;

const DEFAULT_PWD = "/workspace/nsh-ghostty";

export class DemoShell {
  private readonly io: DemoShellIO;
  private line = "";
  private history: string[] = [];
  private historyIndex = -1;
  private altScreen = false;
  private pwd = DEFAULT_PWD;
  private savedSnapshot: Uint8Array | null = null;
  private pasteBuffer: string | null = null;

  constructor(io: DemoShellIO) {
    this.io = io;
  }

  /** Prints the welcome banner, sets initial OSC title/pwd, and shows the prompt. */
  start(): void {
    this.line = "";
    this.altScreen = false;
    this.pwd = DEFAULT_PWD;
    this.emitTitle("nsh-ghostty");
    this.emitPwd(this.pwd);

    const backend = this.io.backendInfo ? this.io.backendInfo() : "libghostty-vt";
    this.writeln("");
    this.writeln(
      `  ${BOLD}${FG_CYAN}👻 nsh-ghostty${RESET} ${FG_GRAY}—${RESET} ${BOLD}Ghostty VT Terminal for Native Shell${RESET}`,
    );
    this.writeln(`  ${FG_GRAY}Engine: ${RESET}${FG_GREEN}${backend}${RESET}`);
    this.writeln(
      `  ${FG_GRAY}Type ${RESET}${FG_YELLOW}help${RESET}${FG_GRAY} or click a toolbar demo (` +
        `${FG_CYAN}colors${RESET}${FG_GRAY}, ${FG_CYAN}cjk${RESET}${FG_GRAY}, ${FG_CYAN}osc${RESET}${FG_GRAY}, ${FG_CYAN}alt${RESET}${FG_GRAY}, ${FG_CYAN}scroll${RESET}${FG_GRAY}, ${FG_CYAN}snapshot${RESET}${FG_GRAY}).${RESET}`,
    );
    this.writeln("");
    this.prompt();
  }

  /** Programmatically echoes and runs a command line as if the user typed it. */
  runCommand(commandLine: string): void {
    const trimmed = commandLine.trim();
    if (this.altScreen) {
      this.exitAltScreen();
    }
    this.line = trimmed;
    this.io.write(`${trimmed}\r\n`);
    if (trimmed.length > 0) {
      this.history.push(trimmed);
      this.historyIndex = this.history.length;
    }
    this.line = "";
    this.execute(trimmed);
  }

  /** Processes raw keyboard / paste data arriving from `onData`. */
  receive(data: string): void {
    if (!data) return;

    // Handle bracketed paste markers (`\x1b[200~ ... \x1b[201~`).
    let chunk = data;
    if (chunk.includes(`${CSI}200~`)) {
      chunk = chunk.replace(`${CSI}200~`, "");
      this.pasteBuffer = "";
    }
    if (this.pasteBuffer !== null) {
      const endIdx = chunk.indexOf(`${CSI}201~`);
      if (endIdx >= 0) {
        this.pasteBuffer += chunk.slice(0, endIdx);
        const pasted = this.pasteBuffer.replace(/\r?\n/g, " ");
        this.pasteBuffer = null;
        this.insertText(pasted);
        const tail = chunk.slice(endIdx + `${CSI}201~`.length);
        if (tail) this.receive(tail);
        return;
      }
      this.pasteBuffer += chunk;
      return;
    }

    // Alternate screen interactive TUI mode: q / Esc / Ctrl+C exits cleanly.
    if (this.altScreen) {
      if (chunk === "q" || chunk === "Q" || chunk === ESC || chunk === "\x03") {
        this.exitAltScreen();
      }
      return;
    }

    // Handle escape sequences (Up / Down arrows for command history).
    if (chunk === `${CSI}A` || chunk === `${ESC}OA`) {
      this.navigateHistory(-1);
      return;
    }
    if (chunk === `${CSI}B` || chunk === `${ESC}OB`) {
      this.navigateHistory(1);
      return;
    }
    if (chunk.startsWith(ESC)) {
      // Ignore unhandled CSI / OSC / reply sequences cleanly.
      return;
    }

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      const code = ch.charCodeAt(0);

      if (ch === "\r" || ch === "\n") {
        const cmd = this.line.trim();
        this.io.write("\r\n");
        if (cmd.length > 0) {
          this.history.push(cmd);
          this.historyIndex = this.history.length;
        }
        this.line = "";
        this.execute(cmd);
      } else if (code === 0x7f || code === 0x08) {
        // Backspace
        if (this.line.length > 0) {
          const chars = Array.from(this.line);
          chars.pop();
          this.line = chars.join("");
          this.redrawLine();
        }
      } else if (code === 0x03) {
        // Ctrl+C
        this.line = "";
        this.io.write("^C\r\n");
        this.prompt();
      } else if (code === 0x0c) {
        // Ctrl+L
        this.io.write(`${CSI}2J${CSI}H`);
        this.prompt();
        this.io.write(this.line);
      } else if (code >= 0x20) {
        // Consume full surrogate pair if present.
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < chunk.length) {
          const pair = ch + chunk[i + 1];
          i += 1;
          this.insertText(pair);
        } else {
          this.insertText(ch);
        }
      }
    }
  }

  private insertText(text: string): void {
    if (!text) return;
    this.line += text;
    this.io.write(text);
  }

  private navigateHistory(delta: number): void {
    if (this.history.length === 0) return;
    const next = Math.max(0, Math.min(this.history.length, this.historyIndex + delta));
    this.historyIndex = next;
    this.line = next < this.history.length ? this.history[next] : "";
    this.redrawLine();
  }

  private redrawLine(): void {
    this.io.write(`\r${CSI}2K`);
    this.prompt();
    this.io.write(this.line);
  }

  private execute(cmdLine: string): void {
    if (!cmdLine) {
      this.prompt();
      return;
    }

    const spaceIdx = cmdLine.indexOf(" ");
    const cmd = (spaceIdx >= 0 ? cmdLine.slice(0, spaceIdx) : cmdLine).toLowerCase();
    const arg = spaceIdx >= 0 ? cmdLine.slice(spaceIdx + 1) : "";

    switch (cmd) {
      case "help":
        this.cmdHelp();
        this.prompt();
        break;
      case "colors":
        this.cmdColors();
        this.prompt();
        break;
      case "cjk":
        this.cmdCjk();
        this.prompt();
        break;
      case "osc":
        this.cmdOsc();
        this.prompt();
        break;
      case "alt":
        this.cmdAlt();
        break;
      case "scroll":
        this.cmdScroll();
        this.prompt();
        break;
      case "long":
        this.cmdLong();
        this.prompt();
        break;
      case "stress":
        this.cmdStress();
        this.prompt();
        break;
      case "snapshot":
        void this.cmdSnapshot(arg);
        break;
      case "echo":
        this.writeln(arg);
        this.prompt();
        break;
      case "clear":
        this.io.write(`${CSI}2J${CSI}H`);
        this.prompt();
        break;
      default:
        this.writeln(`${FG_RED}Unknown command:${RESET} ${cmd} ${FG_GRAY}(try "help")${RESET}`);
        this.prompt();
        break;
    }
  }

  private cmdHelp(): void {
    this.writeln(`${BOLD}Available commands:${RESET}`);
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["help", "Show this command reference"],
      ["colors", "16/256/24-bit RGB gradients + 5 underline styles + SGR attrs"],
      ["cjk", "CJK wide glyphs, combining diacritics, and emoji ZWJ sequences"],
      ["osc", "OSC 2 title, OSC 7 pwd, OSC 8 hyperlink, OSC 9;4 progress, OSC 9 & 52"],
      ["alt", "Enter alternate screen (?1049h) TUI box (press q to return)"],
      ["scroll", "Emit 200 numbered lines with searchable markers"],
      ["long", "Emit a 10,000+ char ultra-long wrapped line (ASCII + RGB + CJK)"],
      ["stress", "Emit 2,000 styled log lines to stress scrollback & O(viewport) rendering"],
      ["snapshot", "Capture & restore a binary VT state snapshot"],
      ["echo <text>", "Echo text back to the terminal"],
      ["clear", "Clear the visible screen"],
    ];
    for (const [name, desc] of rows) {
      this.writeln(`  ${FG_CYAN}${name.padEnd(13)}${RESET} ${desc}`);
    }
  }

  private cmdColors(): void {
    this.writeln(`${BOLD}16 ANSI Colors:${RESET}`);
    let normal = "  ";
    let bright = "  ";
    for (let i = 0; i < 8; i++) {
      normal += `${CSI}4${i}m   ${RESET}`;
      bright += `${CSI}10${i}m   ${RESET}`;
    }
    this.writeln(`${normal}  ${bright}`);

    this.writeln(`${BOLD}256-Color Ramp:${RESET}`);
    let ramp = "  ";
    for (let c = 16; c < 52; c++) {
      ramp += `${CSI}48;5;${c}m ${RESET}`;
    }
    this.writeln(ramp);

    this.writeln(`${BOLD}24-bit TrueColor Gradient:${RESET}`);
    let rgb = "  ";
    for (let i = 0; i < 48; i++) {
      const r = Math.round(127 + 127 * Math.sin(i * 0.14));
      const g = Math.round(127 + 127 * Math.sin(i * 0.14 + 2.1));
      const b = Math.round(127 + 127 * Math.sin(i * 0.14 + 4.2));
      rgb += `${CSI}48;2;${r};${g};${b}m ${RESET}`;
    }
    this.writeln(rgb);

    this.writeln(`${BOLD}Text Attributes & All 5 Underline Styles:${RESET}`);
    this.writeln(
      `  ${BOLD}Bold${RESET}  ${FAINT}Faint${RESET}  ${ITALIC}Italic${RESET}  ${INVERSE} Inverse ${RESET}  ${STRIKE}Strikethrough${RESET}  ${OVERLINE}Overline${RESET}`,
    );
    this.writeln(
      `  ${CSI}4:1mSingle${RESET}  ` +
        `${CSI}4:2;58:2::97:175:239mDouble${RESET}  ` +
        `${CSI}4:3;58:2::247:118:142mCurly${RESET}  ` +
        `${CSI}4:4;58:2::224:175:104mDotted${RESET}  ` +
        `${CSI}4:5;58:2::158:206:106mDashed${RESET}`,
    );
  }

  private cmdCjk(): void {
    this.writeln(`${BOLD}Wide Glyphs, Grapheme Clusters & Emoji ZWJ:${RESET}`);
    this.writeln("  ┌────────────────────────────────────────────────────────┐");
    this.writeln("  │ 中文: 你好世界 — Ghostty 终端宽字符对齐测试            │");
    this.writeln("  │ 日本語: こんにちは世界・カタカナ・漢字表示             │");
    this.writeln("  │ 한국어: 안녕하세요 네이티브 터미널 렌더링              │");
    this.writeln("  │ Combining: cafe\u0301  re\u0301sume\u0301  n\u0303  a\u030a                         │");
    this.writeln("  │ Emoji ZWJ: 👻 🚀 🦀 👨‍👩‍👧‍👦 👩‍💻 🏳️‍🌈                         │");
    this.writeln("  └────────────────────────────────────────────────────────┘");
  }

  private cmdOsc(): void {
    this.pwd = "/workspace/nsh-ghostty/osc-demo";
    // OSC 2: title
    this.emitTitle("nsh-ghostty — OSC Demo");
    // OSC 7: pwd
    this.emitPwd(this.pwd);
    // OSC 9;4: progress (state=1 normal, 72%)
    this.io.write(`${OSC}9;4;1;72${BEL}`);
    // OSC 9: notification
    this.io.write(`${OSC}9;Build Complete:All 128 VT checks passed${BEL}`);
    // OSC 52: clipboard write ("nsh-ghostty" in base64)
    this.io.write(`${OSC}52;c;bnNoLWdob3N0dHk=${BEL}`);
    // BEL
    this.io.write(BEL);

    this.writeln(`${BOLD}Emitted OSC Sequences:${RESET}`);
    this.writeln(`  ${FG_GREEN}✓${RESET} OSC 2   Title → ${FG_CYAN}nsh-ghostty — OSC Demo${RESET}`);
    this.writeln(`  ${FG_GREEN}✓${RESET} OSC 7   PWD   → ${FG_CYAN}${this.pwd}${RESET}`);
    this.writeln(
      `  ${FG_GREEN}✓${RESET} OSC 8   Link  → ${OSC}8;;https://ghostty.org${BEL}${CSI}4:1m${FG_BLUE}https://ghostty.org${RESET}${OSC}8;;${BEL} ${FG_GRAY}(Cmd/Ctrl+click)${RESET}`,
    );
    this.writeln(`  ${FG_GREEN}✓${RESET} OSC 9;4 Progress → ${FG_YELLOW}normal 72%${RESET}`);
    this.writeln(`  ${FG_GREEN}✓${RESET} OSC 9   Notification → ${FG_MAGENTA}Build Complete${RESET}`);
    this.writeln(`  ${FG_GREEN}✓${RESET} OSC 52  Clipboard → ${FG_GREEN}nsh-ghostty${RESET}`);
  }

  private cmdAlt(): void {
    this.altScreen = true;
    this.io.write(`${CSI}?1049h${CSI}2J${CSI}H`);
    this.writeln("");
    this.writeln(`  ${BOLD}${FG_CYAN}╭────────────────────────────────────────────────────╮${RESET}`);
    this.writeln(`  ${BOLD}${FG_CYAN}│${RESET}   ${BOLD}Alternate Screen Buffer (?1049h) Interactive TUI${RESET}   ${BOLD}${FG_CYAN}│${RESET}`);
    this.writeln(`  ${BOLD}${FG_CYAN}├────────────────────────────────────────────────────┤${RESET}`);
    this.writeln(`  ${BOLD}${FG_CYAN}│${RESET}   Primary screen & scrollback are preserved.       ${BOLD}${FG_CYAN}│${RESET}`);
    this.writeln(`  ${BOLD}${FG_CYAN}│${RESET}   Press ${BOLD}${FG_YELLOW}q${RESET}, ${BOLD}${FG_YELLOW}Esc${RESET}, or ${BOLD}${FG_YELLOW}Ctrl+C${RESET} to return cleanly.       ${BOLD}${FG_CYAN}│${RESET}`);
    this.writeln(`  ${BOLD}${FG_CYAN}╰────────────────────────────────────────────────────╯${RESET}`);
  }

  private exitAltScreen(): void {
    this.altScreen = false;
    this.io.write(`${CSI}?1049l`);
    this.writeln(`${FG_GREEN}✓ Returned from alternate screen.${RESET}`);
    this.prompt();
  }

  private cmdScroll(): void {
    for (let i = 1; i <= 200; i++) {
      const num = String(i).padStart(3, "0");
      const marker =
        i === 42 || i === 128 || i === 185
          ? ` ${BOLD}${FG_YELLOW}[MARKER: needle]${RESET}`
          : "";
      const tone = i % 2 === 0 ? FG_GRAY : "";
      this.writeln(`${tone}LINE ${num}${RESET}  Ghostty VT scrollback stream entry #${i}${marker}`);
    }
    this.writeln(
      `${FG_GREEN}✓ Generated 200 lines.${RESET} Open Search and search for ${FG_YELLOW}needle${RESET} (3 matches).`,
    );
  }

  private cmdLong(): void {
    // Build a single continuous 10,000+ character wrapped line mixing ASCII, 24-bit ANSI spans, and CJK.
    const parts: string[] = [`${BOLD}${FG_CYAN}[LONG_LINE_START]${RESET} `];
    const segment = "ghostty-vt-ultra-long-line-wrap-reflow-测试-";
    const repeats = 240; // ~10,560 characters on one logical line
    for (let i = 0; i < repeats; i++) {
      if (i % 24 === 0) {
        const r = (i * 19) % 256;
        const g = (80 + i * 11) % 256;
        const b = (160 + i * 7) % 256;
        parts.push(`${CSI}38;2;${r};${g};${b}m`);
      }
      parts.push(segment);
    }
    parts.push(`${RESET} ${BOLD}${FG_YELLOW}[LONG_LINE_END]${RESET}`);
    this.writeln(parts.join(""));
    this.writeln(
      `${FG_GREEN}✓ Emitted 10,500+ char single logical line.${RESET} Resize window to test reflow or search ${FG_YELLOW}LONG_LINE_END${RESET}.`,
    );
  }

  private cmdStress(): void {
    const levels = [
      `${FG_GRAY}DEBUG${RESET}`,
      `${FG_GREEN}INFO ${RESET}`,
      `${FG_YELLOW}WARN ${RESET}`,
      `${FG_CYAN}TRACE${RESET}`,
    ];
    const total = 2000;
    const chunks: string[] = [];
    for (let i = 1; i <= total; i++) {
      const num = String(i).padStart(4, "0");
      const lvl = levels[i % levels.length];
      let marker = "";
      if (i === 1) marker = ` ${BOLD}${FG_CYAN}[STRESS_START]${RESET}`;
      else if (i === 1000) marker = ` ${BOLD}${FG_YELLOW}[STRESS_MID]${RESET}`;
      else if (i === total) marker = ` ${BOLD}${FG_GREEN}[STRESS_END]${RESET}`;
      chunks.push(
        `${FG_GRAY}2026-11-24T12:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.${String((i * 13) % 1000).padStart(3, "0")}Z${RESET} [${lvl}] #${num} frame_budget=8.33ms viewport=O(rows*cols)${marker}\r\n`,
      );
    }
    this.io.write(chunks.join(""));
    this.writeln(
      `${FG_GREEN}✓ Streamed ${total} log lines.${RESET} Search ${FG_YELLOW}STRESS_MID${RESET} or ${FG_YELLOW}STRESS_END${RESET} to verify instant scrollback search.`,
    );
  }

  private async cmdSnapshot(arg: string): Promise<void> {
    if (!this.io.snapshot || !this.io.restoreSnapshot) {
      this.writeln(`${FG_YELLOW}Snapshot API is only available in Ghostty Canvas mode.${RESET}`);
      this.prompt();
      return;
    }

    const mode = arg.trim().toLowerCase();
    if (mode === "restore") {
      if (!this.savedSnapshot) {
        this.writeln(`${FG_YELLOW}No snapshot saved yet. Run "snapshot" first.${RESET}`);
        this.prompt();
        return;
      }
      const ok = await this.io.restoreSnapshot(this.savedSnapshot);
      this.writeln(
        ok
          ? `${FG_GREEN}✓ Restored snapshot (${this.savedSnapshot.byteLength} bytes).${RESET}`
          : `${FG_RED}✗ Failed to restore snapshot.${RESET}`,
      );
      this.prompt();
      return;
    }

    const bytes = await this.io.snapshot();
    this.savedSnapshot = bytes;
    this.writeln(`${FG_GREEN}✓ Captured VT snapshot (${bytes.byteLength} bytes).${RESET}`);
    this.writeln(`  Testing roundtrip restore…`);
    const ok = await this.io.restoreSnapshot(bytes);
    this.writeln(
      ok
        ? `${FG_GREEN}✓ Snapshot restore roundtrip succeeded (${bytes.byteLength} bytes).${RESET}`
        : `${FG_RED}✗ Snapshot restore returned false.${RESET}`,
    );
    this.prompt();
  }

  private emitTitle(title: string): void {
    this.io.write(`${OSC}2;${title}${BEL}`);
  }

  private emitPwd(path: string): void {
    this.io.write(`${OSC}7;file://localhost${path}${BEL}`);
  }

  private prompt(): void {
    this.io.write(`${FG_GREEN}ghostty${RESET}:${FG_BLUE}~/nsh-ghostty${RESET}$ `);
  }

  private writeln(line: string): void {
    this.io.write(`${line}\r\n`);
  }
}
