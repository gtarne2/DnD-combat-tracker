//! R82 reaction calls, R84 damage from lasting spell areas, and R86 the fight log.
use Operation::*;
use aurora_combat_tracker::party::initiative::FightEdit;
use aurora_combat_tracker::party::{PartyError, Principal, RoomService, SpotReport, wire::*};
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

fn view(service: &RoomService, room: Uuid, who: Principal) -> Value {
    service.poll(who, room, 0).unwrap().combat.unwrap()
}

fn try_edit(
    service: &mut RoomService,
    room: Uuid,
    who: Principal,
    edit: Value,
) -> Result<(), PartyError> {
    let board = view(service, room, HOST);
    service
        .execute(
            who,
            &command(
                room,
                Initiative(FightEdit {
                    encounter_id: serde_json::from_value(board["id"].clone()).unwrap(),
                    expected_revision: board["revision"].as_u64().unwrap(),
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

struct Table {
    _db: Database,
    service: RoomService,
    room: Uuid,
    wolves: Vec<Value>,
    lark: Value,
    lark_member: Value,
    wren_member: Value,
}

/// A running DM room: Lark at 16, Wren at 15 and two hidden wolves at 10.
fn table() -> Table {
    let db =
        Database(std::env::temp_dir().join(format!("aurora-tools-{}.sqlite3", Uuid::new_v4())));
    let mut service = RoomService::open(&db.0).unwrap();
    let room = Uuid::new_v4();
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
            &mut service,
            room,
            who,
            json!({"kind":"submit","score":score,"companions":[]}),
        );
    }
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"add_monsters","template":wolf(),"count":2,"score":10}),
    );
    edit(&mut service, room, HOST, json!({"kind":"start"}));
    let rows = view(&service, room, HOST)["rows"]
        .as_array()
        .unwrap()
        .clone();
    let wolves = rows
        .iter()
        .filter(|r| r.get("enemy").is_some())
        .map(|r| r["id"].clone())
        .collect();
    let lark = rows.iter().find(|r| r["name"] == "Lark").unwrap();
    let wren = rows.iter().find(|r| r["name"] == "Wren").unwrap();
    Table {
        _db: db,
        lark: lark["id"].clone(),
        lark_member: lark["damage_recipient"].clone(),
        wren_member: wren["damage_recipient"].clone(),
        service,
        room,
        wolves,
    }
}

#[test]
fn players_answer_reaction_calls_addressed_to_them() {
    let mut t = table();
    let call = Uuid::new_v4();
    // Only players in the order can be asked, and only while the fight runs.
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            HOST,
            json!({"kind":"call_reaction","call":{"id":Uuid::new_v4(),"source":t.wolves[0],"trigger":"casts_spell","recipients":[Uuid::new_v4()]}}),
        )
        .is_err()
    );
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"call_reaction","call":{"id":call,"source":t.wolves[0],"trigger":"casts_spell","detail":"Fireball (3rd)","recipients":[t.lark_member]}}),
    );
    // Lark sees it, named as a hidden creature; Wren does not.
    let lark = view(&t.service, t.room, PLAYER);
    assert_eq!(lark["calls"][0]["source"], "A hidden creature");
    assert_eq!(lark["calls"][0]["detail"], "Fireball (3rd)");
    assert!(lark["calls"][0].get("answers").is_none());
    assert_eq!(view(&t.service, t.room, ALLY)["calls"], json!([]));
    // Wren cannot answer it, and the DM cannot answer for a player.
    let answer =
        json!({"kind":"answer_call","id":call,"answer":{"reacted":true,"note":"Counterspell"}});
    assert!(try_edit(&mut t.service, t.room, ALLY, answer.clone()).is_err());
    assert!(try_edit(&mut t.service, t.room, HOST, answer.clone()).is_err());
    edit(&mut t.service, t.room, PLAYER, answer.clone());
    assert!(
        try_edit(&mut t.service, t.room, PLAYER, answer).is_err(),
        "one answer"
    );
    let dm = view(&t.service, t.room, HOST);
    let member = t.lark_member.as_str().unwrap();
    assert_eq!(dm["calls"][0]["answers"][member]["note"], "Counterspell");
    assert_eq!(
        view(&t.service, t.room, PLAYER)["calls"][0]["answer"]["reacted"],
        true
    );
    // The reaction is in the fight log, and the call goes when the turn moves on.
    assert!(
        dm["log"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "reaction" && e["note"] == "Counterspell")
    );
    // A sheet that cannot react passes by itself and says why; a reaction cannot claim that.
    let second = Uuid::new_v4();
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"call_reaction","call":{"id":second,"source":t.wolves[0],"trigger":"attacks","recipients":[t.lark_member]}}),
    );
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            PLAYER,
            json!({"kind":"answer_call","id":second,"answer":{"reacted":true,"unable":"used"}}),
        )
        .is_err()
    );
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"answer_call","id":second,"answer":{"reacted":false,"unable":"used"}}),
    );
    let dm = view(&t.service, t.room, HOST);
    assert_eq!(dm["calls"][1]["answers"][member]["unable"], "used");
    edit(&mut t.service, t.room, HOST, json!({"kind":"next"}));
    assert_eq!(view(&t.service, t.room, HOST)["calls"], json!([]));
}

