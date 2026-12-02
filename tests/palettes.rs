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
        assert_eq!(names, ["midnight", "forest", "arcane", "stone", "contrast"]);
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
