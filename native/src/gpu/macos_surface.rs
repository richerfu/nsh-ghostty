//! Standalone macOS Metal surface adapter (`NSView` -> `wgpu::Surface` -> `WgpuTerminalRenderer`).
//!
//! Zero AppKit / `nsh-platform-macos` build dependency is required in default builds: any macOS
//! host app (including an NSH macOS app registering `"nsh-ghostty.surface"` inside its root
//! `#[native_components(macos)]` function) can attach an `NSView*` in a few lines:
//!
//! ```ignore
//! // In your macOS app crate's `lib.rs`:
//! #[nsh_core::native_components(macos)]
//! fn components(components: &nsh_platform_macos::Components) {
//!     nsh_ghostty::gpu::macos_surface::MacOsMetalSurface::register_backend();
//!     components.register(nsh_ghostty::gpu::registry::NATIVE_SURFACE_COMPONENT, |ctx| {
//!         // Create a layer-backed NSView, attach `MacOsMetalSurface::attach_ns_view(...)`,
//!         // and call `surface.render_session(session_id)` whenever `frameRev` advances.
//!         todo!("bind NSView to MacOsMetalSurface")
//!     });
//! }
//! ```

use std::ffi::c_void;

use super::registry::{acquire_scene, register_surface_backend, session_revision};
use super::scene::GpuScene;
use super::wgpu_renderer::WgpuTerminalRenderer;

/// Canonical backend name reported when [`MacOsMetalSurface::register_backend`] is active.
pub const MACOS_METAL_BACKEND_NAME: &str = "wgpu-metal-nsview";

/// Live macOS Metal GPU terminal surface attached to an AppKit `NSView`.
pub struct MacOsMetalSurface {
    renderer: WgpuTerminalRenderer,
    scale: f32,
    last_revision: u64,
}

impl MacOsMetalSurface {
    /// Register `"wgpu-metal-nsview"` in the global [`SurfaceRegistry`](super::registry::SurfaceRegistry)
    /// so `<GhosttyTerminal renderer="auto">` automatically mounts `"nsh-ghostty.surface"`.
    pub fn register_backend() {
        register_surface_backend(MACOS_METAL_BACKEND_NAME);
    }

    /// Attach a [`WgpuTerminalRenderer`] to a layer-backed AppKit `NSView*`.
    ///
    /// # Safety
    /// - `ns_view` must be a valid, non-null, layer-backed `NSView*` pointer.
    /// - The `NSView` must outlive the returned [`MacOsMetalSurface`].
    /// - Must be called on the macOS main thread.
    pub unsafe fn attach_ns_view(
        ns_view: *mut c_void,
        width_px: u32,
        height_px: u32,
        scale: f32,
    ) -> Result<Self, String> {
        let renderer = unsafe {
            WgpuTerminalRenderer::from_macos_ns_view(ns_view, width_px.max(1), height_px.max(1))?
        };

        Ok(Self {
            renderer,
            scale: scale.clamp(0.5, 4.0),
            last_revision: 0,
        })
    }

    /// Resize the Metal swapchain backing this `NSView` and update the display scale factor.
    pub fn resize(&mut self, width_px: u32, height_px: u32, scale: f32) {
        self.scale = scale.clamp(0.5, 4.0);
        self.renderer
            .resize_surface(width_px.max(1), height_px.max(1));
        self.last_revision = 0; // force redraw on next tick after resize
    }

    /// Install or clear a custom WGSL post-process shader (accepts `"crt"`, `"none"`, or a WGSL
    /// `fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32>` snippet).
    pub fn set_post_process_wgsl(&mut self, wgsl: Option<&str>) -> Result<(), String> {
        self.renderer.set_post_process_wgsl(wgsl)?;
        self.last_revision = 0;
        Ok(())
    }

    /// Returns `true` when a custom WGSL post-process shader pass is currently active.
    pub fn has_post_process(&self) -> bool {
        self.renderer.has_post_process()
    }

    /// Render the latest [`GpuScene`] published for `session_id` if its revision has advanced.
    ///
    /// Returns `Ok(true)` when a new frame was rendered & presented, or `Ok(false)` when the
    /// session had no new revision since the last draw.
    pub fn render_session(&mut self, session_id: u64) -> Result<bool, String> {
        let rev = session_revision(session_id);
        if rev == 0 || rev == self.last_revision {
            return Ok(false);
        }
        let Some(scene) = acquire_scene(session_id) else {
            return Ok(false);
        };
        self.renderer.render_to_surface(&scene, self.scale)?;
        self.last_revision = rev;
        Ok(true)
    }

    /// Render an explicit [`GpuScene`] onto this Metal surface, returning GPU draw call count.
    pub fn render_scene(&mut self, scene: &GpuScene) -> Result<u32, String> {
        let draws = self.renderer.render_to_surface(scene, self.scale)?;
        self.last_revision = scene.revision;
        Ok(draws)
    }

    /// Active GPU adapter name (e.g. `"Apple M4"`).
    pub fn adapter_name(&self) -> &str {
        self.renderer.adapter_name()
    }

    /// Active backend identifier (`"wgpu-metal"`).
    pub fn backend_name(&self) -> &str {
        self.renderer.backend_name()
    }
}
