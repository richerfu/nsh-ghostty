//! GPU pipeline verification tests:
//! - Platform-agnostic (ALWAYS runs, including `--no-default-features`):
//!   `GpuScene` compilation, `GHFR` v2 binary packet encode/decode (incl. ligatures,
//!   Kitty Graphics images, and post-process shaders) + strict rejection of obsolete v1 packets +
//!   fuzz safety, `SurfaceRegistry` + HarmonyOS/native C-ABI roundtrip,
//!   `TerminalRendererMode`, and ultra-long/massive scrollback O(viewport) bounds.
//! - Hardware `wgpu` Metal/Vulkan/DX12 (`#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]`):
//!   Real GPU offscreen RGBA rendering verifying non-empty pixels for backgrounds,
//!   ASCII & wide CJK glyphs, cursor, analytic curly underlines, **Color Emoji RGBA atlas**,
//!   **OpenType Ligatures (`TextShaper`)**, **Kitty Graphics 3 Z-layers**, and
//!   **Custom WGSL Post-Process Shaders (`POST_PROCESS_CRT_WGSL` + custom invert)**!

use std::sync::Arc;

use nsh_core::element::PropEnum;
use nsh_ghostty::gpu::{
    GLYPH_FLAG_BOLD, GLYPH_FLAG_FAINT, GLYPH_FLAG_ITALIC, GLYPH_FLAG_WIDE, GpuGlyphRun,
    GpuImageLayer, GpuImagePlacement, GpuImageTexture, GpuMetrics, GpuOverlay, GpuScene,
    NATIVE_SURFACE_COMPONENT, PACKET_FLAG_HAS_IMAGES, PACKET_FLAG_HAS_POST_PROCESS,
    PACKET_FLAG_LIGATURES, PACKET_HEADER_LEN, PACKET_MAGIC, PACKET_VERSION, POST_PROCESS_CRT_WGSL,
    QUAD_KIND_CURLY_UNDERLINE, QUAD_KIND_DASHED_UNDERLINE, QUAD_KIND_DOTTED_UNDERLINE,
    QUAD_KIND_DOUBLE_UNDERLINE, QUAD_KIND_HOLLOW_BORDER, QUAD_KIND_ROUNDED_PILL,
    QUAD_KIND_SINGLE_UNDERLINE, QUAD_KIND_SOLID_RECT, QuadInstance, SurfaceRegistry,
    TerminalRendererMode, build_gpu_scene, cabi, decode_packet, encode_packet,
};
use nsh_ghostty::{GhosttyEngine, ImageLayerKind, TerminalTheme, TerminalThemeName};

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
            ..GpuOverlay::new(&theme)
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
            ..GpuOverlay::new(&theme)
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
    let s_scene = build_gpu_scene(&sf, &metrics_for(80, 20), &GpuOverlay::new(&theme));
    assert!(
        s_scene.glyph_runs.len() <= 24,
        "GpuScene glyph runs must be O(viewport_rows), got {}",
        s_scene.glyph_runs.len()
    );
}

