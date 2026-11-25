/**
 * Self-contained GHFR (v1 & v2) binary GPU frame packet decoder + WebGL 2 /
 * Canvas 2D terminal renderer for WeChat / Alipay / ByteDance Mini-Programs.
 *
 * Zero DOM/window globals — uses Mini-Program Canvas nodes and
 * `wx.createOffscreenCanvas` (or Canvas 2D fallback) directly.
 */

const GPU_PACKET_MAGIC = "GHFR";
const GPU_PACKET_HEADER_BYTES = 64;
const GPU_QUAD_STRIDE_BYTES = 48;
const GPU_GLYPH_RUN_HEADER_BYTES = 36;
const GPU_IMAGE_TEXTURE_HEADER_BYTES = 24;
const GPU_IMAGE_PLACEMENT_BYTES = 52;

const IMAGE_LAYER = {
  BELOW_BACKGROUND: 0,
  BELOW_TEXT: 1,
  ABOVE_TEXT: 2,
};

const QUAD_KIND = {
  SOLID_RECT: 0,
  HOLLOW_BORDER: 1,
  SINGLE_UNDERLINE: 2,
  DOUBLE_UNDERLINE: 3,
  CURLY_UNDERLINE: 4,
  DOTTED_UNDERLINE: 5,
  DASHED_UNDERLINE: 6,
  ROUNDED_PILL: 7,
};

const GLYPH_FLAG = {
  BOLD: 1 << 0,
  ITALIC: 1 << 1,
  FAINT: 1 << 2,
  WIDE: 1 << 3,
  CURSOR_INVERTED: 1 << 4,
};

const PACKET_FLAG = {
  LIGATURES: 1 << 0,
  HAS_IMAGES: 1 << 1,
  HAS_POST_PROCESS: 1 << 2,
};

const THEMES = {
  "tokyo-night": {
    name: "Tokyo Night",
    bg: [0x1a / 255, 0x1b / 255, 0x26 / 255, 1],
    fg: [0xc0 / 255, 0xca / 255, 0xf5 / 255, 1],
    accent: [0x7a / 255, 0xa2 / 255, 0xf7 / 255, 1],
    green: [0x9e / 255, 0xce / 255, 0x6a / 255, 1],
    red: [0xf7 / 255, 0x76 / 255, 0x8e / 255, 1],
    yellow: [0xe0 / 255, 0xaf / 255, 0x68 / 255, 1],
    muted: [0x78 / 255, 0x7c / 255, 0x99 / 255, 1],
  },
  "catppuccin-mocha": {
    name: "Catppuccin",
    bg: [0x1e / 255, 0x1e / 255, 0x2e / 255, 1],
    fg: [0xcd / 255, 0xd6 / 255, 0xf4 / 255, 1],
    accent: [0x89 / 255, 0xb4 / 255, 0xfa / 255, 1],
    green: [0xa6 / 255, 0xe3 / 255, 0xa1 / 255, 1],
    red: [0xf3 / 255, 0x8b / 255, 0xa8 / 255, 1],
    yellow: [0xf9 / 255, 0xe2 / 255, 0xaf / 255, 1],
    muted: [0xa6 / 255, 0xad / 255, 0xc8 / 255, 1],
  },
  "gruvbox-dark": {
    name: "Gruvbox",
    bg: [0x28 / 255, 0x28 / 255, 0x28 / 255, 1],
    fg: [0xeb / 255, 0xdb / 255, 0xb2 / 255, 1],
    accent: [0xfa / 255, 0xbd / 255, 0x2f / 255, 1],
    green: [0xb8 / 255, 0xbb / 255, 0x26 / 255, 1],
    red: [0xfb / 255, 0x49 / 255, 0x34 / 255, 1],
    yellow: [0xfe / 255, 0x80 / 255, 0x19 / 255, 1],
    muted: [0xa8 / 255, 0x99 / 255, 0x84 / 255, 1],
  },
  "ghostty-light": {
    name: "Ghostty Light",
    bg: [0xf8 / 255, 0xf9 / 255, 0xfb / 255, 1],
    fg: [0x24 / 255, 0x29 / 255, 0x2f / 255, 1],
    accent: [0x09 / 255, 0x69 / 255, 0xda / 255, 1],
    green: [0x11 / 255, 0x63 / 255, 0x29 / 255, 1],
    red: [0xcf / 255, 0x22 / 255, 0x2e / 255, 1],
    yellow: [0x9a / 255, 0x67 / 255, 0x00 / 255, 1],
    muted: [0x57 / 255, 0x60 / 255, 0x6a / 255, 1],
  },
};

