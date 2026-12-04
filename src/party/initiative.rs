use super::interruptions::WindowEdit;
use super::monster_actions::{
    ActionEdit, Actions, DamageDecision, DamageRoll, Outcome, Reset, StrikeReview,
};
use super::table::{
    CallAnswer, LogEntry, LogEvent, MAX_CALL_RECIPIENTS, MAX_CALLS, MAX_LOG, Named, NewCall,
    ReactionCall, short_text,
};
use super::wire::{Event, Rejection};
use crate::monsters::Snapshot;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Enemy {
    pub name: String,
    pub alias: String,
    pub revealed: bool,
    pub hp: Option<u32>,
    pub max_hp: Option<u32>,
    pub ac: Option<i32>,
    pub conditions: String,
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<Box<Snapshot>>,
    /// Conditions that count down by turns, kept apart from the free-text conditions.
    /// The DM adds and removes them with their own edits, so Edit::Enemy keeps them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timers: Vec<ConditionTimer>,
}

impl Enemy {
    /// Condition names for map markers: the free-text list (split on commas, semicolons and
    /// new lines) and the timers still running, without duplicates, in that order.
    pub fn marker_conditions(&self) -> Vec<String> {
        let mut names: Vec<String> = Vec::new();
        let free = self.conditions.split([',', ';', '\n']).map(str::trim);
        let timed = self
            .timers
            .iter()
            .filter(|timer| timer.remaining > 0)
            .map(|timer| timer.name.trim());
        for name in free.chain(timed) {
            if !name.is_empty() && !names.iter().any(|n| n.eq_ignore_ascii_case(name)) {
                names.push(name.to_string());
            }
        }
        names
    }
}

/// The initiative count a lair acts on. It loses ties, so it goes after every 20.
pub const LAIR_SCORE: i32 = 20;
const MAX_LAIR_USES: usize = 8;

/// R111: a lair's turn in the order. The DM picks what it does each round; the actions come
/// from the owner's stat block when the lair was added, so the card still works after the
/// owner's row changes.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lair {
    /// The DM's name for it, such as "Adult Red Dragon's lair". Players see "Lair".
    pub name: String,
    /// The enemy whose lair it is. The lair's turn is skipped while that enemy is down, and
    /// the lair goes when it leaves. Players see "DM turn" while that enemy is hidden.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preamble: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<crate::monsters::Action>,
    /// What the DM picked in recent rounds, newest last, so the card can say what it did last
    /// round (most lairs can't repeat an effect two rounds in a row).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub used: Vec<LairUse>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LairUse {
    pub round: u32,
    pub action: String,
}

impl Lair {
    fn from_template(template: &Snapshot, owner: Option<Uuid>) -> Self {
        let stats = &template.monster.stats;
        Lair {
            name: lair_label(&template.monster.name),
            owner,
            preamble: stats.details.as_ref().and_then(|d| d.lair_preamble.clone()),
            actions: stats.lair_actions.clone(),
            used: vec![],
        }
    }
    /// What the lair did in this round, if the DM picked something.
    fn this_round(&self, round: u32) -> Option<&str> {
        self.used
            .iter()
            .rev()
            .find(|u| u.round == round)
            .map(|u| u.action.as_str())
    }
    fn valid(&self) -> bool {
        label(&self.name)
            && self.preamble.as_ref().is_none_or(|p| p.len() <= 8000)
            && self.actions.len() <= 40
            && self
                .actions
                .iter()
                .all(|a| label(&a.name) && a.text.len() <= 16000)
            && self.used.len() <= MAX_LAIR_USES
            && self.used.iter().all(|u| label(&u.action))
    }
}

fn lair_label(owner: &str) -> String {
    let name = format!("{owner}'s lair");
    if label(&name) { name } else { "Lair".into() }
}

fn lair_row(lair: Lair) -> Row {
    Row {
        id: Uuid::new_v4(),
        score: LAIR_SCORE,
        actor: Participant::Lair(lair),
        actions: Actions::default(),
    }
}

fn is_lair(row: &Row) -> bool {
    matches!(row.actor, Participant::Lair(_))
}

/// Highest score first; a lair loses ties, so it acts after everyone else on 20.
fn turn_order(a: &Row, b: &Row) -> std::cmp::Ordering {
    b.score.cmp(&a.score).then(is_lair(a).cmp(&is_lair(b)))
}

/// A condition on an enemy that ends after a number of turn starts or ends, like the
/// player sheet's turn-start and turn-end effects.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConditionTimer {
    /// Chosen by the dashboard, so a retried request replaces rather than repeats.
    pub id: Uuid,
    pub name: String,
    /// Matching turn boundaries left. Zero means it has ended and waits for the DM to clear it.
    pub remaining: u32,
    pub ends: TurnEdge,
    /// Row whose turn counts. None counts the enemy's own turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Uuid>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnEdge {
    Start,
    End,
}

/// Timed conditions one enemy may carry.
const MAX_TIMERS: usize = 20;

fn valid_timer(timer: &ConditionTimer) -> bool {
    label(&timer.name) && timer.name.chars().count() <= 60 && timer.remaining <= 1000
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Companion {
    pub local_id: u32,
    pub name: String,
    pub initiative: Option<i32>,
}

/// A spell area a player asked to draw on the virtual tabletop (Owlbear Rodeo).
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AreaTemplate {
    /// Chosen by the sheet for this cast, so a retried request replaces rather than repeats.
    pub id: Uuid,
    pub spell: String,
    pub shape: TemplateShape,
    /// Feet: radius for spheres, cylinders and emanations, length for cones and lines, side
    /// for cubes.
    pub size: u32,
    /// Feet across, for lines.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    pub lasts: Lasting,
    /// Row the cone or line points at. None points north.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aim: Option<Uuid>,
    /// The sheet's concentration ID, so the sheet can clear the template when it ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<u32>,
    /// The spell's damage roll as the sheet shows it, such as "8d6".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage_type: Option<String>,
    /// R112: a second damage roll with its own type, such as Ice Storm's "4d6" cold after its
    /// "2d8" bludgeoning. Both or neither, and only beside `damage`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_damage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_damage_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save: Option<AreaSave>,
    /// Fill colour as `#rrggbb`, from the sheet's mechanics overlay. The outline keeps the
    /// caster's colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colour: Option<String>,
    /// Outline colour as `#rrggbb`, the caster's pick in the sheet's Settings (R103). None
    /// lets the extension pick one from the caster's ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<String>,
    /// Map look, such as "fire" or "mist", which picks the texture and outline style.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look: Option<String>,
    /// The caster's companion the template is centred on, by its sheet ID, such as a
    /// Protector cannon's aura. None centres it on the caster.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<u32>,
}

/// A stable map ID for a companion that acts on its owner's turn and so has no row of its
/// own. Owlbear tokens and inside reports use it like a row ID.
pub fn companion_map_id(owner_row: Uuid, local_id: u32) -> Uuid {
    let salt = (u128::from(local_id) + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15_f39c_c060_5ced_c835);
    Uuid::from_u128(owner_row.as_u128() ^ salt)
}

/// The saving throw an area spell asks for.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AreaSave {
    /// Lowercase ability name, such as "dexterity".
    pub ability: String,
    pub dc: u32,
    /// Damage on a successful save.
    pub on_success: SaveBranch,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SaveBranch {
    Half,
    None,
}

/// A caster's request to apply an area spell's damage to the targets they confirmed.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AreaRequest {
    /// Chosen by the sheet for this application. A zone spell sends a new one each time.
    pub id: Uuid,
    pub template: Uuid,
    /// Damage rolled on the caster's sheet, before saves and defenses.
    pub amount: u32,
    pub targets: Vec<Uuid>,
    /// R112: the template's second damage roll, rolled on the sheet like `amount`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_amount: Option<u32>,
}

/// R112: the second part of a two-type damage roll, such as Flame Strike's radiant beside its
/// fire. Saves halve and damage defenses apply to each part separately.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DamagePart {
    pub amount: u32,
    pub damage_type: String,
}

fn damage_kind(kind: &str) -> bool {
    !kind.is_empty() && kind.len() <= 20 && kind.chars().all(|c| c.is_ascii_lowercase())
}

fn valid_part(part: Option<&DamagePart>, first: Option<&str>) -> bool {
    part.is_none_or(|part| {
        part.amount <= 100_000 && damage_kind(&part.damage_type) && first.is_some()
    })
}

/// A caster's request to resolve a save spell without a map template: the sheet names the
/// targets itself. It joins the same DM queue as area spells.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpellRequest {
    pub id: Uuid,
    pub spell: String,
    /// Damage rolled on the caster's sheet, before saves and defenses.
    pub amount: u32,
    pub targets: Vec<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage_type: Option<String>,
    /// R112: a second damage type, rolled separately.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<DamagePart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save: Option<AreaSave>,
}

/// R105: the DM's own damage for several creatures at once, such as a dragon's breath or a
/// trap, typed or rolled on the dashboard. It joins the same queue as players' area spells,
/// so saves and damage defenses are settled there.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DamageRequest {
    pub id: Uuid,
    /// What the damage is, such as "Fire breath". Shown in the queue, the log and players' offers.
    pub label: String,
    pub amount: u32,
    pub targets: Vec<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage_type: Option<String>,
    /// R112: a second damage type, rolled separately.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<DamagePart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save: Option<AreaSave>,
    /// The row the fight log credits, usually the creature whose turn it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<Uuid>,
    /// Damage that isn't magical, so "from nonmagical attacks" defenses apply.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub nonmagical: bool,
}

/// One target's final damage, decided on the DM dashboard.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AreaResult {
    pub row: Uuid,
    pub amount: u32,
    /// What the dashboard decided, for the record: "failed", "succeeded" or "table".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub save: Option<String>,
}

/// An area application waiting for, or resolved by, the DM.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct QueuedArea {
    member: Uuid,
    spell: String,
    request: AreaRequest,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    damage_type: Option<String>,
    /// R112: a second damage roll with its own type. `request.amount` is the first part.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    extra: Option<DamagePart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    save: Option<AreaSave>,
    round: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    results: Option<Vec<AreaResult>>,
    /// R105: queued by the DM, crediting this row in the log instead of a player.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    by: Option<Uuid>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    dm: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    nonmagical: bool,
    /// R105: targets already settled, by a player answering their own save or by the DM.
    /// The area resolves once every target is here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    settled: Vec<AreaResult>,
}

/// Resolved applications kept for the record. Pending ones are always kept.
const KEEP_RESOLVED_AREAS: usize = 10;
const ABILITY_NAMES: [&str; 6] = [
    "strength",
    "dexterity",
    "constitution",
    "intelligence",
    "wisdom",
    "charisma",
];

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TemplateShape {
    Sphere,
    Cylinder,
    Cone,
    Cube,
    Line,
    Emanation,
}

/// How long a template stays on the map.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Lasting {
    /// Until the caster's turn ends, for instantaneous spells.
    Turn,
    /// Until the caster's sheet reports that concentration ended.
    Concentration,
    /// Until the caster removes it.
    Removed,
}

#[derive(Clone, Serialize, Deserialize)]
struct PlacedTemplate {
    member: Uuid,
    template: AreaTemplate,
    /// Rows the caster confirmed, for applying the effect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    confirmed: Option<Vec<Uuid>>,
}

/// Most rows one template can name.
const MAX_TEMPLATE_TARGETS: usize = 100;

/// Templates one player may have on the map at once. Placing another drops the oldest.
pub const MAX_TEMPLATES: usize = 6;

fn hex_colour(colour: &str) -> bool {
    colour.len() == 7
        && colour.starts_with('#')
        && colour[1..].chars().all(|c| c.is_ascii_hexdigit())
}

