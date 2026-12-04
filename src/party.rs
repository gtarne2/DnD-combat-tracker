//! Host-side room authority shared by the native party helper and protocol tests.
pub mod initiative;
pub mod interruptions;
mod model;
mod monster_actions;
mod store;
mod table;
pub mod wire;

use model::{ConnectionChange, Connections, Presence, Room};
use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fmt, path::Path};
use uuid::Uuid;
use wire::*;

/// Supplied by trusted native dispatch, never decoded from a peer's command.
/// Paired identifies a verified room/character binding; the ID is not a credential.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Principal {
    LocalHost,
    Paired(Uuid),
}

#[derive(Debug)]
pub enum PartyError {
    Rejected(Rejection),
    Schema(u32),
    Storage(rusqlite::Error),
    Encoding(serde_json::Error),
}

impl fmt::Display for PartyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Rejected(reason) => write!(f, "Party command rejected ({reason:?})"),
            Self::Schema(version) => write!(f, "Unsupported party database version {version}"),
            Self::Storage(error) => write!(f, "Party database error: {error}"),
            Self::Encoding(error) => write!(f, "Party record encoding error: {error}"),
        }
    }
}
impl std::error::Error for PartyError {}
impl From<Rejection> for PartyError {
    fn from(e: Rejection) -> Self {
        Self::Rejected(e)
    }
}
impl From<rusqlite::Error> for PartyError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Storage(e)
    }
}
impl From<serde_json::Error> for PartyError {
    fn from(e: serde_json::Error) -> Self {
        Self::Encoding(e)
    }
}

/// One service per host helper. Opening an existing DB starts with everyone offline.
pub struct RoomService {
    db: Connection,
    live: Connections,
    /// Rows the DM's tabletop reports inside each template, by room and template. Map positions
    /// change constantly, so these stay in memory and never enter the journal or revisions.
    inside: BTreeMap<Uuid, BTreeMap<Uuid, Vec<Uuid>>>,
    /// Where each enemy's token stands on the DM's tabletop, by room and row (R109). Like
    /// `inside`, memory only; the dashboard sends them along when it saves a prepared fight.
    spots: BTreeMap<Uuid, BTreeMap<Uuid, initiative::MapSpot>>,
}

/// One linked token's spot, from the DM's tabletop extension.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpotReport {
    pub row: Uuid,
    pub spot: initiative::MapSpot,
}

/// Rows a map template covers, from the DM's tabletop extension.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InsideReport {
    pub template: Uuid,
    pub rows: Vec<Uuid>,
}

/// Most templates one inside report may describe.
pub const MAX_INSIDE_REPORTS: usize = 64;
/// Most token spots one report may carry.
pub const MAX_SPOT_REPORTS: usize = 500;

impl RoomService {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, PartyError> {
        Ok(Self {
            db: store::open(path.as_ref())?,
            live: Connections::new(),
            inside: BTreeMap::new(),
            spots: BTreeMap::new(),
        })
    }

    pub fn execute(&mut self, principal: Principal, cmd: &Command) -> Result<Receipt, PartyError> {
        if cmd.version != VERSION {
            return Err(Rejection::UnsupportedVersion.into());
        }
        let request = serde_json::to_string(&cmd.command)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(result) = store::replay(&tx, cmd, principal, &request)? {
            return Ok(result?);
        }
        let result = match (&cmd.command, store::load(&tx, cmd.room_id)?) {
            (Operation::Create { .. }, _) if principal != Principal::LocalHost => {
                Err(Rejection::Forbidden)
            }
            (Operation::Create { .. }, Some(_)) => Err(Rejection::InvalidTransition),
            (Operation::Create { mode, name }, None) => Room::create(*mode, name),
            (_, Some(mut room)) => room
                .apply(principal, &cmd.command, cmd.room_id, &self.live)
                .map(|change| (room, change)),
            (_, None) => Err(Rejection::UnknownRoom),
        };
        let (outcome, connection) = match result {
            Ok((room, change)) => {
                store::save(&tx, cmd.room_id, &room, &change)?;
                (Ok(change.receipt), change.connection)
            }
            // A lease may lapse between a guest's last roster poll and its next
            // outbox send. Resume must be able to retry the same delivery ID.
            Err(Rejection::Disconnected)
                if matches!(
                    cmd.command,
                    Operation::Send { .. }
                        | Operation::EndGrant { .. }
                        | Operation::Initiative(_)
                        | Operation::WindowReply { .. }
                ) =>
            {
                return Err(Rejection::Disconnected.into());
            }
            Err(reason) => (Err(reason), ConnectionChange::None),
        };
        store::remember(&tx, cmd, principal, &request, &outcome)?;
        tx.commit()?;
        match connection {
            ConnectionChange::None => (),
            ConnectionChange::Online(id) => {
                // The token look outlives a reconnect, so the map keeps the player's portrait.
                let token = self
                    .live
                    .get(&(cmd.room_id, id))
                    .and_then(|p| p.token.clone());
                self.live.insert(
                    (cmd.room_id, id),
                    Presence {
                        online: true,
                        inspection: None,
                        publication_session: Uuid::new_v4(),
                        publication_revision: 0,
                        token,
                    },
                );
            }
            ConnectionChange::Offline(id) => {
                self.live.entry((cmd.room_id, id)).or_default().online = false
            }
            ConnectionChange::Leave(id) => {
                self.live.remove(&(cmd.room_id, id));
            }
            ConnectionChange::Close => self.live.retain(|(room, _), _| room != &cmd.room_id),
        }
        Ok(outcome?)
    }

