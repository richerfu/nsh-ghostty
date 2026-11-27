//! macOS Apple Metal GPU surface (`#[native_components(macos)]`) and local host
//! environment helpers (`#[native_module("nsh-ghostty-macos/native")]`) for the
//! standalone `nsh-ghostty` macOS TTY terminal app.

use nsh_core::prelude::{Registry, module, native_module};

/// Host environment helpers exposed to the macOS terminal app UI.
#[module]
pub struct MacHost;

#[module]
impl MacHost {
    /// Return the user's preferred login shell path (`$SHELL`, falling back to `/bin/zsh` or `/bin/sh`).
    pub fn default_shell() -> String {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() && std::path::Path::new(trimmed).is_file() {
                return trimmed.to_owned();
            }
        }
        if std::path::Path::new("/bin/zsh").is_file() {
            "/bin/zsh".to_owned()
        } else {
            "/bin/sh".to_owned()
        }
    }

    /// Return the user's home directory (`$HOME`, falling back to `/tmp`).
    pub fn home_dir() -> String {
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() && std::path::Path::new(trimmed).is_dir() {
                return trimmed.to_owned();
            }
        }
        "/tmp".to_owned()
    }

    /// Return the current username (`$USER` / `$LOGNAME`, falling back to `"user"`).
    pub fn user_name() -> String {
        for key in ["USER", "LOGNAME"] {
            if let Ok(val) = std::env::var(key) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_owned();
                }
            }
        }
        "user".to_owned()
    }

    /// Return an optional initial theme override from `GHOSTTY_NSH_THEME` (empty when unset).
    pub fn initial_theme() -> String {
        std::env::var("GHOSTTY_NSH_THEME")
            .ok()
            .map(|s| s.trim().to_owned())
            .unwrap_or_default()
    }

    /// Return an optional initial renderer override from `GHOSTTY_NSH_RENDERER` (empty when unset).
    pub fn initial_renderer() -> String {
        std::env::var("GHOSTTY_NSH_RENDERER")
            .ok()
            .map(|s| s.trim().to_owned())
            .unwrap_or_default()
    }

    /// Return an optional startup shell command from `GHOSTTY_NSH_CMD` (empty when unset).
    pub fn initial_command() -> String {
        std::env::var("GHOSTTY_NSH_CMD")
            .ok()
            .map(|s| s.trim().to_owned())
            .unwrap_or_default()
    }

    /// Return `true` when `GHOSTTY_NSH_CRT=1` requests CRT post-processing on launch.
    pub fn initial_crt() -> bool {
        std::env::var("GHOSTTY_NSH_CRT")
            .ok()
            .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "on"))
    }
}

#[native_module("nsh-ghostty-macos/native")]
fn native(registry: &mut Registry) {
    registry.module::<MacHost>();
}

#[cfg(target_os = "macos")]
mod macos_surface {
    use std::ffi::c_void;
    use std::rc::Rc;