#[test]
fn lasting_areas_queue_damage_for_a_creature_the_dm_picks() {
    let mut t = table();
    let template = Uuid::new_v4();
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"place_template","template":{"id":template,"spell":"Spirit Guardians","shape":"emanation","size":15,"lasts":"removed","damage":"3d8","damage_type":"radiant","save":{"ability":"wisdom","dc":15,"on_success":"half"}}}),
    );
    // Players cannot queue zone damage.
    let zone = Uuid::new_v4();
    let queue = json!({"kind":"queue_zone","id":zone,"template":template,"targets":[t.wolves[1]],"amount":13});
    assert!(try_edit(&mut t.service, t.room, PLAYER, queue.clone()).is_err());
    edit(&mut t.service, t.room, HOST, queue);
    let dm = view(&t.service, t.room, HOST);
    let area = dm["areas"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == json!(zone))
        .unwrap();
    assert_eq!(area["spell"], "Spirit Guardians");
    assert_eq!(area["member_id"], t.lark_member);
    assert_eq!(area["save"]["dc"], 15);
    // The caster sees it among their own sends, and the DM applies it as usual.
    assert!(
        view(&t.service, t.room, PLAYER)["areas"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["id"] == json!(zone))
    );
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"apply_area","id":zone,"results":[{"row":t.wolves[1],"amount":6,"save":"succeeded"}]}),
    );
    let log = view(&t.service, t.room, HOST)["log"].clone();
    assert!(log.as_array().unwrap().iter().any(|e| e["kind"] == "damage"
        && e["amount"] == 6
        && e["what"] == "Spirit Guardians"
        && e["by"]["name"] == "Lark"));
}

