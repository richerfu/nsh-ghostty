//! Performance regression and 120Hz frame-pacing benchmark suite for `nsh-ghostty`.
//!
//! Run with `cargo test --test perf -- --nocapture` to print the full benchmark table.

use std::sync::Arc;
use std::time::Instant;

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[path = "../native/src/gpu/test_timing.rs"]
mod test_timing;

use nsh_core::canvas::CanvasOp;
use nsh_ghostty::gpu::{GpuMetrics, GpuOverlay, build_gpu_scene, decode_packet, encode_packet};
use nsh_ghostty::{
    GhosttyEngine, ImageLayerKind, PaintMetrics, PaintOverlay, TerminalTheme, TerminalThemeName,
    paint_frame,
};

fn build_2mib_ansi_payload() -> Vec<u8> {
    let target = 2 * 1024 * 1024;
    let mut out = Vec::with_capacity(target + 256);
    let mut idx = 0usize;
    while out.len() < target {
        let r = ((idx * 37) % 256) as u8;
        let g = ((idx * 73) % 256) as u8;
        let b = ((idx * 109) % 256) as u8;
        let line = format!(
            "\x1b[1;32m   Compiling\x1b[0m \x1b[38;2;{r};{g};{b}mnsh-ghostty-crate-{idx:05}\x1b[0m v0.1.0 (/Volumes/PSSD/code/southorange/nsh-ghostty) [42/128]\r\n"
        );
        out.extend_from_slice(line.as_bytes());
        idx += 1;
    }
    out
}

fn percentile_us(samples: &mut [u128], pct: usize) -> u128 {
    samples.sort_unstable();
    let idx = ((samples.len().saturating_sub(1)) * pct) / 100;
    samples[idx]
}

#[test]
fn perf_vt_2mib_throughput() {
    let payload = build_2mib_ansi_payload();
    let total_bytes = payload.len();
    let mut eng = GhosttyEngine::new(120, 40, 10_000, TerminalTheme::default());

    let start = Instant::now();
    for chunk in payload.chunks(4096) {
        let _ = eng.feed(chunk);
    }
    let _ = eng.frame();
    let elapsed = start.elapsed();

    let mb = total_bytes as f64 / (1024.0 * 1024.0);
    let mb_per_sec = mb / elapsed.as_secs_f64();
    println!(
        "[perf] VT 2 MiB ANSI stream: {mb:.2} MiB in {:.2} ms => {:.1} MB/s",
        elapsed.as_secs_f64() * 1000.0,
        mb_per_sec
    );
    assert!(
        mb_per_sec >= 20.0,
        "VT throughput dropped below 20 MB/s threshold: {mb_per_sec:.1} MB/s"
    );
}

#[test]
fn perf_steady_state_120x40_incremental_frame_and_paint_cache() {
    let theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let mut eng = GhosttyEngine::new(120, 40, 10_000, theme.clone());
    let row_str = "A".repeat(120);
    for r in 0..39 {
        eng.feed(format!("{row_str}\r\n").as_bytes());
        let _ = r;
    }
    eng.feed(row_str.as_bytes());

    let metrics = PaintMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: 120.0 * 8.0 + 16.0,
        height: 40.0 * 18.0 + 16.0,
    };
    let overlay = PaintOverlay {
        focused: false,
        composition: None,
        cursor_blink_on: false,
        theme: &theme,
        hovered_link: None,
    };

    // Full redraw baseline
    let t_full = Instant::now();
    let base_frame = eng.frame();
    let base_draw = paint_frame(&base_frame, &metrics, &overlay).finish();
    let full_us = t_full.elapsed().as_micros();

    let fill_texts = base_draw
        .ops
        .iter()
        .filter(|op| matches!(op, CanvasOp::FillText { .. }))
        .count();
    assert_eq!(
        fill_texts, 40,
        "120x40 uniform ASCII grid should emit exactly 40 batched FillText ops, got {fill_texts}"
    );

    // Measure 50 incremental 1-row partial updates
    let mut prev_frame = base_frame;
    let mut samples_us = Vec::with_capacity(50);
    let mut total_reused = 0usize;
    let mut total_rows = 0usize;

    for i in 0..50u32 {
        let t0 = Instant::now();
        eng.feed(format!("\x1b[1;1Hstatus tick {i:04}").as_bytes());
        let next_frame = eng.frame();
        let _draw = paint_frame(&next_frame, &metrics, &overlay).finish();
        samples_us.push(t0.elapsed().as_micros());

        let reused = prev_frame
            .rows_data
            .iter()
            .zip(next_frame.rows_data.iter())
            .filter(|(a, b)| Arc::ptr_eq(a, b))
            .count();
        total_reused += reused;
        total_rows += next_frame.rows_data.len();
        prev_frame = next_frame;
    }

    let hit_rate = (total_reused as f64 / total_rows as f64) * 100.0;
    let avg_us = samples_us.iter().sum::<u128>() / samples_us.len() as u128;
    let p95_us = percentile_us(&mut samples_us, 95);
    println!(
        "[perf] 120x40 Canvas full={full_us} us | 1-row partial avg={avg_us} us, p95={p95_us} us | row-cache hit={hit_rate:.1}% | FillText ops={fill_texts}"
    );

    assert!(
        hit_rate >= 95.0,
        "expected >= 95% Arc::ptr_eq row cache hit rate, got {hit_rate:.1}%"
    );
    assert!(
        avg_us < 2_000,
        "expected single-row frame()+paint_frame() < 2000 us, got {avg_us} us"
    );
}

