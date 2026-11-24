//! GPU pipeline verification tests:
//! - Platform-agnostic (ALWAYS runs, including `--no-default-features`):
//!   `GpuScene` compilation, `GHFR` binary packet encode/decode & fuzz safety,
//!   `SurfaceRegistry` + HarmonyOS/native C-ABI roundtrip, `TerminalRendererMode`,
//!   and ultra-long/massive scrollback O(viewport) scene bounds.
//! - Hardware `wgpu` Metal/Vulkan/DX12 (`#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]`):
//!   Real GPU offscreen RGBA rendering verifying non-empty pixels for backgrounds,
//!   ASCII & wide CJK glyphs, cursor, and analytic curly underlines in <= 2 draw calls!

use std::sync::Arc;

use nsh_core::element::PropEnum;
use nsh_ghostty::gpu::{
    GLYPH_FLAG_BOLD, GLYPH_FLAG_FAINT, GLYPH_FLAG_ITALIC, GLYPH_FLAG_WIDE, GpuMetrics, GpuOverlay,
    NATIVE_SURFACE_COMPONENT, PACKET_HEADER_LEN, PACKET_MAGIC, PACKET_VERSION,
    QUAD_KIND_CURLY_UNDERLINE, QUAD_KIND_DASHED_UNDERLINE, QUAD_KIND_DOTTED_UNDERLINE,
    QUAD_KIND_DOUBLE_UNDERLINE, QUAD_KIND_HOLLOW_BORDER, QUAD_KIND_ROUNDED_PILL,
    QUAD_KIND_SINGLE_UNDERLINE, QUAD_KIND_SOLID_RECT, SurfaceRegistry, TerminalRendererMode,
    build_gpu_scene, cabi, decode_packet, encode_packet,
};
use nsh_ghostty::{GhosttyEngine, TerminalTheme, TerminalThemeName};

fn metrics_for(cols: u16, rows: u16) -> GpuMetrics {
    GpuMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: cols as f32 * 8.0 + 16.0,
        height: rows as f32 * 18.0 + 16.0,
    }
}

#[test]
fn gpu_scene_compiles_all_decorations_overlays_and_respects_viewport_bound() {
    let theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let mut eng = GhosttyEngine::new(60, 12, 10_000, theme.clone());

    // Push lines into scrollback so scrollbar thumb pill is emitted when scrolled up
    for i in 0..30 {
        eng.feed(format!("history-{i:02} searchable-term\r\n").as_bytes());
    }
    eng.feed(
        b"\x1b[48;2;20;90;160mBG\x1b[0m \x1b[1;3;2mBIF\x1b[0m \x1b[4:1mS\x1b[0m \x1b[4:2mD\x1b[0m \x1b[4:3;58:2::255:48:48mCurly\x1b[0m \x1b[4:4mDot\x1b[0m \x1b[4:5mDash\x1b[0m \r\n",
    );
    eng.feed("中文日本語\r\n".as_bytes());
    eng.search("searchable-term");
    eng.select_line(0);
    eng.scroll_lines(-5);

    let frame = eng.frame();
    let scene = build_gpu_scene(
        &frame,
        &metrics_for(60, 12),
        &GpuOverlay {
            focused: false, // triggers hollow border cursor when in viewport
            composition: Some("预编辑"),
            cursor_blink_on: true,
            theme: &theme,
        },
    );

    assert_eq!(scene.cols, 60);
    assert_eq!(scene.rows, 12);
    assert!(!scene.quads.is_empty());
    assert!(!scene.glyph_runs.is_empty());

    // Scrollbar thumb pill should be present when scrolled off bottom
    assert!(
        scene.quads.iter().any(|q| q.kind == QUAD_KIND_ROUNDED_PILL),
        "scrolled viewport must emit a QUAD_KIND_ROUNDED_PILL scrollbar thumb"
    );

    // Jump back to bottom to verify all 5 underline kinds + bold/italic/faint/wide glyph flags
    eng.scroll_to_bottom();
    let bottom_frame = eng.frame();
    let bottom_scene = build_gpu_scene(
        &bottom_frame,
        &metrics_for(60, 12),
        &GpuOverlay {
            focused: false,
            composition: None,
            cursor_blink_on: true,
            theme: &theme,
        },
    );

    for kind in [
        QUAD_KIND_SOLID_RECT,
        QUAD_KIND_HOLLOW_BORDER,
        QUAD_KIND_SINGLE_UNDERLINE,
        QUAD_KIND_DOUBLE_UNDERLINE,
        QUAD_KIND_CURLY_UNDERLINE,
        QUAD_KIND_DOTTED_UNDERLINE,
        QUAD_KIND_DASHED_UNDERLINE,
    ] {
        assert!(
            bottom_scene.quads.iter().any(|q| q.kind == kind),
            "expected QuadInstance kind {kind} in compiled GpuScene"
        );
    }

    assert!(
        bottom_scene.glyph_runs.iter().any(|r| {
            r.text.contains("BIF")
                && (r.flags & GLYPH_FLAG_BOLD) != 0
                && (r.flags & GLYPH_FLAG_ITALIC) != 0
                && (r.flags & GLYPH_FLAG_FAINT) != 0
        }),
        "bold/italic/faint run flags must be encoded"
    );
    assert!(
        bottom_scene
            .glyph_runs
            .iter()
            .any(|r| r.text.contains("中文") && (r.flags & GLYPH_FLAG_WIDE) != 0),
        "wide CJK run must set GLYPH_FLAG_WIDE"
    );

    // Ultra-long 12,000-char line + 10k scrollback must stay strictly O(viewport_rows)
    let mut stress = GhosttyEngine::new(80, 20, 10_000, theme.clone());
    let long_line = format!("{}\r\n", "Z".repeat(12_000));
    stress.feed(long_line.as_bytes());
    let sf = stress.frame();
    let s_scene = build_gpu_scene(
        &sf,
        &metrics_for(80, 20),
        &GpuOverlay {
            focused: true,
            composition: None,
            cursor_blink_on: true,
            theme: &theme,
        },
    );
    assert!(
        s_scene.glyph_runs.len() <= 24,
        "GpuScene glyph runs must be O(viewport_rows), got {}",
        s_scene.glyph_runs.len()
    );
}