#[test]
fn the_fight_log_names_who_did_what_and_hides_unrevealed_enemies() {
    let mut t = table();
    let wolf = |t: &Table, i: usize| {
        view(&t.service, t.room, HOST)["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == t.wolves[i])
            .unwrap()["enemy"]
            .clone()
    };
    // Lark's turn: the DM's quick damage is credited to the current row.
    let mut enemy = wolf(&t, 0);
    let hp = enemy["hp"].as_u64().unwrap();
    enemy["hp"] = json!(0);
    enemy.as_object_mut().unwrap().remove("template");
    enemy.as_object_mut().unwrap().remove("timers");
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"enemy","id":t.wolves[0],"score":10,"enemy":enemy,"source":t.lark}),
    );
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"cast","spell":"Hunter's Mark"}),
    );
    let dm = view(&t.service, t.room, HOST)["log"].clone();
    let entries = dm.as_array().unwrap();
    assert!(entries.iter().any(|e| e["kind"] == "damage"
        && e["amount"] == hp
        && e["by"]["name"] == "Lark"
        && e["to"]["name"] == "Wolf 1"));
    assert!(
        entries
            .iter()
            .any(|e| e["kind"] == "down" && e["who"]["name"] == "Wolf 1")
    );
    assert!(
        entries
            .iter()
            .any(|e| e["kind"] == "spell" && e["spell"] == "Hunter's Mark")
    );
    // R94: without a named source, HP changes go to whoever's turn it is (Lark's).
    let mut second = wolf(&t, 1);
    let full = second["hp"].as_u64().unwrap();
    second["hp"] = json!(full - 3);
    second.as_object_mut().unwrap().remove("template");
    second.as_object_mut().unwrap().remove("timers");
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"enemy","id":t.wolves[1],"score":10,"enemy":second.clone()}),
    );
    // Healing an enemy on a player's turn is nobody's.
    second["hp"] = json!(full - 1);
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"enemy","id":t.wolves[1],"score":10,"enemy":second}),
    );
    // Damage and healing typed on sheets: Wren is hurt on Lark's turn (credited to Lark);
    // Lark's own damage on Lark's turn is uncredited, Lark's own healing is Lark's.
    edit(
        &mut t.service,
        t.room,
        ALLY,
        json!({"kind":"log_hp","amount":5}),
    );
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"log_hp","amount":4}),
    );
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"log_hp","healing":true,"amount":6}),
    );
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            PLAYER,
            json!({"kind":"log_hp","amount":0})
        )
        .is_err()
    );
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            HOST,
            json!({"kind":"log_hp","amount":3})
        )
        .is_err()
    );
    let log = view(&t.service, t.room, HOST)["log"].clone();
    let has = |f: &dyn Fn(&Value) -> bool| log.as_array().unwrap().iter().any(f);
    assert!(has(&|e| e["kind"] == "damage"
        && e["amount"] == 3
        && e["to"]["name"] == "Wolf 2"
        && e["by"]["name"] == "Lark"));
    assert!(has(&|e| e["kind"] == "heal"
        && e["amount"] == 2
        && e["to"]["name"] == "Wolf 2"
        && e["by"].is_null()));
    assert!(has(&|e| e["kind"] == "damage"
        && e["amount"] == 5
        && e["to"]["name"] == "Wren"
        && e["by"]["name"] == "Lark"));
    assert!(has(&|e| e["kind"] == "damage"
        && e["amount"] == 4
        && e["to"]["name"] == "Lark"
        && e["by"].is_null()));
    assert!(has(&|e| e["kind"] == "heal"
        && e["amount"] == 6
        && e["to"]["name"] == "Lark"
        && e["by"]["name"] == "Lark"));
    // Players get the log only after the fight, with the hidden wolf unnamed.
    assert!(view(&t.service, t.room, PLAYER).get("log").is_none());
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            ALLY,
            json!({"kind":"cast","spell":"Bless"})
        )
        .is_ok()
    );
    edit(&mut t.service, t.room, HOST, json!({"kind":"end"}));
    let player = view(&t.service, t.room, PLAYER)["log"].clone();
    assert!(
        player
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["to"]["name"] != "Wolf 1" && e["who"]["name"] != "Wolf 1")
    );
    assert!(
        player
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "down" && e["who"]["name"] == "A hidden creature")
    );
    // Casting outside a running fight is refused; a fresh start clears the log.
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            PLAYER,
            json!({"kind":"cast","spell":"Bless"})
        )
        .is_err()
    );
    edit(&mut t.service, t.room, HOST, json!({"kind":"clear_log"}));
    assert_eq!(view(&t.service, t.room, HOST)["log"], json!([]));
    let _ = t.wren_member;
}