#[test]
fn perf_120hz_sustained_240_frames_pipeline() {
    let theme = TerminalTheme::from_name(TerminalThemeName::GhosttyDark, true);
    let mut eng = GhosttyEngine::new(120, 40, 10_000, theme.clone());
    for i in 0..100 {
        eng.feed(
            format!("\x1b[36m[{i:03}]\x1b[0m streaming output line for 120Hz test\r\n").as_bytes(),
        );
    }
    let _ = eng.frame();

    let paint_metrics = PaintMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: 976.0,
        height: 736.0,
    };
    let gpu_metrics = GpuMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: 976.0,
        height: 736.0,
    };

    let mut gpu_scene_samples = Vec::with_capacity(240);
    let mut canvas_samples = Vec::with_capacity(240);
    let mut last_packet_bytes = 0usize;

    for i in 0..240u32 {
        let t0 = Instant::now();
        if i % 6 == 0 {
            eng.feed(
                format!("\x1b[32mframe={i:03}\x1b[0m \x1b[4:3mstreaming\x1b[0m tick\r\n")
                    .as_bytes(),
            );
        } else {
            eng.feed(format!("\x1b[40;1H\x1b[Kprogress {i:03}/240").as_bytes());
        }
        let frame = eng.frame();
        let scene = build_gpu_scene(
            &frame,
            &gpu_metrics,
            &GpuOverlay {
                cursor_blink_on: i % 2 == 0,
                ..GpuOverlay::new(&theme)
            },
        );
        let pkt = encode_packet(&scene);
        last_packet_bytes = pkt.len();
        let _ = decode_packet(&pkt).expect("valid packet");
        gpu_scene_samples.push(t0.elapsed().as_micros());

        let t1 = Instant::now();
        let _ = paint_frame(
            &frame,
            &paint_metrics,
            &PaintOverlay {
                cursor_blink_on: i % 2 == 0,
                ..PaintOverlay::new(&theme)
            },
        )
        .finish();
        canvas_samples.push(t1.elapsed().as_micros());
    }

    let gpu_avg = gpu_scene_samples.iter().sum::<u128>() / gpu_scene_samples.len() as u128;
    let gpu_p95 = percentile_us(&mut gpu_scene_samples, 95);
    let canvas_avg = canvas_samples.iter().sum::<u128>() / canvas_samples.len() as u128;
    let canvas_p95 = percentile_us(&mut canvas_samples, 95);

    println!(
        "[perf] 120Hz (240 frames) feed+frame+GpuScene+GHFR avg={gpu_avg} us, p95={gpu_p95} us (pkt={last_packet_bytes} B) | paint_frame avg={canvas_avg} us, p95={canvas_p95} us | budget=8333 us"
    );

    assert!(
        gpu_p95 < 8_333,
        "120Hz feed+frame+GpuScene+GHFR p95 exceeded 8.33ms budget: {gpu_p95} us"
    );
    assert!(
        canvas_p95 < 8_333,
        "120Hz paint_frame p95 exceeded 8.33ms budget: {canvas_p95} us"
    );
}

