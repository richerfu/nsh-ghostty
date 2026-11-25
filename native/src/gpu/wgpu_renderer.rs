//! Real `wgpu` GPU terminal renderer (Metal, Vulkan, Direct3D 12, OpenGL ES).
//!
//! Renders an entire [`GpuScene`] in **2 instanced draw calls**:
//! 1. **Pass 1 (`QUAD_WGSL`)**: cell backgrounds, search & selection highlights, all 5 underline
//!    styles (including analytic anti-aliased curly sine waves), overline/strikethrough, cursor
//!    block/bar/underline/hollow border, IME preedit box, and rounded scrollbar thumb pill.
//! 2. **Pass 2 (`GLYPH_WGSL`)**: instanced textured glyph quads sampled from [`GlyphAtlas`].
//!
//! Supports both headless offscreen RGBA rendering ([`WgpuTerminalRenderer::render_to_rgba`]) and
//! live windowed surfaces ([`WgpuTerminalRenderer::from_raw_window_handle`] /
//! [`WgpuTerminalRenderer::from_window_handles`]), including macOS `NSView`, iOS `UIView`, Windows
//! `HWND`, Linux Wayland/X11, Android `ANativeWindow`, and HarmonyOS `OhosNdkWindowHandle`.

use std::borrow::Cow;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::OnceLock;
use std::time::Instant;

use bytemuck::{Pod, Zeroable};
use raw_window_handle::{
    DisplayHandle, OhosDisplayHandle, OhosNdkWindowHandle, RawDisplayHandle, RawWindowHandle,
    WindowHandle,
};
use unicode_width::UnicodeWidthChar;

use super::atlas::{GlyphAtlas, GlyphKey};
use super::scene::{GLYPH_FLAG_BOLD, GLYPH_FLAG_FAINT, GLYPH_FLAG_ITALIC, GpuScene, QuadInstance};
use super::shaders::{GLYPH_WGSL, QUAD_WGSL};

/// Uniform block uploaded once per frame to both the quad and glyph pipelines.
#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
struct ViewportUniform {
    /// `[logical_width, logical_height, scale, srgb_linearize_flag]`
    viewport: [f32; 4],
}

/// Packed 48-byte per-glyph GPU instance fed to Pass 2 (`GLYPH_WGSL`).
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
struct GlyphInstance {
    /// Destination logical bounds `[x, y, width, height]`.
    rect: [f32; 4],
    /// Atlas UV coordinates `[u0, v0, u1, v1]`.
    uv_rect: [f32; 4],
    /// Straight sRGB RGBA color `[r, g, b, a]`.
    color: [f32; 4],
}

/// Telemetry returned by [`WgpuTerminalRenderer::render_to_offscreen`] (pure GPU render +
/// hardware sync with zero CPU readback overhead — matches real 120Hz swapchain cost).
#[derive(Clone, Debug)]
pub struct GpuRenderStats {
    /// Physical pixel width.
    pub width: u32,
    /// Physical pixel height.
    pub height: u32,
    /// Name of the active GPU adapter (e.g. `"Apple M2 Max"` or `"Maleoon 916"`).
    pub adapter_name: String,
    /// Active `wgpu` backend identifier (e.g. `"wgpu-metal"`, `"wgpu-vulkan"`, `"wgpu-gles"`).
    pub backend_name: String,
    /// Number of quad instances submitted in Pass 1.
    pub quad_count: usize,
    /// Number of glyph instances submitted in Pass 2.
    pub glyph_count: usize,
    /// Total GPU draw calls issued for this frame (`<= 2`).
    pub draw_calls: u32,
    /// Wall-clock microseconds elapsed from scene prep through GPU fence completion.
    pub gpu_time_us: u64,
    /// `true` when instance buffers were re-uploaded, `false` when the scene cache was reused.
    pub uploaded_scene: bool,
}

/// Summary statistics returned by [`WgpuTerminalRenderer::benchmark_scenes`].
#[derive(Clone, Debug)]
pub struct GpuBenchmarkStats {
    /// Active GPU adapter name.
    pub adapter_name: String,
    /// Active `wgpu` backend identifier.
    pub backend_name: String,
    /// Number of measured GPU frames.
    pub frames: usize,
    /// Total wall-clock milliseconds for all measured frames.
    pub total_ms: f64,
    /// Effective sustained GPU frame rate (`frames / (total_ms / 1000)`).
    pub fps: f64,
    /// Mean GPU frame time in milliseconds.
    pub avg_ms: f64,
    /// Median (p50) GPU frame time in milliseconds.
    pub p50_ms: f64,
    /// 95th percentile (p95) GPU frame time in milliseconds.
    pub p95_ms: f64,
    /// Worst-case frame time in milliseconds.
    pub max_ms: f64,
    /// Draw calls issued per rendered frame (`<= 2`).
    pub draw_calls_per_frame: u32,
}

