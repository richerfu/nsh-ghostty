#!/usr/bin/env node
/**
 * Copies a developer's local DevEco Studio `signingConfigs` block from an
 * existing HarmonyOS project's `build-profile.json5` into the generated
 * gitignored `.nsh/harmonyos/project/` directory, and optionally aligns
 * `AppScope/app.json5`'s `bundleName` with the signing profile's `.p7b`.
 *
 * Credentials stay strictly inside the gitignored `.nsh/` build directory and
 * are never committed to version control.
 *
 * Usage:
 *   node scripts/apply-local-signing.mjs --from /path/to/existing/build-profile.json5 [--project .nsh/harmonyos/project] [--bundle <bundleName>]
 */

import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = { from: "", project: ".nsh/harmonyos/project", bundle: "" };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--from" && argv[i + 1]) args.from = argv[++i];
    else if (a === "--project" && argv[i + 1]) args.project = argv[++i];
    else if (a === "--bundle" && argv[i + 1]) args.bundle = argv[++i];
    else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node scripts/apply-local-signing.mjs --from <build-profile.json5> [--project .nsh/harmonyos/project] [--bundle <id>]",
      );
      process.exit(0);
    }
  }
  if (!args.from) {
    console.error("error: --from <existing-build-profile.json5> is required");
    process.exit(1);
  }
  return args;
}

function extractBalancedArray(text, key) {
  const idx = text.indexOf(`"${key}"`);
  if (idx < 0) return null;
  const open = text.indexOf("[", idx);
  if (open < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return { start: open, end: i + 1, raw: text.slice(open, i + 1) };
    }
  }
  return null;
}

function extractBundleFromP7b(p7bPath) {
  if (!p7bPath || !fs.existsSync(p7bPath)) return "";
  const raw = fs.readFileSync(p7bPath).toString("latin1");
  const m = raw.match(/"bundle-name"\s*:\s*"([^"]+)"/);
  return m ? m[1] : "";
}

const args = parseArgs(process.argv);
const srcProfile = fs.readFileSync(args.from, "utf8");
const srcConfigs = extractBalancedArray(srcProfile, "signingConfigs");
if (!srcConfigs) {
  console.error(`error: no signingConfigs array found in ${args.from}`);
  process.exit(1);
}

const nameMatch = srcConfigs.raw.match(/"name"\s*:\s*"([^"]+)"/);
const configName = nameMatch ? nameMatch[1] : "default";
const p7bMatch = srcConfigs.raw.match(/"profile"\s*:\s*"([^"]+\.p7b)"/);
const profileBundle = args.bundle || (p7bMatch ? extractBundleFromP7b(p7bMatch[1]) : "");

const projectDir = path.resolve(args.project);
const targetProfilePath = path.join(projectDir, "build-profile.json5");
if (!fs.existsSync(targetProfilePath)) {
  console.error(
    `error: ${targetProfilePath} does not exist. Run \`nsh package --target harmonyos --no-hap\` first.`,
  );
  process.exit(1);
}

let dstProfile = fs.readFileSync(targetProfilePath, "utf8");
const dstConfigs = extractBalancedArray(dstProfile, "signingConfigs");
if (!dstConfigs) {
  console.error(`error: no signingConfigs slot found in ${targetProfilePath}`);
  process.exit(1);
}
dstProfile =
  dstProfile.slice(0, dstConfigs.start) + srcConfigs.raw + dstProfile.slice(dstConfigs.end);

if (!dstProfile.includes('"signingConfig":')) {
  dstProfile = dstProfile.replace(
    /("name"\s*:\s*"default"\s*,)/,
    `$1\n        "signingConfig": "${configName}",`,
  );
}
fs.writeFileSync(targetProfilePath, dstProfile, "utf8");
console.log(`✓ applied signingConfig "${configName}" to ${targetProfilePath}`);

if (profileBundle) {
  const appJson5Path = path.join(projectDir, "AppScope", "app.json5");
  if (fs.existsSync(appJson5Path)) {
    const appJson5 = fs.readFileSync(appJson5Path, "utf8");
    const updated = appJson5.replace(
      /("bundleName"\s*:\s*)"[^"]+"/,
      `$1"${profileBundle}"`,
    );
    fs.writeFileSync(appJson5Path, updated, "utf8");
    console.log(`✓ aligned AppScope/app.json5 bundleName -> ${profileBundle}`);
  }
}