#[test]
fn perf_10k_scrollback_search_snapshot_and_ultra_long_line() {
    let theme = TerminalTheme::default();
    let mut eng = GhosttyEngine::new(100, 30, 10_000, theme.clone());

    let mut batch = String::with_capacity(131_072);
    for i in 0..10_000 {
        if i % 500 == 0 {
            batch.push_str(&format!("line-{i:05} GHOSTTY_PERF_NEEDLE payload\r\n"));
        } else {
            batch.push_str(&format!("line-{i:05} ordinary terminal log entry\r\n"));
        }
        if batch.len() >= 131_072 {
            eng.feed(batch.as_bytes());
            batch.clear();
        }
    }
    if !batch.is_empty() {
        eng.feed(batch.as_bytes());
    }

    // 10k scrollback search latency (before ultra-long line pushes oldest line out of cap)
    let t_search = Instant::now();
    let (matches, _) = eng.search("GHOSTTY_PERF_NEEDLE");
    let search_us = t_search.elapsed().as_micros();
    assert_eq!(matches, 20);

    // Also append a 15,000-character ultra-long single line and measure feed+frame
    let t_long = Instant::now();
    let ultra = format!("{}\r\n", "L".repeat(15_000));
    eng.feed(ultra.as_bytes());
    let _ = eng.frame();
    let long_us = t_long.elapsed().as_micros();

    // Snapshot encode + restore latency
    let t_snap = Instant::now();
    let snap = eng.snapshot();
    let snap_encode_us = t_snap.elapsed().as_micros();

    let mut restored = GhosttyEngine::new(100, 30, 10_000, theme);
    let t_rest = Instant::now();
    assert!(restored.restore_snapshot(&snap));
    let snap_restore_us = t_rest.elapsed().as_micros();

    println!(
        "[perf] 10k scrollback: search={search_us} us ({matches} matches) | snapshot encode={snap_encode_us} us ({} KiB), restore={snap_restore_us} us | 15k-char line feed+frame={long_us} us",
        snap.len() / 1024
    );

    assert!(
        search_us < 100_000,
        "10k scrollback search too slow: {search_us} us"
    );
    assert!(
        snap_encode_us < 250_000,
        "snapshot encode too slow: {snap_encode_us} us"
    );
    assert!(
        snap_restore_us < 250_000,
        "snapshot restore too slow: {snap_restore_us} us"
    );
}

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
static METAL_PERF_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[test]
fn perf_120hz_ligatures_color_emoji_and_kitty_graphics() {
    let theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let mut eng = GhosttyEngine::new(80, 24, 2_000, theme.clone());
    for i in 0..22 {
        eng.feed(
            format!(
                "\x1b[38;2;120;200;255mfn_{i:02}\x1b[0m() -> Result => x != y === z 🎨🚀🔥\r\n"
            )
            .as_bytes(),
        );
    }
    // Inject a 32x32 RGBA Kitty Graphics inline image
    let mut img = Vec::with_capacity(32 * 32 * 4);
    for y in 0..32u8 {
        for x in 0..32u8 {
            img.extend_from_slice(&[x.saturating_mul(8), y.saturating_mul(8), 200, 255]);
        }
    }
    eng.inject_inline_image_rgba_layered(60, 2, 10, 4, 32, 32, img, ImageLayerKind::AboveText, 1);

    let metrics = GpuMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: 656.0,
        height: 448.0,
    };

    let mut cpu_samples = Vec::with_capacity(120);
    for i in 0..120u32 {
        let t0 = Instant::now();
        eng.feed(format!("\x1b[1;1H\x1b[32mtick {i:03} -> => != 🎨🚀\x1b[0m").as_bytes());
        let frame = eng.frame();
        let scene = build_gpu_scene(&frame, &metrics, &GpuOverlay::new(&theme));
        let pkt = encode_packet(&scene);
        let _ = decode_packet(&pkt).expect("valid GHFR v2 packet");
        cpu_samples.push(t0.elapsed().as_micros());
    }
    let cpu_avg = cpu_samples.iter().sum::<u128>() / cpu_samples.len() as u128;
    let cpu_p95 = percentile_us(&mut cpu_samples, 95);
    println!(
        "[perf] 120Hz Ligatures+Emoji+KittyImg CPU (120 frames): avg={cpu_avg} us, p95={cpu_p95} us | budget=8333 us"
    );
    assert!(
        cpu_p95 < 8_333,
        "120Hz ligatures+emoji+kitty CPU p95 exceeded 8.33ms budget: {cpu_p95} us"
    );

    #[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
    {
        use nsh_ghostty::gpu::WgpuTerminalRenderer;
        let _gpu_guard = METAL_PERF_LOCK.lock().unwrap_or_else(|e| e.into_inner());

        let mut renderer =
            WgpuTerminalRenderer::new_headless().expect("headless wgpu renderer initializes");

        // Warm up glyph atlas, shaper LRU cache, and Kitty image texture cache
        let warm_scene = build_gpu_scene(&eng.frame(), &metrics, &GpuOverlay::new(&theme));
        let warm = renderer
            .render_to_rgba(&warm_scene, 1.0)
            .expect("warmup GPU render succeeds");

        let mut gpu_samples = Vec::with_capacity(60);
        let mut last_calls = 0u32;
        for i in 0..60u32 {
            eng.feed(format!("\x1b[1;1H\x1b[32mGPU {i:03} -> => != 🎨🚀\x1b[0m").as_bytes());
            let scene = build_gpu_scene(&eng.frame(), &metrics, &GpuOverlay::new(&theme));
            let out = renderer
                .render_to_rgba(&scene, 1.0)
                .expect("GPU frame render succeeds");
            last_calls = out.draw_calls;
            gpu_samples.push(out.gpu_time_us as u128);
        }
        let gpu_avg = gpu_samples.iter().sum::<u128>() / gpu_samples.len() as u128;
        let gpu_p95 = percentile_us(&mut gpu_samples, 95);
        println!(
            "[perf] Real GPU Ligatures+Emoji+KittyImg ({} / {}) x60 frames: avg={gpu_avg} us, p95={gpu_p95} us | draw_calls={last_calls}",
            warm.backend_name, warm.adapter_name
        );
        test_timing::assert_gpu_p95(&renderer.adapter_info(), gpu_p95 as f64 / 1000.0, 16.667);
    }
}

