//! R111 lair actions: a lair turn on initiative count 20 that loses ties, the DM's pick for
//! the round, the projector's view of it, and lair actions read from 5etools.
use Operation::*;
use aurora_combat_tracker::fivetools::{
    import_fivetools_file, import_fivetools_file_with_lairs, lair_name, parse_lairs,
};
use aurora_combat_tracker::party::initiative::FightEdit;
use aurora_combat_tracker::party::{PartyError, Principal, RoomService, wire::*};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
use uuid::Uuid;

const HOST: Principal = Principal::LocalHost;
const PLAYER: Principal = Principal::Paired(Uuid::from_u128(7));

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

fn board(service: &RoomService, room: Uuid, who: Principal) -> Value {
    service.poll(who, room, 0).unwrap().combat.unwrap()
}

fn try_edit(service: &mut RoomService, room: Uuid, edit: Value) -> Result<(), PartyError> {
    let view = board(service, room, HOST);
    service
        .execute(
            HOST,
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

fn edit(service: &mut RoomService, room: Uuid, edit: Value) {
    try_edit(service, room, edit).unwrap();
}

/// The SRD wolf, renamed and given two lair actions, standing in for a dragon.
fn dragon() -> Value {
    let pack: Value = serde_json::from_str(include_str!(
        "../content/monster-packs/srd-5.1-monsters.json"
    ))
    .unwrap();
    let mut monster = pack["monsters"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == "ID_SRD51_MONSTER_WOLF")
        .unwrap()
        .clone();
    monster["name"] = json!("Cave Drake");
    monster["stats"]["lair_actions"] = json!([
        {"id":"lair_actions.magma-erupts","name":"Magma erupts","text":"Magma erupts from the floor."},
        {"id":"lair_actions.a-tremor-shakes","name":"A tremor shakes","text":"Everyone on the ground falls prone."}
    ]);
    monster["stats"]["details"]["lair_preamble"] =
        json!("The drake can't use the same effect two rounds in a row.");
    json!({"schema_version":pack["schema_version"],"pack":pack["info"],"revision":Uuid::new_v4(),"monster":monster})
}

fn open() -> (Database, RoomService) {
    let db = Database(std::env::temp_dir().join(format!("aurora-lair-{}.sqlite3", Uuid::new_v4())));
    let service = RoomService::open(&db.0).unwrap();
    (db, service)
}

/// A DM room with Lark at 20 and a drake at 12 in its lair.
fn room(service: &mut RoomService, room: Uuid) {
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
    service
        .execute(
            PLAYER,
            &command(
                room,
                Join {
                    name: "Lark".into(),
                },
            ),
        )
        .unwrap();
    let view = board(service, room, PLAYER);
    service
        .execute(
            PLAYER,
            &command(
                room,
                Initiative(FightEdit {
                    encounter_id: serde_json::from_value(view["id"].clone()).unwrap(),
                    expected_revision: view["revision"].as_u64().unwrap(),
                    edit: serde_json::from_value(
                        json!({"kind":"submit","score":20,"companions":[]}),
                    )
                    .unwrap(),
                }),
            ),
        )
        .unwrap();
    edit(
        service,
        room,
        json!({"kind":"add_monsters","template":dragon(),"count":1,"score":12,"lair":true}),
    );
}

fn rows(service: &RoomService, room: Uuid, who: Principal) -> Vec<Value> {
    board(service, room, who)["rows"]
        .as_array()
        .unwrap()
        .clone()
}

fn lair_id(service: &RoomService, room: Uuid) -> Value {
    rows(service, room, HOST)
        .into_iter()
        .find(|r| r.get("lair").is_some())
        .unwrap()["id"]
        .clone()
}

#[test]
fn lair_turn_comes_on_20_after_ties_and_records_the_pick() {
    let (_db, mut service) = open();
    let room_id = Uuid::new_v4();
    room(&mut service, room_id);
    let order: Vec<String> = rows(&service, room_id, HOST)
        .iter()
        .map(|r| r["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        order,
        ["Lark", "Cave Drake's lair", "Cave Drake"],
        "the lair loses the tie on 20"
    );
    let lair = rows(&service, room_id, HOST)[1].clone();
    assert_eq!(lair["score"], 20);
    assert_eq!(lair["lair"]["actions"].as_array().unwrap().len(), 2);
    assert_eq!(
        lair["lair"]["preamble"],
        "The drake can't use the same effect two rounds in a row."
    );

    // A player who joins later on 20 still goes before the lair.
    edit(
        &mut service,
        room_id,
        json!({"kind":"enemy","id":null,"score":20,"enemy":{"name":"Scout","alias":"Scout","revealed":true,"hp":5,"max_hp":5,"ac":12,"conditions":"","notes":""}}),
    );
    let names: Vec<String> = rows(&service, room_id, HOST)
        .iter()
        .map(|r| r["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names[2], "Cave Drake's lair");

    // Players see "DM turn" while the drake is hidden, "Lair" once it is revealed.
    let seen = rows(&service, room_id, PLAYER);
    let hidden = seen.iter().find(|r| r["id"] == lair["id"]).unwrap();
    assert_eq!(hidden["name"], "DM turn");
    assert!(
        hidden.get("lair").is_none(),
        "no stat block text for players"
    );
    let drake = rows(&service, room_id, HOST)
        .into_iter()
        .find(|r| r["name"] == "Cave Drake")
        .unwrap();
    edit(
        &mut service,
        room_id,
        json!({"kind":"reveal","id":drake["id"],"revealed":true}),
    );
    edit(&mut service, room_id, json!({"kind":"start"}));
    edit(&mut service, room_id, json!({"kind":"next"}));
    edit(&mut service, room_id, json!({"kind":"next"}));
    let view = board(&service, room_id, HOST);
    assert_eq!(view["current"], lair["id"]);

    // The DM's pick shows to everyone and on the map feed; a second pick replaces it.
    edit(
        &mut service,
        room_id,
        json!({"kind":"lair_action","id":lair["id"],"action":"Magma erupts"}),
    );
    edit(
        &mut service,
        room_id,
        json!({"kind":"lair_action","id":lair["id"],"action":"A tremor shakes"}),
    );
    let mine = rows(&service, room_id, PLAYER)
        .into_iter()
        .find(|r| r["id"] == lair["id"])
        .unwrap();
    assert_eq!(mine["name"], "Lair");
    assert_eq!(mine["lair_action"], "A tremor shakes");
    let table = service.table_view(HOST, room_id).unwrap();
    let on_map = table["encounter"]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == lair["id"])
        .unwrap()
        .clone();
    assert_eq!(on_map["kind"], "lair");
    assert_eq!(on_map["action"], "A tremor shakes");
    assert_eq!(on_map["revealed"], true);
    let log = board(&service, room_id, HOST)["log"].clone();
    let lair_lines: Vec<&Value> = log
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "lair")
        .collect();
    assert_eq!(lair_lines.len(), 1, "a changed pick replaces the log line");
    assert_eq!(lair_lines[0]["action"], "A tremor shakes");
    let used = board(&service, room_id, HOST)["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == lair["id"])
        .unwrap()["lair"]["used"]
        .clone();
    assert_eq!(used, json!([{"round":1,"action":"A tremor shakes"}]));

    // Only lair rows take a lair action; a lair can't be duplicated or edited as an enemy.
    assert!(
        try_edit(
            &mut service,
            room_id,
            json!({"kind":"lair_action","id":drake["id"],"action":"Bite"})
        )
        .is_err()
    );
    assert!(
        try_edit(
            &mut service,
            room_id,
            json!({"kind":"duplicate","id":lair["id"]})
        )
        .is_err()
    );
}

#[test]
fn a_down_owner_skips_the_lair_and_removing_it_removes_the_lair() {
    let (_db, mut service) = open();
    let room_id = Uuid::new_v4();
    room(&mut service, room_id);
    let lair = lair_id(&service, room_id);
    let drake = rows(&service, room_id, HOST)
        .into_iter()
        .find(|r| r["name"] == "Cave Drake")
        .unwrap();
    let mut enemy = drake["enemy"].clone();
    enemy["hp"] = json!(0);
    enemy.as_object_mut().unwrap().remove("template");
    edit(
        &mut service,
        room_id,
        json!({"kind":"enemy","id":drake["id"],"score":12,"enemy":enemy}),
    );
    edit(&mut service, room_id, json!({"kind":"start"}));
    let view = board(&service, room_id, HOST);
    assert_ne!(view["next"], lair, "the lair of a downed drake is skipped");
    edit(
        &mut service,
        room_id,
        json!({"kind":"remove","id":drake["id"]}),
    );
    assert!(
        rows(&service, room_id, HOST)
            .iter()
            .all(|r| r.get("lair").is_none()),
        "the lair leaves with its creature"
    );

    // The DM can add a blank lair turn for a creature without lair data.
    edit(&mut service, room_id, json!({"kind":"add_lair"}));
    let lair = rows(&service, room_id, HOST)
        .into_iter()
        .find(|r| r.get("lair").is_some())
        .unwrap();
    assert_eq!(lair["name"], "Lair");
    assert_eq!(lair["score"], 20);
    edit(
        &mut service,
        room_id,
        json!({"kind":"lair_action","id":lair["id"],"action":"The ceiling drips acid"}),
    );
}

#[test]
fn prepared_fights_keep_the_lair_with_its_owner() {
    let (_db, mut service) = open();
    let room_id = Uuid::new_v4();
    room(&mut service, room_id);
    edit(
        &mut service,
        room_id,
        json!({"kind":"save","name":"Drake den","enemies_only":true}),
    );
    edit(
        &mut service,
        room_id,
        json!({"kind":"load","name":"Drake den"}),
    );
    let after = rows(&service, room_id, HOST);
    let lair = after.iter().find(|r| r.get("lair").is_some()).unwrap();
    let drake = after.iter().find(|r| r["name"] == "Cave Drake").unwrap();
    assert_eq!(
        lair["lair"]["owner"], drake["id"],
        "the owner follows the fresh row IDs"
    );
    edit(
        &mut service,
        room_id,
        json!({"kind":"prepare","name":"Second den","template":dragon(),"count":2,"score":5,"lair":true}),
    );
    // The encounter file round-trips the lair.
    let file = serde_json::to_value(service.export_encounter(HOST, room_id).unwrap()).unwrap();
    assert!(
        file["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["actor"]["kind"] == "lair")
    );
    edit(
        &mut service,
        room_id,
        json!({"kind":"import","encounter":file,"seats":{}}),
    );
    assert!(
        rows(&service, room_id, HOST)
            .iter()
            .any(|r| r.get("lair").is_some())
    );
}

const GROUPS: &str = r#"{"legendaryGroup":[
 {"name":"Cave Drake","source":"TST","lairActions":[
   "On initiative count 20 (losing initiative ties), the drake takes a lair action:",
   {"type":"list","items":[
     "Magma erupts from a point on the ground the drake can see within 120 feet of it. Each creature must make a {@dc 15} Dexterity saving throw.",
     "A tremor shakes the lair in a 60-foot radius around the drake."
   ]},
   {"type":"entries","name":"Additional Lair Actions","entries":[
     "At your discretion, the drake can also use:",
     {"type":"list","style":"list-hang-notitle","items":[
       {"type":"item","name":"Noxious Smoke","entry":"A cloud of smoke fills a 20-foot-radius sphere."}
     ]}
   ]}
 ],
 "regionalEffects":["The region around the lair is warped:",{"type":"list","items":["Small earthquakes are common."]}]}
]}"#;

const BESTIARY: &str = r#"{"monster":[{"name":"Cave Drake","source":"TST","size":["L"],
 "type":"dragon","ac":[18],"hp":{"average":100,"formula":"10d10 + 50"},"speed":{"walk":40},
 "str":20,"dex":10,"con":20,"int":10,"wis":10,"cha":10,"cr":"10",
 "action":[{"name":"Bite","entries":["{@atkr m} {@hit 9} to hit."]}],
 "legendaryGroup":{"name":"Cave Drake","source":"TST"}}]}"#;