const QUAD_VERT_GLES3 = `#version 300 es
precision highp float;
uniform vec2 u_viewport;
layout(location = 0) in vec4 a_rect;
layout(location = 1) in vec4 a_color;
layout(location = 2) in uint a_kind;
layout(location = 3) in vec3 a_params;
out vec2 v_local;
out vec2 v_size;
out vec4 v_color;
flat out uint v_kind;
out vec3 v_params;
void main() {
  vec2 corners[6] = vec2[6](
    vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
    vec2(1.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 1.0)
  );
  vec2 uv = corners[gl_VertexID];
  vec2 pos = a_rect.xy + uv * a_rect.zw;
  vec2 ndc = (pos / max(u_viewport, vec2(1.0))) * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  v_local = uv * a_rect.zw;
  v_size = a_rect.zw;
  v_color = a_color;
  v_kind = a_kind;
  v_params = a_params;
}`;

const QUAD_FRAG_GLES3 = `#version 300 es
precision highp float;
in vec2 v_local;
in vec2 v_size;
in vec4 v_color;
flat in uint v_kind;
in vec3 v_params;
out vec4 fragColor;
void main() {
  float alpha = 1.0;
  if (v_kind == 1u) {
    float bw = max(v_params.x, 1.0);
    bool border = v_local.x < bw || v_local.x > (v_size.x - bw)
      || v_local.y < bw || v_local.y > (v_size.y - bw);
    alpha = border ? 1.0 : 0.0;
  } else if (v_kind == 3u) {
    float t = max(v_params.x, 1.0);
    bool band = v_local.y <= t || v_local.y >= (v_size.y - t);
    alpha = band ? 1.0 : 0.0;
  } else if (v_kind == 4u) {
    float t = max(v_params.x, 1.0);
    float wl = max(v_params.y, 4.0);
    float mid = v_size.y * 0.5;
    float amp = max(v_size.y * 0.35, 0.75);
    float wave = mid + sin((v_local.x / wl) * 6.2831853) * amp;
    float d = abs(v_local.y - wave);
    alpha = 1.0 - smoothstep(t * 0.45, t * 0.45 + 0.85, d);
  } else if (v_kind == 5u || v_kind == 6u) {
    float period = max(v_params.y, 2.0);
    float duty = clamp(v_params.z, 0.1, 0.9);
    float phase = fract(v_local.x / period);
    alpha = phase < duty ? 1.0 : 0.0;
  } else if (v_kind == 7u) {
    float r = min(v_params.z, min(v_size.x, v_size.y) * 0.5);
    vec2 q = abs(v_local - v_size * 0.5) - (v_size * 0.5 - vec2(r));
    float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    alpha = 1.0 - smoothstep(-0.5, 0.75, sdf);
  }
  if (alpha <= 0.001) discard;
  fragColor = vec4(v_color.rgb, v_color.a * alpha);
}`;

function encodeUtf8(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.codePointAt(i);
    if (cp > 0xffff) i += 1;
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      out += String.fromCodePoint(cp);
    }
  }
  return out;
}

/**
 * Decodes a binary GHFR v1 or v2 GPU frame packet into a renderable scene object.
 * Compatible with `native/src/gpu/packet.rs` and `src/gpu/packet.ts`.
 */