    use nsh_core::JsonValue;
    use nsh_ghostty::{
        PlatformSurface, PlatformSurfaceKind, gpu::registry::NATIVE_SURFACE_COMPONENT,
    };
    use nsh_platform_macos::{
        ComponentContext, Components, NativeComponent,
        objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained},
        objc2_app_kit::{NSResponder, NSScreen, NSView},
        objc2_foundation::{NSObject, NSObjectProtocol, NSPoint, NSRect},
    };

    define_class!(
        /// Layer-backed `NSView` that hosts `wgpu`'s `CAMetalLayer` while letting all pointer
        /// events pass straight through to NSH's `<GhosttyTerminal>` input/selection handlers.
        #[unsafe(super(NSView, NSResponder, NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "NshGhosttyMetalView"]
        struct GhosttyMetalView;

        unsafe impl NSObjectProtocol for GhosttyMetalView {}

        impl GhosttyMetalView {
            #[unsafe(method_id(hitTest:))]
            fn hit_test(&self, _point: NSPoint) -> Option<Retained<NSView>> {
                None
            }
        }
    );

    impl GhosttyMetalView {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            // SAFETY: `initWithFrame:` is `NSView`'s designated initializer on the main thread.
            let view: Retained<Self> =
                unsafe { msg_send![Self::alloc(mtm), initWithFrame: NSRect::ZERO] };
            view.setWantsLayer(true);
            view
        }
    }

    /// Hardware-accelerated Apple Metal (`wgpu-metal-nsview`) native component backing
    /// `"nsh-ghostty.surface"` inside `<GhosttyTerminal>`.
    struct MacGhosttySurface {
        // Declared BEFORE `view` so `wgpu::Surface` is dropped while `NSView` is still alive.
        surface: Option<PlatformSurface>,
        view: Retained<GhosttyMetalView>,
        session_id: u64,
        width_pt: f32,
        height_pt: f32,
        last_phys_w: u32,
        last_phys_h: u32,
        last_scale: f32,
        init_failed: bool,
    }

    impl Drop for MacGhosttySurface {
        fn drop(&mut self) {
            self.surface = None;
        }
    }

    impl MacGhosttySurface {
        fn new(_ctx: ComponentContext) -> Self {
            let mtm = MainThreadMarker::new()
                .expect("NSH macOS NativeComponent factory runs on the main thread");
            let view = GhosttyMetalView::new(mtm);
            Self {
                surface: None,
                view,
                session_id: 0,
                width_pt: 0.0,
                height_pt: 0.0,
                last_phys_w: 0,
                last_phys_h: 0,
                last_scale: 2.0,
                init_failed: false,
            }
        }

        fn current_scale(&self) -> f32 {
            let scale = self
                .view
                .window()
                .map(|w| w.backingScaleFactor())
                .or_else(|| {
                    let mtm = MainThreadMarker::new()?;
                    NSScreen::mainScreen(mtm).map(|s| s.backingScaleFactor())
                })
                .unwrap_or(2.0);
            (scale as f32).clamp(1.0, 4.0)
        }

        fn effective_logical_size(&self) -> (f32, f32) {
            if self.width_pt >= 1.0 && self.height_pt >= 1.0 {
                return (self.width_pt, self.height_pt);
            }
            let sz = self.view.bounds().size;
            (sz.width as f32, sz.height as f32)
        }

        fn sync_and_render(&mut self) {
            if self.init_failed || self.session_id == 0 {
                return;
            }
            let (w_pt, h_pt) = self.effective_logical_size();
            if w_pt < 1.0 || h_pt < 1.0 {
                return;
            }
            let scale = self.current_scale();
            let phys_w = (w_pt * scale).round().max(1.0) as u32;
            let phys_h = (h_pt * scale).round().max(1.0) as u32;

            if self.surface.is_none() {
                let ns_view_ptr = Retained::as_ptr(&self.view) as *mut c_void;
                // SAFETY: `self.view` is a live layer-backed `NSView` on the main thread and
                // `self.surface` is always dropped before `self.view`.
                match unsafe {
                    PlatformSurface::attach_macos_ns_view(ns_view_ptr, phys_w, phys_h, scale)
                } {
                    Ok(surf) => {
                        self.surface = Some(surf);
                        self.last_phys_w = phys_w;
                        self.last_phys_h = phys_h;
                        self.last_scale = scale;
                    }
                    Err(err) => {
                        eprintln!("[nsh-ghostty/macos] Metal surface attach failed: {err}");
                        self.init_failed = true;
                        return;
                    }
                }
            } else if phys_w != self.last_phys_w
                || phys_h != self.last_phys_h
                || (scale - self.last_scale).abs() > 0.01
            {
                if let Some(surf) = self.surface.as_mut() {
                    surf.resize(phys_w, phys_h, scale);
                }
                self.last_phys_w = phys_w;
                self.last_phys_h = phys_h;
                self.last_scale = scale;
            }

            if let Some(surf) = self.surface.as_mut()
                && let Err(err) = surf.render_session(self.session_id)
            {
                eprintln!("[nsh-ghostty/macos] Metal frame render error: {err}");
            }
        }
    }

    impl NativeComponent for MacGhosttySurface {
        fn view(&self) -> Retained<NSView> {
            Retained::into_super(self.view.clone())
        }

        fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
            match name {
                "sessionId" => {
                    if let Some(id) = value.and_then(|v| v.as_u64()) {
                        self.session_id = id;
                    }
                    self.sync_and_render();
                }
                "width" => {
                    if let Some(w) = value.and_then(|v| v.as_f64()) {
                        self.width_pt = w.max(0.0) as f32;
                    }
                    self.sync_and_render();
                }
                "height" => {
                    if let Some(h) = value.and_then(|v| v.as_f64()) {
                        self.height_pt = h.max(0.0) as f32;
                    }
                    self.sync_and_render();
                }
                "frameRev" | "postProcessShader" | "theme" | "ligatures" | "focused" => {
                    self.sync_and_render();
                }
                _ => {}
            }
        }
    }

    pub fn register(components: &Components) {
        PlatformSurfaceKind::MacOsAppKit.register_backend();
        components.register(
            NATIVE_SURFACE_COMPONENT,
            Rc::new(|ctx| Box::new(MacGhosttySurface::new(ctx))),
        );
    }
}

#[nsh_core::prelude::native_components(macos)]
fn register_macos_components(components: &nsh_platform_macos::Components) {
    macos_surface::register(components);
}
