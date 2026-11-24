//! Stable C-ABI bridge for native GPU surface hosts.
//!
//! Allows HarmonyOS C-API / ArkTS N-API (`libnsh_platform_harmonyos.so`), iOS Swift, Android JNI,
//! and custom C/C++ embedders to pull binary `GHFR` [`GpuScene`](super::scene::GpuScene) packets
//! from [`SurfaceRegistry`](super::registry::SurfaceRegistry) without coupling to Rust ABI types.

use std::slice;

use super::registry::{encode_session_packet, register_surface_backend_owned, session_revision};

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
use std::ffi::c_void;

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
use super::registry::acquire_scene;

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
use super::wgpu_renderer::WgpuTerminalRenderer;

/// Encode the latest published [`GpuScene`](super::scene::GpuScene) for `session_id` into a newly
/// allocated heap buffer containing a binary `GHFR` packet.
///
/// On success, writes the buffer pointer to `*out_ptr`, writes its byte length to `*out_len`, and
/// returns `true`. The caller MUST release the buffer with [`nsh_ghostty_surface_packet_free`].
///
/// Returns `false` (and leaves outputs untouched or zeroed when non-null) if `out_ptr` or `out_len`
/// is null or no scene has been published for `session_id`.
///
/// # Safety
/// `out_ptr` and `out_len`, when non-null, must be valid, properly aligned writable pointers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_surface_packet_encode(
    session_id: u64,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
) -> bool {
    if out_ptr.is_null() || out_len.is_null() {
        return false;
    }

    let Some(packet) = encode_session_packet(session_id) else {
        unsafe {
            *out_ptr = std::ptr::null_mut();
            *out_len = 0;
        }
        return false;
    };

    let boxed: Box<[u8]> = packet.into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut u8;

    unsafe {
        *out_ptr = ptr;
        *out_len = len;
    }
    true
}

/// Free a packet buffer previously returned by [`nsh_ghostty_surface_packet_encode`].
///
/// Passing a null pointer or zero length is a safe no-op.
///
/// # Safety
/// `ptr` and `len` must be the exact values produced by a prior successful call to
/// [`nsh_ghostty_surface_packet_encode`] and must not have been freed already.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_surface_packet_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    unsafe {
        let slice_ptr = std::ptr::slice_from_raw_parts_mut(ptr, len);
        drop(Box::from_raw(slice_ptr));
    }
}

/// Return the current monotonic frame revision number for `session_id` (`0` if unknown or empty).
///
/// Native hosts (e.g., an HarmonyOS `NativeVSync` / `XComponent` draw loop) can poll this cheap
/// counter and call [`nsh_ghostty_surface_packet_encode`] only when the revision advances.
#[unsafe(no_mangle)]
pub extern "C" fn nsh_ghostty_surface_revision(session_id: u64) -> u64 {
    session_revision(session_id)
}

/// Register a native GPU surface backend identifier (UTF-8, non-empty) from C / C++ / ArkTS N-API.
///
/// Returns `true` when `name_ptr` points to a valid non-empty UTF-8 string.
///
/// # Safety
/// `name_ptr` must be valid for reads of `name_len` bytes when `name_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_surface_register_backend(
    name_ptr: *const u8,
    name_len: usize,
) -> bool {
    if name_ptr.is_null() || name_len == 0 || name_len > 256 {
        return false;
    }
    let bytes = unsafe { slice::from_raw_parts(name_ptr, name_len) };
    let Ok(name) = std::str::from_utf8(bytes) else {
        return false;
    };
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return false;
    }
    register_surface_backend_owned(trimmed.to_owned());
    true
}

/// Opaque native HarmonyOS `XComponent` surface wrapping [`WgpuTerminalRenderer`].
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
struct OhosWgpuHandle {
    renderer: WgpuTerminalRenderer,
    scale: f32,
    last_revision: u64,
}

/// Create a live [`WgpuTerminalRenderer`] bound to a HarmonyOS / OpenHarmony `OHNativeWindow*`
/// obtained from `OH_NativeXComponent_Callback::OnSurfaceCreated`.
///
/// Returns an opaque handle to pass to [`nsh_ghostty_wgpu_ohos_resize`],
/// [`nsh_ghostty_wgpu_ohos_render_session`], and [`nsh_ghostty_wgpu_ohos_destroy`], or null on
/// failure.
///
/// # Safety
/// `native_window` must be a valid non-null `OHNativeWindow*` retained until
/// [`nsh_ghostty_wgpu_ohos_destroy`] is called.
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_wgpu_ohos_create(
    native_window: *mut c_void,
    width_px: u32,
    height_px: u32,
    scale: f32,
) -> *mut c_void {
    if native_window.is_null() {
        return std::ptr::null_mut();
    }
    let Ok(renderer) =
        (unsafe { WgpuTerminalRenderer::from_ohos_window(native_window, width_px, height_px) })
    else {
        return std::ptr::null_mut();
    };
    let handle = Box::new(OhosWgpuHandle {
        renderer,
        scale: scale.clamp(0.5, 4.0),
        last_revision: 0,
    });
    Box::into_raw(handle) as *mut c_void
}

