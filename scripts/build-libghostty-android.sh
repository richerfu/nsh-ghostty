#!/usr/bin/env bash
# Cross-compile official libghostty-vt 1.0.1 into a static archive (`libghostty-vt.a`)
# for Android (`aarch64-linux-android` / arm64-v8a or `x86_64-linux-android`).
#
# Output:
#   <OUT_DIR>/libghostty-vt.a
#   <OUT_DIR>/include/ghostty/vt.h
#
# Usage:
#   ./scripts/build-libghostty-android.sh [--abi arm64-v8a|x86_64] [--api 26] [--out <dir>] [--zig /path/to/zig-0.17]
#
# Then build nsh-ghostty with:
#   export GHOSTTY_VT_LIB_DIR="<OUT_DIR>"
#   cargo check --lib --target aarch64-linux-android --features libghostty-cross

set -euo pipefail

GHOSTTY_VERSION="1.0.1"
SRC_URL="https://release.files.ghostty.org/libghostty-vt/${GHOSTTY_VERSION}/libghostty-vt-${GHOSTTY_VERSION}.tar.gz"
SRC_SHA256="333dfce97641ef9b536bb9e08907ad86abaaada50e8f7417b70d9284adef37aa"
DEPS_URL="https://release.files.ghostty.org/libghostty-vt/${GHOSTTY_VERSION}/libghostty-vt-${GHOSTTY_VERSION}-deps.tar.gz"
DEPS_SHA256="91a4e10960a52bf5bf4b15aa2a2cddaff8a89d6cd903d3055bda4fd17de3356d"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ANDROID_ABI="arm64-v8a"
ANDROID_API="${ANDROID_API:-26}"
OUT_DIR=""
CACHE_DIR="${XDG_CACHE_HOME:-${HOME}/.cache}/nsh-ghostty/libghostty-vt-${GHOSTTY_VERSION}"
ZIG_BIN="${ZIG:-}"
SIMD_FLAG="${GHOSTTY_VT_SIMD:-true}"
ZIG_CPU="${GHOSTTY_VT_CPU:-baseline}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --abi)
      ANDROID_ABI="$2"
      shift 2
      ;;
    --api)
      ANDROID_API="$2"
      shift 2
      ;;
    --out)
      OUT_DIR="$2"
      shift 2
      ;;
    --zig)
      ZIG_BIN="$2"
      shift 2
      ;;
    --simd)
      SIMD_FLAG="$2"
      shift 2
      ;;
    --cpu)
      ZIG_CPU="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

case "${ANDROID_ABI}" in
  arm64-v8a|aarch64)
    ZIG_TARGET="aarch64-linux-android.${ANDROID_API}"
    RUST_TARGET="aarch64-linux-android"
    ANDROID_ABI="arm64-v8a"
    ;;
  x86_64)
    ZIG_TARGET="x86_64-linux-android.${ANDROID_API}"
    RUST_TARGET="x86_64-linux-android"
    ;;
  *)
    echo "ERROR: Unsupported Android ABI '${ANDROID_ABI}' (expected arm64-v8a or x86_64)" >&2
    exit 1
    ;;
esac

if [[ -z "${OUT_DIR}" ]]; then
  OUT_DIR="${REPO_ROOT}/target/libghostty-vt-android-${ANDROID_ABI}"
fi

if [[ -z "${ZIG_BIN}" ]]; then
  for cand in \
    "$(command -v zig 2>/dev/null || true)" \
    "/Volumes/PSSD/code/zig/zig-patch/dist/maintenance-20261005/zig-aarch64-macos-0.17.0/zig" \
    "/opt/homebrew/bin/zig"; do
    if [[ -n "${cand}" && -x "${cand}" ]]; then
      ver="$("${cand}" version 2>/dev/null || true)"
      if [[ "${ver}" == 0.17.* || "${ver}" == 0.18.* ]]; then
        ZIG_BIN="${cand}"
        break
      fi
    fi
  done
fi

if [[ -z "${ZIG_BIN}" || ! -x "${ZIG_BIN}" ]]; then
  echo "ERROR: Zig 0.17.x is required to cross-compile libghostty-vt ${GHOSTTY_VERSION}." >&2
  echo "Pass --zig /path/to/zig-0.17 or set ZIG=/path/to/zig-0.17." >&2
  exit 1
fi

ZIG_VER="$("${ZIG_BIN}" version)"
echo "[build-libghostty-android] Using Zig ${ZIG_VER} (${ZIG_BIN})"

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