    /// Replace the owner's DM projection. Never enters the command journal or event stream.
    pub fn publish(
        &mut self,
        principal: Principal,
        room_id: Uuid,
        publication: Publication,
    ) -> Result<(), PartyError> {
        self.publish_ordered(principal, room_id, publication, None)
    }

    pub fn publish_ordered(
        &mut self,
        principal: Principal,
        room_id: Uuid,
        publication: Publication,
        order: Option<(Uuid, u64)>,
    ) -> Result<(), PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        let id = room.active(principal)?;
        if room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        let presence = self
            .live
            .get_mut(&(room_id, id))
            .filter(|p| p.online)
            .ok_or(Rejection::Disconnected)?;
        if let Some((session, revision)) = order {
            if session != presence.publication_session {
                return Err(Rejection::Disconnected.into());
            }
            if revision <= presence.publication_revision {
                return Ok(());
            }
            presence.publication_revision = revision;
        }
        presence.inspection = match publication {
            Publication::PartyNameOnly => None,
            other => Some(other),
        };
        Ok(())
    }

    /// A connected player sets how their map token looks. Replaces the previous look.
    pub fn set_token_look(
        &mut self,
        principal: Principal,
        room_id: Uuid,
        look: TokenLook,
    ) -> Result<(), PartyError> {
        if !look.valid() {
            return Err(Rejection::InvalidInput.into());
        }
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        let id = room.active(principal)?;
        if room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        let presence = self
            .live
            .get_mut(&(room_id, id))
            .filter(|p| p.online)
            .ok_or(Rejection::Disconnected)?;
        presence.token = Some(look);
        Ok(())
    }

    /// R110: the portraits of the room's active members, for a player's turn list. Any active
    /// member may ask; the same pictures already go on the shared map.
    pub fn portraits(
        &self,
        principal: Principal,
        room_id: Uuid,
    ) -> Result<BTreeMap<Uuid, String>, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        room.active(principal)?;
        Ok(room
            .members
            .iter()
            .filter(|(_, m)| m.active)
            .filter_map(|(&id, _)| {
                let url = self.live.get(&(room_id, id))?.token.as_ref()?.portrait.clone()?;
                Some((id, url))
            })
            .collect())
    }

    /// Current display projection and one page of authorized events from the same DB snapshot.
    pub fn poll(
        &self,
        principal: Principal,
        room_id: Uuid,
        after: u64,
    ) -> Result<RoomView, PartyError> {
        let tx = self.db.unchecked_transaction()?;
        let room = store::load(&tx, room_id)?.ok_or(Rejection::UnknownRoom)?;
        let id = room.active(principal)?;
        if !self.live.get(&(room_id, id)).is_some_and(|p| p.online) {
            return Err(Rejection::Disconnected.into());
        }
        let dm = principal == Principal::LocalHost && room.mode == HostMode::Dm;
        let members = room
            .members
            .iter()
            .filter(|(_, m)| m.active)
            .map(|(&member_id, m)| {
                let presence = self.live.get(&(room_id, member_id));
                MemberView {
                    member_id,
                    name: m.name.clone(),
                    online: presence.is_some_and(|p| p.online),
                    inspection: if dm {
                        presence.and_then(|p| p.inspection.clone())
                    } else {
                        None
                    },
                    look: presence.and_then(|p| p.token.as_ref()).map(|look| TokenLook {
                        class: look.class.clone(),
                        portrait: if dm { look.portrait.clone() } else { None },
                    }),
                    portrait_tag: presence
                        .and_then(|p| p.token.as_ref())
                        .and_then(TokenLook::portrait_tag),
                }
            })
            .collect();
        let events = store::events(&tx, room_id, id, after)?;
        let cursor = events.last().map_or(after, |d| d.cursor);
        Ok(RoomView {
            version: VERSION,
            room_id,
            self_id: id,
            mode: room.mode,
            dm_id: if room.mode == HostMode::Dm {
                Some(room.identity(Principal::LocalHost)?)
            } else {
                None
            },
            members,
            publication_session: (room.mode == HostMode::Dm && !dm)
                .then(|| self.live[&(room_id, id)].publication_session),
            combat: (room.mode == HostMode::Dm).then(|| {
                let mut combat = room.combat(id, dm);
                self.add_inside(&room, room_id, dm, &mut combat);
                if dm {
                    let spots = self.spots.get(&room_id);
                    combat["spots"] = serde_json::json!(spots.cloned().unwrap_or_default());
                }
                combat
            }),
            encounter: room.encounter,
            offers: room.addressed_offers(id),
            questions: room.questions(id),
            announcements: room.announcements,
            events,
            cursor,
        })
    }

    /// DM-only, player-safe projection of the current encounter for a virtual tabletop link.
    /// See `initiative::Fight::table_view`.
    pub fn table_view(
        &self,
        principal: Principal,
        room_id: Uuid,
    ) -> Result<serde_json::Value, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        room.active(principal)?;
        if principal != Principal::LocalHost || room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        let mut encounter = room.fight.table_view();
        // Player tokens use the class and portrait each connected player's sheet sent.
        if let Some(rows) = encounter["rows"].as_array_mut() {
            for row in rows.iter_mut().filter(|row| row["kind"] == "player") {
                let look = row["member_id"]
                    .as_str()
                    .and_then(|id| id.parse::<Uuid>().ok())
                    .and_then(|member| self.live.get(&(room_id, member)))
                    .and_then(|presence| presence.token.as_ref());
                if let Some(look) = look {
                    row["look"] = serde_json::json!(look);
                }
                // R91: a shared HP fraction (rounded to a twentieth) for the optional ally HP bar.
                let vitals = row["member_id"]
                    .as_str()
                    .and_then(|id| id.parse::<Uuid>().ok())
                    .and_then(|member| self.live.get(&(room_id, member)))
                    .and_then(|presence| match presence.inspection.as_ref()? {
                        Publication::Vitals { vitals } => Some(vitals),
                        Publication::CharacterDetails { vitals, .. } => Some(vitals),
                        Publication::PartyNameOnly => None,
                    });
                if let Some((current, max)) =
                    vitals.and_then(|v| Some((v.current_hp?, v.max_hp.filter(|m| *m > 0)?)))
                {
                    let fraction =
                        (f64::from(current.min(max)) / f64::from(max) * 20.0).round() / 20.0;
                    row["hp_fraction"] = serde_json::json!(fraction);
                }
                if let Some(vitals) = vitals {
                    // R104: a player at 0 HP is down on the map, dying until stable or dead.
                    if vitals.current_hp == Some(0) {
                        let saves = vitals.death_saves.clone().unwrap_or_default();
                        row["down"] = serde_json::json!(true);
                        row["stable"] = serde_json::json!(saves.stable && !saves.dead);
                        row["dead"] = serde_json::json!(saves.dead);
                    }
                    // R104: the conditions the sheet shows, as token badges. Invisibility cast on
                    // a player reaches their sheet as an Invisible condition, so it shows here.
                    if !vitals.conditions.is_empty() {
                        row["conditions"] = serde_json::json!(vitals.conditions);
                    }
                }
            }
        }
        Ok(serde_json::json!({"room_id": room_id, "encounter": encounter}))
    }

    /// The command for damage or healing the DM gives a linked token on the map (R95): an
    /// enemy HP edit, or an offer to a player's sheet. The caller runs it like any DM command.
    pub fn map_hp(
        &self,
        principal: Principal,
        room_id: Uuid,
        row: Uuid,
        healing: bool,
        amount: u32,
    ) -> Result<Operation, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        room.active(principal)?;
        if principal != Principal::LocalHost || room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        Ok(match room.fight.map_hp(row, healing, amount)? {
            initiative::MapHp::Enemy(edit) => Operation::Initiative(edit),
            initiative::MapHp::Player(recipient) => {
                let amount = std::num::NonZeroU32::new(amount).ok_or(Rejection::InvalidInput)?;
                Operation::Send {
                    action_id: Uuid::new_v4(),
                    recipient,
                    source: "DM".into(),
                    effect: if healing {
                        Effect::Healing(amount)
                    } else {
                        Effect::Damage(amount)
                    },
                }
            }
        })
    }

    /// Replace the DM tabletop's record of who is inside each template. DM-only. Reports for
    /// templates that are gone are dropped, and rows that are not in the encounter are ignored.
    pub fn report_inside(
        &mut self,
        principal: Principal,
        room_id: Uuid,
        reports: Vec<InsideReport>,
    ) -> Result<(), PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        room.active(principal)?;
        if principal != Principal::LocalHost || room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        if reports.len() > MAX_INSIDE_REPORTS {
            return Err(Rejection::InvalidInput.into());
        }
        let templates = room.fight.template_ids();
        let mut inside = BTreeMap::new();
        for report in reports {
            if !templates.contains(&report.template) {
                continue;
            }
            let mut rows: Vec<Uuid> = report
                .rows
                .into_iter()
                .filter(|row| room.fight.has_row(*row))
                .collect();
            rows.sort();
            rows.dedup();
            inside.insert(report.template, rows);
        }
        self.inside.insert(room_id, inside);
        Ok(())
    }

    /// Replace the DM tabletop's record of where enemy tokens stand (R109). DM-only. Spots
    /// for rows that are not enemies in the encounter, or that look wrong, are dropped.
    pub fn report_spots(
        &mut self,
        principal: Principal,
        room_id: Uuid,
        reports: Vec<SpotReport>,
    ) -> Result<(), PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        room.active(principal)?;
        if principal != Principal::LocalHost || room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        if reports.len() > MAX_SPOT_REPORTS {
            return Err(Rejection::InvalidInput.into());
        }
        let spots = reports
            .into_iter()
            .filter(|r| r.spot.valid() && room.fight.has_enemy(r.row))
            .map(|r| (r.row, r.spot))
            .collect();
        self.spots.insert(room_id, spots);
        Ok(())
    }

    fn add_inside(&self, room: &Room, room_id: Uuid, dm: bool, combat: &mut serde_json::Value) {
        let Some(reports) = self.inside.get(&room_id) else {
            return;
        };
        let Some(templates) = combat["templates"].as_array_mut() else {
            return;
        };
        for template in templates {
            let Some(rows) = template["id"]
                .as_str()
                .and_then(|id| id.parse::<Uuid>().ok())
                .and_then(|id| reports.get(&id))
            else {
                continue;
            };
            let shown: Vec<&Uuid> = rows
                .iter()
                .filter(|row| dm || room.fight.shown_to_players(**row))
                .collect();
            template["inside"] = serde_json::json!(shown);
        }
    }

    /// DM-only portable copy of the current encounter position. See `initiative::PortableEncounter`.
    pub fn export_encounter(
        &self,
        principal: Principal,
        room_id: Uuid,
    ) -> Result<initiative::PortableEncounter, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        room.active(principal)?;
        if principal != Principal::LocalHost || room.mode != HostMode::Dm {
            return Err(Rejection::Forbidden.into());
        }
        Ok(room.fight.export())
    }

    pub fn check_window(
        &self,
        principal: Principal,
        room_id: Uuid,
        window: interruptions::WindowRef,
    ) -> Result<interruptions::QuestionView, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        Ok(room.check_window(room.identity(principal)?, window)?)
    }

    pub fn clock_page(
        &self,
        principal: Principal,
        room_id: Uuid,
        after: u64,
    ) -> Result<Vec<Delivery>, PartyError> {
        let id = self.member_id(principal, room_id)?;
        store::read_events(&self.db, room_id, id, after, true)
    }

    /// Restricted receipt recovery also works after leave or close, without restoring membership.
    pub fn reconcile(&self, principal: Principal, room_id: Uuid) -> Result<Vec<Offer>, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        Ok(room.addressed_offers(room.identity(principal)?))
    }

    pub fn member_id(&self, principal: Principal, room_id: Uuid) -> Result<Uuid, PartyError> {
        let room = store::load(&self.db, room_id)?.ok_or(Rejection::UnknownRoom)?;
        Ok(room.identity(principal)?)
    }
}