/// R95: damage or healing from an Owlbear token. Enemies change HP with turn credit; players
/// get an offer, and the DM's damage is logged against whoever's turn it is.
#[test]
fn map_damage_reaches_enemies_and_players() {
    let mut t = table();
    let wolf_id: Uuid = serde_json::from_value(t.wolves[0].clone()).unwrap();
    let full = view(&t.service, t.room, HOST)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == t.wolves[0])
        .unwrap()["enemy"]["hp"]
        .as_u64()
        .unwrap();
    let op = t.service.map_hp(HOST, t.room, wolf_id, false, 4).unwrap();
    t.service.execute(HOST, &command(t.room, op)).unwrap();
    let rows = view(&t.service, t.room, HOST)["rows"].clone();
    let hp = |rows: &Value| {
        rows.as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == t.wolves[0])
            .unwrap()["enemy"]["hp"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(hp(&rows), full - 4);
    // Healing stops at maximum HP.
    let op = t.service.map_hp(HOST, t.room, wolf_id, true, 50).unwrap();
    t.service.execute(HOST, &command(t.room, op)).unwrap();
    assert_eq!(hp(&view(&t.service, t.room, HOST)["rows"]), full);
    // A player row becomes a damage offer from the DM.
    let wren_row: Uuid = serde_json::from_value(
        view(&t.service, t.room, HOST)["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["name"] == "Wren")
            .unwrap()["id"]
            .clone(),
    )
    .unwrap();
    let op = t.service.map_hp(HOST, t.room, wren_row, false, 6).unwrap();
    t.service.execute(HOST, &command(t.room, op)).unwrap();
    let offers = t.service.poll(ALLY, t.room, 0).unwrap().offers;
    assert!(
        serde_json::to_value(&offers)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["effect"]["kind"] == "damage" && o["effect"]["amount"] == 6)
    );
    let log = view(&t.service, t.room, HOST)["log"].clone();
    let has = |f: &dyn Fn(&Value) -> bool| log.as_array().unwrap().iter().any(f);
    assert!(has(&|e| e["kind"] == "damage"
        && e["amount"] == 4
        && e["to"]["name"] == "Wolf 1"
        && e["by"]["name"] == "Lark"));
    assert!(has(&|e| e["kind"] == "damage"
        && e["amount"] == 6
        && e["to"]["name"] == "Wren"
        && e["by"]["name"] == "Lark"
        && e["what"].is_null()));
    // Players can't use it, and zero or unknown rows are refused.
    assert!(t.service.map_hp(PLAYER, t.room, wolf_id, false, 4).is_err());
    assert!(t.service.map_hp(HOST, t.room, wolf_id, false, 0).is_err());
    assert!(
        t.service
            .map_hp(HOST, t.room, Uuid::new_v4(), false, 4)
            .is_err()
    );
}

/// R95: prepared fights are built without touching the current encounter, show what they
/// hold, and load with the players already in the order.
#[test]
fn prepared_fights_load_with_the_seated_players() {
    let mut t = table();
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"prepare","name":"Wolf den","template":wolf(),"count":3,"score":12}),
    );
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"prepare","name":"Wolf den","template":wolf(),"count":1,"score":8,"alias":"Alpha"}),
    );
    let board = view(&t.service, t.room, HOST);
    assert_eq!(
        board["rows"].as_array().unwrap().len(),
        4,
        "current fight untouched"
    );
    let den = board["save_details"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "Wolf den")
        .unwrap()
        .clone();
    assert_eq!(den["enemies"].as_array().unwrap().len(), 4);
    assert_eq!(den["players"], 0);
    assert_eq!(den["enemies"][0]["template"]["monster"]["name"], "Wolf");
    // Players can't prepare.
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            PLAYER,
            json!({"kind":"prepare","name":"Mine","template":wolf(),"count":1,"score":1}),
        )
        .is_err()
    );
    // R109: during the fight, loading adds the den as reinforcements, numbered on.
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"load","name":"Wolf den"}),
    );
    let during = view(&t.service, t.room, HOST);
    assert_eq!(during["running"], true);
    assert_eq!(during["rows"].as_array().unwrap().len(), 8);
    assert!(
        during["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["name"] == "Wolf 5")
    );
    // Between fights it replaces the enemies and keeps Lark and Wren.
    edit(&mut t.service, t.room, HOST, json!({"kind":"end"}));
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"load","name":"Wolf den"}),
    );
    let rows = view(&t.service, t.room, HOST)["rows"].clone();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 6);
    assert_eq!(rows.iter().filter(|r| r.get("enemy").is_some()).count(), 4);
    assert!(rows.iter().any(|r| r["name"] == "Lark"));
    assert!(rows.iter().any(|r| r["name"] == "Wren"));
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"forget","name":"Wolf den"}),
    );
    assert_eq!(view(&t.service, t.room, HOST)["saves"], json!([]));
}