/// Output produced by [`WgpuTerminalRenderer::render_to_rgba`], including tightly-packed RGBA
/// readback pixels and GPU telemetry.
#[derive(Clone, Debug)]
pub struct RenderedGpuFrame {
    /// Physical pixel width.
    pub width: u32,
    /// Physical pixel height.
    pub height: u32,
    /// Tightly-packed `width * height * 4` RGBA8 pixel bytes (top-left origin).
    pub rgba: Vec<u8>,
    /// Name of the active GPU adapter (e.g. `"Apple M4 Max"`).
    pub adapter_name: String,
    /// Active `wgpu` backend identifier (e.g. `"wgpu-metal"`).
    pub backend_name: String,
    /// Number of quad instances submitted in Pass 1.
    pub quad_count: usize,
    /// Number of glyph instances submitted in Pass 2.
    pub glyph_count: usize,
    /// Total GPU draw calls issued for this frame (`<= 2`).
    pub draw_calls: u32,
    /// Wall-clock microseconds elapsed from scene upload through GPU readback completion.
    pub gpu_time_us: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct UploadCacheKey {
    revision: u64,
    width_bits: u32,
    height_bits: u32,
    scale_bits: u32,
    linearize_srgb: bool,
    quad_count: usize,
    run_count: usize,
    text_bytes: usize,
}

struct OffscreenTarget {
    width: u32,
    height: u32,
    padded_bytes_per_row: u32,
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    readback: wgpu::Buffer,
}

struct Pipelines {
    format: wgpu::TextureFormat,
    quad: wgpu::RenderPipeline,
    glyph: wgpu::RenderPipeline,
}

/// Hardware-accelerated `wgpu` terminal renderer with an integrated [`GlyphAtlas`].
pub struct WgpuTerminalRenderer {
    _instance: wgpu::Instance,
    adapter: wgpu::Adapter,
    device: wgpu::Device,
    queue: wgpu::Queue,
    adapter_name: String,
    backend_name: String,

    surface: Option<wgpu::Surface<'static>>,
    surface_config: Option<wgpu::SurfaceConfiguration>,

    uniform_buf: wgpu::Buffer,
    quad_bgl: wgpu::BindGroupLayout,
    quad_bg: wgpu::BindGroup,
    glyph_bgl: wgpu::BindGroupLayout,
    glyph_bg: wgpu::BindGroup,
    atlas_sampler: wgpu::Sampler,
    atlas_texture: wgpu::Texture,
    atlas_generation: u64,

    quad_shader: wgpu::ShaderModule,
    glyph_shader: wgpu::ShaderModule,
    pipelines: Pipelines,

    quad_buf: wgpu::Buffer,
    quad_cap: usize,
    glyph_buf: wgpu::Buffer,
    glyph_cap: usize,
    glyph_scratch: Vec<GlyphInstance>,

    last_upload_key: Option<UploadCacheKey>,
    last_quad_count: usize,
    last_glyph_count: usize,

    offscreen: Option<OffscreenTarget>,
    atlas: GlyphAtlas,
}

impl WgpuTerminalRenderer {
    /// Create a headless `wgpu` renderer targeting `Rgba8UnormSrgb` offscreen textures.
    pub fn new_headless() -> Result<Self, String> {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::PRIMARY | wgpu::Backends::GL,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        Self::init_with_instance(instance, None, 0, 0)
    }

    /// Create a windowed `wgpu` renderer bound to raw platform window & display handles.
    ///
    /// Supports macOS (`AppKitWindowHandle`), iOS (`UiKitWindowHandle`), Windows
    /// (`Win32WindowHandle`), Linux (`WaylandWindowHandle` / `XlibWindowHandle` / `XcbWindowHandle`),
    /// Android (`AndroidNdkWindowHandle`), and HarmonyOS (`OhosNdkWindowHandle`).
    ///
    /// # Safety
    /// `window` and `display` must refer to valid live native window/display handles that outlive
    /// the returned [`WgpuTerminalRenderer`].
    pub unsafe fn from_raw_window_handle(
        window: RawWindowHandle,
        display: RawDisplayHandle,
        width: u32,
        height: u32,
    ) -> Result<Self, String> {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::PRIMARY | wgpu::Backends::GL,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let surface = unsafe {
            instance
                .create_surface_unsafe(wgpu::SurfaceTargetUnsafe::RawHandle {
                    raw_display_handle: Some(display),
                    raw_window_handle: window,
                })
                .map_err(|e| format!("failed to create wgpu surface: {e}"))?
        };
        Self::init_with_instance(instance, Some(surface), width.max(1), height.max(1))
    }

    /// Safe ergonomic wrapper over [`Self::from_raw_window_handle`] using `raw-window-handle`
    /// lifetime-checked handles.
    ///
    /// Note: the caller must still drop the returned [`WgpuTerminalRenderer`] before destroying
    /// the underlying native window.
    pub fn from_window_handles(
        window: WindowHandle<'_>,
        display: DisplayHandle<'_>,
        width: u32,
        height: u32,
    ) -> Result<Self, String> {
        unsafe { Self::from_raw_window_handle(window.as_raw(), display.as_raw(), width, height) }
    }

    /// Create a windowed `wgpu` renderer bound directly to a HarmonyOS / OpenHarmony
    /// `XComponent` `OHNativeWindow*` pointer using [`OhosNdkWindowHandle`].
    ///
    /// Configures low-latency presentation (`Mailbox` -> `FifoRelaxed` -> `Fifo`, max frame
    /// latency `1`) tuned for 120Hz LTPO displays.
    ///
    /// # Safety
    /// - `native_window` must be a valid, non-null `OHNativeWindow*` retained for the lifetime of
    ///   the returned [`WgpuTerminalRenderer`].
    pub unsafe fn from_ohos_window(
        native_window: *mut c_void,
        width: u32,
        height: u32,
    ) -> Result<Self, String> {
        let ptr = NonNull::new(native_window)
            .ok_or_else(|| "from_ohos_window received null OHNativeWindow pointer".to_string())?;
        let window = RawWindowHandle::OhosNdk(OhosNdkWindowHandle::new(ptr));
        let display = RawDisplayHandle::Ohos(OhosDisplayHandle::new());
        unsafe { Self::from_raw_window_handle(window, display, width, height) }
    }