#[test]
fn fivetools_lair_actions_come_from_legendary_groups() {
    let book = parse_lairs(GROUPS).unwrap();
    assert_eq!(book.len(), 1);
    let pack = import_fivetools_file_with_lairs("bestiary-tst.json", BESTIARY, Some(&book))
        .unwrap()
        .pack;
    let stats = &pack.monsters[0].stats;
    let names: Vec<&str> = stats.lair_actions.iter().map(|a| a.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "Magma erupts from a point",
            "A tremor shakes the lair",
            "Noxious Smoke"
        ]
    );
    assert!(stats.lair_actions[0].text.contains("DC 15"));
    let details = stats.details.as_ref().unwrap();
    let preamble = details.lair_preamble.as_deref().unwrap();
    assert!(preamble.starts_with("On initiative count 20"));
    assert!(preamble.contains("Additional Lair Actions. At your discretion"));
    assert!(
        details
            .sections
            .iter()
            .any(|s| s.title == "Regional effects" && s.text.contains("earthquakes"))
    );
    assert!(
        !stats
            .notes
            .as_deref()
            .unwrap_or("")
            .contains("legendarygroups")
    );
    pack.validate().unwrap();

    // Without the groups file the stat block says where the lair actions are.
    let alone = import_fivetools_file("bestiary-tst.json", BESTIARY)
        .unwrap()
        .pack;
    assert!(alone.monsters[0].stats.lair_actions.is_empty());
    assert!(
        alone.monsters[0]
            .stats
            .notes
            .as_deref()
            .unwrap()
            .contains("legendarygroups.json")
    );
    assert!(parse_lairs(r#"{"monster":[]}"#).is_err());
    assert_eq!(
        lair_name("Volcanic gases form a cloud in a 20-foot-radius sphere."),
        "Volcanic gases form a cloud"
    );
    assert_eq!(lair_name(""), "Lair action");
}

/// Real files, kept outside Git:
/// `FIVETOOLS_FILE=.../bestiary-mm.json FIVETOOLS_GROUPS=.../legendarygroups.json cargo test --test lair_actions -- --ignored --nocapture`
#[test]
#[ignore]
fn real_bestiary_gets_lair_actions() {
    let file = std::env::var("FIVETOOLS_FILE").unwrap();
    let groups = std::env::var("FIVETOOLS_GROUPS").unwrap();
    let book = parse_lairs(&fs::read_to_string(groups).unwrap()).unwrap();
    let pack =
        import_fivetools_file_with_lairs(&file, &fs::read_to_string(&file).unwrap(), Some(&book))
            .unwrap()
            .pack;
    let with: Vec<_> = pack
        .monsters
        .iter()
        .filter(|m| !m.stats.lair_actions.is_empty())
        .collect();
    assert!(!with.is_empty());
    for monster in &with {
        let names: Vec<&str> = monster
            .stats
            .lair_actions
            .iter()
            .map(|a| a.name.as_str())
            .collect();
        println!("{}: {}", monster.name, names.join(" | "));
    }
    println!(
        "{} of {} monsters have lair actions",
        with.len(),
        pack.monsters.len()
    );
}
