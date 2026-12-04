//! R76 save spells sent from the sheet without a map template, and R77 timed enemy conditions.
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

/// A DM room with two players at 15 and two wolves at 10. Returns the wolf and Wren row IDs.
fn room_with_wolves(service: &mut RoomService, room: Uuid) -> (Vec<Value>, Value) {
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
    edit(
        service,
        room,
        HOST,
        json!({"kind":"add_monsters","template":wolf(),"count":2,"score":10}),
    );
    let rows = board(service, room)["rows"].as_array().unwrap().clone();
    let wolves = rows
        .iter()
        .filter(|r| r.get("enemy").is_some())
        .map(|r| r["id"].clone())
        .collect();
    let wren = rows.iter().find(|r| r["name"] == "Wren").unwrap()["id"].clone();
    (wolves, wren)
}

fn open() -> (Database, RoomService) {
    let db =
        Database(std::env::temp_dir().join(format!("aurora-rules-{}.sqlite3", Uuid::new_v4())));
    let service = RoomService::open(&db.0).unwrap();
    (db, service)
}

fn wolf_hp(service: &RoomService, room: Uuid) -> Vec<u64> {
    board(service, room)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r.get("enemy").is_some())
        .map(|r| r["enemy"]["hp"].as_u64().unwrap())
        .collect()
}

#[test]
fn a_save_spell_sent_from_the_sheet_joins_the_dm_queue() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    let hp = wolf_hp(&service, room);
    let save = json!({"ability":"wisdom","dc":14,"on_success":"half"});
    let request = Uuid::new_v4();
    let spell = |id: Uuid, targets: Value| {
        json!({"kind":"send_spell","request":{"id":id,"spell":"Synaptic Static","amount":20,
            "targets":targets,"damage_type":"psychic","save":save}})
    };
    // The DM cannot send one, and bad requests are refused.
    assert!(try_edit(&mut service, room, HOST, spell(request, json!([wolves[0]]))).is_err());
    assert!(try_edit(&mut service, room, PLAYER, spell(request, json!([]))).is_err());
    assert!(
        try_edit(
            &mut service,
            room,
            PLAYER,
            spell(request, json!([wolves[0], wolves[0]]))
        )
        .is_err()
    );
    assert!(
        try_edit(
            &mut service,
            room,
            PLAYER,
            spell(request, json!([Uuid::new_v4()]))
        )
        .is_err()
    );
    assert!(try_edit(&mut service, room, PLAYER, json!({"kind":"send_spell","request":{"id":request,"spell":"X","amount":1,"targets":[wolves[0]],"save":{"ability":"luck","dc":14,"on_success":"half"}}})).is_err());

    let targets = json!([wolves[0], wolves[1], wren]);
    edit(&mut service, room, PLAYER, spell(request, targets.clone()));
    assert!(
        try_edit(&mut service, room, PLAYER, spell(request, targets.clone())).is_err(),
        "an ID is used once"
    );
    let queued = &board(&service, room)["areas"][0];
    assert_eq!(queued["spell"], "Synaptic Static");
    assert_eq!(queued["template"], json!(Uuid::nil()));
    assert_eq!(queued["targets"], targets);
    assert_eq!(queued["save"], save);
    assert_eq!(queued["damage_type"], "psychic");
    // The caster sees their own send; the ally does not.
    let mine = service.poll(PLAYER, room, 0).unwrap().combat.unwrap();
    assert_eq!(mine["areas"].as_array().unwrap().len(), 1);
    let theirs = service.poll(ALLY, room, 0).unwrap().combat.unwrap();
    assert!(theirs["areas"].as_array().unwrap().is_empty());

    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"apply_area","id":request,"results":[
            {"row":wolves[0],"amount":20,"save":"failed"},
            {"row":wolves[1],"amount":10,"save":"succeeded"},
            {"row":wren,"amount":10,"save":"succeeded"},
        ]}),
    );
    assert_eq!(
        wolf_hp(&service, room),
        vec![hp[0].saturating_sub(20), hp[1].saturating_sub(10)]
    );
    let offers = serde_json::to_value(service.poll(ALLY, room, 0).unwrap().offers).unwrap();
    assert_eq!(offers[0]["effect"], json!({"kind":"damage","amount":10}));
    assert_eq!(
        offers[0]["source"],
        "Synaptic Static (spell, psychic, saved)"
    );
}

