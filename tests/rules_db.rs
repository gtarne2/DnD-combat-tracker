//! R108: the bundled rules database holds SRD text only, credits both SRDs, carries a source on
//! every entry, keeps HTML to a small tag set, and is embedded in every player sheet.
use std::{collections::HashSet, path::Path};

use aurora_combat_tracker::{
    aurora::import_character,
    combat::{CombatSheet, render_html},
};
use serde_json::Value;

const DB: &str = include_str!("../content/rules/srd-rules.json");
const NOTICES: &str = include_str!("../content/rules/SRD-RULES-NOTICES.txt");

fn db() -> Value {
    serde_json::from_str(DB).expect("rules database parses")
}

fn entries(db: &Value) -> &Vec<Value> {
    db["entries"].as_array().unwrap()
}

#[test]
fn every_entry_names_a_licensed_srd_source() {
    let db = db();
    assert_eq!(db["format"], "roundtable-rules/1");
    let sources: Vec<&Value> = db["sources"].as_array().unwrap().iter().collect();
    let ids: HashSet<&str> = sources.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids, HashSet::from(["srd-5.1", "srd-5.2.1"]));
    for source in &sources {
        assert_eq!(source["license"], "CC-BY-4.0");
        let attribution = source["attribution"].as_str().unwrap();
        assert!(attribution.contains("Wizards of the Coast LLC"));
        assert!(attribution.contains("creativecommons.org/licenses/by/4.0"));
        assert!(
            NOTICES.contains(attribution),
            "notices carry the attribution"
        );
    }
    let mut seen = HashSet::new();
    for entry in entries(&db) {
        assert!(ids.contains(entry["src"].as_str().unwrap()), "{entry}");
        assert!(seen.insert(entry["id"].as_str().unwrap()), "duplicate id");
        assert!(!entry["name"].as_str().unwrap().is_empty());
    }
}

#[test]
fn covers_the_srd_chapters_in_both_editions() {
    let db = db();
    let count = |src: &str, kind: &str| {
        entries(&db)
            .iter()
            .filter(|e| e["src"] == src && e["kind"] == kind)
            .count()
    };
    assert_eq!(count("srd-5.1", "spell"), 319);
    assert_eq!(count("srd-5.2.1", "spell"), 339);
    assert_eq!(count("srd-5.1", "condition"), 15);
    assert_eq!(count("srd-5.2.1", "condition"), 15);
    for src in ["srd-5.1", "srd-5.2.1"] {
        for (kind, at_least) in [
            ("rule", 250),
            ("item", 200),
            ("magic-item", 250),
            ("feature", 250),
            ("class", 24),
            ("origin", 50),
        ] {
            assert!(
                count(src, kind) >= at_least,
                "{src} {kind}: {}",
                count(src, kind)
            );
        }
    }
}

#[test]
fn text_uses_only_the_small_tag_set_and_is_safe_in_a_script_block() {
    assert!(!DB.contains("</"), "every </ is escaped");
    let allowed = [
        "p", "b", "strong", "i", "em", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th",
        "td", "pre", "br", "h4",
    ];
    for entry in entries(&db()) {
        let Some(html) = entry["html"].as_str() else {
            continue;
        };
        for tag in html.split('<').skip(1) {
            let name = tag
                .trim_start_matches('/')
                .split(['>', ' '])
                .next()
                .unwrap();
            assert!(allowed.contains(&name), "{name} in {}", entry["id"]);
            assert!(
                tag.trim_start_matches('/').starts_with(&format!("{name}>")),
                "attributes in {}",
                entry["id"]
            );
        }
    }
}

// The automation the DM's "Damage several" form reads must agree with the table it replaced.
#[test]
fn save_spell_mechanics_match_the_old_built_in_table() {
    let db = db();
    let table = [
        ("Burning Hands", "3d6", 1, "fire", "dexterity", "half"),
        ("Thunderwave", "2d8", 1, "thunder", "constitution", "half"),
        ("Shatter", "3d8", 1, "thunder", "constitution", "half"),
        ("Fireball", "8d6", 1, "fire", "dexterity", "half"),
        ("Lightning Bolt", "8d6", 1, "lightning", "dexterity", "half"),
        ("Blight", "8d8", 1, "necrotic", "constitution", "half"),
        ("Cone of Cold", "8d8", 1, "cold", "constitution", "half"),
        ("Cloudkill", "5d8", 1, "poison", "constitution", "half"),
        ("Insect Plague", "4d10", 1, "piercing", "constitution", "half"),
        ("Circle of Death", "8d6", 2, "necrotic", "constitution", "half"),
        ("Chain Lightning", "10d8", 0, "lightning", "dexterity", "half"),
        ("Sunbeam", "6d8", 0, "radiant", "constitution", "half"),
        ("Sacred Flame", "1d8", 0, "radiant", "dexterity", "none"),
    ];
    for (name, dice, per, kind, save, success) in table {
        let entry = entries(&db)
            .iter()
            .find(|e| e["src"] == "srd-5.1" && e["kind"] == "spell" && e["name"] == name)
            .expect(name);
        let mech = &entry["mech"];
        assert_eq!(mech["dice"], dice, "{name}");
        assert_eq!(mech["per_slot"].as_i64().unwrap_or(0), per, "{name}");
        assert_eq!(mech["type"], kind, "{name}");
        assert_eq!(mech["save"], save, "{name}");
        assert_eq!(mech["on_success"], success, "{name}");
    }
    // Curated records fix what the text misleads, and name only entries that exist.
    let curated = db["curated"].as_object().unwrap();
    assert!(curated["spell:flame-strike"]["mech"].is_null());
    assert_eq!(
        curated["spell:delayed-blast-fireball"]["mech"]["dice"],
        "12d6"
    );
}

#[test]
fn every_player_sheet_embeds_the_rules_for_find() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let character = import_character(
        &fixtures.join("combat-sheet.dnd5e"),
        &fixtures.join("combat-sheet.xml"),
    )
    .unwrap();
    let html = render_html(&CombatSheet::from_character(&character));
    let start = html
        .find("<script type=\"application/json\" id=\"roundtable-rules\">")
        .expect("rules block");
    let body = &html[start..];
    let body = &body[body.find('>').unwrap() + 1..body.find("</script>").unwrap()];
    let parsed: Value = serde_json::from_str(body).unwrap();
    assert_eq!(parsed["entries"].as_array().unwrap().len(), entries(&db()).len());
    assert!(html.contains("const rulesSearch"));
    assert!(html.contains("CC BY 4.0"));
}
