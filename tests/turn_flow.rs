//! R102 turn flow: defeated enemies skipped, up next in the view, rolled monster HP.
use Operation::*;
use aurora_combat_tracker::party::initiative::FightEdit;
use aurora_combat_tracker::party::{PartyError, Principal, RoomService, wire::*};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
use uuid::Uuid;

const HOST: Principal = Principal::LocalHost;
const PLAYER: Principal = Principal::Paired(Uuid::from_u128(7));
const ALLY: Principal = Principal::Paired(Uuid::from_u128(8));

struct Database(PathBuf);
impl Drop for Database {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn command(room_id: Uuid, command: Operation) -> Command {
    Command {
        version: VERSION,
        room_id,
        command_id: Uuid::new_v4(),
        command,
    }
}

fn board(service: &RoomService, room: Uuid) -> Value {
    service.poll(HOST, room, 0).unwrap().combat.unwrap()
}

fn try_edit(
    service: &mut RoomService,
    room: Uuid,
    who: Principal,
    edit: Value,
) -> Result<(), PartyError> {
    let view = board(service, room);
    service
        .execute(
            who,
            &command(
                room,
                Initiative(FightEdit {
                    encounter_id: serde_json::from_value(view["id"].clone()).unwrap(),
                    expected_revision: view["revision"].as_u64().unwrap(),
                    edit: serde_json::from_value(edit).unwrap(),
                }),
            ),
        )
        .map(|_| ())
}

fn edit(service: &mut RoomService, room: Uuid, who: Principal, edit: Value) {
    try_edit(service, room, who, edit).unwrap();
}

fn wolf() -> Value {
    let pack: Value = serde_json::from_str(include_str!(
        "../content/monster-packs/srd-5.1-monsters.json"
    ))
    .unwrap();
    let monster = pack["monsters"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == "ID_SRD51_MONSTER_WOLF")
        .unwrap()
        .clone();
    json!({"schema_version":pack["schema_version"],"pack":pack["info"],"revision":Uuid::new_v4(),"monster":monster})
}

fn open() -> (Database, RoomService) {
    let db =
        Database(std::env::temp_dir().join(format!("aurora-turns-{}.sqlite3", Uuid::new_v4())));
    let service = RoomService::open(&db.0).unwrap();
    (db, service)
}

/// A DM room with Lark at 16, Wren at 15 and `wolves` wolves at 10.
fn room(service: &mut RoomService, room: Uuid, extra: Value) {
    service
        .execute(
            HOST,
            &command(
                room,
                Create {
                    mode: HostMode::Dm,
                    name: "Warden".into(),
                },
            ),
        )
        .unwrap();
    for (who, name, score) in [(PLAYER, "Lark", 16), (ALLY, "Wren", 15)] {
        service
            .execute(who, &command(room, Join { name: name.into() }))
            .unwrap();
        edit(
            service,
            room,
            who,
            json!({"kind":"submit","score":score,"companions":[]}),
        );
    }
    let mut add = json!({"kind":"add_monsters","template":wolf(),"count":2,"score":10});
    for (key, value) in extra.as_object().unwrap() {
        add[key] = value.clone();
    }
    edit(service, room, HOST, add);
}

fn rows(service: &RoomService, room: Uuid) -> Vec<Value> {
    board(service, room)["rows"].as_array().unwrap().clone()
}

fn name_of(service: &RoomService, room: Uuid, key: &str) -> String {
    let view = board(service, room);
    let id = view[key].clone();
    let row = view["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .cloned();
    row.map(|r| {
        r.get("enemy")
            .map(|e| e["alias"].as_str().unwrap().to_string())
            .unwrap_or_else(|| r["name"].as_str().unwrap().to_string())
    })
    .unwrap_or_default()
}

fn set_hp(service: &mut RoomService, room: Uuid, row: &Value, hp: u64) {
    let mut enemy = row["enemy"].clone();
    enemy["hp"] = json!(hp);
    enemy.as_object_mut().unwrap().remove("template");
    enemy.as_object_mut().unwrap().remove("timers");
    edit(
        service,
        room,
        HOST,
        json!({"kind":"enemy","id":row["id"],"score":row["score"],"enemy":enemy}),
    );
}

#[test]
fn defeated_enemies_lose_their_turn_and_players_keep_theirs() {
    let (_db, mut service) = open();
    let id = Uuid::new_v4();
    room(&mut service, id, json!({}));
    let wolves: Vec<Value> = rows(&service, id)
        .into_iter()
        .filter(|r| r.get("enemy").is_some())
        .collect();
    edit(&mut service, id, HOST, json!({"kind":"start"}));
    assert_eq!(name_of(&service, id, "current"), "Lark");
    assert_eq!(
        name_of(&service, id, "next"),
        "Wren",
        "up next follows the order"
    );

    set_hp(&mut service, id, &wolves[0], 0);
    edit(&mut service, id, HOST, json!({"kind":"next"}));
    assert_eq!(name_of(&service, id, "current"), "Wren");
    assert_eq!(
        name_of(&service, id, "next"),
        "Wolf 2",
        "up next skips the defeated wolf"
    );
    edit(&mut service, id, HOST, json!({"kind":"next"}));
    assert_eq!(name_of(&service, id, "current"), "Wolf 2");

    // With every wolf down, Wren's turn wraps straight back to Lark in a new round.
    let living = rows(&service, id)
        .into_iter()
        .find(|r| r["id"] == wolves[1]["id"])
        .unwrap();
    set_hp(&mut service, id, &living, 0);
    edit(&mut service, id, HOST, json!({"kind":"next"}));
    assert_eq!(name_of(&service, id, "current"), "Lark");
    assert_eq!(board(&service, id)["round"], 2);
    let current = board(&service, id)["current"].clone();
    edit(
        &mut service,
        id,
        PLAYER,
        json!({"kind":"end_turn","id":current}),
    );
    assert_eq!(name_of(&service, id, "current"), "Wren");
    edit(&mut service, id, HOST, json!({"kind":"next"}));
    assert_eq!(name_of(&service, id, "current"), "Lark");
    assert_eq!(board(&service, id)["round"], 3);

    // A healed wolf gets its turn back; the DM can still put a defeated one on turn by hand.
    set_hp(&mut service, id, &living, 5);
    assert_eq!(name_of(&service, id, "next"), "Wren");
    edit(
        &mut service,
        id,
        HOST,
        json!({"kind":"correct","id":wolves[0]["id"]}),
    );
    assert_eq!(name_of(&service, id, "current"), "Wolf 1");
    assert_eq!(name_of(&service, id, "next"), "Wolf 2");
}

#[test]
fn monster_hp_can_be_rolled_from_hit_dice() {
    let (_db, mut service) = open();
    let id = Uuid::new_v4();
    room(&mut service, id, json!({}));
    let average: Vec<u64> = rows(&service, id)
        .iter()
        .filter_map(|r| r.get("enemy").map(|e| e["max_hp"].as_u64().unwrap()))
        .collect();
    assert_eq!(average, vec![11, 11], "the printed average by default");

    let rolled = Uuid::new_v4();
    room(&mut service, rolled, json!({"roll_hp": true}));
    let mut seen = std::collections::BTreeSet::new();
    for _ in 0..30 {
        edit(
            &mut service,
            rolled,
            HOST,
            json!({"kind":"add_monsters","template":wolf(),"count":3,"score":9,"roll_hp":true}),
        );
    }
    for row in rows(&service, rolled) {
        if let Some(enemy) = row.get("enemy") {
            let hp = enemy["hp"].as_u64().unwrap();
            assert_eq!(enemy["max_hp"].as_u64(), Some(hp));
            assert!((4..=18).contains(&hp), "2d8+2 rolled {hp}");
            seen.insert(hp);
        }
    }
    assert!(seen.len() > 3, "rolls vary: {seen:?}");
}
