//! Zero-JSON compact binary wire protocol (`GHFR`) for [`GpuScene`] frames.
//!
//! Designed for zero-copy GPU instance upload across Rust `wgpu`, HarmonyOS C-API / ArkTS GLES 3,
//! and JavaScript / Mini-Program WebGL 2 (`src/gpu/packet.ts`).
//!
//! ## Wire Layout (Little-Endian, Version 1)
//!
//! - **Header (64 bytes)**:
//!   - `0..4`   `magic`: `b"GHFR"`
//!   - `4..6`   `version`: `u16` (`1`)
//!   - `6..8`   `flags`: `u16` (`0`)
//!   - `8..16`  `revision`: `u64`
//!   - `16..18` `cols`: `u16`
//!   - `18..20` `rows`: `u16`
//!   - `20..24` `width`: `f32`
//!   - `24..28` `height`: `f32`
//!   - `28..32` `cell_width`: `f32`
//!   - `32..36` `line_height`: `f32`
//!   - `36..40` `padding`: `f32`
//!   - `40..56` `clear_color`: `[f32; 4]`
//!   - `56..60` `quad_count`: `u32`
//!   - `60..64` `glyph_run_count`: `u32`
//! - **Packed Quads (`quad_count * 48` bytes, starting at offset 64)**:
//!   - Matches [`QuadInstance`] byte-for-byte (`rect`, `color`, `kind`, `params`).
//! - **Packed Glyph Runs (`glyph_run_count` entries)**:
//!   - `col: u16`, `row: u16`, `x: f32`, `y: f32`, `color: [f32; 4]`, `flags: u32`,
//!     `text_byte_len: u32`, followed by `text_byte_len` UTF-8 bytes.

use super::scene::{GpuGlyphRun, GpuScene, QuadInstance};

/// Four-byte magic prefix identifying a Ghostty GPU frame packet.
pub const PACKET_MAGIC: [u8; 4] = *b"GHFR";

/// Current binary wire protocol version.
pub const PACKET_VERSION: u16 = 1;

/// Fixed byte length of the `GHFR` packet header.
pub const PACKET_HEADER_LEN: usize = 64;

/// Fixed byte header per serialized [`GpuGlyphRun`] entry before its UTF-8 text payload.
pub const GLYPH_RUN_HEADER_LEN: usize = 36;