#[cfg(all(feature = "gpu", not(target_arch = "wasm32")))]
#[test]
fn perf_real_metal_wgpu_120hz_frame_pacing() {
    use nsh_ghostty::gpu::WgpuTerminalRenderer;
    let _gpu_guard = METAL_PERF_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let mut renderer =
        WgpuTerminalRenderer::new_headless().expect("headless wgpu renderer initializes");
    let theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
    let mut eng = GhosttyEngine::new(80, 24, 2_000, theme.clone());
    for i in 0..24 {
        eng.feed(
            format!(
                "\x1b[38;2;120;200;255mrow {i:02}\x1b[0m: gpu instanced text \x1b[4:3mcurly\x1b[0m\r\n"
            )
            .as_bytes(),
        );
    }

    let metrics = GpuMetrics {
        cell_width: 8.0,
        line_height: 18.0,
        font_family: "monospace".to_owned(),
        font_size: 13.0,
        padding: 8.0,
        width: 656.0,
        height: 448.0,
    };

    // Warm up pipeline & glyph atlas
    let warm_scene = build_gpu_scene(&eng.frame(), &metrics, &GpuOverlay::new(&theme));
    let warm = renderer
        .render_to_rgba(&warm_scene, 1.0)
        .expect("warmup GPU render succeeds");
    assert_eq!(
        warm.draw_calls, 2,
        "GPU renderer must draw quads + glyphs in exactly 2 draw calls"
    );

    let mut samples_us = Vec::with_capacity(60);
    let mut last_quads = 0usize;
    let mut last_glyphs = 0usize;

    for i in 0..60u32 {
        eng.feed(format!("\x1b[1;1H\x1b[32mGPU frame {i:03}/60\x1b[0m").as_bytes());
        let scene = build_gpu_scene(&eng.frame(), &metrics, &GpuOverlay::new(&theme));
        let out = renderer
            .render_to_rgba(&scene, 1.0)
            .expect("GPU frame render succeeds");
        assert_eq!(out.draw_calls, 2);
        last_quads = out.quad_count;
        last_glyphs = out.glyph_count;
        samples_us.push(out.gpu_time_us as u128);
    }

    let avg_us = samples_us.iter().sum::<u128>() / samples_us.len() as u128;
    let p95_us = percentile_us(&mut samples_us, 95);
    println!(
        "[perf] Real GPU ({} / {}) 80x24 x60 frames: avg={avg_us} us, p95={p95_us} us | draw_calls=2 | quads={last_quads} | glyphs={last_glyphs}",
        warm.backend_name, warm.adapter_name
    );

    test_timing::assert_gpu_p95(&renderer.adapter_info(), p95_us as f64 / 1000.0, 16.667);
}
