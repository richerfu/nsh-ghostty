//! Built-in terminal color themes and 256-color palette utilities.

use nsh_core::prelude::*;

/// Built-in terminal color theme preset.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PropEnum)]
pub enum TerminalThemeName {
    /// Follow the host system appearance (`ghostty-dark` in dark mode, `ghostty-light` in light mode).
    #[default]
    Auto,
    /// Ghostty's signature dark theme.
    #[prop(rename = "ghostty-dark")]
    GhosttyDark,
    /// Clean light theme tuned for high contrast.
    #[prop(rename = "ghostty-light")]
    GhosttyLight,
    /// Tokyo Night dark color scheme.
    #[prop(rename = "tokyo-night")]
    TokyoNight,
    /// Catppuccin Mocha pastel dark color scheme.
    #[prop(rename = "catppuccin-mocha")]
    CatppuccinMocha,
    /// Solarized Dark precision color scheme.
    #[prop(rename = "solarized-dark")]
    SolarizedDark,
    /// Solarized Light precision color scheme.
    #[prop(rename = "solarized-light")]
    SolarizedLight,
    /// Gruvbox Dark retro warm color scheme.
    #[prop(rename = "gruvbox-dark")]
    GruvboxDark,
}

/// An 8-bit sRGB color triple `(r, g, b)`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl Rgb {
    /// Construct an `Rgb` color from a 24-bit `0xRRGGBB` hex literal.
    pub const fn from_hex_u32(hex: u32) -> Self {
        Self(
            ((hex >> 16) & 0xff) as u8,
            ((hex >> 8) & 0xff) as u8,
            (hex & 0xff) as u8,
        )
    }

    /// Convert this opaque RGB color to NSH's [`Hsla`].
    pub const fn to_hsla(self) -> Hsla {
        let packed = ((self.0 as u32) << 16) | ((self.1 as u32) << 8) | (self.2 as u32);
        nsh_core::color::rgb(packed).to_hsla()
    }

    /// Convert this RGB color to [`Hsla`] with an explicit opacity in `0.0..=1.0`.
    pub fn to_hsla_alpha(self, alpha: f32) -> Hsla {
        self.to_hsla().alpha(alpha)
    }

    /// Format this color as a lowercase `#rrggbb` hex string.
    pub fn to_hex(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.0, self.1, self.2)
    }

    /// Parse a `#rgb`, `#rrggbb`, `rgb:r/g/b`, or CSS color string into an `Rgb`.
    pub fn parse(input: &str) -> Option<Self> {
        let s = input.trim();
        if let Some(rest) = s.strip_prefix("rgb:") {
            let mut parts = rest.split('/');
            let r = parse_x11_channel(parts.next()?)?;
            let g = parse_x11_channel(parts.next()?)?;
            let b = parse_x11_channel(parts.next()?)?;
            if parts.next().is_some() {
                return None;
            }
            return Some(Self(r, g, b));
        }
        let color = nsh_core::Color::parse(s)?;
        let rgba = nsh_core::Rgba::from(color);
        Some(Self(
            (rgba.r.clamp(0.0, 1.0) * 255.0).round() as u8,
            (rgba.g.clamp(0.0, 1.0) * 255.0).round() as u8,
            (rgba.b.clamp(0.0, 1.0) * 255.0).round() as u8,
        ))
    }
}

fn parse_x11_channel(hex: &str) -> Option<u8> {
    if hex.is_empty() || hex.len() > 4 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let val = u16::from_str_radix(hex, 16).ok()?;
    let scaled = match hex.len() {
        1 => (val as u32 * 0xff) / 0xf,
        2 => val as u32,
        3 => (val as u32 * 0xff) / 0xfff,
        4 => (val as u32 * 0xff) / 0xffff,
        _ => return None,
    };
    Some(scaled as u8)
}

/// Complete resolved color palette for a terminal surface.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalTheme {
    /// Default text foreground color.
    pub foreground: Rgb,
    /// Default surface background color.
    pub background: Rgb,
    /// Default cursor color.
    pub cursor: Rgb,
    /// Selection highlight fill color.
    pub selection_bg: Rgb,
    /// Optional explicit foreground color for selected text.
    pub selection_fg: Option<Rgb>,
    /// Background color for non-active search matches.
    pub search_match_bg: Rgb,
    /// Background color for the currently focused search match.
    pub search_active_bg: Rgb,
    /// Full 256-entry indexed terminal color palette (0..16 ANSI, 16..232 cube, 232..256 grayscale).
    pub palette: [Rgb; 256],
}

impl Default for TerminalTheme {
    fn default() -> Self {
        Self::from_name(TerminalThemeName::GhosttyDark, true)
    }
}