    fn init_with_instance(
        instance: wgpu::Instance,
        surface: Option<wgpu::Surface<'static>>,
        width: u32,
        height: u32,
    ) -> Result<Self, String> {
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: surface.as_ref(),
            force_fallback_adapter: false,
        }))
        .map_err(|e| format!("no compatible wgpu GPU adapter found: {e}"))?;

        let info = adapter.get_info();
        let backend_name = format_backend_name(info.backend);
        let adapter_name = info.name.clone();

        let required_limits =
            wgpu::Limits::downlevel_webgl2_defaults().using_resolution(adapter.limits());
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("nsh-ghostty wgpu device"),
            required_features: wgpu::Features::empty(),
            required_limits,
            memory_hints: wgpu::MemoryHints::MemoryUsage,
            ..Default::default()
        }))
        .map_err(|e| format!("failed to open wgpu GPU device on {adapter_name}: {e}"))?;

        let (target_format, surface_config) = if let Some(ref surf) = surface {
            let caps = surf.get_capabilities(&adapter);
            let format = if info.backend == wgpu::Backend::Gl {
                // On OpenGL ES / EGL (HarmonyOS Maleoon & Android), prefer non-sRGB Rgba8Unorm
                // so eglCreateWindowSurface avoids EGL_GL_COLORSPACE_SRGB config mismatches;
                // our WGSL shaders automatically match via `viewport.w = is_srgb`.
                caps.formats
                    .iter()
                    .copied()
                    .find(|f| *f == wgpu::TextureFormat::Rgba8Unorm)
                    .or_else(|| caps.formats.iter().copied().find(|f| !f.is_srgb()))
                    .or_else(|| caps.formats.first().copied())
                    .unwrap_or(wgpu::TextureFormat::Rgba8Unorm)
            } else {
                caps.formats
                    .iter()
                    .copied()
                    .find(|f| f.is_srgb())
                    .or_else(|| caps.formats.first().copied())
                    .unwrap_or(wgpu::TextureFormat::Bgra8UnormSrgb)
            };
            let present_mode = if caps.present_modes.contains(&wgpu::PresentMode::Mailbox) {
                wgpu::PresentMode::Mailbox
            } else if caps.present_modes.contains(&wgpu::PresentMode::FifoRelaxed) {
                wgpu::PresentMode::FifoRelaxed
            } else if caps.present_modes.contains(&wgpu::PresentMode::Fifo) {
                wgpu::PresentMode::Fifo
            } else {
                caps.present_modes
                    .first()
                    .copied()
                    .unwrap_or(wgpu::PresentMode::Fifo)
            };
            let alpha_mode = caps
                .alpha_modes
                .first()
                .copied()
                .unwrap_or(wgpu::CompositeAlphaMode::Auto);
            let cfg = wgpu::SurfaceConfiguration {
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                format,
                width: width.max(1),
                height: height.max(1),
                present_mode,
                desired_maximum_frame_latency: 1,
                alpha_mode,
                view_formats: Vec::new(),
            };
            surf.configure(&device, &cfg);
            (format, Some(cfg))
        } else {
            (wgpu::TextureFormat::Rgba8UnormSrgb, None)
        };

        let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("nsh-ghostty viewport uniform"),
            size: std::mem::size_of::<ViewportUniform>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let quad_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("nsh-ghostty quad bgl"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let quad_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("nsh-ghostty quad bg"),
            layout: &quad_bgl,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform_buf.as_entire_binding(),
            }],
        });

        let glyph_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("nsh-ghostty glyph bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        multisampled: false,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });

        let atlas = GlyphAtlas::with_system_fonts();
        let atlas_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("nsh-ghostty atlas sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Nearest,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            ..Default::default()
        });
        let (atlas_texture, glyph_bg) = create_atlas_texture_and_bg(
            &device,
            &glyph_bgl,
            &uniform_buf,
            &atlas_sampler,
            atlas.width(),
            atlas.height(),
        );
        let atlas_generation = atlas.generation();

        let quad_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("nsh-ghostty quad wgsl"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(QUAD_WGSL)),
        });
        let glyph_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("nsh-ghostty glyph wgsl"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(GLYPH_WGSL)),
        });

        let pipelines = build_pipelines(
            &device,
            target_format,
            &quad_bgl,
            &glyph_bgl,
            &quad_shader,
            &glyph_shader,
        );

        let initial_quad_cap = 256usize;
        let initial_glyph_cap = 1024usize;
        let quad_buf = create_instance_buffer(
            &device,
            "nsh-ghostty quad instances",
            initial_quad_cap * std::mem::size_of::<QuadInstance>(),
        );
        let glyph_buf = create_instance_buffer(
            &device,
            "nsh-ghostty glyph instances",
            initial_glyph_cap * std::mem::size_of::<GlyphInstance>(),
        );

        Ok(Self {
            _instance: instance,
            adapter,
            device,
            queue,
            adapter_name,
            backend_name,
            surface,
            surface_config,
            uniform_buf,
            quad_bgl,
            quad_bg,
            glyph_bgl,
            glyph_bg,
            atlas_sampler,
            atlas_texture,
            atlas_generation,
            quad_shader,
            glyph_shader,
            pipelines,
            quad_buf,
            quad_cap: initial_quad_cap,
            glyph_buf,
            glyph_cap: initial_glyph_cap,
            glyph_scratch: Vec::with_capacity(initial_glyph_cap),
            last_upload_key: None,
            last_quad_count: 0,
            last_glyph_count: 0,
            offscreen: None,
            atlas,
        })
    }

    /// Name of the active GPU adapter (e.g. `"Apple M4"`).
    pub fn adapter_name(&self) -> &str {
        &self.adapter_name
    }

    /// Active backend name (e.g. `"wgpu-metal"`, `"wgpu-vulkan"`, `"wgpu-dx12"`).
    pub fn backend_name(&self) -> &str {
        &self.backend_name
    }

    /// Resize the attached windowed swapchain surface (no-op if headless).
    pub fn resize_surface(&mut self, width: u32, height: u32) {
        let w = width.max(1);
        let h = height.max(1);
        if let (Some(surface), Some(cfg)) = (&self.surface, &mut self.surface_config)
            && (cfg.width != w || cfg.height != h)
        {
            cfg.width = w;
            cfg.height = h;
            surface.configure(&self.device, cfg);
        }
    }

    /// Render `scene` into an offscreen `Rgba8UnormSrgb` GPU texture in up to 2 instanced draw
    /// calls, read back tightly-packed RGBA8 pixels, and return frame telemetry.
    pub fn render_to_rgba(
        &mut self,
        scene: &GpuScene,
        scale: f32,
    ) -> Result<RenderedGpuFrame, String> {
        let started = Instant::now();
        let scale = scale.clamp(0.5, 4.0);
        let logical_w = scene.width.max(1.0);
        let logical_h = scene.height.max(1.0);
        let phys_w = (logical_w * scale).round().max(1.0) as u32;
        let phys_h = (logical_h * scale).round().max(1.0) as u32;

        self.ensure_pipelines(wgpu::TextureFormat::Rgba8UnormSrgb);
        self.ensure_offscreen(phys_w, phys_h);

        let (quad_count, glyph_count, _uploaded) = self.prepare_scene_buffers(scene, scale, true);

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("nsh-ghostty offscreen encoder"),
            });

        let draw_calls = {
            let target = self.offscreen.as_ref().expect("offscreen initialized");
            self.encode_render_pass(
                &mut encoder,
                &target.view,
                scene.clear_color,
                true,
                quad_count,
                glyph_count,
            )
        };

        let target = self.offscreen.as_ref().expect("offscreen initialized");
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &target.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &target.readback,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(target.padded_bytes_per_row),
                    rows_per_image: Some(target.height),
                },
            },
            wgpu::Extent3d {
                width: target.width,
                height: target.height,
                depth_or_array_layers: 1,
            },
        );

        self.queue.submit([encoder.finish()]);

        let slice = target.readback.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        let _ = self.device.poll(wgpu::PollType::wait_indefinitely());
        rx.recv()
            .map_err(|e| format!("GPU readback channel closed: {e}"))?
            .map_err(|e| format!("GPU readback buffer map failed: {e}"))?;

        let mapped = slice.get_mapped_range();
        let unpadded_row = (target.width as usize) * 4;
        let padded_row = target.padded_bytes_per_row as usize;
        let mut rgba = Vec::with_capacity(unpadded_row * (target.height as usize));
        for row in 0..(target.height as usize) {
            let start = row * padded_row;
            rgba.extend_from_slice(&mapped[start..start + unpadded_row]);
        }
        drop(mapped);
        target.readback.unmap();

        let gpu_time_us = started.elapsed().as_micros() as u64;

        Ok(RenderedGpuFrame {
            width: target.width,
            height: target.height,
            rgba,
            adapter_name: self.adapter_name.clone(),
            backend_name: self.backend_name.clone(),
            quad_count,
            glyph_count,
            draw_calls,
            gpu_time_us,
        })
    }

    /// Render `scene` into an offscreen `Rgba8UnormSrgb` GPU texture and wait for hardware GPU
    /// completion **without** copying pixels back to CPU memory.
    ///
    /// Measures true GPU hardware rendering cost (Pass 1 quads + Pass 2 glyphs) for 120Hz frame
    /// budget verification on Apple Metal, Vulkan, DX12, and HarmonyOS Maleoon GLES 3.2.
    pub fn render_to_offscreen(
        &mut self,
        scene: &GpuScene,
        scale: f32,
    ) -> Result<GpuRenderStats, String> {
        let started = Instant::now();
        let scale = scale.clamp(0.5, 4.0);
        let logical_w = scene.width.max(1.0);
        let logical_h = scene.height.max(1.0);
        let phys_w = (logical_w * scale).round().max(1.0) as u32;
        let phys_h = (logical_h * scale).round().max(1.0) as u32;

        self.ensure_pipelines(wgpu::TextureFormat::Rgba8UnormSrgb);
        self.ensure_offscreen(phys_w, phys_h);

        let (quad_count, glyph_count, uploaded_scene) =
            self.prepare_scene_buffers(scene, scale, true);

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("nsh-ghostty offscreen gpu pass"),
            });
        let draw_calls = {
            let target = self.offscreen.as_ref().expect("offscreen initialized");
            self.encode_render_pass(
                &mut encoder,
                &target.view,
                scene.clear_color,
                true,
                quad_count,
                glyph_count,
            )
        };
        self.queue.submit([encoder.finish()]);
        let _ = self.device.poll(wgpu::PollType::wait_indefinitely());

        let gpu_time_us = started.elapsed().as_micros() as u64;
        let target = self.offscreen.as_ref().expect("offscreen initialized");
        Ok(GpuRenderStats {
            width: target.width,
            height: target.height,
            adapter_name: self.adapter_name.clone(),
            backend_name: self.backend_name.clone(),
            quad_count,
            glyph_count,
            draw_calls,
            gpu_time_us,
            uploaded_scene,
        })
    }

    /// Warm the glyph atlas on `scenes[0]` and benchmark rendering every scene in `scenes` via
    /// [`Self::render_to_offscreen`], returning 120Hz frame-pacing percentiles (`avg`, `p50`, `p95`,
    /// `max`, and sustained hardware `fps`).
    pub fn benchmark_scenes(
        &mut self,
        scenes: &[GpuScene],
        scale: f32,
    ) -> Result<GpuBenchmarkStats, String> {
        if scenes.is_empty() {
            return Err("benchmark_scenes requires at least one GpuScene".to_string());
        }
        // Warm shader pipelines and glyph atlas before timing
        let _ = self.render_to_offscreen(&scenes[0], scale)?;

        let mut samples_ms = Vec::with_capacity(scenes.len());
        let mut draw_calls = 0u32;
        let wall_start = Instant::now();
        for scene in scenes {
            let stats = self.render_to_offscreen(scene, scale)?;
            samples_ms.push((stats.gpu_time_us as f64) / 1000.0);
            draw_calls = stats.draw_calls;
        }
        let total_ms = wall_start.elapsed().as_secs_f64() * 1000.0;
        samples_ms.sort_by(|a, b| a.total_cmp(b));
        let avg_ms = samples_ms.iter().sum::<f64>() / (samples_ms.len() as f64);
        let pct = |p: f64| -> f64 {
            let idx = (((p / 100.0) * (samples_ms.len() as f64)).ceil() as usize)
                .saturating_sub(1)
                .min(samples_ms.len() - 1);
            samples_ms[idx]
        };
        let fps = if total_ms > 0.0 {
            (scenes.len() as f64) / (total_ms / 1000.0)
        } else {
            0.0
        };
        Ok(GpuBenchmarkStats {
            adapter_name: self.adapter_name.clone(),
            backend_name: self.backend_name.clone(),
            frames: scenes.len(),
            total_ms,
            fps,
            avg_ms,
            p50_ms: pct(50.0),
            p95_ms: pct(95.0),
            max_ms: *samples_ms.last().unwrap_or(&0.0),
            draw_calls_per_frame: draw_calls,
        })
    }

    /// Render `scene` directly to the attached windowed [`wgpu::Surface`] and present it.
    ///
    /// Returns the number of GPU draw calls issued (`<= 2`).
    pub fn render_to_surface(&mut self, scene: &GpuScene, scale: f32) -> Result<u32, String> {
        let scale = scale.clamp(0.5, 4.0);
        let format = self
            .surface_config
            .as_ref()
            .ok_or_else(|| "WgpuTerminalRenderer has no attached window surface".to_string())?
            .format;

        self.ensure_pipelines(format);
        let is_srgb = format.is_srgb();
        let (quad_count, glyph_count, _uploaded) =
            self.prepare_scene_buffers(scene, scale, is_srgb);

        let surface = self
            .surface
            .as_ref()
            .ok_or_else(|| "missing wgpu surface".to_string())?;

        let frame = match surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(tex)
            | wgpu::CurrentSurfaceTexture::Suboptimal(tex) => tex,
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                if let Some(cfg) = &self.surface_config {
                    surface.configure(&self.device, cfg);
                }
                match surface.get_current_texture() {
                    wgpu::CurrentSurfaceTexture::Success(tex)
                    | wgpu::CurrentSurfaceTexture::Suboptimal(tex) => tex,
                    other => {
                        return Err(format!(
                            "wgpu surface unavailable after reconfigure: {other:?}"
                        ));
                    }
                }
            }
            wgpu::CurrentSurfaceTexture::Occluded | wgpu::CurrentSurfaceTexture::Timeout => {
                return Ok(0);
            }
            other => {
                return Err(format!("wgpu surface acquire error: {other:?}"));
            }
        };

        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("nsh-ghostty surface encoder"),
            });
        let draw_calls = self.encode_render_pass(
            &mut encoder,
            &view,
            scene.clear_color,
            is_srgb,
            quad_count,
            glyph_count,
        );
        self.queue.submit([encoder.finish()]);
        frame.present();
        Ok(draw_calls)
    }

    fn ensure_pipelines(&mut self, format: wgpu::TextureFormat) {
        if self.pipelines.format != format {
            self.pipelines = build_pipelines(
                &self.device,
                format,
                &self.quad_bgl,
                &self.glyph_bgl,
                &self.quad_shader,
                &self.glyph_shader,
            );
        }
    }

    fn ensure_offscreen(&mut self, width: u32, height: u32) {
        let needs_recreate = match &self.offscreen {
            Some(t) => t.width != width || t.height != height,
            None => true,
        };
        if !needs_recreate {
            return;
        }
        let unpadded = width * 4;
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let padded_bytes_per_row = unpadded.div_ceil(align) * align;

        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("nsh-ghostty offscreen rgba"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let readback = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("nsh-ghostty offscreen readback"),
            size: (padded_bytes_per_row as u64) * (height as u64),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });

        self.offscreen = Some(OffscreenTarget {
            width,
            height,
            padded_bytes_per_row,
            texture,
            view,
            readback,
        });
    }

    fn prepare_scene_buffers(
        &mut self,
        scene: &GpuScene,
        scale: f32,
        linearize_srgb: bool,
    ) -> (usize, usize, bool) {
        let text_bytes: usize = scene.glyph_runs.iter().map(|r| r.text.len()).sum();
        let upload_key = UploadCacheKey {
            revision: scene.revision,
            width_bits: scene.width.to_bits(),
            height_bits: scene.height.to_bits(),
            scale_bits: scale.to_bits(),
            linearize_srgb,
            quad_count: scene.quads.len(),
            run_count: scene.glyph_runs.len(),
            text_bytes,
        };
        if scene.revision != 0 && self.last_upload_key == Some(upload_key) {
            return (self.last_quad_count, self.last_glyph_count, false);
        }

        let uniform = ViewportUniform {
            viewport: [
                scene.width.max(1.0),
                scene.height.max(1.0),
                scale,
                if linearize_srgb { 1.0 } else { 0.0 },
            ],
        };
        self.queue
            .write_buffer(&self.uniform_buf, 0, bytemuck::bytes_of(&uniform));

        // Upload Pass 1 quads
        let quad_count = scene.quads.len();
        if quad_count > 0 {
            if quad_count > self.quad_cap {
                self.quad_cap = quad_count.next_power_of_two();
                self.quad_buf = create_instance_buffer(
                    &self.device,
                    "nsh-ghostty quad instances",
                    self.quad_cap * std::mem::size_of::<QuadInstance>(),
                );
            }
            self.queue
                .write_buffer(&self.quad_buf, 0, bytemuck::cast_slice(&scene.quads));
        }

        // Rasterize & build Pass 2 glyph instances
        self.glyph_scratch.clear();
        let font_px = ((scene.line_height * 0.74).clamp(8.0, 96.0)) * scale;
        let baseline_offset = scene.line_height * 0.78;
        let inv_scale = 1.0 / scale;

        for run in &scene.glyph_runs {
            let bold = (run.flags & GLYPH_FLAG_BOLD) != 0;
            let italic = (run.flags & GLYPH_FLAG_ITALIC) != 0;
            let faint = (run.flags & GLYPH_FLAG_FAINT) != 0;

            let mut color = run.color;
            if faint {
                color[3] *= 0.55;
            }

            let mut cell_offset = 0u32;
            for ch in run.text.chars() {
                let char_cells = UnicodeWidthChar::width(ch).unwrap_or(1).max(1) as u32;
                if ch != ' ' && !ch.is_control() {
                    let key = GlyphKey::new(ch, bold, italic, font_px);
                    let entry = self.atlas.rasterize(key);
                    if entry.size[0] > 0.0 && entry.size[1] > 0.0 {
                        let cell_x = run.x + (cell_offset as f32) * scene.cell_width;
                        let gx = cell_x + entry.offset[0] * inv_scale;
                        let gy = run.y + baseline_offset - entry.offset[1] * inv_scale;
                        let gw = entry.size[0] * inv_scale;
                        let gh = entry.size[1] * inv_scale;
                        self.glyph_scratch.push(GlyphInstance {
                            rect: [gx, gy, gw, gh],
                            uv_rect: entry.uv,
                            color,
                        });
                    }
                }
                cell_offset += char_cells;
            }
        }

        // Upload dirty atlas pixels (recreating GPU texture if atlas grew/reset)
        self.sync_atlas_texture();

        let glyph_count = self.glyph_scratch.len();
        if glyph_count > 0 {
            if glyph_count > self.glyph_cap {
                self.glyph_cap = glyph_count.next_power_of_two();
                self.glyph_buf = create_instance_buffer(
                    &self.device,
                    "nsh-ghostty glyph instances",
                    self.glyph_cap * std::mem::size_of::<GlyphInstance>(),
                );
            }
            self.queue.write_buffer(
                &self.glyph_buf,
                0,
                bytemuck::cast_slice(&self.glyph_scratch),
            );
        }

        self.last_upload_key = Some(upload_key);
        self.last_quad_count = quad_count;
        self.last_glyph_count = glyph_count;

        (quad_count, glyph_count, true)
    }

    fn sync_atlas_texture(&mut self) {
        if self.atlas.generation() != self.atlas_generation {
            let (tex, bg) = create_atlas_texture_and_bg(
                &self.device,
                &self.glyph_bgl,
                &self.uniform_buf,
                &self.atlas_sampler,
                self.atlas.width(),
                self.atlas.height(),
            );
            self.atlas_texture = tex;
            self.glyph_bg = bg;
            self.atlas_generation = self.atlas.generation();
        }

        if let Some(dirty) = self.atlas.take_dirty_region() {
            let atlas_w = self.atlas.width();
            let pixels = self.atlas.pixels();
            let start = (dirty.y as usize) * (atlas_w as usize) + (dirty.x as usize);
            let slice = &pixels[start..];
            self.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &self.atlas_texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d {
                        x: dirty.x,
                        y: dirty.y,
                        z: 0,
                    },
                    aspect: wgpu::TextureAspect::All,
                },
                slice,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(atlas_w),
                    rows_per_image: None,
                },
                wgpu::Extent3d {
                    width: dirty.width,
                    height: dirty.height,
                    depth_or_array_layers: 1,
                },
            );
        }
    }

    fn encode_render_pass(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        clear_srgb: [f32; 4],
        is_srgb: bool,
        quad_count: usize,
        glyph_count: usize,
    ) -> u32 {
        let clear = if is_srgb {
            wgpu::Color {
                r: srgb_to_linear_f64(clear_srgb[0] as f64),
                g: srgb_to_linear_f64(clear_srgb[1] as f64),
                b: srgb_to_linear_f64(clear_srgb[2] as f64),
                a: clear_srgb[3] as f64,
            }
        } else {
            wgpu::Color {
                r: clear_srgb[0] as f64,
                g: clear_srgb[1] as f64,
                b: clear_srgb[2] as f64,
                a: clear_srgb[3] as f64,
            }
        };

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("nsh-ghostty main pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(clear),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });

        let mut draw_calls = 0u32;

        // Pass 1: instanced quads (backgrounds, highlights, underlines, cursor, scrollbar)
        if quad_count > 0 {
            pass.set_pipeline(&self.pipelines.quad);
            pass.set_bind_group(0, &self.quad_bg, &[]);
            pass.set_vertex_buffer(0, self.quad_buf.slice(..));
            pass.draw(0..6, 0..(quad_count as u32));
            draw_calls += 1;
        }

        // Pass 2: instanced glyphs from R8Unorm atlas
        if glyph_count > 0 {
            pass.set_pipeline(&self.pipelines.glyph);
            pass.set_bind_group(0, &self.glyph_bg, &[]);
            pass.set_vertex_buffer(0, self.glyph_buf.slice(..));
            pass.draw(0..6, 0..(glyph_count as u32));
            draw_calls += 1;
        }

        draw_calls
    }

    /// Reference to the underlying [`wgpu::Adapter`] metadata.
    pub fn adapter_info(&self) -> wgpu::AdapterInfo {
        self.adapter.get_info()
    }
}