#[test]
fn ghfr_binary_packet_roundtrip_and_malformed_fuzz_safety() {
    let theme = TerminalTheme::from_name(TerminalThemeName::CatppuccinMocha, true);
    let mut eng = GhosttyEngine::new(40, 8, 500, theme.clone());
    eng.feed("\x1b[4:3;58:2::255:80:80mHello 中文 🚀\x1b[0m\r\nSecond row".as_bytes());
    let frame = eng.frame();
    let scene = build_gpu_scene(
        &frame,
        &metrics_for(40, 8),
        &GpuOverlay {
            focused: true,
            composition: None,
            cursor_blink_on: true,
            theme: &theme,
        },
    );

    let packet = encode_packet(&scene);
    assert!(packet.len() >= PACKET_HEADER_LEN);
    assert_eq!(&packet[0..4], &PACKET_MAGIC);
    assert_eq!(u16::from_le_bytes([packet[4], packet[5]]), PACKET_VERSION);

    let decoded = decode_packet(&packet).expect("valid GHFR packet decodes cleanly");
    assert_eq!(decoded, scene);

    // Truncation at every prefix length must return Err and never panic
    for cut in 0..packet.len() {
        assert!(
            decode_packet(&packet[..cut]).is_err(),
            "truncated packet of length {cut} must fail cleanly"
        );
    }

    // Bad magic, bad version, huge quad_count / run_count overflow guards
    let mut bad_magic = packet.clone();
    bad_magic[0] = b'X';
    assert!(decode_packet(&bad_magic).is_err());

    let mut bad_ver = packet.clone();
    bad_ver[4..6].copy_from_slice(&99u16.to_le_bytes());
    assert!(decode_packet(&bad_ver).is_err());

    let mut huge_quads = packet.clone();
    huge_quads[56..60].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(decode_packet(&huge_quads).is_err());

    let mut huge_runs = packet.clone();
    huge_runs[60..64].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(decode_packet(&huge_runs).is_err());

    // Deterministic pseudo-fuzzing across 256 mutated packets must never panic
    let mut seed: u64 = 0x5eed_cafe_1234_5678;
    for case in 0..256 {
        let mut mutated = packet.clone();
        for _ in 0..((case % 8) + 1) {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let idx = (seed as usize) % mutated.len();
            mutated[idx] ^= ((seed >> 32) & 0xff) as u8;
        }
        let _ = decode_packet(&mutated);
    }
}

