export {
  decodeGpuFramePacket,
  GPU_PACKET_MAGIC,
  GPU_PACKET_VERSION,
  GPU_PACKET_HEADER_BYTES,
  GPU_QUAD_STRIDE_BYTES,
  GPU_GLYPH_RUN_HEADER_BYTES,
  QUAD_KIND,
  GLYPH_FLAG,
} from "./packet";
export type {
  DecodedGpuScene,
  GpuGlyphRun,
  GpuQuadInstance,
  QuadKind,
  TerminalRendererMode,
} from "./packet";

export {
  WebGL2TerminalRenderer,
  QUAD_VERT_GLES3,
  QUAD_FRAG_GLES3,
  GLYPH_VERT_GLES3,
  GLYPH_FRAG_GLES3,
  isWideChar,
} from "./webgl2";
export type {
  Canvas2DContextLike,
  Offscreen2DCanvasFactory,
  Offscreen2DCanvasLike,
  WebGL2ContextLike,
  WebGL2RenderStats,
  WebGL2TerminalOptions,
} from "./webgl2";

export {
  MiniProgramTerminalAdapter,
  createMiniProgramTerminal,
} from "./miniprogram";
export type {
  MiniProgramCanvasLike,
  MiniProgramRenderBackend,
  MiniProgramRenderResult,
  MiniProgramTerminalAction,
  MiniProgramTerminalOptions,
  MiniProgramTouchEvent,
} from "./miniprogram";