/// Encode a [`GpuScene`] into a compact little-endian `GHFR` binary packet.
pub fn encode_packet(scene: &GpuScene) -> Vec<u8> {
    let quad_bytes = scene.quads.len().saturating_mul(QuadInstance::BYTE_LEN);
    let glyph_bytes: usize = scene
        .glyph_runs
        .iter()
        .map(|run| GLYPH_RUN_HEADER_LEN.saturating_add(run.text.len()))
        .fold(0usize, usize::saturating_add);

    let total_len = PACKET_HEADER_LEN
        .saturating_add(quad_bytes)
        .saturating_add(glyph_bytes);
    let mut out = Vec::with_capacity(total_len);

    // 64-byte header
    out.extend_from_slice(&PACKET_MAGIC);
    out.extend_from_slice(&PACKET_VERSION.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // reserved flags
    out.extend_from_slice(&scene.revision.to_le_bytes());
    out.extend_from_slice(&scene.cols.to_le_bytes());
    out.extend_from_slice(&scene.rows.to_le_bytes());
    out.extend_from_slice(&scene.width.to_le_bytes());
    out.extend_from_slice(&scene.height.to_le_bytes());
    out.extend_from_slice(&scene.cell_width.to_le_bytes());
    out.extend_from_slice(&scene.line_height.to_le_bytes());
    out.extend_from_slice(&scene.padding.to_le_bytes());
    for c in scene.clear_color {
        out.extend_from_slice(&c.to_le_bytes());
    }
    let quad_count = u32::try_from(scene.quads.len()).unwrap_or(u32::MAX);
    let run_count = u32::try_from(scene.glyph_runs.len()).unwrap_or(u32::MAX);
    out.extend_from_slice(&quad_count.to_le_bytes());
    out.extend_from_slice(&run_count.to_le_bytes());
    debug_assert_eq!(out.len(), PACKET_HEADER_LEN);

    // Packed 48-byte QuadInstance array
    for quad in scene.quads.iter().take(quad_count as usize) {
        out.extend_from_slice(&quad.to_le_bytes());
    }

    // Packed GpuGlyphRun entries
    for run in scene.glyph_runs.iter().take(run_count as usize) {
        let text_bytes = run.text.as_bytes();
        let text_len = u32::try_from(text_bytes.len()).unwrap_or(u32::MAX);
        out.extend_from_slice(&run.col.to_le_bytes());
        out.extend_from_slice(&run.row.to_le_bytes());
        out.extend_from_slice(&run.x.to_le_bytes());
        out.extend_from_slice(&run.y.to_le_bytes());
        for c in run.color {
            out.extend_from_slice(&c.to_le_bytes());
        }
        out.extend_from_slice(&run.flags.to_le_bytes());
        out.extend_from_slice(&text_len.to_le_bytes());
        out.extend_from_slice(&text_bytes[..text_len as usize]);
    }

    out
}

/// Decode a little-endian `GHFR` binary packet back into a [`GpuScene`].
///
/// Fully bounds-checked and allocation-safe: malformed, truncated, or fuzzed inputs always return
/// `Err(...)` and never panic or over-allocate.
pub fn decode_packet(bytes: &[u8]) -> Result<GpuScene, String> {
    if bytes.len() < PACKET_HEADER_LEN {
        return Err(format!(
            "packet too short: got {} bytes, need at least {PACKET_HEADER_LEN}",
            bytes.len()
        ));
    }

    if bytes[0..4] != PACKET_MAGIC {
        return Err("invalid GHFR packet magic".to_string());
    }

    let version = read_u16(bytes, 4)?;
    if version != PACKET_VERSION {
        return Err(format!(
            "unsupported GHFR packet version {version} (expected {PACKET_VERSION})"
        ));
    }
    let _flags = read_u16(bytes, 6)?;
    let revision = read_u64(bytes, 8)?;
    let cols = read_u16(bytes, 16)?;
    let rows = read_u16(bytes, 18)?;
    let width = read_f32(bytes, 20)?;
    let height = read_f32(bytes, 24)?;
    let cell_width = read_f32(bytes, 28)?;
    let line_height = read_f32(bytes, 32)?;
    let padding = read_f32(bytes, 36)?;
    let clear_color = [
        read_f32(bytes, 40)?,
        read_f32(bytes, 44)?,
        read_f32(bytes, 48)?,
        read_f32(bytes, 52)?,
    ];
    let quad_count = read_u32(bytes, 56)? as usize;
    let glyph_run_count = read_u32(bytes, 60)? as usize;

    let mut offset = PACKET_HEADER_LEN;

    let quad_bytes_needed = quad_count
        .checked_mul(QuadInstance::BYTE_LEN)
        .ok_or_else(|| "quad_count overflow".to_string())?;
    let remaining_after_header = bytes.len() - offset;
    if quad_bytes_needed > remaining_after_header {
        return Err(format!(
            "truncated quad section: need {quad_bytes_needed} bytes, only {remaining_after_header} left"
        ));
    }

    let mut quads = Vec::with_capacity(quad_count);
    for _ in 0..quad_count {
        let slice = &bytes[offset..offset + QuadInstance::BYTE_LEN];
        let arr: [u8; QuadInstance::BYTE_LEN] = slice
            .try_into()
            .map_err(|_| "failed to slice QuadInstance".to_string())?;
        quads.push(QuadInstance::from_le_bytes(arr));
        offset += QuadInstance::BYTE_LEN;
    }

    let remaining_for_runs = bytes.len() - offset;
    let min_run_bytes = glyph_run_count
        .checked_mul(GLYPH_RUN_HEADER_LEN)
        .ok_or_else(|| "glyph_run_count overflow".to_string())?;
    if min_run_bytes > remaining_for_runs {
        return Err(format!(
            "truncated glyph run section: need at least {min_run_bytes} bytes, only {remaining_for_runs} left"
        ));
    }

    let mut glyph_runs = Vec::with_capacity(glyph_run_count);
    for idx in 0..glyph_run_count {
        let end_header = offset
            .checked_add(GLYPH_RUN_HEADER_LEN)
            .ok_or_else(|| "glyph run header offset overflow".to_string())?;
        if end_header > bytes.len() {
            return Err(format!("truncated glyph run #{idx} header"));
        }

        let col = read_u16(bytes, offset)?;
        let row = read_u16(bytes, offset + 2)?;
        let x = read_f32(bytes, offset + 4)?;
        let y = read_f32(bytes, offset + 8)?;
        let color = [
            read_f32(bytes, offset + 12)?,
            read_f32(bytes, offset + 16)?,
            read_f32(bytes, offset + 20)?,
            read_f32(bytes, offset + 24)?,
        ];
        let flags = read_u32(bytes, offset + 28)?;
        let text_len = read_u32(bytes, offset + 32)? as usize;
        offset = end_header;

        let text_end = offset
            .checked_add(text_len)
            .ok_or_else(|| format!("glyph run #{idx} text length overflow"))?;
        if text_end > bytes.len() {
            return Err(format!(
                "truncated glyph run #{idx} text: need {text_len} bytes, only {} left",
                bytes.len() - offset
            ));
        }

        let text_str = std::str::from_utf8(&bytes[offset..text_end])
            .map_err(|e| format!("invalid UTF-8 in glyph run #{idx}: {e}"))?;
        offset = text_end;

        glyph_runs.push(GpuGlyphRun {
            col,
            row,
            x,
            y,
            color,
            flags,
            text: text_str.to_owned(),
        });
    }

    if offset != bytes.len() {
        return Err(format!(
            "unexpected trailing bytes in GHFR packet: {} extra bytes",
            bytes.len() - offset
        ));
    }

    Ok(GpuScene {
        revision,
        cols,
        rows,
        width,
        height,
        cell_width,
        line_height,
        padding,
        clear_color,
        quads,
        glyph_runs,
    })
}

#[inline]
fn read_u16(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let slice = bytes
        .get(offset..offset + 2)
        .ok_or_else(|| format!("unexpected EOF reading u16 at {offset}"))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

#[inline]
fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| format!("unexpected EOF reading u32 at {offset}"))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

#[inline]
fn read_u64(bytes: &[u8], offset: usize) -> Result<u64, String> {
    let slice = bytes
        .get(offset..offset + 8)
        .ok_or_else(|| format!("unexpected EOF reading u64 at {offset}"))?;
    Ok(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

#[inline]
fn read_f32(bytes: &[u8], offset: usize) -> Result<f32, String> {
    Ok(f32::from_bits(read_u32(bytes, offset)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu::scene::{
        GLYPH_FLAG_BOLD, GLYPH_FLAG_WIDE, QUAD_KIND_CURLY_UNDERLINE, QUAD_KIND_HOLLOW_BORDER,
        QUAD_KIND_ROUNDED_PILL, QUAD_KIND_SOLID_RECT,
    };

    #[test]
    fn roundtrip_complex_scene_with_unicode_and_all_quad_kinds() {
        let scene = GpuScene {
            revision: 42,
            cols: 120,
            rows: 40,
            width: 976.0,
            height: 736.0,
            cell_width: 8.0,
            line_height: 18.0,
            padding: 8.0,
            clear_color: [0.086, 0.098, 0.133, 1.0],
            quads: vec![
                QuadInstance {
                    rect: [8.0, 8.0, 96.0, 18.0],
                    color: [0.2, 0.3, 0.5, 1.0],
                    kind: QUAD_KIND_SOLID_RECT,
                    params: [0.0, 0.0, 0.0],
                },
                QuadInstance {
                    rect: [8.0, 24.0, 64.0, 3.0],
                    color: [0.95, 0.2, 0.25, 1.0],
                    kind: QUAD_KIND_CURLY_UNDERLINE,
                    params: [1.2, 6.0, 0.0],
                },
                QuadInstance {
                    rect: [16.0, 26.0, 8.0, 18.0],
                    color: [0.53, 0.75, 0.82, 1.0],
                    kind: QUAD_KIND_HOLLOW_BORDER,
                    params: [1.5, 0.0, 0.0],
                },
                QuadInstance {
                    rect: [968.0, 40.0, 4.0, 80.0],
                    color: [1.0, 1.0, 1.0, 0.35],
                    kind: QUAD_KIND_ROUNDED_PILL,
                    params: [2.0, 0.0, 0.0],
                },
            ],
            glyph_runs: vec![
                GpuGlyphRun {
                    col: 0,
                    row: 0,
                    x: 8.0,
                    y: 8.0,
                    color: [0.85, 0.87, 0.91, 1.0],
                    flags: GLYPH_FLAG_BOLD,
                    text: "Hello Ghostty GPU!".to_string(),
                },
                GpuGlyphRun {
                    col: 0,
                    row: 1,
                    x: 8.0,
                    y: 26.0,
                    color: [0.6, 0.9, 0.6, 1.0],
                    flags: GLYPH_FLAG_WIDE,
                    text: "中文🚀日本語".to_string(),
                },
            ],
        };

        let bytes = encode_packet(&scene);
        assert_eq!(&bytes[0..4], b"GHFR");
        assert_eq!(u16::from_le_bytes([bytes[4], bytes[5]]), PACKET_VERSION);

        let decoded = decode_packet(&bytes).expect("roundtrip decode succeeds");
        assert_eq!(decoded, scene);
    }

    #[test]
    fn malformed_and_forged_packets_return_err_never_panic() {
        // Empty and short packets
        assert!(decode_packet(&[]).is_err());
        assert!(decode_packet(b"GHFR").is_err());
        assert!(decode_packet(&[0u8; 63]).is_err());

        // Wrong magic
        let mut bad_magic = vec![0u8; 64];
        bad_magic[0..4].copy_from_slice(b"NOPE");
        assert!(decode_packet(&bad_magic).is_err());

        // Unsupported version
        let mut bad_ver = vec![0u8; 64];
        bad_ver[0..4].copy_from_slice(b"GHFR");
        bad_ver[4..6].copy_from_slice(&99u16.to_le_bytes());
        assert!(decode_packet(&bad_ver).is_err());

        // Forged u32::MAX quad count (must not OOM!)
        let mut oom_quads = vec![0u8; 64];
        oom_quads[0..4].copy_from_slice(b"GHFR");
        oom_quads[4..6].copy_from_slice(&1u16.to_le_bytes());
        oom_quads[56..60].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode_packet(&oom_quads).is_err());

        // Forged u32::MAX glyph run count (must not OOM!)
        let mut oom_runs = vec![0u8; 64];
        oom_runs[0..4].copy_from_slice(b"GHFR");
        oom_runs[4..6].copy_from_slice(&1u16.to_le_bytes());
        oom_runs[60..64].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode_packet(&oom_runs).is_err());

        // Invalid UTF-8 in glyph run text
        let valid = encode_packet(&GpuScene {
            revision: 1,
            cols: 10,
            rows: 2,
            width: 80.0,
            height: 36.0,
            cell_width: 8.0,
            line_height: 18.0,
            padding: 0.0,
            clear_color: [0.0, 0.0, 0.0, 1.0],
            quads: Vec::new(),
            glyph_runs: vec![GpuGlyphRun {
                col: 0,
                row: 0,
                x: 0.0,
                y: 0.0,
                color: [1.0, 1.0, 1.0, 1.0],
                flags: 0,
                text: "AB".to_string(),
            }],
        });
        let mut bad_utf8 = valid.clone();
        let len = bad_utf8.len();
        bad_utf8[len - 2] = 0xff;
        bad_utf8[len - 1] = 0xfe;
        assert!(decode_packet(&bad_utf8).is_err());

        // Trailing garbage rejected
        let mut trailing = valid.clone();
        trailing.push(0x42);
        assert!(decode_packet(&trailing).is_err());

        // Truncated at every single byte prefix
        for cut in 0..valid.len() {
            assert!(
                decode_packet(&valid[..cut]).is_err(),
                "prefix len {cut} should fail decode"
            );
        }
    }
}