/// Probe and cache the host machine's active hardware GPU backend description
/// (e.g. `"wgpu-metal (Apple M4 Max)"`).
pub fn probe_gpu_backend() -> Option<String> {
    static PROBED: OnceLock<Option<String>> = OnceLock::new();
    PROBED
        .get_or_init(|| {
            let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
                backends: wgpu::Backends::PRIMARY | wgpu::Backends::GL,
                ..wgpu::InstanceDescriptor::new_without_display_handle()
            });
            let adapter =
                pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
                    power_preference: wgpu::PowerPreference::HighPerformance,
                    compatible_surface: None,
                    force_fallback_adapter: false,
                }))
                .ok()?;
            let info = adapter.get_info();
            Some(format!(
                "{} ({})",
                format_backend_name(info.backend),
                info.name
            ))
        })
        .clone()
}

fn format_backend_name(backend: wgpu::Backend) -> String {
    match backend {
        wgpu::Backend::Metal => "wgpu-metal".to_string(),
        wgpu::Backend::Vulkan => "wgpu-vulkan".to_string(),
        wgpu::Backend::Dx12 => "wgpu-dx12".to_string(),
        wgpu::Backend::Gl => "wgpu-gles".to_string(),
        wgpu::Backend::BrowserWebGpu => "wgpu-webgpu".to_string(),
        wgpu::Backend::Noop => "wgpu-noop".to_string(),
    }
}