function decodeGpuFramePacket(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < GPU_PACKET_HEADER_BYTES) {
    throw new Error(`GHFR packet too short: ${buf.byteLength} bytes`);
  }
  if (buf[0] !== 0x47 || buf[1] !== 0x48 || buf[2] !== 0x46 || buf[3] !== 0x52) {
    throw new Error("Invalid GHFR magic");
  }

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = view.getUint16(4, true);
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported GHFR version ${version}`);
  }
  const flags = view.getUint16(6, true);
  const revLo = view.getUint32(8, true);
  const revHi = view.getUint32(12, true);
  const revision = revHi * 4294967296 + revLo;

  const cols = view.getUint16(16, true);
  const rows = view.getUint16(18, true);
  const width = view.getFloat32(20, true);
  const height = view.getFloat32(24, true);
  const cellWidth = view.getFloat32(28, true);
  const lineHeight = view.getFloat32(32, true);
  const padding = view.getFloat32(36, true);
  const clearColor = [
    view.getFloat32(40, true),
    view.getFloat32(44, true),
    view.getFloat32(48, true),
    view.getFloat32(52, true),
  ];
  const quadCount = view.getUint32(56, true);
  const glyphRunCount = view.getUint32(60, true);

  let offset = GPU_PACKET_HEADER_BYTES;
  const quadByteLen = quadCount * GPU_QUAD_STRIDE_BYTES;
  if (offset + quadByteLen > buf.byteLength) {
    throw new Error("Truncated GHFR quad section");
  }
  const quadBytes = buf.subarray(offset, offset + quadByteLen);
  const quads = new Array(quadCount);
  for (let i = 0; i < quadCount; i++) {
    const q = offset + i * GPU_QUAD_STRIDE_BYTES;
    quads[i] = {
      rect: [
        view.getFloat32(q, true),
        view.getFloat32(q + 4, true),
        view.getFloat32(q + 8, true),
        view.getFloat32(q + 12, true),
      ],
      color: [
        view.getFloat32(q + 16, true),
        view.getFloat32(q + 20, true),
        view.getFloat32(q + 24, true),
        view.getFloat32(q + 28, true),
      ],
      kind: view.getUint32(q + 32, true),
      params: [
        view.getFloat32(q + 36, true),
        view.getFloat32(q + 40, true),
        view.getFloat32(q + 44, true),
      ],
    };
  }
  offset += quadByteLen;

  const glyphRuns = new Array(glyphRunCount);
  for (let i = 0; i < glyphRunCount; i++) {
    if (offset + GPU_GLYPH_RUN_HEADER_BYTES > buf.byteLength) {
      throw new Error(`Truncated GHFR glyph run #${i}`);
    }
    const col = view.getUint16(offset, true);
    const row = view.getUint16(offset + 2, true);
    const x = view.getFloat32(offset + 4, true);
    const y = view.getFloat32(offset + 8, true);
    const color = [
      view.getFloat32(offset + 12, true),
      view.getFloat32(offset + 16, true),
      view.getFloat32(offset + 20, true),
      view.getFloat32(offset + 24, true),
    ];
    const runFlags = view.getUint32(offset + 28, true);
    const textLen = view.getUint32(offset + 32, true);
    offset += GPU_GLYPH_RUN_HEADER_BYTES;
    if (offset + textLen > buf.byteLength) {
      throw new Error(`Truncated GHFR glyph run #${i} UTF-8 text`);
    }
    const text = decodeUtf8(buf.subarray(offset, offset + textLen));
    offset += textLen;
    glyphRuns[i] = { col, row, x, y, color, flags: runFlags, text };
  }

  const images = [];
  const imageTextures = [];
  let postProcessWgsl = null;

  // Optional GHFR v2 trailing extension sections (textures, placements, post-process WGSL)
  // Exact binary layout matches native/src/gpu/packet.rs & src/gpu/packet.ts
  if (version >= 2 && offset < buf.byteLength) {
    if ((flags & PACKET_FLAG.HAS_IMAGES) !== 0 && offset + 8 <= buf.byteLength) {
      const textureCount = view.getUint32(offset, true);
      const placementCount = view.getUint32(offset + 4, true);
      offset += 8;
      // Texture header: 24 bytes (id u32, gen u64, width u32, height u32, rgbaLen u32) + rgba
      for (let i = 0; i < textureCount && offset + GPU_IMAGE_TEXTURE_HEADER_BYTES <= buf.byteLength; i++) {
        const id = view.getUint32(offset, true);
        const genLo = view.getUint32(offset + 4, true);
        const genHi = view.getUint32(offset + 8, true);
        const texW = view.getUint32(offset + 12, true);
        const texH = view.getUint32(offset + 16, true);
        const byteLen = view.getUint32(offset + 20, true);
        offset += GPU_IMAGE_TEXTURE_HEADER_BYTES;
        if (offset + byteLen > buf.byteLength) break;
        const rgba = buf.subarray(offset, offset + byteLen);
        offset += byteLen;
        imageTextures.push({
          id,
          generation: genHi * 4294967296 + genLo,
          width: texW,
          height: texH,
          rgba,
        });
      }
      // Placement stride: 52 bytes (imageId u32, gen u64, rect 4*f32, uvRect 4*f32, layer u8 + 3 pad, zIndex i32)
      for (let i = 0; i < placementCount && offset + GPU_IMAGE_PLACEMENT_BYTES <= buf.byteLength; i++) {
        const imageId = view.getUint32(offset, true);
        const genLo = view.getUint32(offset + 4, true);
        const genHi = view.getUint32(offset + 8, true);
        const rect = [
          view.getFloat32(offset + 12, true),
          view.getFloat32(offset + 16, true),
          view.getFloat32(offset + 20, true),
          view.getFloat32(offset + 24, true),
        ];
        const uvRect = [
          view.getFloat32(offset + 28, true),
          view.getFloat32(offset + 32, true),
          view.getFloat32(offset + 36, true),
          view.getFloat32(offset + 40, true),
        ];
        const layer = buf[offset + 44];
        const zIndex = view.getInt32(offset + 48, true);
        offset += GPU_IMAGE_PLACEMENT_BYTES;
        images.push({
          imageId,
          imageGeneration: genHi * 4294967296 + genLo,
          rect,
          uvRect,
          layer,
          zIndex,
        });
      }
    }
    if ((flags & PACKET_FLAG.HAS_POST_PROCESS) !== 0 && offset + 4 <= buf.byteLength) {
      const wgslLen = view.getUint32(offset, true);
      offset += 4;
      if (offset + wgslLen <= buf.byteLength) {
        postProcessWgsl = decodeUtf8(buf.subarray(offset, offset + wgslLen));
        offset += wgslLen;
      }
    }
  }

  return {
    version,
    revision,
    cols,
    rows,
    width,
    height,
    cellWidth,
    lineHeight,
    padding,
    clearColor,
    ligatures: (flags & PACKET_FLAG.LIGATURES) !== 0,
    quadCount,
    quadBytes,
    quads,
    glyphRuns,
    images,
    imageTextures,
    postProcessWgsl,
  };
}