fn timers(service: &RoomService, room: Uuid, row: &Value) -> Value {
    board(service, room)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| &r["id"] == row)
        .unwrap()["enemy"]
        .get("timers")
        .cloned()
        .unwrap_or(json!([]))
}

#[test]
fn timed_enemy_conditions_count_down_by_turn() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    let (frightened, poisoned, held) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    // Order: Lark 16, Wren 15, Wolf 1 and Wolf 2 at 10.
    // Frightened: until the end of Wolf 1's turn, twice.
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"add_timer","id":wolves[0],"timer":{"id":frightened,"name":"Frightened","remaining":2,"ends":"end"}}),
    );
    // Poisoned: counts at the start of Wren's turn, once.
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"add_timer","id":wolves[0],"timer":{"id":poisoned,"name":"Poisoned","remaining":1,"ends":"start","anchor":wren}}),
    );
    // Refused: players, zero turns, unknown anchors and non-enemies.
    let timer = |id: &Value, remaining: u32, anchor: Value| json!({"kind":"add_timer","id":id,"timer":{"id":held,"name":"Restrained","remaining":remaining,"ends":"end","anchor":anchor}});
    assert!(
        try_edit(
            &mut service,
            room,
            PLAYER,
            timer(&wolves[1], 1, Value::Null)
        )
        .is_err()
    );
    assert!(try_edit(&mut service, room, HOST, timer(&wolves[1], 0, Value::Null)).is_err());
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            timer(&wolves[1], 1, json!(Uuid::new_v4()))
        )
        .is_err()
    );
    assert!(try_edit(&mut service, room, HOST, timer(&wren, 1, Value::Null)).is_err());
    let remaining = |service: &RoomService| -> Vec<u64> {
        timers(service, room, &wolves[0])
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["remaining"].as_u64().unwrap())
            .collect()
    };
    assert_eq!(remaining(&service), vec![2, 1]);

    // Editing the enemy (quick HP sends the whole enemy without timers) keeps them.
    let row = board(&service, room)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == wolves[0])
        .unwrap()
        .clone();
    let mut enemy = row["enemy"].clone();
    enemy.as_object_mut().unwrap().remove("timers");
    enemy.as_object_mut().unwrap().remove("template");
    enemy["hp"] = json!(3);
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"enemy","id":wolves[0],"score":10,"enemy":enemy}),
    );
    assert_eq!(remaining(&service), vec![2, 1]);

    edit(&mut service, room, HOST, json!({"kind":"start"}));
    // Lark's turn starts. Next: Wren's turn starts, so Poisoned ends.
    edit(&mut service, room, HOST, json!({"kind":"next"}));
    assert_eq!(remaining(&service), vec![2, 0]);
    // Wolf 1's turn starts, then ends: Frightened counts once.
    edit(&mut service, room, HOST, json!({"kind":"next"}));
    assert_eq!(remaining(&service), vec![2, 0]);
    edit(&mut service, room, HOST, json!({"kind":"next"}));
    assert_eq!(remaining(&service), vec![1, 0]);
    // A round of advanced time counts for every timer.
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"advance","amount":1,"rounds":true}),
    );
    assert_eq!(remaining(&service), vec![0, 0]);
    // Ended timers stay until the DM clears them.
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"remove_timer","id":wolves[0],"timer":poisoned}),
    );
    assert_eq!(remaining(&service), vec![0]);
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            json!({"kind":"remove_timer","id":wolves[0],"timer":poisoned})
        )
        .is_err()
    );
    // Players never see enemy timers.
    let player = service.poll(PLAYER, room, 0).unwrap().combat.unwrap();
    assert!(!player.to_string().contains("Frightened"));
    // Timers travel with an exported encounter.
    let exported = serde_json::to_value(service.export_encounter(HOST, room).unwrap()).unwrap();
    assert!(exported.to_string().contains("Frightened"));
}

#[test]
fn the_dm_can_take_a_player_out_of_the_encounter() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    // Players cannot remove rows, and the DM cannot remove a missing one.
    assert!(
        try_edit(
            &mut service,
            room,
            PLAYER,
            json!({"kind":"remove","id":wren})
        )
        .is_err()
    );
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            json!({"kind":"remove","id":Uuid::new_v4()})
        )
        .is_err()
    );
    edit(&mut service, room, HOST, json!({"kind":"remove","id":wren}));
    let rows = board(&service, room)["rows"].as_array().unwrap().clone();
    assert!(!rows.iter().any(|r| r["name"] == "Wren"));
    assert_eq!(rows.len(), 1 + wolves.len());
    // Wren can rejoin from their sheet.
    assert!(
        !service.poll(ALLY, room, 0).unwrap().combat.unwrap()["joined"]
            .as_bool()
            .unwrap()
    );
    edit(
        &mut service,
        room,
        ALLY,
        json!({"kind":"submit","score":9,"companions":[]}),
    );
    assert!(
        service.poll(ALLY, room, 0).unwrap().combat.unwrap()["joined"]
            .as_bool()
            .unwrap()
    );
}

