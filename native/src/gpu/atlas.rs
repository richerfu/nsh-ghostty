//! CPU-side shelf-packed 2D glyph texture atlas for GPU terminal rendering.
//!
//! Loads system monospace + CJK fallback fonts via [`fontdb`] and rasterizes crisp anti-aliased
//! alpha masks with [`swash`]. Always includes an embedded 8×16 bitmap fallback font covering
//! printable ASCII, box-drawing, block elements, and a readable fallback glyph so headless
//! environments without installed system fonts still render legible text without panicking.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

#[cfg(not(any(target_env = "ohos", target_os = "android")))]
use fontdb::{Database, Family, Query, Style, Weight};
use swash::FontRef;
use swash::scale::{Render, ScaleContext, Source, StrikeWith};
use swash::zeno::{Format, Transform, Vector};

/// Cache lookup key for a rasterized glyph in [`GlyphAtlas`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct GlyphKey {
    /// Unicode scalar value to rasterize.
    pub ch: char,
    /// Bold weight flag.
    pub bold: bool,
    /// Italic style flag.
    pub italic: bool,
    /// Font size in logical pixels quantized in quarter-pixel steps (`round(px * 4.0)`).
    pub font_size_q4: u16,
}

impl GlyphKey {
    /// Quantize a floating-point pixel font size into quarter-pixel units (`q4`).
    #[inline]
    pub fn quantize_size(px: f32) -> u16 {
        (px.clamp(4.0, 256.0) * 4.0).round() as u16
    }

    /// Construct a [`GlyphKey`] from a character, style flags, and pixel font size.
    #[inline]
    pub fn new(ch: char, bold: bool, italic: bool, font_size_px: f32) -> Self {
        Self {
            ch,
            bold,
            italic,
            font_size_q4: Self::quantize_size(font_size_px),
        }
    }

    /// Recover the floating-point pixel font size represented by `font_size_q4`.
    #[inline]
    pub fn font_size_px(self) -> f32 {
        (self.font_size_q4.max(16) as f32) * 0.25
    }
}

/// UV coordinates and placement metrics for one cached glyph inside [`GlyphAtlas`].
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GlyphEntry {
    /// Normalized texture atlas UVs `[u0, v0, u1, v1]` in `0.0..=1.0`.
    pub uv: [f32; 4],
    /// Placement offset `[left_px, top_from_baseline_px]` in rasterized pixels
    /// (`top_from_baseline_px` is positive upwards from baseline).
    pub offset: [f32; 2],
    /// Rasterized bitmap dimensions `[width_px, height_px]`.
    pub size: [f32; 2],
    /// Horizontal advance in rasterized pixels.
    pub advance: f32,
}

/// Axis-aligned dirty rectangle in atlas pixel coordinates pending GPU upload.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DirtyRegion {
    /// Left pixel coordinate.
    pub x: u32,
    /// Top pixel coordinate.
    pub y: u32,
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
}

#[derive(Clone)]
struct LoadedFont {
    data: Arc<Vec<u8>>,
    offset: u32,
    key: swash::CacheKey,
}

impl LoadedFont {
    fn from_bytes(data: Arc<Vec<u8>>, index: usize) -> Option<Self> {
        let font = FontRef::from_index(&data, index)?;
        Some(Self {
            offset: font.offset,
            key: font.key,
            data,
        })
    }

    #[inline]
    fn as_ref(&self) -> FontRef<'_> {
        FontRef {
            data: &self.data,
            offset: self.offset,
            key: self.key,
        }
    }

    #[inline]
    fn has_glyph(&self, ch: char) -> bool {
        self.as_ref().charmap().map(ch) != 0
    }
}

struct FontSet {
    regular: Option<LoadedFont>,
    bold: Option<LoadedFont>,
    italic: Option<LoadedFont>,
    bold_italic: Option<LoadedFont>,
    fallbacks: Vec<LoadedFont>,
}

impl FontSet {
    fn empty() -> Self {
        Self {
            regular: None,
            bold: None,
            italic: None,
            bold_italic: None,
            fallbacks: Vec::new(),
        }
    }

    fn load_font_file(path: &str) -> Option<LoadedFont> {
        let p = Path::new(path);
        if !p.is_file() {
            return None;
        }
        let bytes = std::fs::read(p).ok()?;
        LoadedFont::from_bytes(Arc::new(bytes), 0)
    }