fn srgb_to_linear_f64(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn create_instance_buffer(device: &wgpu::Device, label: &str, size_bytes: usize) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some(label),
        size: size_bytes.max(64) as u64,
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

fn create_atlas_texture_and_bg(
    device: &wgpu::Device,
    glyph_bgl: &wgpu::BindGroupLayout,
    uniform_buf: &wgpu::Buffer,
    sampler: &wgpu::Sampler,
    width: u32,
    height: u32,
) -> (wgpu::Texture, wgpu::BindGroup) {
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("nsh-ghostty glyph atlas r8"),
        size: wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::R8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("nsh-ghostty glyph bg"),
        layout: glyph_bgl,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform_buf.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::TextureView(&view),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: wgpu::BindingResource::Sampler(sampler),
            },
        ],
    });
    (texture, bg)
}

fn build_pipelines(
    device: &wgpu::Device,
    format: wgpu::TextureFormat,
    quad_bgl: &wgpu::BindGroupLayout,
    glyph_bgl: &wgpu::BindGroupLayout,
    quad_shader: &wgpu::ShaderModule,
    glyph_shader: &wgpu::ShaderModule,
) -> Pipelines {
    let quad_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("nsh-ghostty quad pipeline layout"),
        bind_group_layouts: &[Some(quad_bgl)],
        immediate_size: 0,
    });

    const QUAD_ATTRS: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![
        0 => Float32x4,
        1 => Float32x4,
        2 => Uint32,
        3 => Float32x3
    ];

    let quad = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("nsh-ghostty quad pipeline"),
        layout: Some(&quad_layout),
        vertex: wgpu::VertexState {
            module: quad_shader,
            entry_point: Some("vs_main"),
            compilation_options: Default::default(),
            buffers: &[wgpu::VertexBufferLayout {
                array_stride: std::mem::size_of::<QuadInstance>() as u64,
                step_mode: wgpu::VertexStepMode::Instance,
                attributes: &QUAD_ATTRS,
            }],
        },
        primitive: wgpu::PrimitiveState {
            topology: wgpu::PrimitiveTopology::TriangleList,
            ..Default::default()
        },
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        fragment: Some(wgpu::FragmentState {
            module: quad_shader,
            entry_point: Some("fs_main"),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        multiview_mask: None,
        cache: None,
    });

    let glyph_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("nsh-ghostty glyph pipeline layout"),
        bind_group_layouts: &[Some(glyph_bgl)],
        immediate_size: 0,
    });

    const GLYPH_ATTRS: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![
        0 => Float32x4,
        1 => Float32x4,
        2 => Float32x4
    ];

    let glyph = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("nsh-ghostty glyph pipeline"),
        layout: Some(&glyph_layout),
        vertex: wgpu::VertexState {
            module: glyph_shader,
            entry_point: Some("vs_main"),
            compilation_options: Default::default(),
            buffers: &[wgpu::VertexBufferLayout {
                array_stride: std::mem::size_of::<GlyphInstance>() as u64,
                step_mode: wgpu::VertexStepMode::Instance,
                attributes: &GLYPH_ATTRS,
            }],
        },
        primitive: wgpu::PrimitiveState {
            topology: wgpu::PrimitiveTopology::TriangleList,
            ..Default::default()
        },
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        fragment: Some(wgpu::FragmentState {
            module: glyph_shader,
            entry_point: Some("fs_main"),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        multiview_mask: None,
        cache: None,
    });

    Pipelines {
        format,
        quad,
        glyph,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu::scene::{
        GLYPH_FLAG_BOLD, GLYPH_FLAG_WIDE, GpuGlyphRun, QUAD_KIND_CURLY_UNDERLINE,
        QUAD_KIND_HOLLOW_BORDER, QUAD_KIND_ROUNDED_PILL, QUAD_KIND_SOLID_RECT,
    };

    #[test]
    fn headless_gpu_renders_quads_curly_underline_and_glyphs() {
        let mut renderer = match WgpuTerminalRenderer::new_headless() {
            Ok(r) => r,
            Err(err) => {
                eprintln!("skipping headless GPU test (no adapter): {err}");
                return;
            }
        };

        let scene = GpuScene {
            revision: 1,
            cols: 40,
            rows: 8,
            width: 320.0,
            height: 160.0,
            cell_width: 8.0,
            line_height: 18.0,
            padding: 8.0,
            clear_color: [0.086, 0.098, 0.133, 1.0],
            quads: vec![
                // Solid green highlight box on row 0
                QuadInstance {
                    rect: [8.0, 8.0, 96.0, 18.0],
                    color: [0.15, 0.65, 0.25, 1.0],
                    kind: QUAD_KIND_SOLID_RECT,
                    params: [0.0; 3],
                },
                // Red analytic curly underline on row 1
                QuadInstance {
                    rect: [8.0, 40.0, 120.0, 4.0],
                    color: [0.95, 0.2, 0.2, 1.0],
                    kind: QUAD_KIND_CURLY_UNDERLINE,
                    params: [1.3, 6.0, 0.0],
                },
                // Cyan hollow cursor on row 2
                QuadInstance {
                    rect: [8.0, 44.0, 12.0, 18.0],
                    color: [0.2, 0.85, 0.95, 1.0],
                    kind: QUAD_KIND_HOLLOW_BORDER,
                    params: [1.5, 0.0, 0.0],
                },
                // Scrollbar pill on right edge
                QuadInstance {
                    rect: [312.0, 20.0, 5.0, 60.0],
                    color: [0.85, 0.9, 1.0, 0.6],
                    kind: QUAD_KIND_ROUNDED_PILL,
                    params: [2.5, 0.0, 0.0],
                },
            ],
            glyph_runs: vec![
                GpuGlyphRun {
                    col: 0,
                    row: 0,
                    x: 8.0,
                    y: 8.0,
                    color: [1.0, 1.0, 1.0, 1.0],
                    flags: GLYPH_FLAG_BOLD,
                    text: "Ghostty GPU".to_string(),
                },
                GpuGlyphRun {
                    col: 0,
                    row: 3,
                    x: 8.0,
                    y: 62.0,
                    color: [1.0, 0.9, 0.3, 1.0],
                    flags: GLYPH_FLAG_WIDE,
                    text: "中文GPU".to_string(),
                },
            ],
        };

        let frame = renderer
            .render_to_rgba(&scene, 1.0)
            .expect("offscreen GPU render succeeds");
        assert_eq!(frame.width, 320);
        assert_eq!(frame.height, 160);
        assert_eq!(frame.rgba.len(), 320 * 160 * 4);
        assert_eq!(frame.draw_calls, 2);
        assert_eq!(frame.quad_count, 4);
        assert!(frame.glyph_count >= 10);

        let pixel = |x: u32, y: u32| -> [u8; 4] {
            let i = ((y * frame.width + x) * 4) as usize;
            [
                frame.rgba[i],
                frame.rgba[i + 1],
                frame.rgba[i + 2],
                frame.rgba[i + 3],
            ]
        };

        // Background corner matches clear color (#161922 -> ~[22, 25, 34, 255])
        let bg = pixel(2, 2);
        assert!((bg[0] as i32 - 22).abs() <= 2, "bg={bg:?}");
        assert!((bg[1] as i32 - 25).abs() <= 2, "bg={bg:?}");
        assert!((bg[2] as i32 - 34).abs() <= 2, "bg={bg:?}");
        assert_eq!(bg[3], 255);

        // Green box + white glyphs present on row 0
        let mut saw_green = false;
        let mut saw_bright_glyph = false;
        for y in 8..26 {
            for x in 8..104 {
                let p = pixel(x, y);
                if p[1] > 140 && p[0] < 80 {
                    saw_green = true;
                }
                if p[0] > 180 && p[1] > 180 && p[2] > 180 {
                    saw_bright_glyph = true;
                }
            }
        }
        assert!(saw_green, "expected green quad pixels in row 0");
        assert!(saw_bright_glyph, "expected white glyph pixels over row 0");

        // Curly underline emits red pixels on row 1
        let mut saw_red_wave = false;
        for y in 40..44 {
            for x in 8..128 {
                let p = pixel(x, y);
                if p[0] > 160 && p[1] < 80 {
                    saw_red_wave = true;
                }
            }
        }
        assert!(saw_red_wave, "expected analytic red curly underline pixels");

        // Yellow wide CJK + ASCII glyphs on row 3
        let mut saw_yellow_glyph = false;
        for y in 62..82 {
            for x in 8..80 {
                let p = pixel(x, y);
                if p[0] > 160 && p[1] > 140 && p[2] < 120 {
                    saw_yellow_glyph = true;
                }
            }
        }
        assert!(
            saw_yellow_glyph,
            "expected yellow CJK glyph pixels on row 3"
        );

        // Zero-readback offscreen render + incremental revision cache hit check
        let cached = renderer
            .render_to_offscreen(&scene, 1.0)
            .expect("offscreen GPU render succeeds");
        assert_eq!(cached.draw_calls, 2);
        assert!(
            !cached.uploaded_scene,
            "same revision should skip re-upload"
        );

        // 120-frame streaming benchmark stays comfortably inside 120Hz (8.33ms) budget
        let scenes: Vec<GpuScene> = (1..=120u64)
            .map(|rev| {
                let mut s = scene.clone();
                s.revision = rev + 10;
                s.glyph_runs[0].text = format!("Frame {rev:03}/120 120Hz GPU");
                s
            })
            .collect();
        let bench = renderer
            .benchmark_scenes(&scenes, 1.0)
            .expect("120-frame GPU benchmark succeeds");
        eprintln!(
            "[wgpu 120Hz bench] {} ({}): {}f in {:.2}ms -> {:.1} FPS (avg {:.3}ms, p50 {:.3}ms, p95 {:.3}ms, max {:.3}ms, {} draws/f)",
            bench.adapter_name,
            bench.backend_name,
            bench.frames,
            bench.total_ms,
            bench.fps,
            bench.avg_ms,
            bench.p50_ms,
            bench.p95_ms,
            bench.max_ms,
            bench.draw_calls_per_frame,
        );
        assert_eq!(bench.frames, 120);
        assert_eq!(bench.draw_calls_per_frame, 2);
        assert!(
            bench.p95_ms < 8.33,
            "120Hz GPU p95 {:.3}ms exceeded 8.33ms budget on {}",
            bench.p95_ms,
            bench.adapter_name
        );
    }
}