fn valid_template(template: &AreaTemplate) -> bool {
    label(&template.spell)
        && template.spell.chars().count() <= 80
        && (1..=1000).contains(&template.size)
        && template
            .width
            .is_none_or(|width| template.shape == TemplateShape::Line && (1..=100).contains(&width))
        && template.damage.as_deref().is_none_or(|dice| {
            !dice.is_empty()
                && dice.len() <= 40
                && dice
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " +-".contains(c))
        })
        && template.damage_type.as_deref().is_none_or(damage_kind)
        && template.extra_damage.is_some() == template.extra_damage_type.is_some()
        && template.extra_damage.as_deref().is_none_or(|dice| {
            template.damage.is_some()
                && !dice.is_empty()
                && dice.len() <= 40
                && dice
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " +-".contains(c))
        })
        && template
            .extra_damage_type
            .as_deref()
            .is_none_or(damage_kind)
        && template.look.as_deref().is_none_or(|look| {
            !look.is_empty() && look.len() <= 20 && look.chars().all(|c| c.is_ascii_lowercase())
        })
        && template.colour.as_deref().is_none_or(hex_colour)
        && template.outline.as_deref().is_none_or(hex_colour)
        && template.save.as_ref().is_none_or(|save| {
            ABILITY_NAMES.contains(&save.ability.as_str()) && (1..=40).contains(&save.dc)
        })
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Edit {
    Submit {
        score: i32,
        companions: Vec<Companion>,
    },
    Leave,
    /// A player asks for a spell template on the map at their token.
    PlaceTemplate {
        template: AreaTemplate,
    },
    /// A player removes one of their templates.
    ClearTemplate {
        id: Uuid,
    },
    /// A player confirms which rows a template affects, after checking the map's suggestion.
    ConfirmTemplate {
        id: Uuid,
        targets: Vec<Uuid>,
    },
    /// A player sends rolled damage for their confirmed targets to the DM's queue.
    SendArea {
        request: AreaRequest,
    },
    /// A player sends a save spell's rolled damage for targets they picked on the sheet,
    /// with no map template.
    SendSpell {
        request: SpellRequest,
    },
    /// The DM applies an area: enemies lose HP, players get damage offers.
    ApplyArea {
        id: Uuid,
        results: Vec<AreaResult>,
    },
    /// R105: the DM queues one damage roll for several creatures.
    QueueDamage {
        request: DamageRequest,
    },
    /// R105: a player answers the save for their own row in a queued area. The damage reaches
    /// their sheet as an offer the sheet applies by itself; the DM is not asked.
    AnswerSave {
        id: Uuid,
        /// "failed" or "succeeded".
        outcome: String,
        /// What the player takes, after their own adjustments such as Evasion.
        amount: u32,
    },
    /// The DM drops an area from the queue without applying it.
    DismissArea {
        id: Uuid,
    },
    /// The DM queues a lasting template's damage for creatures that start a turn in it or
    /// enter it, such as Spirit Guardians (R84). It resolves like the caster's own send.
    QueueZone {
        id: Uuid,
        template: Uuid,
        targets: Vec<Uuid>,
        amount: u32,
        /// R112: the template's second damage roll.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        extra_amount: Option<u32>,
    },
    /// The DM asks players whether they react to a creature (R82).
    CallReaction {
        call: NewCall,
    },
    /// A player answers a reaction call addressed to them.
    AnswerCall {
        id: Uuid,
        answer: CallAnswer,
    },
    /// The DM closes a reaction call.
    DismissCall {
        id: Uuid,
    },
    /// A player tells the fight log they cast a spell (R86).
    Cast {
        spell: String,
    },
    /// A player tells the fight log about HP they changed on their own sheet: damage taken or
    /// healing received at the table (R94). It is credited to whoever's turn it is.
    LogHp {
        #[serde(default)]
        healing: bool,
        amount: u32,
    },
    /// The DM clears the fight log before the next fight.
    ClearLog,
    /// The owner of the current row ends that turn. Same effect as the DM's Next.
    EndTurn {
        id: Uuid,
    },
    /// The DM places a connected player in the order with a score they rolled
    /// at the table. The player can still resubmit their own score.
    Seat {
        member: Uuid,
        score: i32,
    },
    Enemy {
        id: Option<Uuid>,
        score: i32,
        enemy: Enemy,
        /// Who caused an HP loss, for the fight log: usually the row whose turn it is.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<Uuid>,
    },
    AddMonsters {
        template: Box<Snapshot>,
        count: u32,
        score: i32,
        /// The name players see once revealed. Empty or absent means the monster's name.
        #[serde(default)]
        alias: Option<String>,
        /// Roll each monster's HP from its hit dice instead of using the average (R102).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        roll_hp: bool,
        /// R111: the monster is in its lair, so the group gets a lair turn on 20.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        lair: bool,
    },
    Duplicate {
        id: Uuid,
    },
    /// The DM adds or replaces a timed condition on an enemy.
    AddTimer {
        id: Uuid,
        timer: ConditionTimer,
    },
    /// The DM clears a timed condition, ended or not.
    RemoveTimer {
        id: Uuid,
        timer: Uuid,
    },
    MonsterAction {
        id: Uuid,
        action: ActionEdit,
    },
    /// R111: the DM adds a lair turn on 20 for an enemy already in the order, with its stat
    /// block's lair actions, or a blank one without an owner.
    AddLair {
        #[serde(default)]
        owner: Option<Uuid>,
    },
    /// R111: the DM records what a lair does this round: one of its actions or a short note.
    /// Empty clears this round's pick.
    LairAction {
        id: Uuid,
        action: String,
    },
    FinalizeDamage {
        action_id: Uuid,
        strike_id: Uuid,
        decision: DamageDecision,
    },
    StrikeWindow {
        action_id: Uuid,
        strike_id: Uuid,
        edit: WindowEdit,
    },
    ReviewStrike {
        action_id: Uuid,
        strike_id: Uuid,
        review: StrikeReview,
    },
    StoreDamageRoll {
        action_id: Uuid,
        strike_id: Uuid,
        roll: DamageRoll,
    },
    Remove {
        id: Uuid,
    },
    Reveal {
        id: Uuid,
        revealed: bool,
    },
    Group {
        id: Uuid,
    },
    MoveUp {
        id: Uuid,
    },
    Correct {
        id: Uuid,
    },
    Start,
    Next,
    End,
    Advance {
        amount: u32,
        rounds: bool,
    },
    /// Save the current order under a name. With `enemies_only` it becomes a prepared fight
    /// (R109): the enemies as they stand now, without players, and `spots` (from the DM's
    /// Owlbear map) say where their tokens stood.
    Save {
        name: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        enemies_only: bool,
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        spots: BTreeMap<Uuid, MapSpot>,
    },
    /// Load a saved roster (stopped only), or a prepared fight: between fights its enemies
    /// replace the old ones and the players stay; during a fight they join it (R109).
    Load {
        name: String,
    },
    /// The DM adds a group of monsters to a prepared fight, creating it when new (R95). The
    /// current encounter is untouched, so this works mid-fight. Loading a prepared fight
    /// keeps the players already in the order.
    Prepare {
        name: String,
        template: Box<Snapshot>,
        count: u32,
        score: i32,
        #[serde(default)]
        alias: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        roll_hp: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        lair: bool,
    },
    /// The DM deletes a saved roster or prepared fight.
    Forget {
        name: String,
    },
    New,
    /// Replace the stopped position with a portable export. Each exported player
    /// seat is kept only when the DM pairs it with a current member of this room.
    Import {
        encounter: Box<PortableEncounter>,
        seats: BTreeMap<Uuid, Uuid>,
    },
}

/// What `Fight::map_hp` asks the room to do.
pub enum MapHp {
    Enemy(FightEdit),
    Player(Uuid),
}

pub const ENCOUNTER_FORMAT: &str = "aurora-encounter";
pub const ENCOUNTER_VERSION: u32 = 1;
const MAX_IMPORT_ROWS: usize = 500;
/// Saved rosters and prepared fights per room.
const MAX_SAVES: usize = 200;

/// Host-owned encounter file. It carries enemy snapshots and counters, the
/// roster shape and the turn pointer. It omits member identities, inspections,
/// credentials, recorded strikes, delivery ledgers and pending exchanges.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PortableEncounter {
    format: String,
    version: u32,
    running: bool,
    round: u32,
    current: Option<Uuid>,
    rows: Vec<PortableRow>,
}