/** Encodes a synthetic GHFR v2 demo packet locally so Mini-Program DevTools renders live without a backend. */
function createDemoPacket(cols = 48, rows = 20, revision = 1, themeKey = "tokyo-night", userLines = []) {
  const theme = THEMES[themeKey] || THEMES["tokyo-night"];
  const cellWidth = 8;
  const lineHeight = 18;
  const padding = 10;
  const width = cols * cellWidth + padding * 2;
  const height = rows * lineHeight + padding * 2;

  const baseLines = [
    { text: "👻 nsh-ghostty · WeChat Mini-Program GPU Demo", color: theme.accent, flags: GLYPH_FLAG.BOLD },
    { text: "Engine: GHFR v2 Binary GPU Frame Packet", color: theme.green, flags: 0 },
    { text: "Color Emoji: 🎨 🚀 🔥 ✨ 🦀 🌈", color: theme.fg, flags: 0 },
    { text: "Ligatures:   -> => != === <= >= :: |>", color: theme.yellow, flags: 0 },
    { text: "OSC 133:     ghostty:~/nsh-ghostty$ cargo test", color: theme.fg, flags: 0 },
    { text: "Auto URL:    https://github.com/richerfu/nsh-ghostty", color: theme.accent, flags: 0 },
    { text: `Frame #${revision} · Theme: ${theme.name} · Tap to type`, color: theme.muted, flags: 0 },
  ];

  const allLines = baseLines.concat(
    userLines.slice(-Math.max(0, rows - baseLines.length - 1)).map((line) => ({
      text: line,
      color: theme.fg,
      flags: 0,
    })),
  );

  const quads = [
    // OSC 133 prompt gutter dot on row 4
    {
      rect: [3, padding + 4 * lineHeight + 5, 4, 8],
      color: theme.accent,
      kind: QUAD_KIND.ROUNDED_PILL,
      params: [1, 0, 2],
    },
    // Curly underline under "nsh-ghostty" on row 0
    {
      rect: [padding + 24, padding + lineHeight - 3, 92, 4],
      color: theme.red,
      kind: QUAD_KIND.CURLY_UNDERLINE,
      params: [1.2, 7.0, 0],
    },
    // Block cursor at bottom input row
    {
      rect: [
        padding + Math.min(cols - 1, (allLines[allLines.length - 1]?.text.length || 0)) * cellWidth,
        padding + Math.min(rows - 1, allLines.length) * lineHeight,
        cellWidth,
        lineHeight,
      ],
      color: theme.accent,
      kind: QUAD_KIND.HOLLOW_BORDER,
      params: [1.5, 0, 0],
    },
  ];

  const encodedRuns = allLines.map((item, row) => ({
    col: 0,
    row,
    x: padding,
    y: padding + row * lineHeight,
    color: item.color,
    flags: item.flags,
    utf8: encodeUtf8(item.text),
  }));

  // Embed a tiny 4x4 Kitty inline gradient badge in GHFR v2 format
  const texW = 4;
  const texH = 4;
  const rgba = new Uint8Array(texW * texH * 4);
  for (let y = 0; y < texH; y++) {
    for (let x = 0; x < texW; x++) {
      const idx = (y * texW + x) * 4;
      rgba[idx] = 80 + x * 45;
      rgba[idx + 1] = 130 + y * 30;
      rgba[idx + 2] = 240 - x * 25;
      rgba[idx + 3] = 255;
    }
  }

  let totalBytes = GPU_PACKET_HEADER_BYTES + quads.length * GPU_QUAD_STRIDE_BYTES;
  for (const r of encodedRuns) {
    totalBytes += GPU_GLYPH_RUN_HEADER_BYTES + r.utf8.byteLength;
  }
  // v2 image extension: 8 + (24 + rgba.byteLength) (1 texture) + 52 (1 placement)
  totalBytes += 8 + GPU_IMAGE_TEXTURE_HEADER_BYTES + rgba.byteLength + GPU_IMAGE_PLACEMENT_BYTES;

  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  out[0] = 0x47;
  out[1] = 0x48;
  out[2] = 0x46;
  out[3] = 0x52;
  dv.setUint16(4, 2, true); // GHFR v2
  dv.setUint16(6, PACKET_FLAG.LIGATURES | PACKET_FLAG.HAS_IMAGES, true);
  dv.setUint32(8, revision >>> 0, true);
  dv.setUint32(12, Math.floor(revision / 4294967296) >>> 0, true);
  dv.setUint16(16, cols, true);
  dv.setUint16(18, rows, true);
  dv.setFloat32(20, width, true);
  dv.setFloat32(24, height, true);
  dv.setFloat32(28, cellWidth, true);
  dv.setFloat32(32, lineHeight, true);
  dv.setFloat32(36, padding, true);
  dv.setFloat32(40, theme.bg[0], true);
  dv.setFloat32(44, theme.bg[1], true);
  dv.setFloat32(48, theme.bg[2], true);
  dv.setFloat32(52, theme.bg[3], true);
  dv.setUint32(56, quads.length, true);
  dv.setUint32(60, encodedRuns.length, true);

  let off = GPU_PACKET_HEADER_BYTES;
  for (const q of quads) {
    dv.setFloat32(off, q.rect[0], true);
    dv.setFloat32(off + 4, q.rect[1], true);
    dv.setFloat32(off + 8, q.rect[2], true);
    dv.setFloat32(off + 12, q.rect[3], true);
    dv.setFloat32(off + 16, q.color[0], true);
    dv.setFloat32(off + 20, q.color[1], true);
    dv.setFloat32(off + 24, q.color[2], true);
    dv.setFloat32(off + 28, q.color[3], true);
    dv.setUint32(off + 32, q.kind, true);
    dv.setFloat32(off + 36, q.params[0], true);
    dv.setFloat32(off + 40, q.params[1], true);
    dv.setFloat32(off + 44, q.params[2], true);
    off += GPU_QUAD_STRIDE_BYTES;
  }

  for (const r of encodedRuns) {
    dv.setUint16(off, r.col, true);
    dv.setUint16(off + 2, r.row, true);
    dv.setFloat32(off + 4, r.x, true);
    dv.setFloat32(off + 8, r.y, true);
    dv.setFloat32(off + 12, r.color[0], true);
    dv.setFloat32(off + 16, r.color[1], true);
    dv.setFloat32(off + 20, r.color[2], true);
    dv.setFloat32(off + 24, r.color[3], true);
    dv.setUint32(off + 28, r.flags, true);
    dv.setUint32(off + 32, r.utf8.byteLength, true);
    off += GPU_GLYPH_RUN_HEADER_BYTES;
    out.set(r.utf8, off);
    off += r.utf8.byteLength;
  }

  // Image section (exact GHFR v2 wire layout: texCount, placeCount, textures[], placements[])
  dv.setUint32(off, 1, true); // 1 texture
  dv.setUint32(off + 4, 1, true); // 1 placement
  off += 8;
  // Texture (24 bytes header + RGBA pixels)
  dv.setUint32(off, 1, true); // id
  dv.setUint32(off + 4, 1, true); // gen lo
  dv.setUint32(off + 8, 0, true); // gen hi
  dv.setUint32(off + 12, texW, true);
  dv.setUint32(off + 16, texH, true);
  dv.setUint32(off + 20, rgba.byteLength, true);
  off += GPU_IMAGE_TEXTURE_HEADER_BYTES;
  out.set(rgba, off);
  off += rgba.byteLength;
  // Placement (52 bytes: imageId u32, gen u64, rect 4*f32, uvRect 4*f32, layer u8 + 3 pad, zIndex i32)
  dv.setUint32(off, 1, true); // imageId
  dv.setUint32(off + 4, 1, true); // gen lo
  dv.setUint32(off + 8, 0, true); // gen hi
  dv.setFloat32(off + 12, width - padding - 36, true);
  dv.setFloat32(off + 16, padding, true);
  dv.setFloat32(off + 20, 32, true);
  dv.setFloat32(off + 24, 32, true);
  dv.setFloat32(off + 28, 0, true);
  dv.setFloat32(off + 32, 0, true);
  dv.setFloat32(off + 36, 1, true);
  dv.setFloat32(off + 40, 1, true);
  out[off + 44] = IMAGE_LAYER.ABOVE_TEXT;
  out[off + 45] = 0;
  out[off + 46] = 0;
  out[off + 47] = 0;
  dv.setInt32(off + 48, 0, true); // zIndex
  off += GPU_IMAGE_PLACEMENT_BYTES;

  return out;
}

