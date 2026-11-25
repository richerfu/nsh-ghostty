/**
 * Interactive simulated terminal shell written in pure TypeScript.
 *
 * Needs no OS PTY so the example app works identically across macOS, iOS,
 * Windows, Linux, Android, HarmonyOS, web (`wasm32`), and headless `nsh test` runs.
 * Emits OSC 133 semantic prompt markers (A/B/C/D) around every prompt and command.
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
const APC = `${ESC}_`;
const ST = `${ESC}\\`;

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

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Pure-JS base64 encoder (zero Node/DOM globals — works in QuickJS & Mini-Programs). */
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

/** Builds a crisp 16×16 RGBA gradient badge encoded as a Kitty Graphics Protocol APC sequence. */
function buildKittyDemoImageApc(): string {
  const w = 16;
  const h = 16;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const eye =
        (y >= 5 && y <= 7 && (x === 5 || x === 10)) ||
        (y === 11 && x >= 5 && x <= 10);
      if (border) {
        rgba[idx] = 122;
        rgba[idx + 1] = 162;
        rgba[idx + 2] = 247;
        rgba[idx + 3] = 255;
      } else if (eye) {
        rgba[idx] = 26;
        rgba[idx + 1] = 27;
        rgba[idx + 2] = 38;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = Math.round(90 + (x / w) * 150);
        rgba[idx + 1] = Math.round(140 + (y / h) * 90);
        rgba[idx + 2] = Math.round(240 - (x / w) * 80);
        rgba[idx + 3] = 255;
      }
    }
  }
  const b64 = toBase64(rgba);
  return `${APC}Ga=T,f=32,s=${w},v=${h},c=4,r=2;${b64}${ST}`;
}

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

  /** Prints the welcome banner, sets initial OSC title/pwd, and shows the OSC 133 prompt. */
  start(): void {
    this.line = "";
    this.altScreen = false;
    this.pwd = DEFAULT_PWD;
    this.emitTitle("nsh-ghostty");
    this.emitPwd(this.pwd);

    const backend = this.io.backendInfo ? this.io.backendInfo() : "libghostty-vt";
    this.writeln("");
    this.writeln(
      `  ${BOLD}${FG_CYAN}👻 nsh-ghostty${RESET} ${FG_GRAY}—${RESET} ${BOLD}Ghostty VT + 120Hz GPU Terminal for Native Shell${RESET}`,
    );
    this.writeln(`  ${FG_GRAY}Engine: ${RESET}${FG_GREEN}${backend}${RESET}`);
    this.writeln(
      `  ${FG_GRAY}Commands: ${RESET}${FG_CYAN}colors${RESET}${FG_GRAY}, ${FG_CYAN}emoji${RESET}${FG_GRAY}, ${FG_CYAN}ligatures${RESET}${FG_GRAY}, ${FG_CYAN}image${RESET}${FG_GRAY}, ${FG_CYAN}links${RESET}${FG_GRAY}, ${FG_CYAN}prompts${RESET}${FG_GRAY}, ${FG_CYAN}osc${RESET}${FG_GRAY}, ${FG_CYAN}cjk${RESET}${FG_GRAY}, ${FG_CYAN}alt${RESET}${FG_GRAY}, ${FG_CYAN}scroll${RESET}${FG_GRAY}, ${FG_CYAN}long${RESET}${FG_GRAY}, ${FG_CYAN}stress${RESET}`,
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
        if (this.line.length > 0) {
          const chars = Array.from(this.line);
          chars.pop();
          this.line = chars.join("");
          this.redrawLine();
        }
      } else if (code === 0x03) {
        this.line = "";
        this.io.write("^C\r\n");
        this.prompt();
      } else if (code === 0x0c) {
        this.io.write(`${CSI}2J${CSI}H`);
        this.prompt();
        this.io.write(this.line);
      } else if (code >= 0x20) {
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

    // OSC 133;C — command execution output start
    this.io.write(`${OSC}133;C${BEL}`);
    let exitCode = 0;

    switch (cmd) {
      case "help":
        this.cmdHelp();
        break;
      case "colors":
        this.cmdColors();
        break;
      case "emoji":
        this.cmdEmoji();
        break;
      case "ligatures":
        this.cmdLigatures();
        break;
      case "image":
        this.cmdImage();
        break;
      case "links":
        this.cmdLinks();
        break;
      case "prompts":
        this.cmdPrompts();
        break;
      case "cjk":
        this.cmdCjk();
        break;
      case "osc":
        this.cmdOsc();
        break;
      case "clipread":
        this.cmdClipRead();
        break;
      case "alt":
        this.cmdAlt();
        return;
      case "scroll":
        this.cmdScroll();
        break;
      case "long":
        this.cmdLong();
        break;
      case "stress":
        this.cmdStress();
        break;
      case "snapshot":
        void this.cmdSnapshot(arg);
        return;
      case "echo":
        this.writeln(arg);
        break;
      case "clear":
        this.io.write(`${CSI}2J${CSI}H`);
        break;
      default:
        exitCode = 127;
        this.writeln(`${FG_RED}Unknown command:${RESET} ${cmd} ${FG_GRAY}(try "help")${RESET}`);
        break;
    }

    // OSC 133;D;<exit> — command output finished
    this.io.write(`${OSC}133;D;${exitCode}${BEL}`);
    this.prompt();
  }

  private cmdHelp(): void {
    this.writeln(`${BOLD}Available commands:${RESET}`);
    const rows: ReadonlyArray<readonly [string, string]> = [
      ["help", "Show this command reference"],
      ["colors", "16/256/24-bit RGB gradients + 5 underline styles + SGR attrs"],
      ["emoji", "RGBA Color Emoji atlas & ZWJ sequence showcase (🎨🚀🔥)"],
      ["ligatures", "OpenType programming ligatures (-> => != === <= >= :: |>)"],
      ["image", "Kitty Graphics Protocol inline RGBA image (APC G)"],
      ["links", "OSC 8 hyperlinks + auto-detected URLs & file:line:col paths"],
      ["prompts", "Emit multiple OSC 133 semantic prompt/output blocks for jumping"],
      ["cjk", "CJK wide glyphs, combining diacritics, and emoji ZWJ sequences"],
      ["osc", "OSC 2 title, OSC 7 pwd, OSC 8 link, OSC 9;4 progress, OSC 9 & 52"],
      ["clipread", "Request clipboard read via OSC 52 ? query"],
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

  private cmdEmoji(): void {
    this.writeln(`${BOLD}Dual-Atlas Color Emoji (RGBA8) & ZWJ Sequences:${RESET}`);
    this.writeln("  🎨 Paint  🚀 Rocket  🔥 Fire  ✨ Sparkles  👻 Ghostty  🦀 Rust");
    this.writeln("  🌈 Prism  🎯 Target  ⚡ Bolt  🧪 Lab       📦 Package  🌍 Globe");
    this.writeln("  ZWJ: 👨‍👩‍👧‍👦  👩‍💻  🏳️‍🌈  🧑‍🚀");
  }

  private cmdLigatures(): void {
    this.writeln(`${BOLD}OpenType Programming Ligatures (swash ShapeContext):${RESET}`);
    this.writeln(
      `  ${FG_CYAN}Arrows:${RESET}      ->  <-  =>  <=  <->  ==>  <==  |>  <|`,
    );
    this.writeln(
      `  ${FG_GREEN}Comparisons:${RESET} ==  ===  !=  !==  <=  >=  <>  ~=`,
    );
    this.writeln(
      `  ${FG_YELLOW}Operators:${RESET}   ::  :::  ..  ...  &&  ||  ??  ?:  /* */  //`,
    );
    this.writeln(
      `  ${FG_MAGENTA}Sample:${RESET}      const ok = (x !== null) && (a >= b) => items |> map(f);`,
    );
  }

  private cmdImage(): void {
    this.writeln(`${BOLD}Kitty Graphics Protocol Inline Image (16×16 RGBA):${RESET}`);
    this.io.write("  ");
    this.io.write(buildKittyDemoImageApc());
    this.writeln("");
    this.writeln("");
    this.writeln(
      `  ${FG_GREEN}✓${RESET} Transmitted Kitty Graphics APC (${FG_CYAN}a=T,f=32,s=16,v=16,c=4,r=2${RESET}).`,
    );
  }

  private cmdLinks(): void {
    this.writeln(`${BOLD}Auto-Detected Links & OSC 8 Hyperlinks:${RESET}`);
    this.writeln(
      `  ${FG_GREEN}•${RESET} Auto URL:   https://github.com/richerfu/nsh-ghostty`,
    );
    this.writeln(
      `  ${FG_GREEN}•${RESET} Docs URL:   https://ghostty.org/docs/vt`,
    );
    this.writeln(
      `  ${FG_GREEN}•${RESET} File Path:  native/src/engine.rs:42:5`,
    );
    this.writeln(
      `  ${FG_GREEN}•${RESET} OSC 8 Link: ${OSC}8;;https://nsh.dev${BEL}${CSI}4:1m${FG_BLUE}Native Shell (nsh.dev)${RESET}${OSC}8;;${BEL}`,
    );
    this.writeln(
      `  ${FG_GRAY}Hover any URL or file path for underline feedback; Cmd/Ctrl+click to open.${RESET}`,
    );
  }

  private cmdPrompts(): void {
    const samples: ReadonlyArray<readonly [string, string]> = [
      ["cargo check --all-targets", "Finished dev profile in 0.42s (0 warnings)"],
      ["cargo test --test gpu", "test result: ok. 4 passed; 0 failed (Metal 2 draws/frame)"],
      ["nsh test example", "✓ 12 tests passed, 0 failed"],
    ];
    for (const [cmd, out] of samples) {
      this.writeln("");
      this.io.write(`${OSC}133;A${BEL}`);
      this.io.write(`${FG_GREEN}ghostty${RESET}:${FG_BLUE}~/nsh-ghostty${RESET}$ `);
      this.io.write(`${OSC}133;B${BEL}${cmd}\r\n`);
      this.io.write(`${OSC}133;C${BEL}`);
      this.writeln(`  ${FG_CYAN}→${RESET} ${out}`);
      this.io.write(`${OSC}133;D;0${BEL}`);
    }
    this.writeln(
      `${FG_GREEN}✓${RESET} Emitted 3 OSC 133 prompt blocks. Use ${FG_YELLOW}Prev ⌘↑${RESET} / ${FG_YELLOW}Next ⌘↓${RESET} to navigate.`,
    );
  }

  private cmdClipRead(): void {
    this.writeln(`${BOLD}Emitting OSC 52 Clipboard Read Query (?):${RESET}`);
    this.io.write(`${OSC}52;c;?${BEL}`);
  }

  private cmdCjk(): void {
    this.writeln(`${BOLD}Wide Glyphs, Grapheme Clusters & Emoji ZWJ:${RESET}`);
    this.writeln("  ┌────────────────────────────────────────────────────────┐");
    this.writeln("  │ 中文: 你好世界 — Ghostty 终端宽字符对齐测试            │");
    this.writeln("  │ 日本語: こんにちは世界・カタカナ・漢字表示             │");
    this.writeln("  │ 한국어: 안녕하세요 네이티브 터미널 렌더링              │");
    this.writeln("  │ Combining: cafe\u0301  re\u0301sume\u0301  n\u0303  a\u030a                         │");
    this.writeln("  │ Emoji ZWJ: 🎨 🚀 🔥 👻 🦀 👨‍👩‍👧‍👦 👩‍💻 🏳️‍🌈                  │");
    this.writeln("  └────────────────────────────────────────────────────────┘");
  }

  private cmdOsc(): void {
    this.pwd = "/workspace/nsh-ghostty/osc-demo";
    this.emitTitle("nsh-ghostty — OSC Demo");
    this.emitPwd(this.pwd);
    this.io.write(`${OSC}9;4;1;72${BEL}`);
    this.io.write(`${OSC}9;Build Complete:All 128 VT checks passed${BEL}`);
    this.io.write(`${OSC}52;c;bnNoLWdob3N0dHk=${BEL}`);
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
    this.io.write(`${OSC}133;D;0${BEL}`);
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
    const parts: string[] = [`${BOLD}${FG_CYAN}[LONG_LINE_START]${RESET} `];
    const segment = "ghostty-vt-ultra-long-line-wrap-reflow-测试-";
    const repeats = 240;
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
        `${FG_GRAY}2026-11-25T12:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.${String((i * 13) % 1000).padStart(3, "0")}Z${RESET} [${lvl}] #${num} frame_budget=8.33ms viewport=O(rows*cols)${marker}\r\n`,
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
      this.io.write(`${OSC}133;D;0${BEL}`);
      this.prompt();
      return;
    }

    const mode = arg.trim().toLowerCase();
    if (mode === "restore") {
      if (!this.savedSnapshot) {
        this.writeln(`${FG_YELLOW}No snapshot saved yet. Run "snapshot" first.${RESET}`);
        this.io.write(`${OSC}133;D;0${BEL}`);
        this.prompt();
        return;
      }
      const ok = await this.io.restoreSnapshot(this.savedSnapshot);
      this.writeln(
        ok
          ? `${FG_GREEN}✓ Restored snapshot (${this.savedSnapshot.byteLength} bytes).${RESET}`
          : `${FG_RED}✗ Failed to restore snapshot.${RESET}`,
      );
      this.io.write(`${OSC}133;D;0${BEL}`);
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
    this.io.write(`${OSC}133;D;0${BEL}`);
    this.prompt();
  }

  private emitTitle(title: string): void {
    this.io.write(`${OSC}2;${title}${BEL}`);
  }

  private emitPwd(path: string): void {
    this.io.write(`${OSC}7;file://localhost${path}${BEL}`);
  }

  private prompt(): void {
    // OSC 133;A (prompt start) -> prompt -> OSC 133;B (command input start)
    this.io.write(`${OSC}133;A${BEL}`);
    this.io.write(`${FG_GREEN}ghostty${RESET}:${FG_BLUE}~/nsh-ghostty${RESET}$ `);
    this.io.write(`${OSC}133;B${BEL}`);
  }

  private writeln(line: string): void {
    this.io.write(`${line}\r\n`);
  }
}
