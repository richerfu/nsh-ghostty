//! Platform-agnostic GPU rendering pipeline, binary `GHFR` frame protocol, multi-platform
//! surface registry, C-ABI bridge, and hardware `wgpu` backend.
//!
//! - **Always compiled (including `wasm32` and `--no-default-features`)**:
//!   - [`scene`]: [`TerminalRendererMode`], [`QuadInstance`], [`GpuGlyphRun`], [`GpuScene`],
//!     [`build_gpu_scene`]
//!   - [`packet`]: compact zero-JSON `GHFR` binary encoder & bounds-checked decoder
//!   - [`registry`]: global [`SurfaceRegistry`] (`"nsh-ghostty.surface"`) for platform hosts
//!   - [`cabi`]: stable `extern "C"` symbols for HarmonyOS C-API/ArkTS, iOS Swift, Android JNI
//!   - [`shaders`]: WGSL + GLSL ES 3.00 instanced quad & glyph shaders
//! - **Hardware GPU backend (`#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]`)**:
//!   - [`atlas`]: `swash` + `fontdb` shelf-packed `R8Unorm` glyph atlas with embedded bitmap fallback
//!   - [`wgpu_renderer`]: real `wgpu 29` Metal / Vulkan / DX12 / GLES 2-draw-call renderer
//! - **macOS Metal surface adapter (`#[cfg(all(feature = "gpu", target_os = "macos"))]`)**:
//!   - [`macos_surface`]: standalone `NSView` -> `wgpu::Surface` wrapper

pub mod cabi;
pub mod packet;
pub mod registry;
pub mod scene;
pub mod shaders;

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
pub mod atlas;
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
pub mod wgpu_renderer;

#[cfg(all(feature = "gpu", target_os = "macos"))]
pub mod macos_surface;

pub use packet::{
    GLYPH_RUN_HEADER_LEN, PACKET_HEADER_LEN, PACKET_MAGIC, PACKET_VERSION, decode_packet,
    encode_packet,
};
pub use registry::{
    NATIVE_SURFACE_COMPONENT, SurfaceRegistry, SurfaceSlot, acquire_scene, active_session_count,
    active_surface_backend, allocate_session, encode_session_packet, has_native_surface,
    publish_scene, register_surface_backend, release_session, session_revision,
    unregister_surface_backend,
};
pub use scene::{
    GLYPH_FLAG_BOLD, GLYPH_FLAG_CURSOR_INVERTED, GLYPH_FLAG_FAINT, GLYPH_FLAG_ITALIC,
    GLYPH_FLAG_WIDE, GpuGlyphRun, GpuMetrics, GpuOverlay, GpuScene, QUAD_KIND_CURLY_UNDERLINE,
    QUAD_KIND_DASHED_UNDERLINE, QUAD_KIND_DOTTED_UNDERLINE, QUAD_KIND_DOUBLE_UNDERLINE,
    QUAD_KIND_HOLLOW_BORDER, QUAD_KIND_ROUNDED_PILL, QUAD_KIND_SINGLE_UNDERLINE,
    QUAD_KIND_SOLID_RECT, QuadInstance, TerminalRendererMode, build_default_gpu_scene,
    build_gpu_scene,
};

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
pub use atlas::{DirtyRegion, GlyphAtlas, GlyphEntry, GlyphKey};
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
pub use wgpu_renderer::{
    GpuBenchmarkStats, GpuRenderStats, RenderedGpuFrame, WgpuTerminalRenderer,
};

/// Probe the host's hardware GPU backend (e.g. `Some("wgpu-metal (Apple M4)")`).
///
/// Returns `None` when built without the `gpu` feature, on `wasm32`, or when no hardware GPU
/// adapter is available.
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
pub fn probe_gpu_backend() -> Option<String> {
    wgpu_renderer::probe_gpu_backend()
}

/// Probe the host's hardware GPU backend (stub returning `None` when native `wgpu` is disabled).
#[cfg(not(all(feature = "gpu", not(target_arch = "wasm32"))))]
pub fn probe_gpu_backend() -> Option<String> {
    None
}