function rgbaCss(c) {
  const r = Math.round(Math.max(0, Math.min(1, c[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2])) * 255);
  const a = Math.max(0, Math.min(1, c[3]));
  return `rgba(${r},${g},${b},${a})`;
}

/** Renders a decoded GHFR scene onto a Mini-Program Canvas 2D context (universal fallback). */
function renderScene2D(ctx, scene, dpr, fontSize) {
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = rgbaCss(scene.clearColor);
  ctx.fillRect(0, 0, scene.width, scene.height);

  for (const q of scene.quads) {
    const [x, y, w, h] = q.rect;
    ctx.fillStyle = rgbaCss(q.color);
    ctx.strokeStyle = rgbaCss(q.color);
    if (q.kind === QUAD_KIND.HOLLOW_BORDER) {
      ctx.lineWidth = Math.max(1, q.params[0] || 1.5);
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
    } else if (q.kind === QUAD_KIND.CURLY_UNDERLINE) {
      const wl = Math.max(4, q.params[1] || 7);
      const mid = y + h * 0.5;
      const amp = Math.max(1, h * 0.35);
      ctx.lineWidth = Math.max(1, q.params[0] || 1.2);
      ctx.beginPath();
      for (let dx = 0; dx <= w; dx += 2) {
        const py = mid + Math.sin((dx / wl) * Math.PI * 2) * amp;
        if (dx === 0) ctx.moveTo(x + dx, py);
        else ctx.lineTo(x + dx, py);
      }
      ctx.stroke();
    } else {
      ctx.fillRect(x, y, w, h);
    }
  }

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const run of scene.glyphRuns) {
    const bold = (run.flags & GLYPH_FLAG.BOLD) !== 0 ? "bold " : "";
    const italic = (run.flags & GLYPH_FLAG.ITALIC) !== 0 ? "italic " : "";
    ctx.font = `${italic}${bold}${fontSize}px Menlo, Consolas, monospace`;
    ctx.fillStyle = rgbaCss(run.color);
    ctx.globalAlpha = (run.flags & GLYPH_FLAG.FAINT) !== 0 ? 0.55 : 1.0;
    ctx.fillText(run.text, run.x, run.y + scene.lineHeight * 0.5);
  }
  ctx.globalAlpha = 1.0;

  // Render embedded Kitty inline RGBA placements
  const texById = new Map();
  for (const t of scene.imageTextures) {
    texById.set(`${t.id}:${t.generation}`, t);
  }
  for (const img of scene.images) {
    const tex = texById.get(`${img.imageId}:${img.imageGeneration}`);
    if (!tex) continue;
    const [rx, ry, rw, rh] = img.rect;
    const cellW = rw / tex.width;
    const cellH = rh / tex.height;
    for (let ty = 0; ty < tex.height; ty++) {
      for (let tx = 0; tx < tex.width; tx++) {
        const idx = (ty * tex.width + tx) * 4;
        ctx.fillStyle = `rgba(${tex.rgba[idx]},${tex.rgba[idx + 1]},${tex.rgba[idx + 2]},${tex.rgba[idx + 3] / 255})`;
        ctx.fillRect(rx + tx * cellW, ry + ty * cellH, Math.ceil(cellW), Math.ceil(cellH));
      }
    }
  }

  ctx.restore();
}