fetch_and_verify() {
  local url="$1"
  local dest="$2"
  local expected="$3"
  mkdir -p "$(dirname "${dest}")"
  if [[ -f "${dest}" ]]; then
    local got
    got="$(sha256_file "${dest}")"
    if [[ "${got}" == "${expected}" ]]; then
      echo "[build-libghostty-android] Using cached $(basename "${dest}")"
      return 0
    fi
    rm -f "${dest}"
  fi
  echo "[build-libghostty-android] Downloading ${url}..."
  curl -fL --retry 3 --retry-delay 2 "${url}" -o "${dest}.tmp"
  local got
  got="$(sha256_file "${dest}.tmp")"
  if [[ "${got}" != "${expected}" ]]; then
    rm -f "${dest}.tmp"
    echo "ERROR: SHA-256 mismatch for ${url}: got ${got}, expected ${expected}" >&2
    exit 1
  fi
  mv "${dest}.tmp" "${dest}"
}

SRC_TAR="${CACHE_DIR}/libghostty-vt-${GHOSTTY_VERSION}.tar.gz"
DEPS_TAR="${CACHE_DIR}/libghostty-vt-${GHOSTTY_VERSION}-deps.tar.gz"
fetch_and_verify "${SRC_URL}" "${SRC_TAR}" "${SRC_SHA256}"
fetch_and_verify "${DEPS_URL}" "${DEPS_TAR}" "${DEPS_SHA256}"

WORK_DIR="${CACHE_DIR}/work-android-${ANDROID_ABI}"
SRC_DIR="${WORK_DIR}/libghostty-vt-${GHOSTTY_VERSION}"
DEPS_DIR="${WORK_DIR}/libghostty-vt-${GHOSTTY_VERSION}-deps"

if [[ ! -f "${SRC_DIR}/build.zig" ]]; then
  rm -rf "${SRC_DIR}"
  mkdir -p "${WORK_DIR}"
  tar -xzf "${SRC_TAR}" -C "${WORK_DIR}"
fi
if [[ ! -d "${DEPS_DIR}" ]]; then
  rm -rf "${DEPS_DIR}"
  mkdir -p "${WORK_DIR}"
  tar -xzf "${DEPS_TAR}" -C "${WORK_DIR}"
fi

PREFIX_DIR="${WORK_DIR}/zig-out"
ZIG_CACHE="${WORK_DIR}/zig-cache"
ZIG_GLOBAL="${WORK_DIR}/zig-global"
mkdir -p "${PREFIX_DIR}" "${ZIG_CACHE}" "${ZIG_GLOBAL}" "${OUT_DIR}"

VERSION_STR="$([[ -f "${SRC_DIR}/VERSION" ]] && tr -d '[:space:]' < "${SRC_DIR}/VERSION" || echo "${GHOSTTY_VERSION}")"
LIB_VERSION_STR="$([[ -f "${SRC_DIR}/LIB_VERSION" ]] && tr -d '[:space:]' < "${SRC_DIR}/LIB_VERSION" || echo "${GHOSTTY_VERSION}")"

echo "[build-libghostty-android] Cross-compiling libghostty-vt ${GHOSTTY_VERSION} (target=${ZIG_TARGET}, simd=${SIMD_FLAG}, cpu=${ZIG_CPU})..."
(
  cd "${SRC_DIR}"
  ZIG_GLOBAL_CACHE_DIR="${ZIG_GLOBAL}" \
    "${ZIG_BIN}" build \
      -Demit-lib-vt \
      -Doptimize=ReleaseFast \
      "-Dsimd=${SIMD_FLAG}" \
      "-Dtarget=${ZIG_TARGET}" \
      "-Dcpu=${ZIG_CPU}" \
      "-Dversion-string=${VERSION_STR}" \
      "-Dlib-version-string=${LIB_VERSION_STR}" \
      -Demit-xcframework=false \
      -Demit-themes=false \
      --system "${DEPS_DIR}" \
      --prefix "${PREFIX_DIR}" \
      --cache-dir "${ZIG_CACHE}"
)

ARCHIVE="${PREFIX_DIR}/lib/libghostty-vt.a"
if [[ ! -f "${ARCHIVE}" ]]; then
  echo "ERROR: zig build did not produce ${ARCHIVE}" >&2
  exit 1
fi

cp -f "${ARCHIVE}" "${OUT_DIR}/libghostty-vt.a"
rm -rf "${OUT_DIR}/include"
cp -R "${PREFIX_DIR}/include" "${OUT_DIR}/include"

OUT_SHA="$(sha256_file "${OUT_DIR}/libghostty-vt.a")"
OUT_SIZE="$(wc -c < "${OUT_DIR}/libghostty-vt.a" | tr -d '[:space:]')"

echo ""
echo "[build-libghostty-android] SUCCESS!"
echo "  Archive : ${OUT_DIR}/libghostty-vt.a (${OUT_SIZE} bytes)"
echo "  SHA-256 : ${OUT_SHA}"
echo "  Headers : ${OUT_DIR}/include/ghostty/vt.h"
echo ""
echo "Next steps for Android (${RUST_TARGET}):"
echo "  export GHOSTTY_VT_LIB_DIR=\"${OUT_DIR}\""
echo "  export GHOSTTY_VT_LIB_SHA256=\"${OUT_SHA}\""
echo "  cargo check --lib --target ${RUST_TARGET} --features libghostty-cross"