#[test]
fn the_dm_queues_one_damage_roll_for_several_creatures() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    let hp = wolf_hp(&service, room);
    let save = json!({"ability":"dexterity","dc":13,"on_success":"half"});
    let request = Uuid::new_v4();
    let queue = |id: Uuid, targets: Value| {
        json!({"kind":"queue_damage","request":{"id":id,"label":"Fire breath","amount":12,
            "targets":targets,"damage_type":"fire","save":save,"by":wolves[0]}})
    };
    let targets = json!([wolves[0], wolves[1], wren]);
    // Only the DM queues damage this way.
    assert!(try_edit(&mut service, room, PLAYER, queue(request, targets.clone())).is_err());
    assert!(try_edit(&mut service, room, HOST, queue(request, json!([]))).is_err());
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            queue(request, json!([wolves[0], wolves[0]]))
        )
        .is_err()
    );
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            queue(request, json!([Uuid::new_v4()]))
        )
        .is_err()
    );
    assert!(try_edit(&mut service, room, HOST, json!({"kind":"queue_damage","request":{"id":request,"label":" ","amount":1,"targets":[wolves[0]]}})).is_err());
    assert!(try_edit(&mut service, room, HOST, json!({"kind":"queue_damage","request":{"id":request,"label":"Trap","amount":1,"targets":[wolves[0]],"by":Uuid::new_v4()}})).is_err());

    edit(&mut service, room, HOST, queue(request, targets.clone()));
    assert!(
        try_edit(&mut service, room, HOST, queue(request, targets.clone())).is_err(),
        "an ID is used once"
    );
    let queued = &board(&service, room)["areas"][0];
    assert_eq!(queued["spell"], "Fire breath");
    assert_eq!(queued["dm"], true);
    assert_eq!(queued["by"], wolves[0]);
    assert_eq!(queued["targets"], targets);
    assert_eq!(queued["save"], save);
    // Players never see the DM's queue.
    for who in [PLAYER, ALLY] {
        let view = service.poll(who, room, 0).unwrap().combat.unwrap();
        assert!(view["areas"].as_array().unwrap().is_empty());
    }

    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"apply_area","id":request,"results":[
            {"row":wolves[0],"amount":12,"save":"failed"},
            {"row":wolves[1],"amount":6,"save":"succeeded"},
            {"row":wren,"amount":6,"save":"succeeded"},
        ]}),
    );
    assert_eq!(
        wolf_hp(&service, room),
        vec![hp[0].saturating_sub(12), hp[1].saturating_sub(6)]
    );
    let offers = serde_json::to_value(service.poll(ALLY, room, 0).unwrap().offers).unwrap();
    assert_eq!(offers[0]["effect"], json!({"kind":"damage","amount":6}));
    assert_eq!(offers[0]["source"], "Fire breath (fire, saved)");
    // The log credits the creature the DM named.
    let log = board(&service, room)["log"].to_string();
    assert!(log.contains("Fire breath"), "{log}");
}