    /// Fast curated font loader for HarmonyOS (`/system/fonts/`) and Android.
    ///
    /// HarmonyOS ships 500+ MB of optional founder fonts in `/system/fonts/` and `fontdb`'s
    /// Linux `load_system_fonts()` only checks `/usr/share/fonts/`. Loading the verified
    /// monospace + HarmonyOS Sans SC + Noto Symbols/CJK/Emoji files directly starts in < 5ms
    /// and guarantees razor-sharp ASCII, CJK, box-drawing, and emoji rendering.
    fn load_ohos_or_android_fonts() -> Self {
        let regular_paths = [
            "/system/fonts/NotoSansMono[wdth,wght].ttf",
            "/system/fonts/NotoSansMono-Regular.ttf",
            "/system/fonts/DroidSansMono.ttf",
            "/system/fonts/HarmonyOS_Sans.ttf",
            "/system/fonts/Roboto-Regular.ttf",
        ];
        let bold_paths = [
            "/system/fonts/NotoSansMono-Bold.ttf",
            "/system/fonts/DroidSansMono-Bold.ttf",
        ];
        let italic_paths = [
            "/system/fonts/NotoSansMono-Italic.ttf",
            "/system/fonts/HarmonyOS_Sans_Italic.ttf",
        ];
        let fallback_paths = [
            "/system/fonts/HarmonyOS_Sans_SC.ttf",
            "/system/fonts/NotoSansSymbols-Regular.ttf",
            "/system/fonts/NotoSansSymbols2-Regular.ttf",
            "/system/fonts/HarmonyOS_Sans.ttf",
            "/system/fonts/NotoSansCJK-Regular.ttc",
            "/system/fonts/HMOSColorEmojiCompat.ttf",
        ];

        let regular = regular_paths.iter().find_map(|p| Self::load_font_file(p));
        let bold = bold_paths.iter().find_map(|p| Self::load_font_file(p));
        let italic = italic_paths.iter().find_map(|p| Self::load_font_file(p));
        let mut fallbacks = Vec::new();
        for p in fallback_paths {
            if let Some(font) = Self::load_font_file(p) {
                fallbacks.push(font);
            }
        }

        Self {
            regular,
            bold,
            italic,
            bold_italic: None,
            fallbacks,
        }
    }

    fn load_system_monospace() -> Self {
        #[cfg(any(target_env = "ohos", target_os = "android"))]
        {
            return Self::load_ohos_or_android_fonts();
        }

        #[cfg(not(any(target_env = "ohos", target_os = "android")))]
        {
            let mut db = Database::new();
            db.load_system_fonts();

            let mono_families: &[Family<'_>] = &[
                Family::Name("SF Mono"),
                Family::Name("Menlo"),
                Family::Name("Monaco"),
                Family::Name("JetBrains Mono"),
                Family::Name("Cascadia Mono"),
                Family::Name("Consolas"),
                Family::Name("DejaVu Sans Mono"),
                Family::Name("Liberation Mono"),
                Family::Name("Noto Sans Mono"),
                Family::Monospace,
            ];

            let mut loaded_cache: HashMap<fontdb::ID, Option<LoadedFont>> = HashMap::new();
            let mut load_face = |id: fontdb::ID| -> Option<LoadedFont> {
                if let Some(cached) = loaded_cache.get(&id) {
                    return cached.clone();
                }
                let loaded = db.with_face_data(id, |bytes, face_index| {
                    LoadedFont::from_bytes(Arc::new(bytes.to_vec()), face_index as usize)
                })?;
                let result = loaded.clone();
                loaded_cache.insert(id, loaded);
                result
            };

            let query_style = |weight: Weight, style: Style| -> Option<fontdb::ID> {
                db.query(&Query {
                    families: mono_families,
                    weight,
                    stretch: fontdb::Stretch::Normal,
                    style,
                })
            };

            let regular = query_style(Weight::NORMAL, Style::Normal).and_then(&mut load_face);
            let bold = query_style(Weight::BOLD, Style::Normal).and_then(&mut load_face);
            let italic = query_style(Weight::NORMAL, Style::Italic).and_then(&mut load_face);
            let bold_italic = query_style(Weight::BOLD, Style::Italic).and_then(&mut load_face);

            // CJK, symbol, and emoji fallback faces
            let fallback_names: &[&str] = &[
                "PingFang SC",
                "HarmonyOS Sans SC",
                "Hiragino Sans",
                "Hiragino Sans GB",
                "Apple SD Gothic Neo",
                "STHeiti",
                "Noto Sans CJK SC",
                "Noto Sans Mono CJK SC",
                "Microsoft YaHei",
                "Apple Symbols",
                "Noto Sans Symbols",
                "Segoe UI Symbol",
                "DejaVu Sans",
                "Arial Unicode MS",
                "Apple Color Emoji",
                "Noto Color Emoji",
            ];

            let mut fallbacks = Vec::new();
            let mut seen_ids = Vec::new();
            for name in fallback_names {
                if let Some(id) = db.query(&Query {
                    families: &[Family::Name(name)],
                    weight: Weight::NORMAL,
                    stretch: fontdb::Stretch::Normal,
                    style: Style::Normal,
                }) && !seen_ids.contains(&id)
                {
                    seen_ids.push(id);
                    if let Some(font) = load_face(id) {
                        fallbacks.push(font);
                    }
                }
            }

            if regular.is_none() {
                let ohos = Self::load_ohos_or_android_fonts();
                if ohos.regular.is_some() {
                    return ohos;
                }
            }

            Self {
                regular,
                bold,
                italic,
                bold_italic,
                fallbacks,
            }
        }
    }