#[derive(Clone, Serialize, Deserialize)]
struct PortableRow {
    id: Uuid,
    score: i32,
    actor: PortableActor,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum PortableActor {
    Enemy {
        enemy: Enemy,
        #[serde(default)]
        actions: Actions,
    },
    /// A player seat. Its row ID is the seat ID the DM pairs on import.
    Player {
        name: String,
        companions: Vec<Companion>,
    },
    Companion {
        seat: Uuid,
        local_id: u32,
        name: String,
    },
    /// R111: a lair turn. Its owner is an enemy row ID in the same file.
    Lair { lair: Lair },
}

/// Enemy rows for a group of one monster, as the DM adds them from the library.
/// Rolls a hit dice formula such as "7d8 + 14" or "2d6-1" (R102). None when the text is not
/// one dice term with an optional flat bonus, so the caller keeps the printed average.
pub(super) fn roll_hit_dice(formula: &str, mut die: impl FnMut(u32) -> u32) -> Option<u32> {
    let text: String = formula.chars().filter(|c| !c.is_whitespace()).collect();
    let text = text.replace('\u{2212}', "-");
    if text.is_empty() || !text.is_ascii() {
        return None;
    }
    let split = text[1..]
        .find(['+', '-'])
        .map(|i| i + 1)
        .unwrap_or(text.len());
    let (dice, bonus) = text.split_at(split);
    let (count, sides) = dice.split_once(['d', 'D'])?;
    let count: u32 = count.parse().ok()?;
    let sides: u32 = sides.parse().ok()?;
    let bonus: i64 = if bonus.is_empty() {
        0
    } else {
        bonus.strip_prefix('+').unwrap_or(bonus).parse().ok()?
    };
    if !(1..=100).contains(&count) || !(2..=100).contains(&sides) || bonus.abs() > 10_000 {
        return None;
    }
    let total: i64 = (0..count).map(|_| i64::from(die(sides))).sum::<i64>() + bonus;
    Some(total.max(1) as u32)
}

/// A uniform roll of 1..=sides from the operating system's random source.
fn random_die(sides: u32) -> u32 {
    (Uuid::new_v4().as_u128() % u128::from(sides)) as u32 + 1
}

fn monster_rows(
    template: &Snapshot,
    count: u32,
    score: i32,
    alias: Option<&str>,
    roll_hp: bool,
) -> Result<Vec<Row>, Rejection> {
    let alias = alias
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .unwrap_or(&template.monster.name)
        .to_string();
    if !(1..=100).contains(&count) || template.validate().is_err() || !label(&alias) {
        return Err(Rejection::InvalidInput);
    }
    let stats = &template.monster.stats;
    Ok((0..count)
        .map(|_| {
            let hp = if roll_hp {
                stats
                    .hit_dice
                    .as_deref()
                    .and_then(|f| roll_hit_dice(f, random_die))
                    .or(stats.hp)
            } else {
                stats.hp
            };
            Row {
                id: Uuid::new_v4(),
                score,
                actor: Participant::Enemy(Enemy {
                    name: template.monster.name.clone(),
                    alias: alias.clone(),
                    revealed: false,
                    hp,
                    max_hp: hp,
                    ac: stats.defenses.ac,
                    conditions: String::new(),
                    notes: String::new(),
                    template: Some(Box::new(template.clone())),
                    timers: vec![],
                }),
                actions: Actions::default(),
            }
        })
        .collect())
}

/// An enemy at 0 HP. Its turn is skipped (R102). Players and companions at 0 HP keep their
/// turns, for death saves.
fn defeated(rows: &[Row], row: &Row) -> bool {
    match &row.actor {
        Participant::Enemy(e) => e.hp == Some(0),
        // R111: a lair acts only while its creature is up.
        Participant::Lair(lair) => lair
            .owner
            .and_then(|owner| rows.iter().find(|r| r.id == owner))
            .is_some_and(|owner| matches!(&owner.actor, Participant::Enemy(e) if e.hp == Some(0))),
        _ => false,
    }
}

/// The row whose turn follows row `i`, skipping defeated enemies, and whether the order
/// wrapped to a new round on the way. When everyone else is defeated it is the next row.
fn next_turn(rows: &[Row], i: usize) -> (usize, bool) {
    let n = rows.len();
    let step = (1..=n)
        .find(|k| !defeated(rows, &rows[(i + k) % n]))
        .unwrap_or(1);
    ((i + step) % n, i + step >= n)
}

fn valid_enemy(enemy: &Enemy) -> bool {
    label(&enemy.name)
        && (enemy.alias.is_empty() || label(&enemy.alias))
        && (!enemy.revealed || label(&enemy.alias))
        && enemy.notes.len() <= 16000
        && enemy.conditions.len() <= 2000
        && enemy.timers.len() <= MAX_TIMERS
        && enemy.timers.iter().all(valid_timer)
        && !enemy.hp.zip(enemy.max_hp).is_some_and(|(hp, max)| hp > max)
}

fn valid_companions(companions: &[Companion]) -> bool {
    let ids: BTreeSet<_> = companions.iter().map(|c| c.local_id).collect();
    ids.len() == companions.len()
        && companions.len() <= 100
        && companions.iter().all(|c| label(&c.name))
}

impl PortableEncounter {
    fn position(
        &self,
        seats: &BTreeMap<Uuid, Uuid>,
        players: &BTreeMap<Uuid, String>,
    ) -> Result<Position, Rejection> {
        let invalid = Rejection::InvalidInput;
        if self.format != ENCOUNTER_FORMAT {
            return Err(invalid);
        }
        if self.version != ENCOUNTER_VERSION {
            return Err(Rejection::UnsupportedVersion);
        }
        let ids: BTreeSet<_> = self.rows.iter().map(|r| r.id).collect();
        if self.round == 0
            || self.rows.len() > MAX_IMPORT_ROWS
            || ids.len() != self.rows.len()
            || ids.contains(&Uuid::nil())
            || self.current.is_some_and(|id| !ids.contains(&id))
        {
            return Err(invalid);
        }
        let seat_companions: BTreeMap<Uuid, &Vec<Companion>> = self
            .rows
            .iter()
            .filter_map(|r| match &r.actor {
                PortableActor::Player { companions, .. } => Some((r.id, companions)),
                _ => None,
            })
            .collect();
        let paired: BTreeSet<_> = seats.values().collect();
        if paired.len() != seats.len()
            || seats.keys().any(|seat| !seat_companions.contains_key(seat))
            || seats.values().any(|member| !players.contains_key(member))
        {
            return Err(invalid);
        }
        let mut separate = BTreeSet::new();
        let mut rows = vec![];
        for row in &self.rows {
            let actor = match &row.actor {
                PortableActor::Enemy { enemy, actions } => {
                    if !valid_enemy(enemy)
                        || enemy
                            .template
                            .as_ref()
                            .is_some_and(|t| t.validate().is_err())
                    {
                        return Err(invalid);
                    }
                    actions.check_import(enemy.template.as_deref())?;
                    Some((Participant::Enemy(enemy.clone()), actions.clone()))
                }
                PortableActor::Player { name, companions } => {
                    if !label(name) || !valid_companions(companions) {
                        return Err(invalid);
                    }
                    seats.get(&row.id).map(|&member| {
                        (
                            Participant::Player {
                                member,
                                name: players[&member].clone(),
                                companions: companions.clone(),
                            },
                            Actions::default(),
                        )
                    })
                }
                PortableActor::Lair { lair } => {
                    let owned = lair.owner.is_none_or(|owner| {
                        self.rows.iter().any(|r| {
                            r.id == owner && matches!(r.actor, PortableActor::Enemy { .. })
                        })
                    });
                    if !lair.valid() || !owned {
                        return Err(invalid);
                    }
                    Some((Participant::Lair(lair.clone()), Actions::default()))
                }
                PortableActor::Companion {
                    seat,
                    local_id,
                    name,
                } => {
                    let owner = seat_companions.get(seat).ok_or(invalid)?;
                    if !label(name)
                        || !separate.insert((*seat, *local_id))
                        || !owner
                            .iter()
                            .any(|c| c.local_id == *local_id && c.initiative.is_some())
                    {
                        return Err(invalid);
                    }
                    seats.get(seat).map(|&member| {
                        (
                            Participant::Companion {
                                member,
                                local_id: *local_id,
                                name: name.clone(),
                            },
                            Actions::default(),
                        )
                    })
                }
            };
            rows.push(actor.map(|(actor, actions)| Row {
                id: row.id,
                score: row.score,
                actor,
                actions,
            }));
        }
        // An unpaired seat leaves the order. A pointer on it moves to the next kept row.
        let current = self.current.and_then(|id| {
            let start = self.rows.iter().position(|r| r.id == id)?;
            (0..rows.len())
                .map(|offset| (start + offset) % rows.len())
                .find_map(|i| rows[i].as_ref().map(|r| r.id))
        });
        Ok(Position {
            rows: rows.into_iter().flatten().collect(),
            round: self.round,
            current,
            spots: BTreeMap::new(),
        })
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct FightEdit {
    pub encounter_id: Uuid,
    pub expected_revision: u64,
    pub edit: Edit,
}

#[derive(Clone, Serialize, Deserialize)]
enum Participant {
    Enemy(Enemy),
    Player {
        member: Uuid,
        name: String,
        companions: Vec<Companion>,
    },
    Companion {
        member: Uuid,
        local_id: u32,
        name: String,
    },
    /// R111: a lair's turn on initiative count 20.
    Lair(Lair),
}

#[derive(Clone, Serialize, Deserialize)]
struct Row {
    id: Uuid,
    score: i32,
    actor: Participant,
    #[serde(default)]
    actions: Actions,
}

impl Row {
    fn player(&self) -> Option<Uuid> {
        match self.actor {
            Participant::Player { member, .. } => Some(member),
            _ => None,
        }
    }
    fn member(&self) -> Option<Uuid> {
        match self.actor {
            Participant::Player { member, .. } | Participant::Companion { member, .. } => {
                Some(member)
            }
            _ => None,
        }
    }
    fn key(&self, viewer: Uuid) -> String {
        match self.actor {
            Participant::Player { member, .. } if member == viewer => "owner".into(),
            Participant::Companion {
                member, local_id, ..
            } if member == viewer => format!("companion:{local_id}"),
            _ => format!("party:{}", self.id),
        }
    }
    fn view(&self, viewer: Uuid, dm: bool) -> Value {
        let mut row = json!({"id":self.id,"key":self.key(viewer),"score":self.score});
        match &self.actor {
            Participant::Enemy(enemy) => {
                row["name"] = json!(if dm {
                    &enemy.name
                } else if enemy.revealed {
                    &enemy.alias
                } else {
                    "DM turn"
                });
                if dm {
                    row["enemy"] = json!(enemy);
                    row["actions"] = self.actions.view(enemy.template.as_deref());
                }
                if !dm && !enemy.revealed {
                    row["score"] = Value::Null;
                }
            }
            Participant::Player {
                name, companions, ..
            } => {
                row["name"] = json!(name);
                row["member_id"] = json!(self.player());
                if self.member() == Some(viewer) {
                    row["companions"] = json!(companions);
                    row["companion_rows"] = json!(
                        companions
                            .iter()
                            .filter(|c| c.initiative.is_none())
                            .map(|c| (
                                c.local_id.to_string(),
                                companion_map_id(self.id, c.local_id)
                            ))
                            .collect::<BTreeMap<_, _>>()
                    );
                }
                if dm {
                    row["damage_recipient"] = json!(self.player());
                }
                row["shared"] = json!(
                    companions
                        .iter()
                        .filter(|c| c.initiative.is_none())
                        .map(|c| &c.name)
                        .collect::<Vec<_>>()
                );
            }
            Participant::Companion { name, .. } => row["name"] = json!(name),
            Participant::Lair(lair) => {
                row["name"] = json!(if dm { lair.name.as_str() } else { "Lair" });
                if dm {
                    row["lair"] = json!(lair);
                }
            }
        }
        row
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Position {
    rows: Vec<Row>,
    round: u32,
    current: Option<Uuid>,
    /// Owlbear spots by row (R109): kept in a prepared fight, and after loading one until the
    /// rows leave, so the DM's extension places each new token where it stood.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    spots: BTreeMap<Uuid, MapSpot>,
}

/// Where a linked token stood on the DM's Owlbear map and the picture it showed (R109).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MapSpot {
    pub x: f64,
    pub y: f64,
    /// The extension's own tag for the Owlbear scene, so a spot is used only on the same map.
    pub scene: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub art: Option<SpotArt>,
}

/// An Owlbear token image: its URL, size, grid and scale, as `buildImage` takes them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpotArt {
    pub url: String,
    pub mime: String,
    pub width: f64,
    pub height: f64,
    pub dpi: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    #[serde(default)]
    pub rotation: f64,
}

const MAX_COORDINATE: f64 = 1.0e7;

impl MapSpot {
    pub fn valid(&self) -> bool {
        let fine = |v: f64, limit: f64| v.is_finite() && v.abs() <= limit;
        fine(self.x, MAX_COORDINATE)
            && fine(self.y, MAX_COORDINATE)
            && !self.scene.is_empty()
            && self.scene.len() <= 64
            && self
                .scene
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
            && self.art.as_ref().is_none_or(|art| {
                art.url.starts_with("https://")
                    && art.url.len() <= 2048
                    && !art.url.chars().any(|c| c.is_control() || c.is_whitespace())
                    && art.mime.len() <= 64
                    && art.mime.starts_with("image/")
                    && [art.width, art.height, art.dpi]
                        .iter()
                        .all(|v| fine(*v, 100_000.0) && *v > 0.0)
                    && [art.offset_x, art.offset_y]
                        .iter()
                        .all(|v| fine(*v, 100_000.0))
                    && [art.scale_x, art.scale_y]
                        .iter()
                        .all(|v| fine(*v, 1000.0) && *v != 0.0)
                    && fine(art.rotation, 360_000.0)
            })
    }
}

#[derive(Serialize, Deserialize)]
pub struct Fight {
    id: Uuid,
    revision: u64,
    running: bool,
    position: Position,
    saves: BTreeMap<String, Position>,
    #[serde(default)]
    templates: Vec<PlacedTemplate>,
    #[serde(default)]
    areas: Vec<QueuedArea>,
    #[serde(default)]
    calls: Vec<ReactionCall>,
    #[serde(default)]
    log: Vec<LogEntry>,
    /// The DM ended this fight. The next Start begins a new one: round 1 from the top of the
    /// order, with a fresh fight log, instead of resuming where the last one stopped.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    ended: bool,
}

impl Default for Fight {
    fn default() -> Self {
        Self {
            id: Uuid::nil(),
            revision: 0,
            running: false,
            position: Position {
                rows: vec![],
                round: 1,
                current: None,
                spots: BTreeMap::new(),
            },
            saves: BTreeMap::new(),
            templates: Vec::new(),
            areas: Vec::new(),
            calls: Vec::new(),
            log: Vec::new(),
            ended: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Enter,
    Step,
    Position,
    Time,
    Exit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Clock {
    pub encounter_id: Uuid,
    pub phase: Phase,
    pub separate: Vec<u32>,
    pub round: u32,
    pub from: Option<String>,
    pub to: Option<String>,
    pub wrap: bool,
    pub seconds: u32,
    pub rounds: u32,
}

/// "Bandit 2" is ("Bandit", Some(2)); a name without a trailing number is itself.
fn name_stem(value: &str) -> (&str, Option<u32>) {
    match value.rsplit_once(' ') {
        Some((stem, digits))
            if !stem.trim().is_empty()
                && !digits.starts_with('0')
                && digits.bytes().all(|b| b.is_ascii_digit()) =>
        {
            match digits.parse::<u32>() {
                Ok(n) if n > 0 && n < 1000 => (stem, Some(n)),
                _ => (value, None),
            }
        }
        _ => (value, None),
    }
}
/// Give enemies added from index `added` onward a number when another enemy already uses
/// the same name, so "Bandit" becomes "Bandit 1" and the newcomers "Bandit 2", "Bandit 3".
/// Names (the DM's) and aliases (the players') are numbered separately. Existing numbers stay.
fn number_duplicates(rows: &mut [Row], added: usize) {
    for field in [0, 1] {
        for index in added..rows.len() {
            let pick = |row: &Row| match &row.actor {
                Participant::Enemy(enemy) => Some(if field == 0 {
                    enemy.name.clone()
                } else {
                    enemy.alias.clone()
                }),
                _ => None,
            };
            let Some(mine) = pick(&rows[index]) else {
                continue;
            };
            let stem = name_stem(&mine).0.to_string();
            if stem.trim().is_empty() {
                continue;
            }
            let others: Vec<usize> = (0..rows.len())
                .filter(|&i| i < index && pick(&rows[i]).is_some_and(|v| name_stem(&v).0 == stem))
                .collect();
            if others.is_empty() {
                continue;
            }
            let mut highest = 0;
            for &i in &others {
                let value = pick(&rows[i]).unwrap_or_default();
                match name_stem(&value).1 {
                    Some(n) => highest = highest.max(n),
                    None => {
                        highest = highest.max(1);
                        set(&mut rows[i], field, format!("{stem} 1"));
                    }
                }
            }
            set(&mut rows[index], field, format!("{stem} {}", highest + 1));
        }
    }
    fn set(row: &mut Row, field: u8, value: String) {
        if let Participant::Enemy(enemy) = &mut row.actor {
            if label(&value) {
                if field == 0 {
                    enemy.name = value;
                } else {
                    enemy.alias = value;
                }
            }
        }
    }
}

pub(super) fn label(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 120 && !value.chars().any(char::is_control)
}

/// A row as the fight log names it.
fn named(rows: &[Row], id: Uuid) -> Option<Named> {
    let row = rows.iter().find(|r| r.id == id)?;
    Some(match &row.actor {
        Participant::Enemy(enemy) => Named {
            id,
            name: enemy.name.clone(),
            alias: enemy.revealed.then(|| enemy.alias.clone()),
            enemy: true,
            member: None,
        },
        Participant::Player { member, name, .. } | Participant::Companion { member, name, .. } => {
            Named {
                id,
                name: name.clone(),
                alias: None,
                enemy: false,
                member: Some(*member),
            }
        }
        Participant::Lair(lair) => Named {
            id,
            name: lair.name.clone(),
            alias: Some("Lair".into()),
            enemy: true,
            member: None,
        },
    })
}

/// The row of a member's own character.
fn player_row(rows: &[Row], member: Uuid) -> Option<Uuid> {
    rows.iter()
        .find(|r| r.player() == Some(member))
        .map(|r| r.id)
}

/// Who the log credits when nothing else names a source: the row whose turn it is (R94). A
/// creature hurt on its own turn is left uncredited (a trap, a hazard, its own spell). Healing
/// is credited only to a turn on the same side, so an enemy's regeneration on a player's turn
/// is not the player's.
fn turn_source(rows: &[Row], current: Option<Uuid>, target: Uuid, healing: bool) -> Option<Named> {
    let current = current?;
    if current == target && !healing {
        return None;
    }
    let by = named(rows, current)?;
    if healing && named(rows, target).is_some_and(|to| to.enemy != by.enemy) {
        return None;
    }
    Some(by)
}

fn push_log(log: &mut Vec<LogEntry>, round: u32, event: LogEvent) {
    if log.len() >= MAX_LOG {
        log.remove(0);
    }
    log.push(LogEntry { round, event });
}

impl Fight {
    pub(super) fn initialize_legacy(&mut self, room_id: Uuid) {
        if self.id.is_nil() {
            self.id = room_id;
        }
    }
    pub fn new() -> Self {
        Self {
            id: Uuid::new_v4(),
            ..Self::default()
        }
    }
    pub fn close(&mut self) -> Vec<(Uuid, Event)> {
        if !self.running {
            return vec![];
        }
        self.edit(
            Uuid::nil(),
            "",
            true,
            &FightEdit {
                encounter_id: self.id,
                expected_revision: self.revision,
                edit: Edit::End,
            },
            &BTreeMap::new(),
        )
        .unwrap_or_default()
    }
    pub fn export(&self) -> PortableEncounter {
        let seat = |member: Uuid| {
            self.position
                .rows
                .iter()
                .find(|r| r.player() == Some(member))
                .map(|r| r.id)
        };
        PortableEncounter {
            format: ENCOUNTER_FORMAT.into(),
            version: ENCOUNTER_VERSION,
            running: self.running,
            round: self.position.round,
            current: self.position.current,
            rows: self
                .position
                .rows
                .iter()
                .filter_map(|row| {
                    let actor = match &row.actor {
                        Participant::Enemy(enemy) => PortableActor::Enemy {
                            enemy: enemy.clone(),
                            actions: row.actions.portable(),
                        },
                        Participant::Player {
                            name, companions, ..
                        } => PortableActor::Player {
                            name: name.clone(),
                            companions: companions.clone(),
                        },
                        Participant::Companion {
                            member,
                            local_id,
                            name,
                        } => PortableActor::Companion {
                            seat: seat(*member)?,
                            local_id: *local_id,
                            name: name.clone(),
                        },
                        Participant::Lair(lair) => PortableActor::Lair { lair: lair.clone() },
                    };
                    Some(PortableRow {
                        id: row.id,
                        score: row.score,
                        actor,
                    })
                })
                .collect(),
        }
    }

    /// Whose turn comes after the current one, for "Up next" (R102). None outside a fight.
    fn upcoming(&self) -> Option<Uuid> {
        let rows = &self.position.rows;
        let i = rows
            .iter()
            .position(|r| self.running && Some(r.id) == self.position.current)?;
        Some(rows[next_turn(rows, i).0].id)
    }

    pub fn view(&self, viewer: Uuid, dm: bool) -> Value {
        let mut view = json!({"id":self.id,"revision":self.revision,"running":self.running,"round":self.position.round,
            "current":self.position.current,"next":self.upcoming(),"joined":self.members().contains(&viewer),
            "rows":self.position.rows.iter().map(|r| {
                let mut view = r.view(viewer, dm);
                if let Participant::Lair(lair) = &r.actor {
                    // R111: what it does this round, for every screen; a lair whose creature
                    // is hidden reads as a DM turn to players.
                    if dm || self.lair_public(lair) {
                        view["lair_turn"] = json!(true);
                        if let Some(action) = lair.this_round(self.position.round) {
                            view["lair_action"] = json!(action);
                        }
                    } else {
                        view["name"] = json!("DM turn");
                        view["score"] = Value::Null;
                    }
                }
                view
            }).collect::<Vec<_>>()});
        if dm {
            view["saves"] = json!(self.saves.keys().collect::<Vec<_>>());
            // R95: what each saved fight holds, for its summary and difficulty.
            view["save_details"] = json!(
                self.saves
                    .iter()
                    .map(|(name, saved)| {
                        let enemies: Vec<Value> = saved
                            .rows
                            .iter()
                            .filter_map(|r| match &r.actor {
                                Participant::Enemy(e) => Some(e),
                                _ => None,
                            })
                            .map(|e| {
                                let template = e.template.as_ref().map(|t| {
                                    json!({"pack": {"edition": t.pack.edition},
                                        "monster": {"name": t.monster.name, "stats": {
                                            "challenge": t.monster.stats.challenge,
                                            "details": {"xp": t.monster.stats.details.as_ref().and_then(|d| d.xp)}}}})
                                });
                                json!({"name": e.name, "alias": e.alias, "template": template})
                            })
                            .collect();
                        let players = saved.rows.iter().filter(|r| r.member().is_some()).count();
                        json!({"name": name, "enemies": enemies, "players": players,
                            "spots": saved.spots.len()})
                    })
                    .collect::<Vec<_>>()
            );
        }
        view["templates"] = json!(
            self.templates
                .iter()
                .filter(|t| dm || t.member == viewer)
                .map(|t| {
                    let mut view = json!(&t.template);
                    if let Some(confirmed) = &t.confirmed {
                        view["confirmed"] = json!(confirmed);
                    }
                    if dm {
                        view["member_id"] = json!(t.member);
                    }
                    view
                })
                .collect::<Vec<_>>()
        );
        // The DM sees the whole queue; a caster sees their own applications and outcomes, except
        // for hidden enemies the DM chose to include.
        let unseen = |id: &Uuid| {
            !dm && self.position.rows.iter().any(|r| {
                r.id == *id && matches!(&r.actor, Participant::Enemy(enemy) if !enemy.revealed)
            })
        };
        view["areas"] = json!(
            self.areas
                .iter()
                .filter(|a| dm || a.member == viewer)
                .map(|a| {
                    let results = a.results.as_ref().map(|results| {
                        results
                            .iter()
                            .filter(|r| a.request.targets.contains(&r.row) || !unseen(&r.row))
                            .collect::<Vec<_>>()
                    });
                    let mut view = json!({
                        "id": a.request.id, "template": a.request.template, "spell": a.spell,
                        "amount": a.request.amount, "targets": a.request.targets,
                        "damage_type": a.damage_type, "save": a.save, "round": a.round,
                        "results": results,
                    });
                    if let Some(extra) = &a.extra {
                        view["extra"] = json!(extra);
                    }
                    let settled: Vec<_> = a
                        .settled
                        .iter()
                        .filter(|r| a.request.targets.contains(&r.row) || !unseen(&r.row))
                        .collect();
                    if !settled.is_empty() {
                        view["settled"] = json!(settled);
                    }
                    if dm {
                        view["member_id"] = json!(a.member);
                        if a.dm {
                            view["dm"] = json!(true);
                            view["by"] = json!(a.by);
                            view["nonmagical"] = json!(a.nonmagical);
                        }
                    }
                    view
                })
                .collect::<Vec<_>>()
        );
        // R105: saves this player rolls for themselves. Pending areas with a save that include
        // their row; answered ones stay until the area resolves, so the sheet can say so.
        if !dm {
            let mine = player_row(&self.position.rows, viewer);
            view["save_calls"] = json!(
                self.areas
                    .iter()
                    .filter(|a| a.results.is_none() && a.save.is_some())
                    .filter_map(|a| {
                        let row = mine.filter(|r| a.request.targets.contains(r))?;
                        let by = if a.dm {
                            a.by
                        } else {
                            player_row(&self.position.rows, a.member)
                        };
                        let source =
                            by.and_then(|id| {
                                self.position.rows.iter().find(|r| r.id == id).map(|r| {
                                    match &r.actor {
                                        Participant::Enemy(enemy) if enemy.revealed => {
                                            enemy.alias.clone()
                                        }
                                        Participant::Enemy(_) => "A hidden creature".to_string(),
                                        Participant::Player { name, .. }
                                        | Participant::Companion { name, .. } => name.clone(),
                                        Participant::Lair(_) => "The lair".to_string(),
                                    }
                                })
                            });
                        let answer = a.settled.iter().find(|r| r.row == row);
                        let mut call = json!({"id": a.request.id, "spell": a.spell, "source": source,
                            "amount": a.request.amount, "damage_type": a.damage_type,
                            "save": a.save, "answer": answer});
                        if let Some(extra) = &a.extra {
                            call["extra"] = json!(extra);
                        }
                        Some(call)
                    })
                    .collect::<Vec<_>>()
            );
        }
        let rows = &self.position.rows;
        let source_name = |id: Uuid| match rows.iter().find(|r| r.id == id).map(|r| &r.actor) {
            Some(Participant::Enemy(enemy)) if dm => enemy.name.clone(),
            Some(Participant::Enemy(enemy)) if enemy.revealed => enemy.alias.clone(),
            Some(Participant::Enemy(_)) | None => "A hidden creature".into(),
            Some(Participant::Lair(lair)) if dm => lair.name.clone(),
            Some(Participant::Lair(_)) => "The lair".into(),
            Some(Participant::Player { name, .. } | Participant::Companion { name, .. }) => {
                name.clone()
            }
        };
        view["calls"] = json!(
            self.calls
                .iter()
                .filter(|c| dm || c.call.recipients.contains(&viewer))
                .map(|c| c.view(viewer, dm, source_name(c.call.source)))
                .collect::<Vec<_>>()
        );
        // The DM follows the log live; players get the recap once the fight has ended.
        if dm || !self.running {
            let revealed = |id: Uuid| match rows.iter().find(|r| r.id == id).map(|r| &r.actor) {
                Some(Participant::Enemy(enemy)) if enemy.revealed => Some(enemy.alias.clone()),
                _ => None,
            };
            view["log"] = json!(
                self.log
                    .iter()
                    .map(|entry| entry.view(dm, &revealed))
                    .collect::<Vec<_>>()
            );
        }
        view
    }

    /// R113: who dropped an enemy and with what, from the fight log's latest `Down` entry for
    /// it and the damage just before. Only names players may see: a player or companion, or an
    /// enemy that is revealed now. A spell or action name is kept unless it is the generic
    /// "Damage" label. `None` when the log has no drop for it.
    fn felled(&self, id: Uuid) -> Option<Value> {
        let at = self
            .log
            .iter()
            .rposition(|e| matches!(&e.event, LogEvent::Down { who, .. } if who.id == id))?;
        let LogEvent::Down { by, .. } = &self.log[at].event else {
            return None;
        };
        let by_id = by.as_ref().map(|b| b.id);
        let what = self.log[..at].iter().rev().find_map(|e| match &e.event {
            LogEvent::Damage { by, to, what, .. } if to.id == id => {
                Some(what.clone().filter(|_| by.as_ref().map(|b| b.id) == by_id))
            }
            _ => None,
        });
        let what = what
            .flatten()
            .map(|w| w.trim().to_string())
            .filter(|w| !w.is_empty() && !w.eq_ignore_ascii_case("damage"));
        let name = by.as_ref().and_then(|b| {
            if !b.enemy {
                return Some(b.name.clone());
            }
            match self
                .position
                .rows
                .iter()
                .find(|r| r.id == b.id)
                .map(|r| &r.actor)
            {
                Some(Participant::Enemy(enemy)) if enemy.revealed => Some(enemy.alias.clone()),
                _ => None,
            }
        });
        Some(json!({"by": name, "what": what}))
    }

    /// Map-facing projection for the DM's virtual tabletop link (Owlbear Rodeo): row IDs,
    /// kinds, revealed names, the turn pointer, and for enemies whether they are down plus the
    /// monster template's key, name and size for token art, and whether it is bloodied. No HP
    /// numbers, AC, scores, notes or stat blocks. Enemies carry their player-facing alias, never the DM's name.
    pub fn table_view(&self) -> Value {
        let rows: Vec<Value> = self
            .position
            .rows
            .iter()
            .map(|row| match &row.actor {
                Participant::Enemy(enemy) => {
                    let mut view = json!({
                        "id": row.id,
                        "kind": "enemy",
                        "revealed": enemy.revealed,
                        // Hidden tokens keep the name players will see on reveal; Owlbear does not
                        // show hidden items to players.
                        "name": &enemy.alias,
                        "down": enemy.hp == Some(0),
                        // At or below half HP and still up. The extension shows it only when the
                        // DM turns Bloodied on (R91); never a number.
                        "bloodied": matches!((enemy.hp, enemy.max_hp),
                            (Some(hp), Some(max)) if hp > 0 && u64::from(hp) * 2 <= u64::from(max)),
                        // Markers on the token, for conditions applied during the fight.
                        "conditions": enemy.marker_conditions(),
                    });
                    // R113: who felled a downed enemy, for the kill moment on the map.
                    if enemy.hp == Some(0)
                        && let Some(felled) = self.felled(row.id)
                    {
                        view["felled"] = felled;
                    }
                    // R109: where a loaded prepared fight's token stood, for its first placement.
                    if let Some(spot) = self.position.spots.get(&row.id) {
                        view["spot"] = json!(spot);
                    }
                    // For the DM's own extension only: which art to use and how big the token is.
                    if let Some(template) = &enemy.template {
                        view["template"] = json!({
                            "key": format!("{}/{}", template.pack.id, template.monster.id),
                            "name": template.monster.name,
                            "size": template.monster.stats.size,
                            "type": template.monster.stats.creature_type,
                        });
                    }
                    view
                }
                Participant::Player { member, name, .. } => json!({
                    "id": row.id, "kind": "player", "member_id": member, "name": name,
                }),
                Participant::Companion {
                    member,
                    local_id,
                    name,
                } => json!({
                    "id": row.id, "kind": "companion", "member_id": member,
                    "local_id": local_id, "name": name,
                }),
                // R111: no token. The turn bar names it "Lair" (or "DM turn" while its
                // creature is hidden) and shows what it does this round.
                Participant::Lair(lair) => {
                    let mut view = json!({
                        "id": row.id, "kind": "lair", "name": "Lair",
                        "revealed": self.lair_public(lair),
                        "down": defeated(&self.position.rows, row),
                    });
                    if let Some(action) = lair.this_round(self.position.round) {
                        view["action"] = json!(action);
                    }
                    view
                }
            })
            .chain(
                self.shared_companions()
                    .map(|(id, member, local_id, name)| {
                        json!({
                            "id": id, "kind": "companion", "member_id": member,
                            "local_id": local_id, "name": name, "shared": true,
                        })
                    }),
            )
            .collect();
        // Templates name their caster's row so the extension can place them at its token.
        let templates: Vec<Value> = self
            .templates
            .iter()
            .filter_map(|t| {
                let template = &t.template;
                let caster = match template.anchor {
                    Some(local) => self.companion_spot(t.member, local)?,
                    None => {
                        self.position
                            .rows
                            .iter()
                            .find(|r| r.player() == Some(t.member))?
                            .id
                    }
                };
                let mut view = json!({
                    "id": template.id, "caster": caster, "member_id": t.member,
                    "spell": template.spell, "shape": template.shape, "size": template.size,
                    "width": template.width, "lasts": template.lasts, "aim": template.aim,
                });
                if let Some(colour) = &template.colour {
                    view["colour"] = json!(colour);
                }
                if let Some(outline) = &template.outline {
                    view["outline"] = json!(outline);
                }
                if let Some(look) = &template.look {
                    view["look"] = json!(look);
                }
                Some(view)
            })
            .collect();
        json!({"id":self.id,"revision":self.revision,"running":self.running,
            "round":self.position.round,"current":self.position.current,"rows":rows,
            "templates":templates})
    }

    /// Players may see a lair by name once its creature is revealed, or when it has none.
    fn lair_public(&self, lair: &Lair) -> bool {
        lair.owner.is_none_or(|owner| {
            self.position
                .rows
                .iter()
                .any(|r| r.id == owner && matches!(&r.actor, Participant::Enemy(e) if e.revealed))
        })
    }

    fn members(&self) -> BTreeSet<Uuid> {
        self.position.rows.iter().filter_map(Row::member).collect()
    }
    fn separate(&self, member: Uuid) -> Vec<u32> {
        self.position
            .rows
            .iter()
            .filter_map(|r| match r.actor {
                Participant::Companion {
                    member: m,
                    local_id,
                    ..
                } if m == member => Some(local_id),
                _ => None,
            })
            .collect()
    }
    fn current(&self) -> Option<&Row> {
        self.position
            .rows
            .iter()
            .find(|r| Some(r.id) == self.position.current)
    }

    pub fn leave(&mut self, member: Uuid) -> Vec<(Uuid, Event)> {
        if !self.members().contains(&member)
            && !self
                .saves
                .values()
                .any(|s| s.rows.iter().any(|r| r.member() == Some(member)))
        {
            return vec![];
        }
        self.edit(
            member,
            "",
            false,
            &FightEdit {
                encounter_id: self.id,
                expected_revision: self.revision,
                edit: Edit::Leave,
            },
            &BTreeMap::new(),
        )
        .unwrap_or_default()
    }

    pub(super) fn check_revision(&self, cmd: &FightEdit) -> Result<(), Rejection> {
        if self.id != cmd.encounter_id || self.revision != cmd.expected_revision {
            return Err(Rejection::RevisionConflict);
        }
        Ok(())
    }

    pub(super) fn recorded_strike(
        &self,
        action: Uuid,
        strike: Uuid,
    ) -> Result<(Outcome, Option<Uuid>, Option<Uuid>), Rejection> {
        let (strike, recorded) = self
            .position
            .rows
            .iter()
            .find_map(|row| row.actions.strike(action, strike))
            .ok_or(Rejection::InvalidInput)?;
        let recipient = match recorded {
            Some(recipients) => recipients.get(&strike.id).copied(),
            None => strike
                .target
                .and_then(|id| self.position.rows.iter().find(|r| r.id == id)?.player()),
        };
        Ok((strike.outcome, recipient, strike.target))
    }

    pub(super) fn revised(&mut self) {
        self.revision += 1;
    }

    pub(super) fn review_strike(
        &mut self,
        action: Uuid,
        strike: Uuid,
        review: &StrikeReview,
    ) -> Result<(), Rejection> {
        for row in &mut self.position.rows {
            if row.actions.review(action, strike, review)? {
                self.revised();
                return Ok(());
            }
        }
        Err(Rejection::InvalidInput)
    }

    /// R105: a player settles their own save in a queued area. Returns the damage offer for
    /// their sheet, as `apply_area` does.
    pub(super) fn answer_save(
        &mut self,
        cmd: &FightEdit,
        member: Uuid,
        id: Uuid,
        outcome: &str,
        amount: u32,
    ) -> Result<Vec<(Uuid, u32, String)>, Rejection> {
        // Players answer at once, so only the encounter must match, not the revision.
        if self.id != cmd.encounter_id {
            return Err(Rejection::RevisionConflict);
        }
        let row = player_row(&self.position.rows, member).ok_or(Rejection::InvalidInput)?;
        let area = self
            .areas
            .iter()
            .find(|a| a.request.id == id)
            .ok_or(Rejection::InvalidInput)?;
        if area.results.is_some() || area.settled.iter().any(|s| s.row == row) {
            return Err(Rejection::InvalidTransition);
        }
        if area.save.is_none()
            || !area.request.targets.contains(&row)
            || !matches!(outcome, "failed" | "succeeded")
            || amount > 100_000
        {
            return Err(Rejection::InvalidInput);
        }
        let result = AreaResult {
            row,
            amount,
            save: Some(outcome.to_string()),
        };
        self.settle(id, &[result])
    }

    /// Record the DM's decision on a queued area and lower each enemy's HP. Returns the players
    /// to send damage offers to, as (member, amount, offer source). The source names the spell,
    /// its damage type and the player's save, such as "Fireball (area, fire, saved)".
    pub(super) fn apply_area(
        &mut self,
        cmd: &FightEdit,
        id: Uuid,
        results: &[AreaResult],
    ) -> Result<Vec<(Uuid, u32, String)>, Rejection> {
        self.check_revision(cmd)?;
        let area = self
            .areas
            .iter()
            .find(|a| a.request.id == id)
            .ok_or(Rejection::InvalidInput)?;
        if area.results.is_some() {
            return Err(Rejection::InvalidTransition);
        }
        let unique: BTreeSet<Uuid> = results.iter().map(|r| r.row).collect();
        // The caster never sees hidden enemies, so the DM may add any that the area caught.
        let hidden = |row: Uuid| {
            self.position.rows.iter().any(|r| {
                r.id == row && matches!(&r.actor, Participant::Enemy(enemy) if !enemy.revealed)
            })
        };
        if results.is_empty()
            || unique.len() != results.len()
            || results.iter().any(|r| {
                !(area.request.targets.contains(&r.row) || hidden(r.row))
                    || area.settled.iter().any(|s| s.row == r.row)
                    || r.amount > 100_000
                    || r.save
                        .as_deref()
                        .is_some_and(|s| !matches!(s, "failed" | "succeeded" | "table"))
            })
        {
            return Err(Rejection::InvalidInput);
        }
        self.settle(id, results)
    }

    fn settle(
        &mut self,
        id: Uuid,
        results: &[AreaResult],
    ) -> Result<Vec<(Uuid, u32, String)>, Rejection> {
        let area = self
            .areas
            .iter()
            .find(|a| a.request.id == id)
            .ok_or(Rejection::InvalidInput)?;
        // The offer's source on the player's sheet: an area from the map, or a spell aimed
        // from the sheet.
        let how = if area.dm {
            None
        } else if area.request.template.is_nil() {
            Some("spell")
        } else {
            Some("area")
        };
        // R112: two types read "fire + radiant".
        let damage_type = match (&area.damage_type, &area.extra) {
            (Some(first), Some(extra)) => Some(format!("{first} + {}", extra.damage_type)),
            (None, Some(extra)) => Some(extra.damage_type.clone()),
            (first, None) => first.clone(),
        };
        let spell_name = area.spell.clone();
        let source = |save: Option<&str>| {
            let mut parts: Vec<String> = how.map(String::from).into_iter().collect();
            parts.extend(damage_type.clone());
            match save {
                Some("succeeded") => parts.push("saved".into()),
                Some("failed") => parts.push("failed save".into()),
                _ => {}
            }
            if parts.is_empty() {
                spell_name.clone()
            } else {
                format!("{} ({})", spell_name, parts.join(", "))
            }
        };
        let mut offers = Vec::new();
        let caster = if area.dm {
            area.by.and_then(|row| named(&self.position.rows, row))
        } else {
            player_row(&self.position.rows, area.member)
                .and_then(|row| named(&self.position.rows, row))
        };
        let what = Some(area.spell.clone());
        let round = self.position.round;
        for result in results {
            let target = named(&self.position.rows, result.row);
            let Some(row) = self.position.rows.iter_mut().find(|r| r.id == result.row) else {
                continue;
            };
            let mut lost = 0;
            let mut downed = false;
            match &mut row.actor {
                Participant::Enemy(enemy) => {
                    if let Some(hp) = &mut enemy.hp {
                        let before = *hp;
                        *hp = hp.saturating_sub(result.amount);
                        lost = before - *hp;
                        downed = before > 0 && *hp == 0;
                    }
                }
                Participant::Player { member, .. } if result.amount > 0 => {
                    offers.push((*member, result.amount, source(result.save.as_deref())));
                    lost = result.amount;
                }
                // Companions and zero damage are settled at the table.
                _ => {}
            }
            if let Some(to) = target.filter(|_| lost > 0) {
                push_log(
                    &mut self.log,
                    round,
                    LogEvent::Damage {
                        by: caster.clone(),
                        to: to.clone(),
                        amount: lost,
                        what: what.clone(),
                    },
                );
                if downed {
                    push_log(
                        &mut self.log,
                        round,
                        LogEvent::Down {
                            who: to,
                            by: caster.clone(),
                        },
                    );
                }
            }
        }
        let area = self
            .areas
            .iter_mut()
            .find(|a| a.request.id == id)
            .expect("found above");
        area.settled.extend(results.iter().cloned());
        if area
            .request
            .targets
            .iter()
            .all(|t| area.settled.iter().any(|s| s.row == *t))
        {
            area.results = Some(std::mem::take(&mut area.settled));
        }
        let resolved: Vec<usize> = self
            .areas
            .iter()
            .enumerate()
            .filter(|(_, a)| a.results.is_some())
            .map(|(i, _)| i)
            .collect();
        if resolved.len() > KEEP_RESOLVED_AREAS {
            let drop: BTreeSet<usize> = resolved[..resolved.len() - KEEP_RESOLVED_AREAS]
                .iter()
                .copied()
                .collect();
            let mut index = 0;
            self.areas.retain(|_| {
                let keep = !drop.contains(&index);
                index += 1;
                keep
            });
        }
        self.revised();
        Ok(offers)
    }

    /// Log damage the DM sent a player for a recorded monster strike.
    pub(super) fn log_strike_damage(&mut self, action: Uuid, strike: Uuid, amount: u32) {
        let Some((source, target)) = self.position.rows.iter().find_map(|row| {
            let (strike, _) = row.actions.strike(action, strike)?;
            Some((row.id, strike.target))
        }) else {
            return;
        };
        let rows = &self.position.rows;
        let what = rows
            .iter()
            .find(|r| r.id == source)
            .and_then(|r| r.actions.action_name(action));
        let (Some(by), Some(to)) = (
            named(rows, source),
            target.and_then(|t| {
                named(rows, t).or_else(|| player_row(rows, t).and_then(|r| named(rows, r)))
            }),
        ) else {
            return;
        };
        push_log(
            &mut self.log,
            self.position.round,
            LogEvent::Damage {
                by: Some(by),
                to,
                amount,
                what,
            },
        );
    }

    /// Log healing a member offered another member, while the fight runs (R94). A player's
    /// healing is theirs; the DM's goes to whoever's turn it is.
    /// Damage or healing the DM gives a linked token on the map (R95). An enemy becomes the
    /// same HP edit as the dashboard's quick damage, at the current revision, so the fight log
    /// credits whoever's turn it is. A player becomes an offer to their sheet.
    pub fn map_hp(&self, row: Uuid, healing: bool, amount: u32) -> Result<MapHp, Rejection> {
        if !(1..=100_000).contains(&amount) {
            return Err(Rejection::InvalidInput);
        }
        let found = self
            .position
            .rows
            .iter()
            .find(|r| r.id == row)
            .ok_or(Rejection::InvalidInput)?;
        match &found.actor {
            Participant::Enemy(enemy) => {
                let hp = enemy.hp.ok_or(Rejection::InvalidInput)?;
                let mut next = enemy.clone();
                next.hp = Some(if healing {
                    hp.saturating_add(amount)
                        .min(enemy.max_hp.unwrap_or(u32::MAX))
                } else {
                    hp.saturating_sub(amount)
                });
                Ok(MapHp::Enemy(FightEdit {
                    encounter_id: self.id,
                    expected_revision: self.revision,
                    edit: Edit::Enemy {
                        id: Some(row),
                        score: found.score,
                        enemy: next,
                        source: None,
                    },
                }))
            }
            Participant::Player { member, .. } => Ok(MapHp::Player(*member)),
            Participant::Companion { .. } | Participant::Lair(_) => Err(Rejection::InvalidInput),
        }
    }

    /// Damage the DM sends a player outside an attack, such as from the map (R95), credited
    /// to whoever's turn it is unless it is the player's own.
    pub(super) fn log_damage_offer(&mut self, recipient: Uuid, amount: u32, source: &str) {
        if !self.running {
            return;
        }
        let rows = &self.position.rows;
        let Some(to) = player_row(rows, recipient).and_then(|r| named(rows, r)) else {
            return;
        };
        let by = turn_source(rows, self.position.current, to.id, false);
        // "DM" says nothing the recap doesn't; a named source such as a trap is kept.
        let what = Some(source.trim().to_string()).filter(|s| !s.is_empty() && s != "DM");
        push_log(
            &mut self.log,
            self.position.round,
            LogEvent::Damage {
                by,
                to,
                amount,
                what,
            },
        );
    }

    /// Healing or temporary HP one player sends another (R94, R101).
    pub(super) fn log_heal_offer(
        &mut self,
        sender: Uuid,
        recipient: Uuid,
        amount: u32,
        source: &str,
        temp: bool,
    ) {
        if !self.running {
            return;
        }
        let rows = &self.position.rows;
        let Some(to) = player_row(rows, recipient).and_then(|r| named(rows, r)) else {
            return;
        };
        let by = match player_row(rows, sender) {
            Some(row) => named(rows, row),
            None => turn_source(rows, self.position.current, to.id, true),
        };
        let what = Some(source.trim().to_string()).filter(|s| !s.is_empty());
        push_log(
            &mut self.log,
            self.position.round,
            LogEvent::Heal {
                by,
                to,
                amount,
                what,
                temp,
            },
        );
    }

    /// IDs of the templates on the map.
    pub(super) fn template_ids(&self) -> BTreeSet<Uuid> {
        self.templates.iter().map(|t| t.template.id).collect()
    }

    /// False for an enemy the DM has not revealed. Players never learn such a row is in an area.
    pub(super) fn shown_to_players(&self, id: Uuid) -> bool {
        self.position.rows.iter().any(|row| {
            row.id == id && !matches!(&row.actor, Participant::Enemy(enemy) if !enemy.revealed)
        }) || self.shared_companions().any(|(map_id, ..)| map_id == id)
    }

    pub(super) fn running(&self) -> bool {
        self.running
    }

    /// True for an enemy row in the current order (R109 map spots).
    pub(super) fn has_enemy(&self, id: Uuid) -> bool {
        self.position
            .rows
            .iter()
            .any(|r| r.id == id && matches!(r.actor, Participant::Enemy(_)))
    }

    pub(super) fn has_row(&self, id: Uuid) -> bool {
        self.position.rows.iter().any(|row| row.id == id)
            || self.shared_companions().any(|(map_id, ..)| map_id == id)
    }

    /// Companions that act on their owner's turn: (map ID, owner member, local ID, name).
    fn shared_companions(&self) -> impl Iterator<Item = (Uuid, Uuid, u32, &str)> {
        self.position.rows.iter().flat_map(|row| {
            let (member, companions) = match &row.actor {
                Participant::Player {
                    member, companions, ..
                } => (Some(*member), companions.as_slice()),
                _ => (None, &[][..]),
            };
            companions
                .iter()
                .filter(|c| c.initiative.is_none())
                .filter_map(move |c| {
                    Some((
                        companion_map_id(row.id, c.local_id),
                        member?,
                        c.local_id,
                        c.name.as_str(),
                    ))
                })
        })
    }

    /// The row or map ID a companion is drawn at.
    fn companion_spot(&self, member: Uuid, local: u32) -> Option<Uuid> {
        self.position
            .rows
            .iter()
            .find(|r| {
                matches!(&r.actor, Participant::Companion { member: m, local_id, .. }
                    if *m == member && *local_id == local)
            })
            .map(|r| r.id)
            .or_else(|| {
                self.shared_companions()
                    .find(|(_, m, l, _)| *m == member && *l == local)
                    .map(|(id, ..)| id)
            })
    }

    pub fn edit(
        &mut self,
        actor: Uuid,
        name: &str,
        dm: bool,
        cmd: &FightEdit,
        players: &BTreeMap<Uuid, String>,
    ) -> Result<Vec<(Uuid, Event)>, Rejection> {
        // A cast is logged against whatever revision the room is at (see below).
        if matches!(cmd.edit, Edit::Cast { .. } | Edit::LogHp { .. }) {
            if self.id != cmd.encounter_id {
                return Err(Rejection::RevisionConflict);
            }
        } else {
            self.check_revision(cmd)?;
        }
        if dm
            == matches!(
                cmd.edit,
                Edit::Submit { .. }
                    | Edit::Leave
                    | Edit::EndTurn { .. }
                    | Edit::PlaceTemplate { .. }
                    | Edit::ClearTemplate { .. }
                    | Edit::ConfirmTemplate { .. }
                    | Edit::SendArea { .. }
                    | Edit::SendSpell { .. }
                    | Edit::AnswerCall { .. }
                    | Edit::Cast { .. }
                    | Edit::LogHp { .. }
                    | Edit::AnswerSave { .. }
            )
        {
            return Err(Rejection::Forbidden);
        }
        let before = self.members();
        let old_separate = self.separate(actor);
        let was_running = self.running;
        let previous = self.current().cloned();
        let mut phase = Phase::Position;
        let mut wrap = false;
        let mut seconds = 0;
        let mut rounds = 0;
        let rows = &mut self.position.rows;
        match &cmd.edit {
            Edit::Submit { score, companions } => {
                if !valid_companions(companions) {
                    return Err(Rejection::InvalidInput);
                }
                // Reuse row IDs across resubmission, including an active companion.
                let mut submitted = vec![(
                    None,
                    *score,
                    Participant::Player {
                        member: actor,
                        name: name.into(),
                        companions: companions.clone(),
                    },
                )];
                for c in companions {
                    if let Some(score) = c.initiative {
                        submitted.push((
                            Some(c.local_id),
                            score,
                            Participant::Companion {
                                member: actor,
                                local_id: c.local_id,
                                name: c.name.clone(),
                            },
                        ));
                    }
                }
                let mut retained = BTreeSet::new();
                for (local, score, participant) in submitted {
                    let row = rows.iter_mut().find(|r| {
                        r.member() == Some(actor)
                            && match r.actor {
                                Participant::Player { .. } => local.is_none(),
                                Participant::Companion { local_id, .. } => local == Some(local_id),
                                _ => false,
                            }
                    });
                    if let Some(row) = row {
                        row.score = score;
                        row.actor = participant;
                        retained.insert(row.id);
                    } else {
                        let id = Uuid::new_v4();
                        rows.push(Row {
                            id,
                            score,
                            actor: participant,
                            actions: Actions::default(),
                        });
                        retained.insert(id);
                    }
                }
                rows.retain(|r| r.member() != Some(actor) || retained.contains(&r.id));
            }
            Edit::Leave => {
                rows.retain(|r| r.member() != Some(actor));
                for save in self.saves.values_mut() {
                    save.rows.retain(|r| r.member() != Some(actor));
                    if !save.rows.iter().any(|r| Some(r.id) == save.current) {
                        save.current = None;
                    }
                }
            }
            Edit::PlaceTemplate { template } => {
                let anchored = template.anchor.is_none_or(|local| {
                    rows.iter().any(|r| match &r.actor {
                        Participant::Player {
                            member, companions, ..
                        } => *member == actor && companions.iter().any(|c| c.local_id == local),
                        _ => false,
                    })
                });
                if !valid_template(template)
                    || !anchored
                    || !rows.iter().any(|r| r.player() == Some(actor))
                    || template
                        .aim
                        .is_some_and(|aim| !rows.iter().any(|r| r.id == aim))
                {
                    return Err(Rejection::InvalidInput);
                }
                self.templates.retain(|t| t.template.id != template.id);
                let mine = self.templates.iter().filter(|t| t.member == actor).count();
                if mine >= MAX_TEMPLATES
                    && let Some(oldest) = self.templates.iter().position(|t| t.member == actor)
                {
                    self.templates.remove(oldest);
                }
                self.templates.push(PlacedTemplate {
                    member: actor,
                    template: template.clone(),
                    confirmed: None,
                });
            }
            Edit::SendArea { request } => {
                let unique: BTreeSet<Uuid> = request.targets.iter().copied().collect();
                if request.targets.is_empty()
                    || unique.len() != request.targets.len()
                    || request.targets.len() > MAX_TEMPLATE_TARGETS
                    || request.amount > 100_000
                    || !request
                        .targets
                        .iter()
                        .all(|t| rows.iter().any(|r| r.id == *t))
                    || self.areas.iter().any(|a| a.request.id == request.id)
                {
                    return Err(Rejection::InvalidInput);
                }
                let placed = self
                    .templates
                    .iter_mut()
                    .find(|t| t.member == actor && t.template.id == request.template)
                    .ok_or(Rejection::InvalidInput)?;
                if placed.template.damage.is_none()
                    || request.extra_amount.is_some_and(|extra| {
                        extra > 100_000 || placed.template.extra_damage.is_none()
                    })
                {
                    return Err(Rejection::InvalidInput);
                }
                // An older sheet that sends only the first part still queues it.
                let extra = request
                    .extra_amount
                    .zip(placed.template.extra_damage_type.clone())
                    .map(|(amount, damage_type)| DamagePart {
                        amount,
                        damage_type,
                    });
                placed.confirmed = Some(request.targets.clone());
                self.areas.push(QueuedArea {
                    member: actor,
                    spell: placed.template.spell.clone(),
                    request: request.clone(),
                    damage_type: placed.template.damage_type.clone(),
                    extra,
                    save: placed.template.save.clone(),
                    round: self.position.round,
                    results: None,
                    by: None,
                    dm: false,
                    nonmagical: false,
                    settled: Vec::new(),
                });
            }
            Edit::SendSpell { request } => {
                let unique: BTreeSet<Uuid> = request.targets.iter().copied().collect();
                if request.targets.is_empty()
                    || unique.len() != request.targets.len()
                    || request.targets.len() > MAX_TEMPLATE_TARGETS
                    || request.amount > 100_000
                    || !label(&request.spell)
                    || request.spell.chars().count() > 80
                    || request
                        .damage_type
                        .as_deref()
                        .is_some_and(|kind| !damage_kind(kind))
                    || !valid_part(request.extra.as_ref(), request.damage_type.as_deref())
                    || request.save.as_ref().is_some_and(|save| {
                        !ABILITY_NAMES.contains(&save.ability.as_str())
                            || !(1..=40).contains(&save.dc)
                    })
                    || !rows.iter().any(|r| r.player() == Some(actor))
                    || !request
                        .targets
                        .iter()
                        .all(|t| rows.iter().any(|r| r.id == *t))
                    || self.areas.iter().any(|a| a.request.id == request.id)
                {
                    return Err(Rejection::InvalidInput);
                }
                self.areas.push(QueuedArea {
                    member: actor,
                    spell: request.spell.clone(),
                    request: AreaRequest {
                        id: request.id,
                        template: Uuid::nil(),
                        amount: request.amount,
                        targets: request.targets.clone(),
                        extra_amount: None,
                    },
                    damage_type: request.damage_type.clone(),
                    extra: request.extra.clone(),
                    save: request.save.clone(),
                    round: self.position.round,
                    results: None,
                    by: None,
                    dm: false,
                    nonmagical: false,
                    settled: Vec::new(),
                });
            }
            Edit::QueueDamage { request } => {
                let unique: BTreeSet<Uuid> = request.targets.iter().copied().collect();
                if request.targets.is_empty()
                    || unique.len() != request.targets.len()
                    || request.targets.len() > MAX_TEMPLATE_TARGETS
                    || request.amount > 100_000
                    || !label(&request.label)
                    || request.label.chars().count() > 80
                    || request
                        .damage_type
                        .as_deref()
                        .is_some_and(|kind| !damage_kind(kind))
                    || !valid_part(request.extra.as_ref(), request.damage_type.as_deref())
                    || request.save.as_ref().is_some_and(|save| {
                        !ABILITY_NAMES.contains(&save.ability.as_str())
                            || !(1..=40).contains(&save.dc)
                    })
                    || request
                        .by
                        .is_some_and(|by| !rows.iter().any(|r| r.id == by))
                    || !request
                        .targets
                        .iter()
                        .all(|t| rows.iter().any(|r| r.id == *t))
                    || self.areas.iter().any(|a| a.request.id == request.id)
                {
                    return Err(Rejection::InvalidInput);
                }
                self.areas.push(QueuedArea {
                    member: actor,
                    spell: request.label.trim().to_string(),
                    request: AreaRequest {
                        id: request.id,
                        template: Uuid::nil(),
                        amount: request.amount,
                        targets: request.targets.clone(),
                        extra_amount: None,
                    },
                    damage_type: request.damage_type.clone(),
                    extra: request.extra.clone(),
                    save: request.save.clone(),
                    round: self.position.round,
                    results: None,
                    by: request.by,
                    dm: true,
                    nonmagical: request.nonmagical,
                    settled: Vec::new(),
                });
            }
            Edit::QueueZone {
                id,
                template,
                targets,
                amount,
                extra_amount,
            } => {
                let unique: BTreeSet<Uuid> = targets.iter().copied().collect();
                let placed = self
                    .templates
                    .iter()
                    .find(|t| t.template.id == *template)
                    .ok_or(Rejection::InvalidInput)?;
                if targets.is_empty()
                    || unique.len() != targets.len()
                    || targets.len() > MAX_TEMPLATE_TARGETS
                    || *amount > 100_000
                    || placed.template.damage.is_none()
                    || extra_amount.is_some_and(|extra| {
                        extra > 100_000 || placed.template.extra_damage.is_none()
                    })
                    || !targets.iter().all(|t| rows.iter().any(|r| r.id == *t))
                    || self.areas.iter().any(|a| a.request.id == *id)
                {
                    return Err(Rejection::InvalidInput);
                }
                self.areas.push(QueuedArea {
                    member: placed.member,
                    spell: placed.template.spell.clone(),
                    request: AreaRequest {
                        id: *id,
                        template: *template,
                        amount: *amount,
                        targets: targets.clone(),
                        extra_amount: *extra_amount,
                    },
                    damage_type: placed.template.damage_type.clone(),
                    extra: extra_amount
                        .zip(placed.template.extra_damage_type.clone())
                        .map(|(amount, damage_type)| DamagePart {
                            amount,
                            damage_type,
                        }),
                    save: placed.template.save.clone(),
                    round: self.position.round,
                    results: None,
                    by: None,
                    dm: false,
                    nonmagical: false,
                    settled: Vec::new(),
                });
            }
            Edit::CallReaction { call } if self.running => {
                let unique: BTreeSet<Uuid> = call.recipients.iter().copied().collect();
                let members: BTreeSet<Uuid> = rows.iter().filter_map(Row::player).collect();
                if call.recipients.is_empty()
                    || unique.len() != call.recipients.len()
                    || call.recipients.len() > MAX_CALL_RECIPIENTS
                    || !unique.is_subset(&members)
                    || !short_text(&call.detail)
                    || !rows.iter().any(|r| r.id == call.source)
                    || self.calls.iter().any(|c| c.call.id == call.id)
                {
                    return Err(Rejection::InvalidInput);
                }
                if self.calls.len() >= MAX_CALLS {
                    self.calls.remove(0);
                }
                let mut call = call.clone();
                call.detail = call.detail.trim().to_string();
                self.calls.push(ReactionCall {
                    call,
                    round: self.position.round,
                    answers: BTreeMap::new(),
                });
            }
            Edit::AnswerCall { id, answer } => {
                let call = self
                    .calls
                    .iter_mut()
                    .find(|c| c.call.id == *id && c.call.recipients.contains(&actor))
                    .ok_or(Rejection::StaleWindow)?;
                if !short_text(&answer.note)
                    || (answer.reacted && answer.unable.is_some())
                    || call.answers.contains_key(&actor)
                {
                    return Err(Rejection::InvalidInput);
                }
                let mut answer = answer.clone();
                answer.note = answer.note.trim().to_string();
                call.answers.insert(actor, answer.clone());
                if answer.reacted
                    && let Some(by) = player_row(rows, actor).and_then(|row| named(rows, row))
                {
                    let note = if answer.note.is_empty() {
                        "Reaction".to_string()
                    } else {
                        answer.note
                    };
                    push_log(
                        &mut self.log,
                        self.position.round,
                        LogEvent::Reaction { by, note },
                    );
                }
            }
            Edit::DismissCall { id } => {
                let before = self.calls.len();
                self.calls.retain(|c| c.call.id != *id);
                if self.calls.len() == before {
                    return Err(Rejection::InvalidInput);
                }
            }
            Edit::Cast { spell } if self.running => {
                if !label(spell) || spell.chars().count() > 80 {
                    return Err(Rejection::InvalidInput);
                }
                let by = player_row(rows, actor)
                    .and_then(|row| named(rows, row))
                    .ok_or(Rejection::InvalidInput)?;
                push_log(
                    &mut self.log,
                    self.position.round,
                    LogEvent::Spell {
                        by,
                        spell: spell.trim().to_string(),
                    },
                );
            }
            Edit::LogHp { healing, amount } if self.running => {
                if !(1..=1_000_000).contains(amount) {
                    return Err(Rejection::InvalidInput);
                }
                let own = player_row(rows, actor).ok_or(Rejection::InvalidInput)?;
                let to = named(rows, own).ok_or(Rejection::InvalidInput)?;
                let by = turn_source(rows, self.position.current, own, *healing);
                let event = if *healing {
                    LogEvent::Heal {
                        by,
                        to,
                        amount: *amount,
                        what: None,
                        temp: false,
                    }
                } else {
                    LogEvent::Damage {
                        by,
                        to,
                        amount: *amount,
                        what: None,
                    }
                };
                push_log(&mut self.log, self.position.round, event);
            }
            Edit::ClearLog => self.log.clear(),
            Edit::AddTimer { id, timer } => {
                if !valid_timer(timer)
                    || timer.remaining == 0
                    || timer
                        .anchor
                        .is_some_and(|a| !rows.iter().any(|r| r.id == a))
                {
                    return Err(Rejection::InvalidInput);
                }
                let row = rows
                    .iter_mut()
                    .find(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                let Participant::Enemy(enemy) = &mut row.actor else {
                    return Err(Rejection::InvalidInput);
                };
                let mut timer = timer.clone();
                timer.name = timer.name.trim().to_string();
                if timer.anchor == Some(*id) {
                    timer.anchor = None;
                }
                if let Some(old) = enemy.timers.iter_mut().find(|t| t.id == timer.id) {
                    *old = timer;
                } else if enemy.timers.len() >= MAX_TIMERS {
                    return Err(Rejection::InvalidInput);
                } else {
                    enemy.timers.push(timer);
                }
            }
            Edit::RemoveTimer { id, timer } => {
                let row = rows
                    .iter_mut()
                    .find(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                let Participant::Enemy(enemy) = &mut row.actor else {
                    return Err(Rejection::InvalidInput);
                };
                let before = enemy.timers.len();
                enemy.timers.retain(|t| t.id != *timer);
                if enemy.timers.len() == before {
                    return Err(Rejection::InvalidInput);
                }
            }
            Edit::DismissArea { id } => {
                let before = self.areas.len();
                self.areas
                    .retain(|a| a.request.id != *id || a.results.is_some());
                if self.areas.len() == before {
                    return Err(Rejection::InvalidInput);
                }
            }
            Edit::ConfirmTemplate { id, targets } => {
                let unique: BTreeSet<Uuid> = targets.iter().copied().collect();
                if unique.len() != targets.len()
                    || targets.len() > MAX_TEMPLATE_TARGETS
                    || !targets.iter().all(|t| rows.iter().any(|r| r.id == *t))
                {
                    return Err(Rejection::InvalidInput);
                }
                let placed = self
                    .templates
                    .iter_mut()
                    .find(|t| t.member == actor && t.template.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                placed.confirmed = Some(targets.clone());
            }
            Edit::ClearTemplate { id } => {
                self.templates
                    .retain(|t| !(t.member == actor && t.template.id == *id));
            }
            Edit::Enemy {
                id,
                score,
                enemy,
                source,
            } => {
                if !valid_enemy(enemy) {
                    return Err(Rejection::InvalidInput);
                }
                let added = rows.len();
                if let Some(id) = id {
                    // Without a named source, HP changes go to whoever's turn it is (R94).
                    let healing = rows.iter().find(|r| r.id == *id).is_some_and(|r| {
                        matches!(&r.actor, Participant::Enemy(e) if matches!((e.hp, enemy.hp), (Some(b), Some(a)) if a > b))
                    });
                    let by = match source {
                        Some(s) => named(rows, *s),
                        None if self.running => {
                            turn_source(rows, self.position.current, *id, healing)
                        }
                        None => None,
                    };
                    let old_hp = rows
                        .iter()
                        .find(|r| r.id == *id)
                        .and_then(|r| match &r.actor {
                            Participant::Enemy(e) => e.hp,
                            _ => None,
                        });
                    let row = rows
                        .iter_mut()
                        .find(|r| r.id == *id && r.member().is_none())
                        .ok_or(Rejection::InvalidInput)?;
                    let Participant::Enemy(previous) = &row.actor else {
                        return Err(Rejection::InvalidInput);
                    };
                    row.score = *score;
                    let mut updated = enemy.clone();
                    updated.template = previous.template.clone();
                    updated.timers = previous.timers.clone();
                    row.actor = Participant::Enemy(updated);
                    if let (Some(before), Some(after)) = (old_hp, enemy.hp)
                        && after < before
                        && let Some(to) = named(rows, *id)
                    {
                        let round = self.position.round;
                        push_log(
                            &mut self.log,
                            round,
                            LogEvent::Damage {
                                by: by.clone(),
                                to: to.clone(),
                                amount: before - after,
                                what: None,
                            },
                        );
                        if after == 0 {
                            push_log(&mut self.log, round, LogEvent::Down { who: to, by });
                        }
                    } else if let (Some(before), Some(after)) = (old_hp, enemy.hp)
                        && after > before
                        && let Some(to) = named(rows, *id)
                    {
                        push_log(
                            &mut self.log,
                            self.position.round,
                            LogEvent::Heal {
                                by,
                                to,
                                amount: after - before,
                                what: None,
                                temp: false,
                            },
                        );
                    }
                } else {
                    rows.push(Row {
                        id: Uuid::new_v4(),
                        score: *score,
                        actor: Participant::Enemy(Enemy {
                            template: None,
                            timers: vec![],
                            ..enemy.clone()
                        }),
                        actions: Actions::default(),
                    });
                    number_duplicates(rows, added);
                }
            }
            Edit::AddMonsters {
                template,
                count,
                score,
                alias,
                roll_hp,
                lair,
            } => {
                let added = rows.len();
                let new = monster_rows(template, *count, *score, alias.as_deref(), *roll_hp)?;
                let owner = new.first().map(|r| r.id);
                rows.extend(new);
                number_duplicates(rows, added);
                if *lair {
                    rows.push(lair_row(Lair::from_template(template, owner)));
                }
            }
            Edit::AddLair { owner } => {
                let lair = match owner {
                    Some(owner) => {
                        let row = rows
                            .iter()
                            .find(|r| r.id == *owner)
                            .ok_or(Rejection::InvalidInput)?;
                        let Participant::Enemy(enemy) = &row.actor else {
                            return Err(Rejection::InvalidInput);
                        };
                        let taken = rows.iter().any(
                            |r| matches!(&r.actor, Participant::Lair(l) if l.owner == Some(*owner)),
                        );
                        if taken {
                            return Err(Rejection::InvalidInput);
                        }
                        match &enemy.template {
                            Some(template) => Lair::from_template(template, Some(*owner)),
                            None => Lair {
                                name: lair_label(name_stem(&enemy.name).0),
                                owner: Some(*owner),
                                preamble: None,
                                actions: vec![],
                                used: vec![],
                            },
                        }
                    }
                    None => Lair {
                        name: "Lair".into(),
                        owner: None,
                        preamble: None,
                        actions: vec![],
                        used: vec![],
                    },
                };
                if rows.len() >= MAX_IMPORT_ROWS {
                    return Err(Rejection::InvalidInput);
                }
                rows.push(lair_row(lair));
            }
            Edit::LairAction { id, action } => {
                let action = action.trim();
                if !action.is_empty() && !label(action) {
                    return Err(Rejection::InvalidInput);
                }
                let round = self.position.round;
                let by = named(rows, *id);
                let row = rows
                    .iter_mut()
                    .find(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                let Participant::Lair(lair) = &mut row.actor else {
                    return Err(Rejection::InvalidInput);
                };
                lair.used.retain(|u| u.round != round);
                // A changed pick replaces this round's log line rather than adding another.
                if let Some(at) = self.log.iter().rposition(|entry| {
                    entry.round == round
                        && matches!(&entry.event, LogEvent::Lair { by, .. } if by.id == *id)
                }) {
                    self.log.remove(at);
                }
                if !action.is_empty() {
                    lair.used.push(LairUse {
                        round,
                        action: action.to_string(),
                    });
                    if lair.used.len() > MAX_LAIR_USES {
                        lair.used.remove(0);
                    }
                    if self.running
                        && let Some(by) = by
                    {
                        push_log(
                            &mut self.log,
                            round,
                            LogEvent::Lair {
                                by,
                                action: action.to_string(),
                            },
                        );
                    }
                }
            }
            Edit::Duplicate { id } => {
                let mut row = rows
                    .iter()
                    .find(|r| r.id == *id && matches!(r.actor, Participant::Enemy(_)))
                    .cloned()
                    .ok_or(Rejection::InvalidInput)?;
                row.id = Uuid::new_v4();
                row.actions.duplicate();
                rows.push(row);
                let added = rows.len() - 1;
                number_duplicates(rows, added);
            }
            Edit::MonsterAction { id, action } => {
                let targets = rows
                    .iter()
                    .map(|row| (row.id, row.player()))
                    .chain(players.keys().map(|&member| (member, Some(member))))
                    .collect();
                let row = rows
                    .iter_mut()
                    .find(|row| row.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                let Participant::Enemy(enemy) = &row.actor else {
                    return Err(Rejection::InvalidInput);
                };
                row.actions.edit(
                    enemy.template.as_deref(),
                    action,
                    self.position.round,
                    self.running && self.position.current == Some(*id),
                    &targets,
                )?;
            }
            Edit::Remove { id } => {
                let row = rows
                    .iter()
                    .find(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                match &row.actor {
                    // The DM takes a player out of this encounter, with their companions. They
                    // can rejoin by submitting initiative from their sheet.
                    Participant::Player { member, .. } => {
                        let member = *member;
                        rows.retain(|r| r.member() != Some(member));
                    }
                    // R111: its lair goes with it.
                    Participant::Enemy(_) => rows.retain(|r| {
                        r.id != *id
                            && !matches!(&r.actor, Participant::Lair(l) if l.owner == Some(*id))
                    }),
                    Participant::Lair(_) => rows.retain(|r| r.id != *id),
                    Participant::Companion { .. } => return Err(Rejection::InvalidInput),
                }
            }
            Edit::Reveal { id, revealed } => {
                let row = rows
                    .iter_mut()
                    .find(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                let Participant::Enemy(e) = &mut row.actor else {
                    return Err(Rejection::InvalidInput);
                };
                if *revealed && !label(&e.alias) {
                    return Err(Rejection::InvalidInput);
                }
                e.revealed = *revealed;
            }
            Edit::Group { id } => {
                let row = rows
                    .iter()
                    .find(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                let Participant::Enemy(e) = &row.actor else {
                    return Err(Rejection::InvalidInput);
                };
                let (enemy, score) = (e.clone(), row.score);
                for r in rows {
                    if let Participant::Enemy(other) = &r.actor {
                        let matches = match (&enemy.template, &other.template) {
                            (Some(a), Some(b)) => a.same_template(b),
                            // Numbered copies (Bandit 1, Bandit 2) group together.
                            (None, None) => name_stem(&enemy.name).0 == name_stem(&other.name).0,
                            _ => false,
                        };
                        if matches {
                            r.score = score;
                        }
                    }
                }
            }
            Edit::MoveUp { id } => {
                let i = rows
                    .iter()
                    .position(|r| r.id == *id)
                    .ok_or(Rejection::InvalidInput)?;
                if i == 0 || rows[i - 1].score != rows[i].score {
                    return Err(Rejection::InvalidInput);
                }
                rows.swap(i - 1, i);
            }
            Edit::Correct { id } if self.running && rows.iter().any(|r| r.id == *id) => {
                self.position.current = Some(*id)
            }
            Edit::Start if !self.running && !rows.is_empty() => {
                self.running = true;
                if std::mem::take(&mut self.ended) {
                    self.position.round = 1;
                    self.position.current = None;
                }
                phase = if self.position.current.is_some() {
                    Phase::Position
                } else {
                    Phase::Enter
                };
            }
            Edit::End if self.running => {
                self.running = false;
                self.ended = true;
                phase = Phase::Exit;
            }
            Edit::Seat { member, score } => {
                let name = players.get(member).ok_or(Rejection::InvalidInput)?;
                if let Some(row) = rows.iter_mut().find(|r| r.player() == Some(*member)) {
                    row.score = *score;
                } else {
                    rows.push(Row {
                        id: Uuid::new_v4(),
                        score: *score,
                        actor: Participant::Player {
                            member: *member,
                            name: name.clone(),
                            companions: vec![],
                        },
                        actions: Actions::default(),
                    });
                }
            }
            Edit::Next | Edit::EndTurn { .. } if self.running && !rows.is_empty() => {
                if let Edit::EndTurn { id } = &cmd.edit {
                    let own = rows
                        .iter()
                        .find(|r| Some(r.id) == self.position.current)
                        .is_some_and(|r| r.id == *id && r.member() == Some(actor));
                    if !own {
                        return Err(Rejection::Forbidden);
                    }
                }
                let i = rows
                    .iter()
                    .position(|r| Some(r.id) == self.position.current)
                    .ok_or(Rejection::InvalidTransition)?;
                let (to, wrapped) = next_turn(rows, i);
                wrap = wrapped;
                if wrap {
                    self.position.round = self
                        .position
                        .round
                        .checked_add(1)
                        .ok_or(Rejection::InvalidInput)?;
                }
                self.position.current = Some(rows[to].id);
                phase = Phase::Step;
            }
            Edit::Advance {
                amount,
                rounds: as_rounds,
            } if self.running && *amount > 0 => {
                phase = Phase::Time;
                if *as_rounds {
                    rounds = *amount;
                    seconds = rounds.checked_mul(6).ok_or(Rejection::InvalidInput)?;
                } else {
                    seconds = *amount;
                }
            }
            Edit::Save {
                name,
                enemies_only,
                spots,
            } if label(name) => {
                if spots.len() > MAX_IMPORT_ROWS || !spots.values().all(MapSpot::valid) {
                    return Err(Rejection::InvalidInput);
                }
                if !self.saves.contains_key(name) && self.saves.len() >= MAX_SAVES {
                    return Err(Rejection::InvalidInput);
                }
                let mut saved = self.position.clone();
                if *enemies_only {
                    // A prepared fight (R109): the enemies as they are now, ready for a new
                    // fight. Players and their companions are never saved.
                    saved.rows.retain(|r| {
                        matches!(r.actor, Participant::Enemy(_) | Participant::Lair(_))
                    });
                    for row in &mut saved.rows {
                        if let Participant::Lair(lair) = &mut row.actor {
                            lair.used.clear();
                        }
                    }
                    if !saved
                        .rows
                        .iter()
                        .any(|r| matches!(r.actor, Participant::Enemy(_)))
                    {
                        return Err(Rejection::InvalidInput);
                    }
                    for row in &mut saved.rows {
                        row.actions = Actions::default();
                    }
                    saved.round = 1;
                    saved.current = None;
                }
                saved
                    .spots
                    .extend(spots.iter().map(|(id, spot)| (*id, spot.clone())));
                let enemies: BTreeSet<Uuid> = saved
                    .rows
                    .iter()
                    .filter(|r| matches!(r.actor, Participant::Enemy(_)))
                    .map(|r| r.id)
                    .collect();
                saved.spots.retain(|id, _| enemies.contains(id));
                self.saves.insert(name.clone(), saved);
            }
            Edit::Load { name } => {
                let mut saved = self
                    .saves
                    .get(name)
                    .cloned()
                    .ok_or(Rejection::InvalidInput)?;
                let prepared = saved.rows.iter().all(|r| r.member().is_none());
                if self.running && !prepared {
                    return Err(Rejection::InvalidTransition);
                }
                if prepared {
                    // New row IDs each time, so a fight can be loaded twice and the map places
                    // fresh tokens (R109). Timers anchored to a saved row follow it.
                    let fresh: BTreeMap<Uuid, Uuid> =
                        saved.rows.iter().map(|r| (r.id, Uuid::new_v4())).collect();
                    for row in &mut saved.rows {
                        row.id = fresh[&row.id];
                        if let Participant::Enemy(enemy) = &mut row.actor {
                            for timer in &mut enemy.timers {
                                if let Some(anchor) = timer.anchor.and_then(|a| fresh.get(&a)) {
                                    timer.anchor = Some(*anchor);
                                }
                            }
                        }
                        if let Participant::Lair(lair) = &mut row.actor {
                            lair.owner = lair.owner.and_then(|o| fresh.get(&o).copied());
                        }
                    }
                    saved.spots = std::mem::take(&mut saved.spots)
                        .into_iter()
                        .filter_map(|(id, spot)| Some((*fresh.get(&id)?, spot)))
                        .collect();
                }
                if self.running {
                    // Reinforcements: the saved enemies join the running fight by their scores.
                    if rows.len() + saved.rows.len() > MAX_IMPORT_ROWS {
                        return Err(Rejection::InvalidInput);
                    }
                    let start = rows.len();
                    rows.extend(saved.rows);
                    number_duplicates(rows, start);
                    self.position.spots.extend(saved.spots);
                } else {
                    // A prepared fight has no players: keep the ones already in the order (R95).
                    if prepared {
                        let keep = self.position.rows.iter().filter(|r| r.member().is_some());
                        saved.rows.extend(keep.cloned());
                    }
                    self.position = saved;
                }
            }
            Edit::Prepare {
                name,
                template,
                count,
                score,
                alias,
                roll_hp,
                lair,
            } if label(name) => {
                let mut added = monster_rows(template, *count, *score, alias.as_deref(), *roll_hp)?;
                if *lair {
                    let owner = added.first().map(|r| r.id);
                    added.push(lair_row(Lair::from_template(template, owner)));
                }
                if !self.saves.contains_key(name) && self.saves.len() >= MAX_SAVES {
                    return Err(Rejection::InvalidInput);
                }
                let fight = self.saves.entry(name.clone()).or_insert_with(|| Position {
                    rows: vec![],
                    round: 1,
                    current: None,
                    spots: BTreeMap::new(),
                });
                if fight.rows.len() + added.len() > MAX_IMPORT_ROWS {
                    return Err(Rejection::InvalidInput);
                }
                let start = fight.rows.len();
                fight.rows.extend(added);
                number_duplicates(&mut fight.rows, start);
                fight.rows.sort_by(turn_order);
            }
            Edit::Forget { name } => {
                self.saves.remove(name).ok_or(Rejection::InvalidInput)?;
            }
            Edit::Import { encounter, seats } if !self.running => {
                self.position = encounter.position(seats, players)?;
                self.id = Uuid::new_v4();
            }
            Edit::New if !self.running => {
                self.id = Uuid::new_v4();
                self.position = Position {
                    rows: vec![],
                    round: 1,
                    current: None,
                    spots: BTreeMap::new(),
                };
            }
            _ => return Err(Rejection::InvalidTransition),
        }
        self.position.rows.sort_by(turn_order);
        let present: BTreeSet<Uuid> = self.position.rows.iter().map(|r| r.id).collect();
        self.position.spots.retain(|id, _| present.contains(id));
        if self.current().is_none() {
            self.position.current = if self.running {
                self.position.rows.first().map(|r| r.id)
            } else {
                None
            };
        }
        if self.position.rows.is_empty() {
            self.running = false;
        }
        for row in &mut self.position.rows {
            if let Participant::Enemy(enemy) = &row.actor {
                let template = enemy.template.as_deref();
                if phase == Phase::Step && previous.as_ref().is_some_and(|old| old.id == row.id) {
                    row.actions.boundary(template, Reset::End);
                }
                if wrap || rounds > 0 {
                    row.actions.boundary(template, Reset::Round);
                }
                if matches!(phase, Phase::Enter | Phase::Step)
                    && self.position.current == Some(row.id)
                {
                    row.actions.boundary(template, Reset::Start);
                }
            }
        }
        // Timed enemy conditions count the turn boundaries of their anchor row (the enemy itself
        // unless the DM picked another), and every round of advanced time.
        let ended = (phase == Phase::Step)
            .then(|| previous.as_ref().map(|r| r.id))
            .flatten();
        let started = matches!(phase, Phase::Enter | Phase::Step)
            .then_some(self.position.current)
            .flatten();
        let ids: BTreeSet<Uuid> = self.position.rows.iter().map(|r| r.id).collect();
        for row in &mut self.position.rows {
            let own = row.id;
            if let Participant::Enemy(enemy) = &mut row.actor {
                for timer in &mut enemy.timers {
                    let anchor = timer.anchor.filter(|a| ids.contains(a)).unwrap_or(own);
                    let edge = match timer.ends {
                        TurnEdge::Start => started,
                        TurnEdge::End => ended,
                    };
                    let mut spent = rounds;
                    if edge == Some(anchor) {
                        spent = spent.saturating_add(1);
                    }
                    timer.remaining = timer.remaining.saturating_sub(spent);
                }
            }
        }
        // Templates follow their caster: they go when the caster's row goes, when the
        // encounter ends, and, for instantaneous spells, when the caster's turn ends.
        let casters: BTreeSet<Uuid> = self.position.rows.iter().filter_map(Row::player).collect();
        let ended_turn = (phase == Phase::Step)
            .then(|| previous.as_ref().and_then(Row::player))
            .flatten();
        let stopped = was_running && !self.running;
        if matches!(cmd.edit, Edit::New | Edit::Import { .. })
            || (matches!(cmd.edit, Edit::Load { .. }) && !was_running)
        {
            self.areas.clear();
            self.log.clear();
            self.ended = false;
        }
        // A fresh start (not a resume) begins a new fight log.
        if phase == Phase::Enter && !was_running {
            self.log.clear();
        }
        // Reaction calls are about the moment: they go when the turn moves on or the fight stops.
        if phase == Phase::Step || !self.running {
            self.calls.clear();
        }
        self.templates.retain(|t| {
            casters.contains(&t.member)
                && !stopped
                && !(t.template.lasts == Lasting::Turn && ended_turn == Some(t.member))
        });
        // A cast only feeds the fight log, which nobody sees until the fight ends. Leaving the
        // revision alone keeps the DM's next click from colliding with every player's casts.
        if !matches!(cmd.edit, Edit::Cast { .. } | Edit::LogHp { .. }) {
            self.revision += 1;
        }
        let after = self.members();
        let mut deliveries = vec![];
        for member in before.union(&after).copied() {
            let old = was_running && before.contains(&member);
            let new = self.running && after.contains(&member);
            if !old && !new {
                continue;
            }
            let event_phase = if !new {
                Phase::Exit
            } else if !old && (phase != Phase::Position || was_running) {
                Phase::Enter
            } else {
                phase.clone()
            };
            let to = self.current().map(|r| r.key(member));
            let from = previous.as_ref().map(|r| r.key(member));
            let separate = self.separate(member);
            if old
                && new
                && event_phase == Phase::Position
                && to == from
                && (member != actor || separate == old_separate)
            {
                continue;
            }
            deliveries.push((
                member,
                Event::Clock {
                    tick: Clock {
                        encounter_id: self.id,
                        phase: event_phase,
                        round: self.position.round,
                        from,
                        to,
                        wrap,
                        seconds,
                        rounds,
                        separate,
                    },
                },
            ));
        }
        Ok(deliveries)
    }
}

#[cfg(test)]
mod hit_dice_tests {
    use super::roll_hit_dice;

    #[test]
    fn hit_dice_formulas_roll_or_fall_back() {
        let max = |sides| sides;
        assert_eq!(roll_hit_dice("7d8 + 14", max), Some(70));
        assert_eq!(roll_hit_dice("2d6-1", |_| 1), Some(1));
        assert_eq!(roll_hit_dice("2d6 − 1", |_| 3), Some(5));
        assert_eq!(roll_hit_dice("4d10", max), Some(40));
        assert_eq!(roll_hit_dice("1d4-5", |_| 1), Some(1), "never below 1 HP");
        for bad in ["", "11", "d8", "2d", "2d8+x", "2d8+1d4", "500d8", "2d1"] {
            assert_eq!(roll_hit_dice(bad, max), None, "{bad}");
        }
    }
}