#[test]
fn surface_registry_cabi_harmonyos_embedder_path_and_renderer_modes() {
    // Renderer mode enum names match TSX contract
    assert_eq!(TerminalRendererMode::Auto.js_name(), "auto");
    assert_eq!(TerminalRendererMode::Gpu.js_name(), "gpu");
    assert_eq!(TerminalRendererMode::Canvas.js_name(), "canvas");
    assert_eq!(NATIVE_SURFACE_COMPONENT, "nsh-ghostty.surface");

    // Isolated SurfaceRegistry test
    let reg = SurfaceRegistry::new();
    assert!(!reg.has_native_surface());
    reg.register_backend("harmony-xcomponent-gles3");
    assert!(reg.has_native_surface());
    assert_eq!(
        reg.active_backend().as_deref(),
        Some("harmony-xcomponent-gles3")
    );

    let theme = TerminalTheme::default();
    let mut eng = GhosttyEngine::new(32, 6, 100, theme.clone());
    eng.feed(b"HarmonyOS XComponent GPU Frame");
    let scene = Arc::new(build_gpu_scene(
        &eng.frame(),
        &metrics_for(32, 6),
        &GpuOverlay {
            focused: true,
            composition: None,
            cursor_blink_on: true,
            theme: &theme,
        },
    ));

    let sid = reg.allocate_session();
    let rev = reg.publish_scene(sid, Arc::clone(&scene));
    assert!(rev >= 1);
    assert_eq!(reg.session_revision(sid), rev);
    assert!(Arc::ptr_eq(&reg.acquire_scene(sid).unwrap(), &scene));
    let pkt = reg.encode_session_packet(sid).unwrap();
    assert_eq!(decode_packet(&pkt).unwrap(), *scene);
    assert!(reg.release_session(sid));
    assert!(reg.acquire_scene(sid).is_none());
    reg.unregister_backend();
    assert!(!reg.has_native_surface());

    // Global registry + C-ABI roundtrip (exact path used by HarmonyOS C-API / ArkTS / Swift / JNI)
    let global_sid = nsh_ghostty::gpu::allocate_session();
    assert_eq!(cabi::nsh_ghostty_surface_revision(global_sid), 0);

    let global_rev = nsh_ghostty::gpu::publish_scene(global_sid, Arc::clone(&scene));
    assert_eq!(cabi::nsh_ghostty_surface_revision(global_sid), global_rev);

    let mut ptr: *mut u8 = std::ptr::null_mut();
    let mut len: usize = 0;
    let ok = unsafe { cabi::nsh_ghostty_surface_packet_encode(global_sid, &mut ptr, &mut len) };
    assert!(ok && !ptr.is_null() && len >= PACKET_HEADER_LEN);

    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    let decoded = decode_packet(slice).expect("C-ABI GHFR packet decodes cleanly");
    assert_eq!(decoded, *scene);

    unsafe {
        cabi::nsh_ghostty_surface_packet_free(ptr, len);
        // Null pointers must be safely rejected / no-op
        cabi::nsh_ghostty_surface_packet_free(std::ptr::null_mut(), 0);
        assert!(!cabi::nsh_ghostty_surface_packet_encode(
            global_sid,
            std::ptr::null_mut(),
            &mut len
        ));
        assert!(!cabi::nsh_ghostty_surface_register_backend(
            std::ptr::null(),
            0
        ));
    }

    assert!(nsh_ghostty::gpu::release_session(global_sid));
}

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[test]
fn wgpu_metal_headless_renders_real_colored_pixels_for_bg_text_cjk_cursor_and_curly_underline() {
    use nsh_ghostty::gpu::{WgpuTerminalRenderer, probe_gpu_backend};

    let probed = probe_gpu_backend();
    assert!(
        probed.is_some(),
        "hardware GPU backend should be available on this host"
    );

    let mut renderer =
        WgpuTerminalRenderer::new_headless().expect("headless wgpu renderer initializes");

    let theme = TerminalTheme::from_name(TerminalThemeName::GhosttyDark, true);
    let mut eng = GhosttyEngine::new(32, 6, 100, theme.clone());
    // Row 0: green RGB background block + bright white ASCII text
    eng.feed(b"\x1b[48;2;20;180;60;38;2;255;255;255mHELLO_GPU\x1b[0m\r\n");
    // Row 1: bright red curly underline (4:3 + SGR 58)
    eng.feed(b"\x1b[4:3;58:2::255:30:30mCURLY_ERR\x1b[0m\r\n");
    // Row 2: wide CJK glyphs + cursor right after
    eng.feed("中文日本語 ".as_bytes());

    let frame = eng.frame();
    let metrics = metrics_for(32, 6);
    let scene = build_gpu_scene(
        &frame,
        &metrics,
        &GpuOverlay {
            focused: true,
            composition: None,
            cursor_blink_on: true,
            theme: &theme,
        },
    );

    let out = renderer
        .render_to_rgba(&scene, 2.0)
        .expect("wgpu render_to_rgba succeeds");

    assert!(
        out.draw_calls <= 2,
        "must render in <= 2 draw calls, got {}",
        out.draw_calls
    );
    assert!(out.quad_count > 0);
    assert!(out.glyph_count > 0);
    assert_eq!(out.rgba.len(), (out.width * out.height * 4) as usize);

    let bg = theme.background;
    let pixel_at = |x: u32, y: u32| -> [u8; 4] {
        let idx = ((y * out.width + x) * 4) as usize;
        [
            out.rgba[idx],
            out.rgba[idx + 1],
            out.rgba[idx + 2],
            out.rgba[idx + 3],
        ]
    };
    let differs_from_bg = |p: [u8; 4]| -> bool {
        p[0].abs_diff(bg.0) > 12 || p[1].abs_diff(bg.1) > 12 || p[2].abs_diff(bg.2) > 12
    };

    // Scale = 2.0 -> padding = 16px, cell_w = 16px, line_h = 36px
    // 1. Corner (2, 2) inside padding must match theme clear background
    let corner = pixel_at(2, 2);
    assert!(
        !differs_from_bg(corner),
        "padding corner {corner:?} should match theme background {bg:?}"
    );

    // 2. Row 0 green background + white ASCII glyphs: must have strong green AND bright pixels
    let mut green_pixels = 0usize;
    let mut bright_text_pixels = 0usize;
    for y in 16..52 {
        for x in 16..(16 + 9 * 16) {
            let p = pixel_at(x, y);
            if p[1] > 140 && p[1] > p[0].saturating_add(50) {
                green_pixels += 1;
            }
            if p[0] > 180 && p[1] > 180 && p[2] > 180 {
                bright_text_pixels += 1;
            }
        }
    }
    assert!(
        green_pixels > 50,
        "expected green RGB bg span pixels, got {green_pixels}"
    );
    assert!(
        bright_text_pixels > 20,
        "expected visible white ASCII glyph pixels, got {bright_text_pixels}"
    );

    // 3. Row 1 red curly underline near bottom of row 1 (y in 52..88)
    let mut red_curly_pixels = 0usize;
    for y in 70..88 {
        for x in 16..(16 + 9 * 16) {
            let p = pixel_at(x, y);
            if p[0] > 150 && p[0] > p[1].saturating_add(70) && p[0] > p[2].saturating_add(70) {
                red_curly_pixels += 1;
            }
        }
    }
    assert!(
        red_curly_pixels > 15,
        "expected red analytic curly underline pixels, got {red_curly_pixels}"
    );

    // 4. Row 2 wide CJK glyphs (cols 0..10 -> x in 16..176, y in 88..124)
    let mut cjk_pixels = 0usize;
    for y in 88..124 {
        for x in 16..176 {
            if differs_from_bg(pixel_at(x, y)) {
                cjk_pixels += 1;
            }
        }
    }
    assert!(
        cjk_pixels > 30,
        "expected visible wide CJK glyph pixels, got {cjk_pixels}"
    );

    // 5. Cursor block at Row 2, Col 11 (x in 16+11*16 .. 16+12*16, y in 88..124)
    let mut cursor_pixels = 0usize;
    let cx0 = 16 + frame.cursor.col as u32 * 16;
    let cy0 = 16 + frame.cursor.row as u32 * 36;
    for y in cy0..(cy0 + 36).min(out.height) {
        for x in cx0..(cx0 + 16).min(out.width) {
            if differs_from_bg(pixel_at(x, y)) {
                cursor_pixels += 1;
            }
        }
    }
    assert!(
        cursor_pixels > 50,
        "expected visible cursor pixels, got {cursor_pixels}"
    );
}