    fn resolve(&self, ch: char, bold: bool, italic: bool) -> Option<(&LoadedFont, bool, bool)> {
        let primary = match (bold, italic) {
            (true, true) => self
                .bold_italic
                .as_ref()
                .or(self.bold.as_ref())
                .or(self.italic.as_ref())
                .or(self.regular.as_ref()),
            (true, false) => self.bold.as_ref().or(self.regular.as_ref()),
            (false, true) => self.italic.as_ref().or(self.regular.as_ref()),
            (false, false) => self.regular.as_ref(),
        };

        if let Some(font) = primary
            && font.has_glyph(ch)
        {
            let synth_bold = bold && self.bold.is_none() && self.bold_italic.is_none();
            let synth_italic = italic && self.italic.is_none() && self.bold_italic.is_none();
            return Some((font, synth_bold, synth_italic));
        }

        if let Some(reg) = self.regular.as_ref()
            && reg.has_glyph(ch)
        {
            return Some((reg, bold, italic));
        }

        for fb in &self.fallbacks {
            if fb.has_glyph(ch) {
                return Some((fb, bold, italic));
            }
        }

        None
    }
}

/// Shelf-packed single-channel (`R8Unorm`) glyph alpha atlas with incremental dirty tracking.
pub struct GlyphAtlas {
    width: u32,
    height: u32,
    max_dim: u32,
    pixels: Vec<u8>,
    entries: HashMap<GlyphKey, GlyphEntry>,
    cursor_x: u32,
    cursor_y: u32,
    shelf_height: u32,
    dirty: Option<DirtyRegion>,
    generation: u64,
    fonts: FontSet,
    scaler: ScaleContext,
}

impl std::fmt::Debug for GlyphAtlas {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GlyphAtlas")
            .field("width", &self.width)
            .field("height", &self.height)
            .field("cached_glyphs", &self.entries.len())
            .field("generation", &self.generation)
            .finish()
    }
}

impl GlyphAtlas {
    /// Default initial atlas dimension (1024×1024 = 1 MiB `R8Unorm`).
    pub const DEFAULT_SIZE: u32 = 1024;
    /// Maximum atlas dimension before resetting the shelf cache (4096×4096).
    pub const MAX_SIZE: u32 = 4096;
    /// 1px gutter padding around every packed glyph to prevent bilinear texture bleed.
    const PAD: u32 = 1;

    /// Create a [`GlyphAtlas`] backed only by the embedded crisp 8×16 bitmap fallback font
    /// (instant startup, zero filesystem scan — ideal for deterministic tests or minimal hosts).
    pub fn new(width: u32, height: u32) -> Self {
        let w = width.clamp(64, Self::MAX_SIZE);
        let h = height.clamp(64, Self::MAX_SIZE);
        Self {
            width: w,
            height: h,
            max_dim: Self::MAX_SIZE,
            pixels: vec![0u8; (w as usize) * (h as usize)],
            entries: HashMap::new(),
            cursor_x: Self::PAD,
            cursor_y: Self::PAD,
            shelf_height: 0,
            dirty: Some(DirtyRegion {
                x: 0,
                y: 0,
                width: w,
                height: h,
            }),
            generation: 1,
            fonts: FontSet::empty(),
            scaler: ScaleContext::new(),
        }
    }

    /// Create a [`GlyphAtlas`] loaded with system monospace + CJK fallback fonts (plus embedded
    /// bitmap fallback whenever a glyph or system font is absent).
    pub fn with_system_fonts() -> Self {
        let mut atlas = Self::new(Self::DEFAULT_SIZE, Self::DEFAULT_SIZE);
        atlas.fonts = FontSet::load_system_monospace();
        atlas
    }

    /// Current atlas width in texels.
    #[inline]
    pub fn width(&self) -> u32 {
        self.width
    }

    /// Current atlas height in texels.
    #[inline]
    pub fn height(&self) -> u32 {
        self.height
    }