/// R101: healing and temporary HP one player sends another join the fight log, temp HP marked.
#[test]
fn temporary_hp_offers_join_the_fight_log() {
    let mut t = table();
    let wren: Uuid = serde_json::from_value(t.wren_member.clone()).unwrap();
    for effect in [
        json!({"kind":"temporary_hp","amount":7}),
        json!({"kind":"healing","amount":5}),
    ] {
        t.service
            .execute(
                PLAYER,
                &command(
                    t.room,
                    Send {
                        action_id: Uuid::new_v4(),
                        recipient: wren,
                        source: "Inspiring Leader".into(),
                        effect: serde_json::from_value(effect).unwrap(),
                    },
                ),
            )
            .unwrap();
    }
    let log = view(&t.service, t.room, HOST)["log"].clone();
    let has = |f: &dyn Fn(&Value) -> bool| log.as_array().unwrap().iter().any(f);
    assert!(has(&|e| e["kind"] == "heal"
        && e["amount"] == 7
        && e["temp"] == true
        && e["by"]["name"] == "Lark"
        && e["to"]["name"] == "Wren"));
    assert!(has(&|e| e["kind"] == "heal"
        && e["amount"] == 5
        && e.get("temp").is_none()
        && e["by"]["name"] == "Lark"));
    let _ = &t.lark_member;
}

/// Ending a fight and pressing Start again begins a new fight: round 1 from the top of the
/// order and an empty log, so the next recap starts fresh.
#[test]
fn starting_after_an_ended_fight_starts_fresh() {
    let mut t = table();
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"cast","spell":"Bless"}),
    );
    edit(&mut t.service, t.room, HOST, json!({"kind":"next"}));
    edit(&mut t.service, t.room, HOST, json!({"kind":"next"}));
    edit(&mut t.service, t.room, HOST, json!({"kind":"next"}));
    edit(&mut t.service, t.room, HOST, json!({"kind":"next"}));
    let before = view(&t.service, t.room, HOST);
    assert_eq!(before["round"], 2);
    edit(&mut t.service, t.room, HOST, json!({"kind":"end"}));
    // The recap of the ended fight is still there until the next one starts.
    assert!(
        view(&t.service, t.room, HOST)["log"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "spell")
    );
    edit(&mut t.service, t.room, HOST, json!({"kind":"start"}));
    let after = view(&t.service, t.room, HOST);
    assert_eq!(after["log"], json!([]));
    assert_eq!(after["round"], 1);
    assert_eq!(after["current"], t.lark, "the top of the order goes first");
    // Ending and starting once more still starts fresh.
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"cast","spell":"Shield"}),
    );
    edit(&mut t.service, t.room, HOST, json!({"kind":"end"}));
    edit(&mut t.service, t.room, HOST, json!({"kind":"start"}));
    assert_eq!(view(&t.service, t.room, HOST)["log"], json!([]));
}

