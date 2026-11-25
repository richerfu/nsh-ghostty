#!/usr/bin/env node
/**
 * Reusable installer/compiler for the HarmonyOS 120Hz XComponent GPU surface
 * (`platforms/harmonyos/`).
 *
 * Compiles `c/nsh_ghostty_ohos_surface.c` with the OHOS NDK clang toolchain into
 * `<project>/entry/libs/arm64-v8a/libnsh_ghostty_ohos_surface.so`, stages
 * `ets/GhosttyGpuSurface.ets` + N-API TypeScript declarations, updates
 * `entry/oh-package.json5`, and registers `"nsh-ghostty.surface"` in `Index.ets`.
 *
 * Usage:
 *   node platforms/harmonyos/wire-gpu-surface.mjs --project /path/to/ohos-project [--ndk /path/to/openharmony-ndk]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  let projectDir = "";
  let ndkHome =
    process.env.OHOS_NDK_HOME ||
    "/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony";
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--project" && argv[i + 1]) {
      projectDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--ndk" && argv[i + 1]) {
      ndkHome = path.resolve(argv[++i]);
    } else if (argv[i] === "-h" || argv[i] === "--help") {
      console.log(
        "Usage: node platforms/harmonyos/wire-gpu-surface.mjs --project <ohos-project-dir> [--ndk <ohos-ndk-home>]",
      );
      process.exit(0);
    }
  }
  if (!projectDir) {
    console.error("ERROR: --project <ohos-project-dir> is required");
    process.exit(1);
  }
  return { projectDir, ndkHome };
}

function main() {
  const { projectDir, ndkHome } = parseArgs(process.argv);
  const clang = path.join(
    ndkHome,
    "native",
    "llvm",
    "bin",
    "aarch64-unknown-linux-ohos-clang",
  );
  const strip = path.join(ndkHome, "native", "llvm", "bin", "llvm-strip");
  const sysroot = path.join(ndkHome, "native", "sysroot");

  if (!fs.existsSync(clang)) {
    console.error(`ERROR: OHOS NDK clang not found at ${clang}`);
    process.exit(1);
  }
  if (!fs.existsSync(projectDir)) {
    console.error(`ERROR: HarmonyOS project not found at ${projectDir}`);
    process.exit(1);
  }

  const libsDir = path.join(projectDir, "entry", "libs", "arm64-v8a");
  fs.mkdirSync(libsDir, { recursive: true });
  const outSo = path.join(libsDir, "libnsh_ghostty_ohos_surface.so");
  const srcC = path.join(__dirname, "c", "nsh_ghostty_ohos_surface.c");

  execFileSync(
    clang,
    [
      "--sysroot",
      sysroot,
      "-shared",
      "-fPIC",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Wl,-soname,libnsh_ghostty_ohos_surface.so",
      srcC,
      "-o",
      outSo,
      "-lace_ndk.z",
      "-lace_napi.z",
      "-lnative_window",
      "-lhilog_ndk.z",
      "-lpthread",
      "-ldl",
    ],
    { stdio: "inherit" },
  );

  if (fs.existsSync(strip)) {
    execFileSync(strip, ["--strip-unneeded", outSo], { stdio: "inherit" });
  }

  const typesSrc = path.join(__dirname, "types", "libnsh_ghostty_ohos_surface");
  const typesDest = path.join(
    projectDir,
    "entry",
    "src",
    "main",
    "cpp",
    "types",
    "libnsh_ghostty_ohos_surface",
  );
  fs.mkdirSync(typesDest, { recursive: true });
  for (const name of ["index.d.ts", "oh-package.json5"]) {
    fs.copyFileSync(path.join(typesSrc, name), path.join(typesDest, name));
  }

  const pagesDir = path.join(projectDir, "entry", "src", "main", "ets", "pages");
  fs.copyFileSync(
    path.join(__dirname, "ets", "GhosttyGpuSurface.ets"),
    path.join(pagesDir, "GhosttyGpuSurface.ets"),
  );

  const ohPkgPath = path.join(projectDir, "entry", "oh-package.json5");
  let ohPkg = fs.readFileSync(ohPkgPath, "utf8");
  if (!ohPkg.includes("libnsh_ghostty_ohos_surface.so")) {
    ohPkg = ohPkg.replace(
      /"dependencies"\s*:\s*\{/,
      `"dependencies": {\n    "libnsh_ghostty_ohos_surface.so": "file:./src/main/cpp/types/libnsh_ghostty_ohos_surface",`,
    );
    fs.writeFileSync(ohPkgPath, ohPkg, "utf8");
  }

  const indexPath = path.join(pagesDir, "Index.ets");
  if (fs.existsSync(indexPath)) {
    let indexEts = fs.readFileSync(indexPath, "utf8");
    if (!indexEts.includes("registerGhosttyGpuSurface")) {
      indexEts = indexEts.replace(
        /import \{ NshSurface([^}]*)\} from "@nsh\/harmonyos";/,
        `import { NshSurface$1} from "@nsh/harmonyos";\nimport { registerGhosttyGpuSurface } from "./GhosttyGpuSurface";`,
      );
      indexEts = indexEts.replace(
        /aboutToAppear\(\): void \{/,
        `aboutToAppear(): void {\n    registerGhosttyGpuSurface(this.surface, this.getUIContext());`,
      );
      fs.writeFileSync(indexPath, indexEts, "utf8");
    }
  }

  const stat = fs.statSync(outSo);
  console.log(
    `[platforms/harmonyos] Built libnsh_ghostty_ohos_surface.so (${stat.size} B) and wired XComponent 120Hz GPU surface in ${projectDir}`,
  );
}

main();