    /// Raw single-channel `R8Unorm` pixel buffer (`width * height` bytes, row-major).
    #[inline]
    pub fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    /// Monotonic generation counter; increments whenever the atlas resizes or resets its layout.
    #[inline]
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Number of currently cached glyphs.
    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` when no glyphs have been rasterized yet.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Take and clear the pending dirty upload rectangle, if any new glyphs were written.
    pub fn take_dirty_region(&mut self) -> Option<DirtyRegion> {
        self.dirty.take()
    }

    /// Return the cached [`GlyphEntry`] for `key`, rasterizing and packing it into the atlas on miss.
    pub fn rasterize(&mut self, key: GlyphKey) -> GlyphEntry {
        if let Some(&entry) = self.entries.get(&key) {
            return entry;
        }

        // Whitespace / control characters take zero atlas pixels
        if key.ch == ' ' || key.ch == '\t' || key.ch.is_control() {
            let entry = GlyphEntry {
                uv: [0.0; 4],
                offset: [0.0, 0.0],
                size: [0.0, 0.0],
                advance: (key.font_size_px() * 0.6).max(1.0),
            };
            self.entries.insert(key, entry);
            return entry;
        }

        let raster = self
            .rasterize_swash(key)
            .unwrap_or_else(|| rasterize_bitmap_fallback(key));

        let entry = if raster.width == 0 || raster.height == 0 {
            GlyphEntry {
                uv: [0.0; 4],
                offset: [raster.left as f32, raster.top as f32],
                size: [0.0, 0.0],
                advance: raster.advance,
            }
        } else {
            let (px_x, px_y) = self.allocate_slot(raster.width, raster.height);
            self.blit_mask(px_x, px_y, raster.width, raster.height, &raster.alpha);
            let inv_w = 1.0 / (self.width as f32);
            let inv_h = 1.0 / (self.height as f32);
            GlyphEntry {
                uv: [
                    (px_x as f32) * inv_w,
                    (px_y as f32) * inv_h,
                    ((px_x + raster.width) as f32) * inv_w,
                    ((px_y + raster.height) as f32) * inv_h,
                ],
                offset: [raster.left as f32, raster.top as f32],
                size: [raster.width as f32, raster.height as f32],
                advance: raster.advance,
            }
        };

        self.entries.insert(key, entry);
        entry
    }

    fn rasterize_swash(&mut self, key: GlyphKey) -> Option<RasterGlyph> {
        let size_px = key.font_size_px();
        let (font, synth_bold, synth_italic) = self.fonts.resolve(key.ch, key.bold, key.italic)?;
        let font_ref = font.as_ref();
        let glyph_id = font_ref.charmap().map(key.ch);
        if glyph_id == 0 {
            return None;
        }

        let advance = font_ref
            .glyph_metrics(&[])
            .scale(size_px)
            .advance_width(glyph_id);

        let has_wght_axis = synth_bold
            && font_ref
                .variations()
                .find_by_tag(swash::tag_from_str_lossy("wght"))
                .is_some();

        let mut builder = self.scaler.builder(font_ref).size(size_px).hint(true);
        if has_wght_axis {
            builder = builder.variations(&[("wght", 700.0)]);
        }
        let mut scaler = builder.build();

        let mut renderer = Render::new(&[
            Source::Outline,
            Source::Bitmap(StrikeWith::BestFit),
            Source::ColorOutline(0),
            Source::ColorBitmap(StrikeWith::BestFit),
        ]);
        renderer.format(Format::Alpha).offset(Vector::new(0.0, 0.0));
        if synth_bold && !has_wght_axis {
            renderer.embolden((size_px * 0.035).clamp(0.35, 1.5));
        }
        if synth_italic {
            renderer.transform(Some(Transform::skew(
                swash::zeno::Angle::from_degrees(-12.0),
                swash::zeno::Angle::from_degrees(0.0),
            )));
        }

        let image = renderer.render(&mut scaler, glyph_id)?;
        let w = image.placement.width;
        let h = image.placement.height;
        if w == 0 || h == 0 {
            return Some(RasterGlyph {
                width: 0,
                height: 0,
                left: image.placement.left,
                top: image.placement.top,
                advance: if advance > 0.0 {
                    advance
                } else {
                    size_px * 0.6
                },
                alpha: Vec::new(),
            });
        }

        let expected = (w as usize) * (h as usize);
        let alpha = match image.content {
            swash::scale::image::Content::Mask => {
                if image.data.len() >= expected {
                    image.data[..expected].to_vec()
                } else {
                    return None;
                }
            }
            swash::scale::image::Content::SubpixelMask => {
                if image.data.len() >= expected * 4 {
                    image
                        .data
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .take(expected)
                        .map(|px| ((px[0] as u16 + px[1] as u16 + px[2] as u16) / 3) as u8)
                        .collect()
                } else {
                    return None;
                }
            }
            swash::scale::image::Content::Color => {
                if image.data.len() >= expected * 4 {
                    image
                        .data
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .take(expected)
                        .map(|px| px[3])
                        .collect()
                } else {
                    return None;
                }
            }
        };

        Some(RasterGlyph {
            width: w,
            height: h,
            left: image.placement.left,
            top: image.placement.top,
            advance: if advance > 0.0 {
                advance
            } else {
                size_px * 0.6
            },
            alpha,
        })
    }

    fn allocate_slot(&mut self, w: u32, h: u32) -> (u32, u32) {
        let need_w = w + Self::PAD;
        let need_h = h + Self::PAD;

        if self.cursor_x + need_w > self.width {
            self.cursor_x = Self::PAD;
            self.cursor_y = self.cursor_y.saturating_add(self.shelf_height + Self::PAD);
            self.shelf_height = 0;
        }

        if self.cursor_y + need_h > self.height {
            if self.width < self.max_dim || self.height < self.max_dim {
                let new_w = (self.width * 2).min(self.max_dim).max(w + Self::PAD * 2);
                let new_h = (self.height * 2).min(self.max_dim).max(h + Self::PAD * 2);
                self.grow(new_w, new_h);
            } else {
                self.clear_shelf();
            }
        }

        let x = self.cursor_x;
        let y = self.cursor_y;
        self.cursor_x = self.cursor_x.saturating_add(need_w);
        self.shelf_height = self.shelf_height.max(h);
        (x, y)
    }

    fn grow(&mut self, new_w: u32, new_h: u32) {
        let mut next_pixels = vec![0u8; (new_w as usize) * (new_h as usize)];
        let old_w = self.width as usize;
        let old_h = self.height as usize;
        let nw = new_w as usize;
        for row in 0..old_h {
            let src_start = row * old_w;
            let dst_start = row * nw;
            next_pixels[dst_start..dst_start + old_w]
                .copy_from_slice(&self.pixels[src_start..src_start + old_w]);
        }

        // Rescale existing glyph UVs to match the expanded texture dimensions
        let scale_u = (self.width as f32) / (new_w as f32);
        let scale_v = (self.height as f32) / (new_h as f32);
        for entry in self.entries.values_mut() {
            entry.uv[0] *= scale_u;
            entry.uv[2] *= scale_u;
            entry.uv[1] *= scale_v;
            entry.uv[3] *= scale_v;
        }

        self.width = new_w;
        self.height = new_h;
        self.pixels = next_pixels;
        self.generation = self.generation.saturating_add(1);
        self.dirty = Some(DirtyRegion {
            x: 0,
            y: 0,
            width: new_w,
            height: new_h,
        });
    }

    fn clear_shelf(&mut self) {
        self.pixels.fill(0);
        self.entries.clear();
        self.cursor_x = Self::PAD;
        self.cursor_y = Self::PAD;
        self.shelf_height = 0;
        self.generation = self.generation.saturating_add(1);
        self.dirty = Some(DirtyRegion {
            x: 0,
            y: 0,
            width: self.width,
            height: self.height,
        });
    }

    fn blit_mask(&mut self, dst_x: u32, dst_y: u32, w: u32, h: u32, mask: &[u8]) {
        let atlas_w = self.width as usize;
        let wu = w as usize;
        let hu = h as usize;
        let dx = dst_x as usize;
        let dy = dst_y as usize;

        for row in 0..hu {
            let dst_row = (dy + row) * atlas_w + dx;
            let src_row = row * wu;
            if dst_row + wu <= self.pixels.len() && src_row + wu <= mask.len() {
                self.pixels[dst_row..dst_row + wu].copy_from_slice(&mask[src_row..src_row + wu]);
            }
        }

        self.mark_dirty(dst_x, dst_y, w, h);
    }

    fn mark_dirty(&mut self, x: u32, y: u32, w: u32, h: u32) {
        if w == 0 || h == 0 {
            return;
        }
        let region = DirtyRegion {
            x,
            y,
            width: w,
            height: h,
        };
        self.dirty = Some(match self.dirty {
            None => region,
            Some(prev) => {
                let min_x = prev.x.min(region.x);
                let min_y = prev.y.min(region.y);
                let max_x = (prev.x + prev.width).max(region.x + region.width);
                let max_y = (prev.y + prev.height).max(region.y + region.height);
                DirtyRegion {
                    x: min_x,
                    y: min_y,
                    width: max_x - min_x,
                    height: max_y - min_y,
                }
            }
        });
    }
}

struct RasterGlyph {
    width: u32,
    height: u32,
    left: i32,
    top: i32,
    advance: f32,
    alpha: Vec<u8>,
}

/// Crisp embedded 8×16 bitmap fallback rasterizer (scaled cleanly to `key.font_size_px()`).
///
/// Guarantees readable ASCII, box-drawing, block elements, and visible wide/CJK glyphs even in
/// stripped headless containers with zero system fonts installed.
fn rasterize_bitmap_fallback(key: GlyphKey) -> RasterGlyph {
    let size_px = key.font_size_px();
    let is_wide = unicode_width::UnicodeWidthChar::width(key.ch).unwrap_or(1) > 1;
    let base_rows = fallback_bitmap_8x16(key.ch, is_wide);

    let target_h = size_px.round().clamp(8.0, 96.0) as u32;
    let target_w = ((size_px * if is_wide { 1.0 } else { 0.55 })
        .round()
        .clamp(5.0, 96.0)) as u32;

    let mut alpha = vec![0u8; (target_w as usize) * (target_h as usize)];
    for ty in 0..target_h {
        let sy = ((ty as f32 + 0.5) * 16.0 / (target_h as f32)).floor() as usize;
        let row_bits = base_rows[sy.min(15)];
        for tx in 0..target_w {
            let italic_shift = if key.italic {
                ((target_h - 1 - ty) as f32) * 0.12
            } else {
                0.0
            };
            let fx = (tx as f32 - italic_shift) * 8.0 / (target_w as f32);
            let sx = fx.floor() as i32;
            let hit = if (0..8).contains(&sx) {
                ((row_bits >> (7 - sx)) & 1) != 0
            } else {
                false
            };
            let bold_hit = if key.bold && sx > 0 && sx <= 8 {
                ((row_bits >> (8 - sx)) & 1) != 0
            } else {
                false
            };
            if hit || bold_hit {
                alpha[(ty * target_w + tx) as usize] = 255;
            }
        }
    }

    RasterGlyph {
        width: target_w,
        height: target_h,
        left: 0,
        top: (target_h as f32 * 0.82).round() as i32,
        advance: target_w as f32,
        alpha,
    }
}

/// 8×16 bitmaps (1 bit per pixel, MSB = left) for printable ASCII, box-drawing, and fallback boxes.
fn fallback_bitmap_8x16(ch: char, is_wide: bool) -> [u8; 16] {
    // Box drawing & block elements
    match ch {
        '─' | '━' => return [0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 0, 0, 0, 0, 0, 0, 0],
        '│' | '┃' => return [0x18; 16],
        '┌' | '┏' => {
            return [
                0, 0, 0, 0, 0, 0, 0, 0x1F, 0x1F, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18,
            ];
        }
        '┐' | '┓' => {
            return [
                0, 0, 0, 0, 0, 0, 0, 0xF8, 0xF8, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18,
            ];
        }
        '└' | '┗' => {
            return [
                0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x1F, 0x1F, 0, 0, 0, 0, 0, 0, 0,
            ];
        }
        '┘' | '┛' => {
            return [
                0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0xF8, 0xF8, 0, 0, 0, 0, 0, 0, 0,
            ];
        }
        '█' => return [0xFF; 16],
        '▀' => {
            return [
                0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0, 0, 0, 0, 0,
            ];
        }
        '▄' => {
            return [
                0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
            ];
        }
        _ => {}
    }

    // Printable ASCII 5×7 core glyphs expanded cleanly into 8×16
    if ch.is_ascii() && (0x21..=0x7E).contains(&(ch as u32)) {
        let g = ascii_5x7(ch as u8);
        let mut rows = [0u8; 16];
        for (i, &bits) in g.iter().enumerate() {
            let shifted = bits << 1;
            let dst = 2 + i * 2;
            if dst < 15 {
                rows[dst] = shifted;
                rows[dst + 1] = shifted;
            }
        }
        return rows;
    }

    // Readable fallback frame for wide CJK/emoji or rare Unicode when no system font is available
    if is_wide {
        [
            0x00, 0x7E, 0x42, 0x5A, 0x5A, 0x42, 0x7E, 0x42, 0x5A, 0x5A, 0x42, 0x7E, 0x00, 0x00,
            0x00, 0x00,
        ]
    } else {
        [
            0x00, 0x00, 0x7E, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x7E, 0x00, 0x00,
            0x00, 0x00,
        ]
    }
}

/// Compact 5×7 uppercase/lowercase/digit/punctuation glyph table (6 bits used in low positions).
fn ascii_5x7(byte: u8) -> [u8; 7] {
    match byte {
        b'!' => [0x08, 0x08, 0x08, 0x08, 0x08, 0x00, 0x08],
        b'"' => [0x14, 0x14, 0x14, 0x00, 0x00, 0x00, 0x00],
        b'#' => [0x14, 0x3E, 0x14, 0x14, 0x3E, 0x14, 0x00],
        b'$' => [0x08, 0x1E, 0x28, 0x1C, 0x0A, 0x3C, 0x08],
        b'%' => [0x32, 0x34, 0x08, 0x10, 0x2C, 0x0C, 0x00],
        b'&' => [0x18, 0x24, 0x18, 0x2A, 0x24, 0x1A, 0x00],
        b'\'' => [0x08, 0x08, 0x10, 0x00, 0x00, 0x00, 0x00],
        b'(' => [0x04, 0x08, 0x10, 0x10, 0x10, 0x08, 0x04],
        b')' => [0x10, 0x08, 0x04, 0x04, 0x04, 0x08, 0x10],
        b'*' => [0x08, 0x2A, 0x1C, 0x2A, 0x08, 0x00, 0x00],
        b'+' => [0x00, 0x08, 0x08, 0x3E, 0x08, 0x08, 0x00],
        b',' => [0x00, 0x00, 0x00, 0x00, 0x08, 0x08, 0x10],
        b'-' => [0x00, 0x00, 0x00, 0x3E, 0x00, 0x00, 0x00],
        b'.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18],
        b'/' => [0x02, 0x04, 0x08, 0x10, 0x20, 0x00, 0x00],
        b'0' => [0x1C, 0x22, 0x26, 0x2A, 0x32, 0x22, 0x1C],
        b'1' => [0x08, 0x18, 0x08, 0x08, 0x08, 0x08, 0x1C],
        b'2' => [0x1C, 0x22, 0x02, 0x0C, 0x10, 0x20, 0x3E],
        b'3' => [0x3E, 0x04, 0x08, 0x04, 0x02, 0x22, 0x1C],
        b'4' => [0x04, 0x0C, 0x14, 0x24, 0x3E, 0x04, 0x04],
        b'5' => [0x3E, 0x20, 0x3C, 0x02, 0x02, 0x22, 0x1C],
        b'6' => [0x0C, 0x10, 0x20, 0x3C, 0x22, 0x22, 0x1C],
        b'7' => [0x3E, 0x02, 0x04, 0x08, 0x10, 0x10, 0x10],
        b'8' => [0x1C, 0x22, 0x22, 0x1C, 0x22, 0x22, 0x1C],
        b'9' => [0x1C, 0x22, 0x22, 0x1E, 0x02, 0x04, 0x18],
        b':' => [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00],
        b';' => [0x00, 0x18, 0x18, 0x00, 0x18, 0x08, 0x10],
        b'<' => [0x04, 0x08, 0x10, 0x20, 0x10, 0x08, 0x04],
        b'=' => [0x00, 0x00, 0x3E, 0x00, 0x3E, 0x00, 0x00],
        b'>' => [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
        b'?' => [0x1C, 0x22, 0x02, 0x0C, 0x08, 0x00, 0x08],
        b'@' => [0x1C, 0x22, 0x2E, 0x2A, 0x2E, 0x20, 0x1E],
        b'A' => [0x1C, 0x22, 0x22, 0x3E, 0x22, 0x22, 0x22],
        b'B' => [0x3C, 0x22, 0x22, 0x3C, 0x22, 0x22, 0x3C],
        b'C' => [0x1C, 0x22, 0x20, 0x20, 0x20, 0x22, 0x1C],
        b'D' => [0x38, 0x24, 0x22, 0x22, 0x22, 0x24, 0x38],
        b'E' => [0x3E, 0x20, 0x20, 0x3C, 0x20, 0x20, 0x3E],
        b'F' => [0x3E, 0x20, 0x20, 0x3C, 0x20, 0x20, 0x20],
        b'G' => [0x1C, 0x22, 0x20, 0x2E, 0x22, 0x22, 0x1E],
        b'H' => [0x22, 0x22, 0x22, 0x3E, 0x22, 0x22, 0x22],
        b'I' => [0x1C, 0x08, 0x08, 0x08, 0x08, 0x08, 0x1C],
        b'J' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x24, 0x18],
        b'K' => [0x22, 0x24, 0x28, 0x30, 0x28, 0x24, 0x22],
        b'L' => [0x20, 0x20, 0x20, 0x20, 0x20, 0x20, 0x3E],
        b'M' => [0x22, 0x36, 0x2A, 0x2A, 0x22, 0x22, 0x22],
        b'N' => [0x22, 0x32, 0x2A, 0x26, 0x22, 0x22, 0x22],
        b'O' => [0x1C, 0x22, 0x22, 0x22, 0x22, 0x22, 0x1C],
        b'P' => [0x3C, 0x22, 0x22, 0x3C, 0x20, 0x20, 0x20],
        b'Q' => [0x1C, 0x22, 0x22, 0x22, 0x2A, 0x24, 0x1A],
        b'R' => [0x3C, 0x22, 0x22, 0x3C, 0x28, 0x24, 0x22],
        b'S' => [0x1E, 0x20, 0x20, 0x1C, 0x02, 0x02, 0x3C],
        b'T' => [0x3E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x08],
        b'U' => [0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x1C],
        b'V' => [0x22, 0x22, 0x22, 0x22, 0x14, 0x14, 0x08],
        b'W' => [0x22, 0x22, 0x22, 0x2A, 0x2A, 0x36, 0x22],
        b'X' => [0x22, 0x22, 0x14, 0x08, 0x14, 0x22, 0x22],
        b'Y' => [0x22, 0x22, 0x14, 0x08, 0x08, 0x08, 0x08],
        b'Z' => [0x3E, 0x02, 0x04, 0x08, 0x10, 0x20, 0x3E],
        b'[' => [0x1C, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1C],
        b'\\' => [0x20, 0x10, 0x08, 0x04, 0x02, 0x00, 0x00],
        b']' => [0x1C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x1C],
        b'^' => [0x08, 0x14, 0x22, 0x00, 0x00, 0x00, 0x00],
        b'_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3E],
        b'`' => [0x10, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00],
        b'a' => [0x00, 0x00, 0x1C, 0x02, 0x1E, 0x22, 0x1E],
        b'b' => [0x20, 0x20, 0x3C, 0x22, 0x22, 0x22, 0x3C],
        b'c' => [0x00, 0x00, 0x1C, 0x20, 0x20, 0x22, 0x1C],
        b'd' => [0x02, 0x02, 0x1E, 0x22, 0x22, 0x22, 0x1E],
        b'e' => [0x00, 0x00, 0x1C, 0x22, 0x3E, 0x20, 0x1C],
        b'f' => [0x0C, 0x12, 0x10, 0x3C, 0x10, 0x10, 0x10],
        b'g' => [0x00, 0x1E, 0x22, 0x22, 0x1E, 0x02, 0x1C],
        b'h' => [0x20, 0x20, 0x3C, 0x22, 0x22, 0x22, 0x22],
        b'i' => [0x08, 0x00, 0x18, 0x08, 0x08, 0x08, 0x1C],
        b'j' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x24, 0x18],
        b'k' => [0x20, 0x20, 0x24, 0x28, 0x30, 0x28, 0x24],
        b'l' => [0x18, 0x08, 0x08, 0x08, 0x08, 0x08, 0x1C],
        b'm' => [0x00, 0x00, 0x36, 0x2A, 0x2A, 0x2A, 0x22],
        b'n' => [0x00, 0x00, 0x3C, 0x22, 0x22, 0x22, 0x22],
        b'o' => [0x00, 0x00, 0x1C, 0x22, 0x22, 0x22, 0x1C],
        b'p' => [0x00, 0x3C, 0x22, 0x22, 0x3C, 0x20, 0x20],
        b'q' => [0x00, 0x1E, 0x22, 0x22, 0x1E, 0x02, 0x02],
        b'r' => [0x00, 0x00, 0x2C, 0x32, 0x20, 0x20, 0x20],
        b's' => [0x00, 0x00, 0x1E, 0x20, 0x1C, 0x02, 0x3C],
        b't' => [0x10, 0x10, 0x3C, 0x10, 0x10, 0x12, 0x0C],
        b'u' => [0x00, 0x00, 0x22, 0x22, 0x22, 0x26, 0x1A],
        b'v' => [0x00, 0x00, 0x22, 0x22, 0x22, 0x14, 0x08],
        b'w' => [0x00, 0x00, 0x22, 0x22, 0x2A, 0x2A, 0x14],
        b'x' => [0x00, 0x00, 0x22, 0x14, 0x08, 0x14, 0x22],
        b'y' => [0x00, 0x22, 0x22, 0x22, 0x1E, 0x02, 0x1C],
        b'z' => [0x00, 0x00, 0x3E, 0x04, 0x08, 0x10, 0x3E],
        b'{' => [0x06, 0x08, 0x08, 0x30, 0x08, 0x08, 0x06],
        b'|' => [0x08, 0x08, 0x08, 0x08, 0x08, 0x08, 0x08],
        b'}' => [0x30, 0x08, 0x08, 0x06, 0x08, 0x08, 0x30],
        b'~' => [0x00, 0x00, 0x14, 0x2A, 0x00, 0x00, 0x00],
        _ => [0x3E, 0x22, 0x22, 0x22, 0x22, 0x22, 0x3E],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_bitmap_atlas_rasterizes_and_tracks_dirty_region() {
        let mut atlas = GlyphAtlas::new(128, 128);
        let initial_dirty = atlas.take_dirty_region();
        assert!(initial_dirty.is_some());
        assert!(atlas.take_dirty_region().is_none());

        let key_a = GlyphKey::new('A', false, false, 14.0);
        let entry_a = atlas.rasterize(key_a);
        assert!(entry_a.size[0] > 0.0 && entry_a.size[1] > 0.0);
        assert!(entry_a.uv[2] > entry_a.uv[0] && entry_a.uv[3] > entry_a.uv[1]);

        let dirty = atlas.take_dirty_region().expect("dirty region recorded");
        assert!(dirty.width > 0 && dirty.height > 0);

        // Cache hit does not dirty the atlas
        let entry_a2 = atlas.rasterize(key_a);
        assert_eq!(entry_a, entry_a2);
        assert!(atlas.take_dirty_region().is_none());

        // Non-zero alpha pixels were actually written
        assert!(atlas.pixels().iter().any(|&b| b > 0));
    }

    #[test]
    fn atlas_grows_cleanly_when_full() {
        let mut atlas = GlyphAtlas::new(64, 64);
        let initial_gen = atlas.generation();
        for ch in '!'..='~' {
            let entry = atlas.rasterize(GlyphKey::new(ch, false, false, 16.0));
            assert!(entry.size[0] > 0.0);
        }
        assert!(atlas.width() > 64 || atlas.height() > 64);
        assert!(atlas.generation() > initial_gen);
        assert!(atlas.len() >= 90);
    }

    #[test]
    fn system_font_atlas_rasterizes_ascii_and_cjk() {
        let mut atlas = GlyphAtlas::with_system_fonts();
        let entry_h = atlas.rasterize(GlyphKey::new('H', false, false, 14.0));
        let entry_bold = atlas.rasterize(GlyphKey::new('H', true, false, 14.0));
        let entry_cjk = atlas.rasterize(GlyphKey::new('中', false, false, 14.0));
        assert!(entry_h.size[0] > 0.0 && entry_h.size[1] > 0.0);
        assert!(entry_bold.size[0] > 0.0 && entry_bold.size[1] > 0.0);
        assert!(entry_cjk.size[0] > 0.0 && entry_cjk.size[1] > 0.0);
        assert!(atlas.pixels().iter().any(|&b| b > 128));
    }
}