/// A player's area can't name a hidden enemy, so the DM may add hidden enemies when applying it.
/// The caster's view of the outcome leaves them out; rows that aren't hidden still can't be added.
#[test]
fn the_dm_can_add_hidden_enemies_to_a_players_area() {
    let mut t = table();
    let wren = view(&t.service, t.room, HOST)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "Wren")
        .unwrap()["id"]
        .clone();
    let request = Uuid::new_v4();
    edit(
        &mut t.service,
        t.room,
        PLAYER,
        json!({"kind":"send_spell","request":{"id":request,"spell":"Fireball","amount":20,"targets":[wren],"damage_type":"fire","save":{"ability":"dexterity","dc":15,"on_success":"half"}}}),
    );
    // Lark is not hidden and was not targeted, so the DM can't slip Lark in.
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            HOST,
            json!({"kind":"apply_area","id":request,"results":[{"row":wren,"amount":10,"save":"succeeded"},{"row":t.lark,"amount":20,"save":"failed"}]}),
        )
        .is_err()
    );
    let hp = |t: &Table| -> u64 {
        view(&t.service, t.room, HOST)["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == t.wolves[0])
            .unwrap()["enemy"]["hp"]
            .as_u64()
            .unwrap()
    };
    let before = hp(&t);
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"apply_area","id":request,"results":[{"row":wren,"amount":10,"save":"succeeded"},{"row":t.wolves[0],"amount":5,"save":"failed"}]}),
    );
    assert_eq!(hp(&t), before.saturating_sub(5));
    // The DM sees both results; Lark sees only Wren's.
    let dm = view(&t.service, t.room, HOST);
    assert_eq!(dm["areas"][0]["results"].as_array().unwrap().len(), 2);
    let lark = view(&t.service, t.room, PLAYER);
    let results = lark["areas"][0]["results"].as_array().unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["row"], wren);
}