/** Creates a lightweight WebGL 2 instanced quad renderer (with 2D text composite / fallback). */
function createMiniProgramRenderer(canvas, options = {}) {
  const dpr = options.dpr || 2;
  const fontSize = options.fontSize || 13;

  let gl = null;
  let quadProgram = null;
  let quadVao = null;
  let quadVbo = null;
  let uViewport = null;

  if (options.preferWebGL2 !== false) {
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        preserveDrawingBuffer: false,
      });
    } catch (_) {
      gl = null;
    }
  }

  if (gl) {
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, QUAD_VERT_GLES3);
    const fs = compile(gl.FRAGMENT_SHADER, QUAD_FRAG_GLES3);
    if (vs && fs) {
      quadProgram = gl.createProgram();
      gl.attachShader(quadProgram, vs);
      gl.attachShader(quadProgram, fs);
      gl.linkProgram(quadProgram);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (gl.getProgramParameter(quadProgram, gl.LINK_STATUS)) {
        uViewport = gl.getUniformLocation(quadProgram, "u_viewport");
        quadVao = gl.createVertexArray();
        quadVbo = gl.createBuffer();
        gl.bindVertexArray(quadVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 48, 0);
        gl.vertexAttribDivisor(0, 1);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 48, 16);
        gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 48, 32);
        gl.vertexAttribDivisor(2, 1);
        gl.enableVertexAttribArray(3);
        gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 48, 36);
        gl.vertexAttribDivisor(3, 1);
        gl.bindVertexArray(null);
      } else {
        gl = null;
      }
    } else {
      gl = null;
    }
  }

  const ctx2d = gl ? null : canvas.getContext("2d");

  return {
    backend: gl ? "webgl2" : ctx2d ? "canvas2d" : "none",
    renderPacket(packetBytes) {
      const scene = decodeGpuFramePacket(packetBytes);
      if (gl && quadProgram) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.clearColor(
          scene.clearColor[0],
          scene.clearColor[1],
          scene.clearColor[2],
          scene.clearColor[3],
        );
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (scene.quadCount > 0) {
          gl.useProgram(quadProgram);
          gl.uniform2f(uViewport, scene.width, scene.height);
          gl.bindVertexArray(quadVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
          gl.bufferData(gl.ARRAY_BUFFER, scene.quadBytes, gl.STREAM_DRAW);
          gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, scene.quadCount);
          gl.bindVertexArray(null);
        }
      } else if (ctx2d) {
        renderScene2D(ctx2d, scene, dpr, fontSize);
      }
      return scene;
    },
    dispose() {
      if (gl) {
        if (quadVbo) gl.deleteBuffer(quadVbo);
        if (quadVao) gl.deleteVertexArray(quadVao);
        if (quadProgram) gl.deleteProgram(quadProgram);
      }
    },
  };
}

module.exports = {
  GPU_PACKET_MAGIC,
  QUAD_KIND,
  GLYPH_FLAG,
  PACKET_FLAG,
  THEMES,
  QUAD_VERT_GLES3,
  QUAD_FRAG_GLES3,
  decodeGpuFramePacket,
  createDemoPacket,
  createMiniProgramRenderer,
};