impl TerminalTheme {
    /// Build a full 256-color [`TerminalTheme`] from a preset name and dark-mode flag.
    pub fn from_name(name: TerminalThemeName, dark: bool) -> Self {
        let resolved = match name {
            TerminalThemeName::Auto => {
                if dark {
                    TerminalThemeName::GhosttyDark
                } else {
                    TerminalThemeName::GhosttyLight
                }
            }
            other => other,
        };

        match resolved {
            TerminalThemeName::Auto | TerminalThemeName::GhosttyDark => Self::new(
                Rgb::from_hex_u32(0xd8dee9),
                Rgb::from_hex_u32(0x161922),
                Rgb::from_hex_u32(0x88c0d0),
                Rgb::from_hex_u32(0x364461),
                None,
                Rgb::from_hex_u32(0x5c4b1e),
                Rgb::from_hex_u32(0xd08770),
                [
                    Rgb::from_hex_u32(0x282c34),
                    Rgb::from_hex_u32(0xe06c75),
                    Rgb::from_hex_u32(0x98c379),
                    Rgb::from_hex_u32(0xe5c07b),
                    Rgb::from_hex_u32(0x61afef),
                    Rgb::from_hex_u32(0xc678dd),
                    Rgb::from_hex_u32(0x56b6c2),
                    Rgb::from_hex_u32(0xabb2bf),
                    Rgb::from_hex_u32(0x5c6370),
                    Rgb::from_hex_u32(0xff7a85),
                    Rgb::from_hex_u32(0xb5e890),
                    Rgb::from_hex_u32(0xffd68a),
                    Rgb::from_hex_u32(0x7cc4ff),
                    Rgb::from_hex_u32(0xdf95f5),
                    Rgb::from_hex_u32(0x70d7e3),
                    Rgb::from_hex_u32(0xffffff),
                ],
            ),
            TerminalThemeName::GhosttyLight => Self::new(
                Rgb::from_hex_u32(0x24292f),
                Rgb::from_hex_u32(0xf8f9fb),
                Rgb::from_hex_u32(0x0969da),
                Rgb::from_hex_u32(0xc7dffb),
                None,
                Rgb::from_hex_u32(0xfae596),
                Rgb::from_hex_u32(0xf59e0b),
                [
                    Rgb::from_hex_u32(0x24292f),
                    Rgb::from_hex_u32(0xcf222e),
                    Rgb::from_hex_u32(0x116329),
                    Rgb::from_hex_u32(0x9a6700),
                    Rgb::from_hex_u32(0x0969da),
                    Rgb::from_hex_u32(0x8250df),
                    Rgb::from_hex_u32(0x1b7c83),
                    Rgb::from_hex_u32(0x6e7781),
                    Rgb::from_hex_u32(0x57606a),
                    Rgb::from_hex_u32(0xa40e26),
                    Rgb::from_hex_u32(0x1a7f37),
                    Rgb::from_hex_u32(0xbf8700),
                    Rgb::from_hex_u32(0x218bff),
                    Rgb::from_hex_u32(0xa475f9),
                    Rgb::from_hex_u32(0x3192aa),
                    Rgb::from_hex_u32(0x8c959f),
                ],
            ),
            TerminalThemeName::TokyoNight => Self::new(
                Rgb::from_hex_u32(0xc0caf5),
                Rgb::from_hex_u32(0x1a1b26),
                Rgb::from_hex_u32(0xc0caf5),
                Rgb::from_hex_u32(0x33467c),
                None,
                Rgb::from_hex_u32(0x3d59a1),
                Rgb::from_hex_u32(0xff9e64),
                [
                    Rgb::from_hex_u32(0x15161e),
                    Rgb::from_hex_u32(0xf7768e),
                    Rgb::from_hex_u32(0x9ece6a),
                    Rgb::from_hex_u32(0xe0af68),
                    Rgb::from_hex_u32(0x7aa2f7),
                    Rgb::from_hex_u32(0xbb9af7),
                    Rgb::from_hex_u32(0x7dcfff),
                    Rgb::from_hex_u32(0xa9b1d6),
                    Rgb::from_hex_u32(0x414868),
                    Rgb::from_hex_u32(0xf7768e),
                    Rgb::from_hex_u32(0x9ece6a),
                    Rgb::from_hex_u32(0xe0af68),
                    Rgb::from_hex_u32(0x7aa2f7),
                    Rgb::from_hex_u32(0xbb9af7),
                    Rgb::from_hex_u32(0x7dcfff),
                    Rgb::from_hex_u32(0xc0caf5),
                ],
            ),
            TerminalThemeName::CatppuccinMocha => Self::new(
                Rgb::from_hex_u32(0xcdd6f4),
                Rgb::from_hex_u32(0x1e1e2e),
                Rgb::from_hex_u32(0xf5e0dc),
                Rgb::from_hex_u32(0x45475a),
                None,
                Rgb::from_hex_u32(0x585b70),
                Rgb::from_hex_u32(0xfab387),
                [
                    Rgb::from_hex_u32(0x45475a),
                    Rgb::from_hex_u32(0xf38ba8),
                    Rgb::from_hex_u32(0xa6e3a1),
                    Rgb::from_hex_u32(0xf9e2af),
                    Rgb::from_hex_u32(0x89b4fa),
                    Rgb::from_hex_u32(0xf5c2e7),
                    Rgb::from_hex_u32(0x94e2d5),
                    Rgb::from_hex_u32(0xbac2de),
                    Rgb::from_hex_u32(0x585b70),
                    Rgb::from_hex_u32(0xf38ba8),
                    Rgb::from_hex_u32(0xa6e3a1),
                    Rgb::from_hex_u32(0xf9e2af),
                    Rgb::from_hex_u32(0x89b4fa),
                    Rgb::from_hex_u32(0xf5c2e7),
                    Rgb::from_hex_u32(0x94e2d5),
                    Rgb::from_hex_u32(0xa6adc8),
                ],
            ),
            TerminalThemeName::SolarizedDark => Self::new(
                Rgb::from_hex_u32(0x839496),
                Rgb::from_hex_u32(0x002b36),
                Rgb::from_hex_u32(0x93a1a1),
                Rgb::from_hex_u32(0x073642),
                Some(Rgb::from_hex_u32(0x93a1a1)),
                Rgb::from_hex_u32(0x586e75),
                Rgb::from_hex_u32(0xcb4b16),
                [
                    Rgb::from_hex_u32(0x073642),
                    Rgb::from_hex_u32(0xdc322f),
                    Rgb::from_hex_u32(0x859900),
                    Rgb::from_hex_u32(0xb58900),
                    Rgb::from_hex_u32(0x268bd2),
                    Rgb::from_hex_u32(0xd33682),
                    Rgb::from_hex_u32(0x2aa198),
                    Rgb::from_hex_u32(0xeee8d5),
                    Rgb::from_hex_u32(0x002b36),
                    Rgb::from_hex_u32(0xcb4b16),
                    Rgb::from_hex_u32(0x586e75),
                    Rgb::from_hex_u32(0x657b83),
                    Rgb::from_hex_u32(0x839496),
                    Rgb::from_hex_u32(0x6c71c4),
                    Rgb::from_hex_u32(0x93a1a1),
                    Rgb::from_hex_u32(0xfdf6e3),
                ],
            ),
            TerminalThemeName::SolarizedLight => Self::new(
                Rgb::from_hex_u32(0x657b83),
                Rgb::from_hex_u32(0xfdf6e3),
                Rgb::from_hex_u32(0x586e75),
                Rgb::from_hex_u32(0xeee8d5),
                Some(Rgb::from_hex_u32(0x586e75)),
                Rgb::from_hex_u32(0xeee8d5),
                Rgb::from_hex_u32(0xcb4b16),
                [
                    Rgb::from_hex_u32(0x073642),
                    Rgb::from_hex_u32(0xdc322f),
                    Rgb::from_hex_u32(0x859900),
                    Rgb::from_hex_u32(0xb58900),
                    Rgb::from_hex_u32(0x268bd2),
                    Rgb::from_hex_u32(0xd33682),
                    Rgb::from_hex_u32(0x2aa198),
                    Rgb::from_hex_u32(0xeee8d5),
                    Rgb::from_hex_u32(0x002b36),
                    Rgb::from_hex_u32(0xcb4b16),
                    Rgb::from_hex_u32(0x586e75),
                    Rgb::from_hex_u32(0x657b83),
                    Rgb::from_hex_u32(0x839496),
                    Rgb::from_hex_u32(0x6c71c4),
                    Rgb::from_hex_u32(0x93a1a1),
                    Rgb::from_hex_u32(0xfdf6e3),
                ],
            ),
            TerminalThemeName::GruvboxDark => Self::new(
                Rgb::from_hex_u32(0xebdbb2),
                Rgb::from_hex_u32(0x282828),
                Rgb::from_hex_u32(0xebdbb2),
                Rgb::from_hex_u32(0x504945),
                None,
                Rgb::from_hex_u32(0x665c54),
                Rgb::from_hex_u32(0xfe8019),
                [
                    Rgb::from_hex_u32(0x282828),
                    Rgb::from_hex_u32(0xcc241d),
                    Rgb::from_hex_u32(0x98971a),
                    Rgb::from_hex_u32(0xd79921),
                    Rgb::from_hex_u32(0x458588),
                    Rgb::from_hex_u32(0xb16286),
                    Rgb::from_hex_u32(0x689d6a),
                    Rgb::from_hex_u32(0xa89984),
                    Rgb::from_hex_u32(0x928374),
                    Rgb::from_hex_u32(0xfb4934),
                    Rgb::from_hex_u32(0xb8bb26),
                    Rgb::from_hex_u32(0xfabd2f),
                    Rgb::from_hex_u32(0x83a598),
                    Rgb::from_hex_u32(0xd3869b),
                    Rgb::from_hex_u32(0x8ec07c),
                    Rgb::from_hex_u32(0xebdbb2),
                ],
            ),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn new(
        foreground: Rgb,
        background: Rgb,
        cursor: Rgb,
        selection_bg: Rgb,
        selection_fg: Option<Rgb>,
        search_match_bg: Rgb,
        search_active_bg: Rgb,
        ansi16: [Rgb; 16],
    ) -> Self {
        Self {
            foreground,
            background,
            cursor,
            selection_bg,
            selection_fg,
            search_match_bg,
            search_active_bg,
            palette: build_palette_256(&ansi16),
        }
    }
}

/// Expand 16 ANSI colors into a standard 256-entry xterm color palette.
pub fn build_palette_256(ansi16: &[Rgb; 16]) -> [Rgb; 256] {
    let mut palette = [Rgb(0, 0, 0); 256];
    palette[..16].copy_from_slice(ansi16);

    // 6x6x6 color cube (indices 16..=231)
    const STEPS: [u8; 6] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
    let mut idx = 16usize;
    for r in STEPS {
        for g in STEPS {
            for b in STEPS {
                palette[idx] = Rgb(r, g, b);
                idx += 1;
            }
        }
    }

    // 24-step grayscale ramp (indices 232..=255)
    for i in 0..24u8 {
        let v = 8 + i * 10;
        palette[232 + i as usize] = Rgb(v, v, v);
    }

    palette
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prop_enum_js_names_are_kebab_case() {
        use nsh_core::element::PropEnum;
        assert_eq!(TerminalThemeName::Auto.js_name(), "auto");
        assert_eq!(TerminalThemeName::GhosttyDark.js_name(), "ghostty-dark");
        assert_eq!(TerminalThemeName::GhosttyLight.js_name(), "ghostty-light");
        assert_eq!(TerminalThemeName::TokyoNight.js_name(), "tokyo-night");
        assert_eq!(
            TerminalThemeName::CatppuccinMocha.js_name(),
            "catppuccin-mocha"
        );
        assert_eq!(TerminalThemeName::SolarizedDark.js_name(), "solarized-dark");
        assert_eq!(
            TerminalThemeName::SolarizedLight.js_name(),
            "solarized-light"
        );
        assert_eq!(TerminalThemeName::GruvboxDark.js_name(), "gruvbox-dark");
    }

    #[test]
    fn rgb_conversions_roundtrip() {
        let color = Rgb(0x1a, 0x1b, 0x26);
        assert_eq!(color.to_hex(), "#1a1b26");
        let hsla = color.to_hsla();
        let packed = nsh_core::Color::from(hsla);
        assert_eq!(packed, nsh_core::Color::rgba(0x1a, 0x1b, 0x26, 0xff));
        assert_eq!(Rgb::parse("#1a1b26"), Some(color));
        assert_eq!(Rgb::parse("rgb:ff/80/00"), Some(Rgb(0xff, 0x80, 0x00)));
        assert_eq!(
            Rgb::parse("rgb:ffff/0000/8080"),
            Some(Rgb(0xff, 0x00, 0x80))
        );
    }

    #[test]
    fn auto_theme_follows_dark_flag() {
        assert_eq!(
            TerminalTheme::from_name(TerminalThemeName::Auto, true),
            TerminalTheme::from_name(TerminalThemeName::GhosttyDark, true)
        );
        assert_eq!(
            TerminalTheme::from_name(TerminalThemeName::Auto, false),
            TerminalTheme::from_name(TerminalThemeName::GhosttyLight, false)
        );
    }

    #[test]
    fn palette_256_cube_and_grayscale() {
        let theme = TerminalTheme::from_name(TerminalThemeName::TokyoNight, true);
        assert_eq!(theme.palette[16], Rgb(0, 0, 0));
        assert_eq!(theme.palette[196], Rgb(255, 0, 0));
        assert_eq!(theme.palette[231], Rgb(255, 255, 255));
        assert_eq!(theme.palette[232], Rgb(8, 8, 8));
        assert_eq!(theme.palette[255], Rgb(238, 238, 238));
    }
}
