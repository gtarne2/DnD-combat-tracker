//! R107: the colour palettes are written into both style sheets, so they must not drift apart,
//! and no palette may touch the colours that carry meaning at the table.

fn block(css: &str) -> &str {
    let start = css.find("/* palettes:start").expect("palette block start");
    let end = css.find("/* palettes:end */").expect("palette block end");
    &css[start..end]
}

const SHEET: &str = include_str!("../src/combat/sheet.css");
const DASHBOARD: &str = include_str!("../launcher/dm-dashboard.css");

#[test]
fn the_sheet_and_dashboard_share_one_palette_block() {
    assert_eq!(block(SHEET), block(DASHBOARD));
}

#[test]
fn palettes_leave_gold_and_status_colours_alone() {
    for token in ["--gold", "--red", "--green", "--amber", "--crimson", "--teal"] {
        assert!(
            !block(SHEET).contains(&format!("{token}:")),
            "a palette overrides {token}"
        );
    }
}

#[test]
fn every_palette_in_the_pickers_has_styles() {
    let sheet = include_str!("../src/combat/settings.html");
    let dashboard = include_str!("../launcher/dm-dashboard.html");
    for html in [sheet, dashboard] {
        let names: Vec<&str> = html
            .split("name=\"palette\" value=\"")
            .skip(1)
            .map(|rest| &rest[..rest.find('"').unwrap()])
            .collect();
        assert_eq!(names, ["midnight", "forest", "arcane", "stone", "contrast", "light"]);
        for name in &names[1..] {
            assert!(block(SHEET).contains(&format!(":root[data-palette=\"{name}\"]")));
        }
    }
}

#[test]
fn both_pages_apply_the_saved_palette_before_drawing() {
    let early = r#"<script>try{const p=localStorage.getItem("roundtable-palette-v1");"#;
    assert!(include_str!("../launcher/dm-dashboard.html").starts_with(early));
    assert!(include_str!("../src/combat/html.rs").contains(early));
}

/// R110: Daylight maps the sheets' literal colours in a generated section. It must exist in both
/// sheets, come after the rules it overrides, and keep the meaning colours in their hues.
#[test]
fn daylight_has_a_generated_section_in_both_sheets() {
    for css in [SHEET, DASHBOARD] {
        let start = css.find("/* light-palette:start").expect("generated light section");
        assert!(css[start..].contains("/* light-palette:end */"));
        assert!(css[..start].contains(":root[data-palette=\"light\"] {"), "hand-set tokens first");
        let section = &css[start..];
        assert!(section.contains("color-scheme: light"));
        for token in ["--gold:", "--red:", "--green:", "--amber:"] {
            assert!(section.contains(token), "Daylight darkens {token} to read on a light page");
        }
        // Nothing after the section, so it wins over every rule it copies.
        assert!(section.trim_end().ends_with("/* light-palette:end */"));
    }
}

fn hue(hex: &str) -> f64 {
    let n = |i: usize| f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap()) / 255.0;
    let (r, g, b) = (n(1), n(3), n(5));
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let d = max - min;
    let h = if max == r {
        ((g - b) / d).rem_euclid(6.0)
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    h * 60.0
}

#[test]
fn daylight_keeps_gold_red_and_green_hues() {
    let section = &DASHBOARD[DASHBOARD.find("/* light-palette:start").unwrap()..];
    let value = |css: &str, token: &str| {
        let at = css.find(&format!("{token}: #")).unwrap() + token.len() + 2;
        css[at..at + 7].to_owned()
    };
    for token in ["--gold", "--red", "--green", "--amber", "--teal"] {
        let dark = value(DASHBOARD, token);
        let light = value(section, token);
        let shift = (hue(&dark) - hue(&light)).abs();
        assert!(shift.min(360.0 - shift) < 12.0, "{token} moved from {dark} to {light}");
    }
}