#[test]
fn ghfr_v2_images_ligatures_post_process_and_rejects_v1() {
    let theme = TerminalTheme::from_name(TerminalThemeName::CatppuccinMocha, true);
    let mut eng = GhosttyEngine::new(40, 8, 500, theme.clone());
    eng.feed("\x1b[4:3;58:2::255:80:80mHello -> 中文 🚀\x1b[0m\r\nSecond row".as_bytes());
    let tex_rgba = [255u8, 64, 32, 255].repeat(4);
    eng.inject_inline_image_rgba_layered(
        2,
        2,
        4,
        2,
        2,
        2,
        tex_rgba.clone(),
        ImageLayerKind::BelowText,
        -1,
    );
    eng.inject_inline_image_rgba_layered(8, 2, 4, 2, 2, 2, tex_rgba, ImageLayerKind::AboveText, 3);

    let frame = eng.frame();
    let mut overlay = GpuOverlay::new(&theme);
    overlay.ligatures = true;
    overlay.post_process_wgsl = Some(POST_PROCESS_CRT_WGSL);
    let scene = build_gpu_scene(&frame, &metrics_for(40, 8), &overlay);
    assert!(scene.ligatures);
    assert_eq!(scene.images.len(), 2);
    assert_eq!(scene.image_textures.len(), 2);
    assert_eq!(
        scene.post_process_wgsl.as_deref(),
        Some(POST_PROCESS_CRT_WGSL.trim())
    );

    let packet = encode_packet(&scene);
    assert!(packet.len() >= PACKET_HEADER_LEN);
    assert_eq!(&packet[0..4], &PACKET_MAGIC);
    assert_eq!(u16::from_le_bytes([packet[4], packet[5]]), PACKET_VERSION);
    let flags = u16::from_le_bytes([packet[6], packet[7]]);
    assert_ne!(flags & PACKET_FLAG_LIGATURES, 0);
    assert_ne!(flags & PACKET_FLAG_HAS_IMAGES, 0);
    assert_ne!(flags & PACKET_FLAG_HAS_POST_PROCESS, 0);

    let decoded = decode_packet(&packet).expect("valid GHFR v2 packet decodes cleanly");
    assert_eq!(decoded.revision, scene.revision);
    assert!(decoded.ligatures);
    assert_eq!(decoded.quads, scene.quads);
    assert_eq!(decoded.glyph_runs, scene.glyph_runs);
    assert_eq!(decoded.image_textures, scene.image_textures);
    assert_eq!(decoded.images.len(), scene.images.len());
    for (a, b) in decoded.images.iter().zip(scene.images.iter()) {
        assert_eq!(a.image_id, b.image_id);
        assert_eq!(a.image_generation, b.image_generation);
        assert_eq!(a.layer, b.layer);
        assert_eq!(a.z_index, b.z_index);
        assert_eq!(a.rect, b.rect);
        assert_eq!(a.uv_rect, b.uv_rect);
    }
    assert_eq!(decoded.post_process_wgsl, scene.post_process_wgsl);

    // Explicitly verify obsolete GHFR v1 wire packets are rejected cleanly
    let sample_quad = QuadInstance {
        rect: [8.0, 8.0, 64.0, 18.0],
        color: [0.1, 0.5, 0.9, 1.0],
        kind: QUAD_KIND_SOLID_RECT,
        params: [0.0; 3],
    };
    let obsolete_text = "obsolete-v1";
    let mut obsolete_v1 = Vec::new();
    obsolete_v1.extend_from_slice(&PACKET_MAGIC);
    obsolete_v1.extend_from_slice(&1u16.to_le_bytes()); // obsolete version 1
    obsolete_v1.extend_from_slice(&0u16.to_le_bytes());
    obsolete_v1.extend_from_slice(&99u64.to_le_bytes()); // revision
    obsolete_v1.extend_from_slice(&80u16.to_le_bytes()); // cols
    obsolete_v1.extend_from_slice(&24u16.to_le_bytes()); // rows
    for f in [656.0f32, 448.0, 8.0, 18.0, 8.0, 0.1, 0.1, 0.1, 1.0] {
        obsolete_v1.extend_from_slice(&f.to_le_bytes());
    }
    obsolete_v1.extend_from_slice(&1u32.to_le_bytes()); // quad_count
    obsolete_v1.extend_from_slice(&1u32.to_le_bytes()); // glyph_run_count
    assert_eq!(obsolete_v1.len(), PACKET_HEADER_LEN);
    obsolete_v1.extend_from_slice(&sample_quad.to_le_bytes());
    // Glyph run
    obsolete_v1.extend_from_slice(&0u16.to_le_bytes()); // col
    obsolete_v1.extend_from_slice(&0u16.to_le_bytes()); // row
    obsolete_v1.extend_from_slice(&8.0f32.to_le_bytes()); // x
    obsolete_v1.extend_from_slice(&8.0f32.to_le_bytes()); // y
    for c in [1.0f32, 1.0, 1.0, 1.0] {
        obsolete_v1.extend_from_slice(&c.to_le_bytes());
    }
    obsolete_v1.extend_from_slice(&0u32.to_le_bytes()); // flags
    obsolete_v1.extend_from_slice(&(obsolete_text.len() as u32).to_le_bytes());
    obsolete_v1.extend_from_slice(obsolete_text.as_bytes());

    let v1_err = decode_packet(&obsolete_v1).expect_err("obsolete GHFR v1 packet must be rejected");
    assert!(
        v1_err.contains("unsupported GHFR packet version 1 (expected 2)"),
        "unexpected v1 error: {v1_err}"
    );

    // Truncation at every prefix length of v2 packet must return Err and never panic
    for cut in 0..packet.len() {
        assert!(
            decode_packet(&packet[..cut]).is_err(),
            "truncated v2 packet of length {cut} must fail cleanly"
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

    // Direct GpuScene construction with GpuImageTexture / GpuImagePlacement sanity check
    let manual = GpuScene {
        revision: 7,
        cols: 10,
        rows: 4,
        width: 96.0,
        height: 88.0,
        cell_width: 8.0,
        line_height: 18.0,
        padding: 8.0,
        clear_color: [0.0, 0.0, 0.0, 1.0],
        ligatures: true,
        quads: vec![sample_quad],
        glyph_runs: vec![GpuGlyphRun {
            col: 0,
            row: 0,
            x: 8.0,
            y: 8.0,
            color: [1.0, 1.0, 1.0, 1.0],
            flags: 0,
            text: "->".to_owned(),
        }],
        images: vec![GpuImagePlacement {
            image_id: 1,
            image_generation: 1,
            layer: GpuImageLayer::AboveText,
            z_index: 2,
            rect: [8.0, 8.0, 16.0, 16.0],
            uv_rect: [0.0, 0.0, 1.0, 1.0],
        }],
        image_textures: vec![GpuImageTexture {
            id: 1,
            generation: 1,
            width: 1,
            height: 1,
            rgba: Arc::from([255u8, 0, 255, 255]),
        }],
        post_process_wgsl: None,
    };
    let round = decode_packet(&encode_packet(&manual)).expect("manual v2 roundtrip");
    assert_eq!(round, manual);
}

#[test]
fn surface_registry_cabi_harmonyos_embedder_path_and_renderer_modes() {
    assert_eq!(TerminalRendererMode::Auto.js_name(), "auto");
    assert_eq!(TerminalRendererMode::Gpu.js_name(), "gpu");
    assert_eq!(TerminalRendererMode::Canvas.js_name(), "canvas");
    assert_eq!(NATIVE_SURFACE_COMPONENT, "nsh-ghostty.surface");

    let reg = SurfaceRegistry::new();
    assert!(!reg.has_native_surface());
    reg.register_backend("harmony-xcomponent-wgpu");
    assert!(reg.has_native_surface());
    assert_eq!(
        reg.active_backend().as_deref(),
        Some("harmony-xcomponent-wgpu")
    );

    let theme = TerminalTheme::default();
    let mut eng = GhosttyEngine::new(32, 6, 100, theme.clone());
    eng.feed(b"HarmonyOS XComponent GPU Frame");
    let scene = Arc::new(build_gpu_scene(
        &eng.frame(),
        &metrics_for(32, 6),
        &GpuOverlay::new(&theme),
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
fn swash_opentype_ligatures_shaper_and_bounded_cache() {
    use nsh_ghostty::gpu::{GlyphAtlas, TextShaper};

    let atlas = GlyphAtlas::new(1024, 1024);
    let mut shaper = TextShaper::new();

    let lig_text = "a -> b => c != d === e <= f >= g :: h |> 中文 🚀";
    let run1 = shaper.shape_run(&atlas, lig_text, false, false, 13.0, 8.0, true);
    assert!(!run1.glyphs.is_empty());
    assert_eq!(shaper.cache_misses(), 1);
    assert_eq!(shaper.cache_hits(), 0);

    // Repeat call hits bounded LRU cache with Arc pointer identity (zero re-shaping on 120Hz!)
    let run2 = shaper.shape_run(&atlas, lig_text, false, false, 13.0, 8.0, true);
    assert!(Arc::ptr_eq(&run1, &run2));
    assert_eq!(shaper.cache_hits(), 1);

    // Disabling ligatures produces a distinct cache key
    let run_off = shaper.shape_run(&atlas, lig_text, false, false, 13.0, 8.0, false);
    assert!(!run_off.glyphs.is_empty());
    assert_eq!(shaper.cache_misses(), 2);
}

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
static METAL_GPU_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[test]
fn wgpu_metal_headless_renders_real_colored_pixels_for_bg_text_cjk_cursor_and_curly_underline() {
    use nsh_ghostty::gpu::{WgpuTerminalRenderer, probe_gpu_backend};
    let _gpu_guard = METAL_GPU_LOCK.lock().unwrap_or_else(|e| e.into_inner());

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
    let scene = build_gpu_scene(&frame, &metrics, &GpuOverlay::new(&theme));

    let out = renderer
        .render_to_rgba(&scene, 2.0)
        .expect("wgpu render_to_rgba succeeds");

    assert!(
        out.draw_calls <= 2,
        "text+quad scene must render in <= 2 draw calls, got {}",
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
    let corner = pixel_at(2, 2);
    assert!(
        !differs_from_bg(corner),
        "padding corner {corner:?} should match theme background {bg:?}"
    );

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

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[test]
fn wgpu_metal_color_emoji_kitty_graphics_3_layers_ligatures_and_post_process_shader() {
    use nsh_ghostty::gpu::WgpuTerminalRenderer;
    let _gpu_guard = METAL_GPU_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let mut renderer =
        WgpuTerminalRenderer::new_headless().expect("headless wgpu renderer initializes");

    let theme = TerminalTheme::from_name(TerminalThemeName::GhosttyDark, true);
    let mut eng = GhosttyEngine::new(36, 7, 100, theme.clone());

    // Row 0: Color Emoji rendered with plain white fg — colorful pixels prove Rgba8Unorm Color Atlas!
    eng.feed("\x1b[38;2;240;240;240m🎨🚀🔥\x1b[0m\r\n".as_bytes());
    // Row 1: Programming ligatures
    eng.feed(b"\x1b[38;2;255;255;255m-> => != === <= >=\x1b[0m\r\n");
    // Row 2: Green cell background covering a BelowBackground magenta image
    eng.feed(b"\x1b[48;2;20;180;60m        \x1b[0m\r\n");
    // Row 3: White text drawn ABOVE a BelowText blue image
    eng.feed(b"\x1b[38;2;255;255;255mOVER_IMG\x1b[0m\r\n");
    // Row 4: White text COVERED by an AboveText yellow image
    eng.feed(b"\x1b[38;2;255;255;255mCOVERED!\x1b[0m\r\n");

    let magenta_img = [240u8, 20, 220, 255].repeat(16); // 4x4 magenta
    let blue_img = [20u8, 60, 240, 255].repeat(16); // 4x4 blue
    let yellow_img = [245u8, 220, 20, 255].repeat(16); // 4x4 yellow

    eng.inject_inline_image_rgba_layered(
        0,
        2,
        8,
        1,
        4,
        4,
        magenta_img,
        ImageLayerKind::BelowBackground,
        -10,
    );
    eng.inject_inline_image_rgba_layered(0, 3, 8, 1, 4, 4, blue_img, ImageLayerKind::BelowText, -1);
    eng.inject_inline_image_rgba_layered(
        0,
        4,
        8,
        1,
        4,
        4,
        yellow_img,
        ImageLayerKind::AboveText,
        5,
    );

    let frame = eng.frame();
    let metrics = metrics_for(36, 7);
    let mut overlay = GpuOverlay::new(&theme);
    overlay.ligatures = true;
    let scene = build_gpu_scene(&frame, &metrics, &overlay);

    let baseline = renderer
        .render_to_rgba(&scene, 2.0)
        .expect("Metal render with color emoji + ligatures + 3-layer Kitty Graphics");

    let px_at = |buf: &nsh_ghostty::gpu::RenderedGpuFrame, x: u32, y: u32| -> [u8; 4] {
        let idx = ((y * buf.width + x) * 4) as usize;
        [
            buf.rgba[idx],
            buf.rgba[idx + 1],
            buf.rgba[idx + 2],
            buf.rgba[idx + 3],
        ]
    };

    // Scale=2.0 -> pad=16, cell_w=16, line_h=36
    // 1. Row 0 Color Emoji: expect chromatic (non-grayscale) pixels despite grayscale theme fg!
    let mut colorful_emoji_px = 0usize;
    for y in 16..52 {
        for x in 16..(16 + 8 * 16) {
            let p = px_at(&baseline, x, y);
            let max_c = p[0].max(p[1]).max(p[2]);
            let min_c = p[0].min(p[1]).min(p[2]);
            if max_c.saturating_sub(min_c) > 40 {
                colorful_emoji_px += 1;
            }
        }
    }
    assert!(
        colorful_emoji_px > 20,
        "expected chromatic Color Emoji RGBA pixels on row 0, got {colorful_emoji_px}"
    );

    // 2. Row 1 OpenType Ligatures: bright white shaped glyph pixels
    let mut lig_px = 0usize;
    for y in 52..88 {
        for x in 16..(16 + 18 * 16) {
            let p = px_at(&baseline, x, y);
            if p[0] > 180 && p[1] > 180 && p[2] > 180 {
                lig_px += 1;
            }
        }
    }
    assert!(
        lig_px > 30,
        "expected visible ligature pixels on row 1, got {lig_px}"
    );

    // 3a. Row 2 BelowBackground: green cell bg must sit IN FRONT of magenta image!
    let mut row2_green = 0usize;
    let mut row2_magenta = 0usize;
    for y in 88..124 {
        for x in 16..(16 + 8 * 16) {
            let p = px_at(&baseline, x, y);
            if p[1] > 140 && p[1] > p[0].saturating_add(50) {
                row2_green += 1;
            }
            if p[0] > 180 && p[2] > 160 && p[1] < 80 {
                row2_magenta += 1;
            }
        }
    }
    assert!(
        row2_green > 500 && row2_magenta == 0,
        "BelowBackground image must stay behind opaque cell bg (green={row2_green}, magenta={row2_magenta})"
    );

    // 3b. Row 3 BelowText: BOTH blue image AND bright white text must be visible!
    let mut row3_blue = 0usize;
    let mut row3_white = 0usize;
    for y in 124..160 {
        for x in 16..(16 + 8 * 16) {
            let p = px_at(&baseline, x, y);
            if p[2] > 180 && p[2] > p[0].saturating_add(80) && p[2] > p[1].saturating_add(80) {
                row3_blue += 1;
            }
            if p[0] > 180 && p[1] > 180 && p[2] > 180 {
                row3_white += 1;
            }
        }
    }
    assert!(
        row3_blue > 500 && row3_white > 20,
        "BelowText image must show behind crisp text (blue={row3_blue}, white={row3_white})"
    );

    // 3c. Row 4 AboveText: yellow image must cover white text completely!
    let mut row4_yellow = 0usize;
    let mut row4_white = 0usize;
    for y in 160..196 {
        for x in 16..(16 + 8 * 16) {
            let p = px_at(&baseline, x, y);
            if p[0] > 180 && p[1] > 160 && p[2] < 80 {
                row4_yellow += 1;
            }
            if p[0] > 200 && p[1] > 200 && p[2] > 200 {
                row4_white += 1;
            }
        }
    }
    assert!(
        row4_yellow > 500 && row4_white == 0,
        "AboveText image must cover text cleanly (yellow={row4_yellow}, white={row4_white})"
    );

    // 4. Custom WGSL Post-Process Shaders
    // Invalid WGSL must return Err cleanly and leave renderer intact
    assert!(renderer.set_post_process_wgsl(Some("fn broken(")).is_err());
    assert!(!renderer.has_post_process());

    // Built-in CRT preset visibly transforms output
    renderer
        .set_post_process_wgsl(Some(POST_PROCESS_CRT_WGSL))
        .expect("POST_PROCESS_CRT_WGSL compiles cleanly");
    assert!(renderer.has_post_process());
    let crt = renderer
        .render_to_rgba(&scene, 2.0)
        .expect("CRT post-process render succeeds");
    assert_ne!(
        crt.rgba, baseline.rgba,
        "CRT post-process shader must visibly transform framebuffer pixels"
    );

    // Custom inversion WGSL flips dark background corner (2, 2) to bright
    let invert_wgsl = "fn post_process(uv: vec2<f32>, color: vec4<f32>, time: f32) -> vec4<f32> { return vec4<f32>(1.0 - color.rgb, color.a); }";
    renderer
        .set_post_process_wgsl(Some(invert_wgsl))
        .expect("custom invert WGSL compiles cleanly");
    let inverted = renderer
        .render_to_rgba(&scene, 2.0)
        .expect("custom invert post-process render succeeds");
    let inv_corner = px_at(&inverted, 2, 2);
    assert!(
        inv_corner[0] > 180 && inv_corner[1] > 180 && inv_corner[2] > 180,
        "custom invert shader must invert dark bg corner to bright, got {inv_corner:?}"
    );

    // Clearing post-process shader restores baseline pixels identically
    renderer
        .set_post_process_wgsl(None)
        .expect("clearing post-process shader succeeds");
    assert!(!renderer.has_post_process());
    let restored = renderer
        .render_to_rgba(&scene, 2.0)
        .expect("post-clear render succeeds");
    assert_eq!(
        restored.rgba, baseline.rgba,
        "clearing post-process shader must restore exact baseline output"
    );
}

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[test]
fn wgpu_metal_light_theme_srgb_blending_theme_switch_and_adaptive_crt() {
    use nsh_ghostty::gpu::WgpuTerminalRenderer;
    let _gpu_guard = METAL_GPU_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let mut renderer =
        WgpuTerminalRenderer::new_headless().expect("headless wgpu renderer initializes");

    let dark_theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let light_theme = TerminalTheme::from_name(TerminalThemeName::GhosttyLight, false);

    let mut eng = GhosttyEngine::new(40, 6, 100, dark_theme.clone());
    eng.feed("Hello Light -> => != === 中文\r\n".as_bytes());

    let metrics = metrics_for(40, 6);
    let dark_frame = eng.frame();
    let dark_scene = build_gpu_scene(&dark_frame, &metrics, &GpuOverlay::new(&dark_theme));
    let dark_out = renderer
        .render_to_rgba(&dark_scene, 2.0)
        .expect("dark theme render succeeds");

    // Switch runtime theme from TokyoNight -> GhosttyLight
    eng.set_theme(light_theme.clone());
    let light_frame = eng.frame();
    assert_eq!(light_frame.bg, light_theme.background);
    assert_eq!(light_frame.fg, light_theme.foreground);

    let mut light_scene = build_gpu_scene(&light_frame, &metrics, &GpuOverlay::new(&light_theme));
    // Even if a caller accidentally reuses the previous revision number, color_hash in
    // UploadCacheKey must force a full GPU vertex upload so light theme never shows stale dark fg.
    light_scene.revision = dark_scene.revision;

    let light_out = renderer
        .render_to_rgba(&light_scene, 2.0)
        .expect("light theme render succeeds");
    assert_ne!(dark_out.rgba, light_out.rgba);

    let px_at = |buf: &nsh_ghostty::gpu::RenderedGpuFrame, x: u32, y: u32| -> [u8; 4] {
        let idx = ((y * buf.width + x) * 4) as usize;
        [
            buf.rgba[idx],
            buf.rgba[idx + 1],
            buf.rgba[idx + 2],
            buf.rgba[idx + 3],
        ]
    };

    // Light background corner matches GhosttyLight (#f8f9fb)
    let corner = px_at(&light_out, 2, 2);
    assert!(
        corner[0].abs_diff(light_theme.background.0) <= 2
            && corner[1].abs_diff(light_theme.background.1) <= 2
            && corner[2].abs_diff(light_theme.background.2) <= 2,
        "light theme corner {corner:?} should match {:?}",
        light_theme.background
    );

    // Dark-on-light text must have rich, crisp dark ink pixels (not linear-washed pale gray!)
    let mut crisp_dark_ink = 0usize;
    for y in 16..52 {
        for x in 16..(16 + 24 * 16) {
            let p = px_at(&light_out, x, y);
            if p[0] < 90 && p[1] < 95 && p[2] < 105 {
                crisp_dark_ink += 1;
            }
        }
    }
    assert!(
        crisp_dark_ink > 180,
        "expected crisp full-weight dark-on-light glyph pixels, got only {crisp_dark_ink}"
    );

    // Luminance-adaptive CRT shader on Light theme keeps bright background clean (no dark zebra stripes)
    renderer
        .set_post_process_wgsl(Some("crt"))
        .expect("CRT shader compiles");
    let light_crt = renderer
        .render_to_rgba(&light_scene, 2.0)
        .expect("light CRT render succeeds");
    let crt_corner = px_at(&light_crt, 2, 2);
    assert!(
        crt_corner[0] > 215 && crt_corner[1] > 215 && crt_corner[2] > 215,
        "light theme CRT corner should stay clean & bright (not muddy gray), got {crt_corner:?}"
    );
}
