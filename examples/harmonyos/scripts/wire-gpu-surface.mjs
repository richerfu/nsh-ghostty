#!/usr/bin/env node
/**
 * Compiles examples/harmonyos/surface/nsh_ghostty_ohos_surface.c with the OHOS NDK
 * clang toolchain into the generated HarmonyOS project's entry/libs/arm64-v8a/ and
 * wires GhosttyGpuSurface.ets into entry/src/main/ets/pages/Index.ets so
 * <GhosttyTerminal renderer="auto" /> renders live on the HarmonyOS XComponent GPU
 * surface (WgpuTerminalRenderer / Maleoon 916 GLES3) at 120 FPS.
 *
 * Strictly modifies only the gitignored generated project under .nsh/harmonyos/project/.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const exampleRoot = path.resolve(__dirname, "..");
const surfaceDir = path.join(exampleRoot, "surface");
const defaultProjectDir = path.join(exampleRoot, ".nsh", "harmonyos", "project");

function parseArgs(argv) {
  let projectDir = defaultProjectDir;
  let ndkHome =
    process.env.OHOS_NDK_HOME ||
    "/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony";
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--project" && argv[i + 1]) {
      projectDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--ndk" && argv[i + 1]) {
      ndkHome = path.resolve(argv[++i]);
    }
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
  const srcC = path.join(surfaceDir, "nsh_ghostty_ohos_surface.c");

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

  // Copy TypeScript types for libnsh_ghostty_ohos_surface.so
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
    fs.copyFileSync(
      path.join(surfaceDir, "types", "libnsh_ghostty_ohos_surface", name),
      path.join(typesDest, name),
    );
  }

  // Copy GhosttyGpuSurface.ets into entry/src/main/ets/pages/
  const pagesDir = path.join(projectDir, "entry", "src", "main", "ets", "pages");
  fs.copyFileSync(
    path.join(surfaceDir, "GhosttyGpuSurface.ets"),
    path.join(pagesDir, "GhosttyGpuSurface.ets"),
  );

  // Add libnsh_ghostty_ohos_surface.so dependency to entry/oh-package.json5
  const ohPkgPath = path.join(projectDir, "entry", "oh-package.json5");
  let ohPkg = fs.readFileSync(ohPkgPath, "utf8");
  if (!ohPkg.includes("libnsh_ghostty_ohos_surface.so")) {
    ohPkg = ohPkg.replace(
      /"dependencies"\s*:\s*\{/,
      `"dependencies": {\n    "libnsh_ghostty_ohos_surface.so": "file:./src/main/cpp/types/libnsh_ghostty_ohos_surface",`,
    );
    fs.writeFileSync(ohPkgPath, ohPkg, "utf8");
  }

  // Wire registerGhosttyGpuSurface(this.surface, this.getUIContext()) into Index.ets
  const indexPath = path.join(pagesDir, "Index.ets");
  let indexEts = fs.readFileSync(indexPath, "utf8");
  if (!indexEts.includes("registerGhosttyGpuSurface")) {
    indexEts = indexEts.replace(
      /import \{ NshSurface, prepareWebEngine \} from "@nsh\/harmonyos";/,
      `import { NshSurface, prepareWebEngine } from "@nsh/harmonyos";\nimport { registerGhosttyGpuSurface } from "./GhosttyGpuSurface";`,
    );
    indexEts = indexEts.replace(
      /aboutToAppear\(\): void \{/,
      `aboutToAppear(): void {\n    registerGhosttyGpuSurface(this.surface, this.getUIContext());`,
    );
    fs.writeFileSync(indexPath, indexEts, "utf8");
  }

  const stat = fs.statSync(outSo);
  console.log(
    `[wire-gpu-surface] Built libnsh_ghostty_ohos_surface.so (${stat.size} B) and wired XComponent GPU surface in ${projectDir}`,
  );
}

main();