#[test]
fn players_answer_their_own_saves_and_the_damage_reaches_their_sheet() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    let hp = wolf_hp(&service, room);
    let lark = board(&service, room)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "Lark")
        .unwrap()["id"]
        .clone();
    let request = Uuid::new_v4();
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"queue_damage","request":{"id":request,"label":"Fire Breath","amount":40,
            "targets":[wolves[0], wren, lark],"damage_type":"fire",
            "save":{"ability":"dexterity","dc":17,"on_success":"half"},"by":wolves[1]}}),
    );
    // Wren sees the save to make; the source is hidden while the wolf is.
    let calls = service.poll(ALLY, room, 0).unwrap().combat.unwrap()["save_calls"].clone();
    assert_eq!(calls.as_array().unwrap().len(), 1);
    assert_eq!(calls[0]["amount"], 40);
    assert_eq!(calls[0]["source"], "A hidden creature");
    assert!(calls[0]["answer"].is_null());
    let answer = |outcome: &str, amount: u32| json!({"kind":"answer_save","id":request,"outcome":outcome,"amount":amount});
    assert!(
        try_edit(&mut service, room, HOST, answer("failed", 40)).is_err(),
        "the DM uses Apply"
    );
    assert!(try_edit(&mut service, room, ALLY, answer("maybe", 40)).is_err());
    edit(&mut service, room, ALLY, answer("succeeded", 20));
    assert!(
        try_edit(&mut service, room, ALLY, answer("failed", 40)).is_err(),
        "one answer each"
    );
    let offers = serde_json::to_value(service.poll(ALLY, room, 0).unwrap().offers).unwrap();
    assert_eq!(offers[0]["effect"], json!({"kind":"damage","amount":20}));
    assert_eq!(offers[0]["source"], "Fire Breath (fire, saved)");
    let calls = service.poll(ALLY, room, 0).unwrap().combat.unwrap()["save_calls"].clone();
    assert_eq!(calls[0]["answer"]["save"], "succeeded");
    // The DM can't settle Wren again, but applies the wolf while Lark is still rolling.
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            json!({"kind":"apply_area","id":request,"results":[{"row":wren,"amount":40,"save":"failed"}]})
        )
        .is_err()
    );
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"apply_area","id":request,"results":[{"row":wolves[0],"amount":40,"save":"failed"}]}),
    );
    assert_eq!(wolf_hp(&service, room)[0], hp[0].saturating_sub(40));
    let queued = &board(&service, room)["areas"][0];
    assert!(queued["results"].is_null(), "Lark hasn't answered");
    assert_eq!(queued["settled"].as_array().unwrap().len(), 2);
    edit(&mut service, room, PLAYER, answer("failed", 40));
    let queued = &board(&service, room)["areas"][0];
    assert_eq!(queued["results"].as_array().unwrap().len(), 3);
    assert!(
        service.poll(PLAYER, room, 0).unwrap().combat.unwrap()["save_calls"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

/// R112: spells and abilities with two damage types, such as Ice Storm (bludgeoning and cold)
/// or Flame Strike (fire and radiant), carry the second part beside the first so the DM can
/// halve and apply defenses to each.
#[test]
fn two_damage_types_travel_as_two_parts() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    let save = json!({"ability":"dexterity","dc":15,"on_success":"half"});

    // The DM's Damage several: Flame Strike, 14 fire and 12 radiant.
    let strike = Uuid::new_v4();
    let request = |id: Uuid, extra: Value| {
        json!({"kind":"queue_damage","request":{"id":id,"label":"Flame Strike","amount":14,
            "targets":[wolves[0], wren],"damage_type":"fire","extra":extra,"save":save}})
    };
    // A second part needs a type, a first type beside it and a sane amount.
    for bad in [
        json!({"amount":12,"damage_type":""}),
        json!({"amount":12,"damage_type":"Radiant"}),
        json!({"amount":200_000,"damage_type":"radiant"}),
    ] {
        assert!(try_edit(&mut service, room, HOST, request(strike, bad)).is_err());
    }
    assert!(
        try_edit(
            &mut service,
            room,
            HOST,
            json!({"kind":"queue_damage","request":{"id":strike,"label":"Flame Strike","amount":14,
                "targets":[wolves[0]],"extra":{"amount":12,"damage_type":"radiant"}}})
        )
        .is_err(),
        "the first part needs a type too"
    );
    edit(
        &mut service,
        room,
        HOST,
        request(strike, json!({"amount":12,"damage_type":"radiant"})),
    );
    let queued = &board(&service, room)["areas"][0];
    assert_eq!(queued["amount"], 14);
    assert_eq!(
        queued["extra"],
        json!({"amount":12,"damage_type":"radiant"})
    );
    // Wren rolls their own save and sees both parts.
    let calls = service.poll(ALLY, room, 0).unwrap().combat.unwrap()["save_calls"].clone();
    assert_eq!(calls[0]["amount"], 14);
    assert_eq!(calls[0]["extra"]["damage_type"], "radiant");
    edit(
        &mut service,
        room,
        ALLY,
        json!({"kind":"answer_save","id":strike,"outcome":"succeeded","amount":13}),
    );
    let offers = serde_json::to_value(service.poll(ALLY, room, 0).unwrap().offers).unwrap();
    assert_eq!(offers[0]["effect"], json!({"kind":"damage","amount":13}));
    assert_eq!(offers[0]["source"], "Flame Strike (fire + radiant, saved)");

    // A player's sheet sends a save spell with two parts.
    let spell = Uuid::new_v4();
    edit(
        &mut service,
        room,
        PLAYER,
        json!({"kind":"send_spell","request":{"id":spell,"spell":"Ice Storm","amount":9,"targets":[wolves[1]],
            "damage_type":"bludgeoning","extra":{"amount":14,"damage_type":"cold"},"save":save}}),
    );
    let queued = board(&service, room)["areas"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == json!(spell))
        .unwrap()
        .clone();
    assert_eq!(queued["extra"], json!({"amount":14,"damage_type":"cold"}));

    // A map template with two rolls: the sheet sends both amounts.
    let storm = Uuid::new_v4();
    let template = |id: Uuid, extra: Value| {
        let mut t = json!({"id":id,"spell":"Ice Storm","shape":"cylinder","size":20,"lasts":"turn",
            "damage":"2d8","damage_type":"bludgeoning","save":save});
        for (k, v) in extra.as_object().unwrap() {
            t[k] = v.clone();
        }
        json!({"kind":"place_template","template":t})
    };
    for bad in [
        json!({"extra_damage":"4d6"}),
        json!({"extra_damage_type":"cold"}),
        json!({"extra_damage":"4d6;","extra_damage_type":"cold"}),
    ] {
        assert!(try_edit(&mut service, room, PLAYER, template(Uuid::new_v4(), bad)).is_err());
    }
    edit(
        &mut service,
        room,
        PLAYER,
        template(
            storm,
            json!({"extra_damage":"4d6","extra_damage_type":"cold"}),
        ),
    );
    let sent = Uuid::new_v4();
    edit(
        &mut service,
        room,
        PLAYER,
        json!({"kind":"send_area","request":{"id":sent,"template":storm,"amount":9,"extra_amount":15,"targets":[wolves[0]]}}),
    );
    let queued = board(&service, room)["areas"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == json!(sent))
        .unwrap()
        .clone();
    assert_eq!(queued["amount"], 9);
    assert_eq!(queued["extra"], json!({"amount":15,"damage_type":"cold"}));
    // A one-part template refuses a second amount.
    let plain = Uuid::new_v4();
    edit(&mut service, room, PLAYER, template(plain, json!({})));
    assert!(
        try_edit(
            &mut service,
            room,
            PLAYER,
            json!({"kind":"send_area","request":{"id":Uuid::new_v4(),"template":plain,"amount":9,"extra_amount":3,"targets":[wolves[0]]}})
        )
        .is_err()
    );
}

/// R113: the map's kill moment names who felled an enemy and with what, from the fight log.
#[test]
fn the_map_feed_says_who_felled_an_enemy() {
    let (_db, mut service) = open();
    let room = Uuid::new_v4();
    let (wolves, wren) = room_with_wolves(&mut service, room);
    let lark = board(&service, room)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "Lark")
        .unwrap()["id"]
        .clone();
    edit(&mut service, room, HOST, json!({"kind":"start"}));
    let felled = |service: &RoomService, wolf: &Value| {
        service.table_view(HOST, room).unwrap()["encounter"]["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == *wolf)
            .unwrap()
            .get("felled")
            .cloned()
    };
    assert_eq!(felled(&service, &wolves[0]), None);

    // A spell the DM resolves for a player.
    let request = Uuid::new_v4();
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"queue_damage","request":{"id":request,"label":"Fireball","amount":500,
            "targets":[wolves[0]],"by":lark}}),
    );
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"apply_area","id":request,"results":[{"row":wolves[0],"amount":500}]}),
    );
    assert_eq!(
        felled(&service, &wolves[0]),
        Some(json!({"by":"Lark","what":"Fireball"}))
    );

    // Quick damage credited to a player, with no spell or action named.
    let row = board(&service, room)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == wolves[1])
        .unwrap()
        .clone();
    let mut enemy = row["enemy"].clone();
    enemy["hp"] = json!(0);
    edit(
        &mut service,
        room,
        HOST,
        json!({"kind":"enemy","id":wolves[1],"score":row["score"],"enemy":enemy,"source":wren}),
    );
    assert_eq!(
        felled(&service, &wolves[1]),
        Some(json!({"by":"Wren","what":null}))
    );
}