/// Resize a HarmonyOS `XComponent` [`WgpuTerminalRenderer`] surface handle.
///
/// # Safety
/// `handle` must be a live pointer returned by [`nsh_ghostty_wgpu_ohos_create`] (or null).
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_wgpu_ohos_resize(
    handle: *mut c_void,
    width_px: u32,
    height_px: u32,
    scale: f32,
) {
    if handle.is_null() {
        return;
    }
    let state = unsafe { &mut *(handle as *mut OhosWgpuHandle) };
    state.scale = scale.clamp(0.5, 4.0);
    state.renderer.resize_surface(width_px, height_px);
    state.last_revision = 0;
}

/// Render the latest published [`GpuScene`](super::scene::GpuScene) for `session_id` onto the
/// HarmonyOS `XComponent` surface handle if its revision has advanced.
///
/// Returns `> 0` (draw call count) when a new frame was rendered & presented, `0` when the
/// revision had not changed, or `-1` on error / null handle.
///
/// # Safety
/// `handle` must be a live pointer returned by [`nsh_ghostty_wgpu_ohos_create`] (or null).
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_wgpu_ohos_render_session(
    handle: *mut c_void,
    session_id: u64,
) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let state = unsafe { &mut *(handle as *mut OhosWgpuHandle) };
    let rev = session_revision(session_id);
    if rev == 0 || rev == state.last_revision {
        return 0;
    }
    let Some(scene) = acquire_scene(session_id) else {
        return 0;
    };
    match state.renderer.render_to_surface(&scene, state.scale) {
        Ok(draws) => {
            state.last_revision = rev;
            draws as i32
        }
        Err(_) => -1,
    }
}

/// Destroy a HarmonyOS `XComponent` [`WgpuTerminalRenderer`] handle created by
/// [`nsh_ghostty_wgpu_ohos_create`]. Passing null is a safe no-op.
///
/// # Safety
/// `handle` must be either null or a live pointer returned by [`nsh_ghostty_wgpu_ohos_create`]
/// that has not already been destroyed.
#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nsh_ghostty_wgpu_ohos_destroy(handle: *mut c_void) {
    if handle.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(handle as *mut OhosWgpuHandle));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::gpu::packet::decode_packet;
    use crate::gpu::registry::{allocate_session, publish_scene, release_session};
    use crate::gpu::scene::{GpuGlyphRun, GpuScene, QUAD_KIND_CURLY_UNDERLINE, QuadInstance};

    #[test]
    fn cabi_packet_encode_decode_free_roundtrip() {
        let sid = allocate_session();
        assert_eq!(nsh_ghostty_surface_revision(sid), 0);

        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut len: usize = 99;
        // No scene yet -> returns false and zeroes out params
        assert!(!unsafe { nsh_ghostty_surface_packet_encode(sid, &mut ptr, &mut len) });
        assert!(ptr.is_null());
        assert_eq!(len, 0);

        let scene = GpuScene {
            revision: 7,
            cols: 40,
            rows: 10,
            width: 336.0,
            height: 196.0,
            cell_width: 8.0,
            line_height: 18.0,
            padding: 8.0,
            clear_color: [0.1, 0.12, 0.16, 1.0],
            quads: vec![QuadInstance {
                rect: [8.0, 24.0, 64.0, 3.0],
                color: [1.0, 0.25, 0.25, 1.0],
                kind: QUAD_KIND_CURLY_UNDERLINE,
                params: [1.2, 6.0, 0.0],
            }],
            glyph_runs: vec![GpuGlyphRun {
                col: 0,
                row: 0,
                x: 8.0,
                y: 8.0,
                color: [1.0, 1.0, 1.0, 1.0],
                flags: 1,
                text: "HarmonyOS GPU!".to_string(),
            }],
        };

        let rev = publish_scene(sid, Arc::new(scene.clone()));
        assert_eq!(rev, 7);
        assert_eq!(nsh_ghostty_surface_revision(sid), 7);

        let ok = unsafe { nsh_ghostty_surface_packet_encode(sid, &mut ptr, &mut len) };
        assert!(ok);
        assert!(!ptr.is_null());
        assert!(len > 64);

        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
        let decoded = decode_packet(bytes).expect("C-ABI packet decodes cleanly");
        assert_eq!(decoded, scene);

        unsafe {
            nsh_ghostty_surface_packet_free(ptr, len);
            // Null / zero free must be a safe no-op
            nsh_ghostty_surface_packet_free(std::ptr::null_mut(), 0);
        }

        // Null pointer guards
        assert!(!unsafe { nsh_ghostty_surface_packet_encode(sid, std::ptr::null_mut(), &mut len) });
        assert!(!unsafe { nsh_ghostty_surface_packet_encode(sid, &mut ptr, std::ptr::null_mut()) });

        assert!(release_session(sid));
    }
}