/// R109: the DM saves the enemies in the encounter as they stand, with their Owlbear token
/// spots and no players, and loading the fight brings them back with fresh rows that the
/// extension places on those spots.
#[test]
fn saved_fights_keep_enemy_state_and_token_spots() {
    let mut t = table();
    let wolf_a: Uuid = serde_json::from_value(t.wolves[0].clone()).unwrap();
    let wolf_b: Uuid = serde_json::from_value(t.wolves[1].clone()).unwrap();
    let lark: Uuid = serde_json::from_value(t.lark.clone()).unwrap();
    let art = json!({"url":"https://images.owlbear.rodeo/wolf.webp","mime":"image/webp",
        "width":300,"height":300,"dpi":300,"offset_x":150,"offset_y":150,"scale_x":2,"scale_y":2});
    let spot = |x: f64, art: Option<&Value>| {
        let mut s = json!({"x":x,"y":450.5,"scene":"scene-1"});
        if let Some(a) = art {
            s["art"] = a.clone();
        }
        s
    };
    // The extension reports spots; a player row and a bad spot are dropped.
    let reports: Vec<SpotReport> = serde_json::from_value(json!([
        {"row":wolf_a,"spot":spot(150.0, Some(&art))},
        {"row":wolf_b,"spot":spot(300.0, None)},
        {"row":lark,"spot":spot(600.0, None)},
        {"row":wolf_b,"spot":{"x":1,"y":1,"scene":"bad tag!"}},
    ]))
    .unwrap();
    t.service.report_spots(HOST, t.room, reports).unwrap();
    assert!(t.service.report_spots(PLAYER, t.room, vec![]).is_err());
    let board = view(&t.service, t.room, HOST);
    let spots = board["spots"].as_object().unwrap();
    assert_eq!(spots.len(), 2, "Lark's spot and the bad one are dropped");
    assert!(spots.contains_key(&wolf_a.to_string()));
    assert!(view(&t.service, t.room, PLAYER).get("spots").is_none());
    let reports: Vec<SpotReport> = serde_json::from_value(json!([
        {"row":wolf_a,"spot":spot(150.0, Some(&art))},
        {"row":wolf_b,"spot":spot(300.0, None)},
    ]))
    .unwrap();
    t.service.report_spots(HOST, t.room, reports).unwrap();
    let spots = view(&t.service, t.room, HOST)["spots"].clone();

    // Wolf A is hurt and prone when the DM saves.
    let mut enemy = view(&t.service, t.room, HOST)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == json!(wolf_a))
        .unwrap()["enemy"]
        .clone();
    enemy["hp"] = json!(3);
    enemy["conditions"] = json!("Prone");
    enemy.as_object_mut().unwrap().remove("template");
    enemy.as_object_mut().unwrap().remove("timers");
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"enemy","id":wolf_a,"score":10,"enemy":enemy}),
    );
    // A bad spot is refused outright when saving.
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            HOST,
            json!({"kind":"save","name":"Den","enemies_only":true,
                "spots":{wolf_a.to_string():{"x":f64::MAX,"y":0,"scene":"s"}}}),
        )
        .is_err()
    );
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"save","name":"Den","enemies_only":true,"spots":spots}),
    );
    let board = view(&t.service, t.room, HOST);
    let den = board["save_details"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "Den")
        .unwrap()
        .clone();
    assert_eq!(den["players"], 0);
    assert_eq!(den["enemies"].as_array().unwrap().len(), 2);
    assert_eq!(den["spots"], 2);

    // A new evening: the old wolves are gone, the players are seated.
    edit(&mut t.service, t.room, HOST, json!({"kind":"end"}));
    for id in [wolf_a, wolf_b] {
        edit(
            &mut t.service,
            t.room,
            HOST,
            json!({"kind":"remove","id":id}),
        );
    }
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"load","name":"Den"}),
    );
    let rows = view(&t.service, t.room, HOST)["rows"].clone();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 4);
    let wolves: Vec<&Value> = rows.iter().filter(|r| r.get("enemy").is_some()).collect();
    assert_eq!(wolves.len(), 2);
    assert!(
        wolves
            .iter()
            .all(|w| w["id"] != json!(wolf_a) && w["id"] != json!(wolf_b))
    );
    let hurt = wolves
        .iter()
        .find(|w| w["enemy"]["hp"] == 3)
        .expect("saved HP kept");
    assert_eq!(hurt["enemy"]["conditions"], "Prone");
    // The DM extension gets each loaded row's spot and art for its first placement.
    let map = t.service.table_view(HOST, t.room).unwrap();
    let placed: Vec<&Value> = map["encounter"]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "enemy")
        .collect();
    assert_eq!(placed.len(), 2);
    assert!(placed.iter().all(|r| r["spot"]["scene"] == "scene-1"));
    let with_art = placed.iter().find(|r| r["id"] == hurt["id"]).unwrap();
    assert_eq!(with_art["spot"]["x"], 150.0);
    assert_eq!(
        with_art["spot"]["art"]["url"],
        "https://images.owlbear.rodeo/wolf.webp"
    );
    // Loading it again during a fight adds two more wolves with their own rows and spots.
    edit(&mut t.service, t.room, HOST, json!({"kind":"start"}));
    edit(
        &mut t.service,
        t.room,
        HOST,
        json!({"kind":"load","name":"Den"}),
    );
    let map = t.service.table_view(HOST, t.room).unwrap();
    let enemies: Vec<&Value> = map["encounter"]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "enemy")
        .collect();
    assert_eq!(enemies.len(), 4);
    assert!(enemies.iter().all(|r| r["spot"].is_object()));
    // An empty encounter can't be saved as a fight.
    edit(&mut t.service, t.room, HOST, json!({"kind":"end"}));
    edit(&mut t.service, t.room, HOST, json!({"kind":"new"}));
    assert!(
        try_edit(
            &mut t.service,
            t.room,
            HOST,
            json!({"kind":"save","name":"Empty","enemies_only":true}),
        )
        .is_err()
    );
}
