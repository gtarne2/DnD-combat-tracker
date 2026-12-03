//! Owlbear Rodeo bridge listener for the DM helper (stage O1).
//!
//! A second loopback listener, separate from the sheet capability, serves the bridge page
//! and a small token-gated API. See `aurora_combat_tracker::owlbear` for the reasoning and
//! the pairing rules. It never binds to a LAN address.
use aurora_combat_tracker::owlbear::{self, Pairing};
use aurora_combat_tracker::party::{InsideReport, Principal, RoomService, SpotReport};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    net::Ipv4Addr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

use super::{Error, lan, vault};

#[derive(Clone)]
pub struct Link {
    pub port: u16,
    pairing: Arc<Mutex<Pairing>>,
    host: lan::Shared,
    room: Uuid,
    /// Saved session tokens (R93), protected like the party bindings: DPAPI on Windows, a
    /// file only this user can read elsewhere. A restarted helper keeps the extension paired.
    store: PathBuf,
    /// The row last selected on the map or on the dashboard (R95). Each side follows the
    /// other's changes by `seq` and ignores its own, so the two never chase each other.
    selection: Arc<Mutex<Selection>>,
    /// HP on tokens (R98), set in the DM dashboard's Settings and passed to the extension
    /// with the table. `None` until the dashboard sends them, so the extension keeps its own.
    markers: Arc<Mutex<Option<TokenMarkers>>>,
}

/// Which optional HP markers Owlbear tokens show. Neither shows a number. The projector
/// moments (R113) are on unless the DM turns them off: `kill_moments` flashes a felled enemy's
/// token and names who felled it on the turn bar, `victory` puts Victory on the turn bar when
/// the last enemy falls, and `dying_pulse` makes a dying player's token beat.
#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize, Deserialize)]
pub struct TokenMarkers {
    #[serde(default)]
    pub bloodied: bool,
    #[serde(default)]
    pub hp_bars: bool,
    #[serde(default = "on")]
    pub kill_moments: bool,
    #[serde(default = "on")]
    pub victory: bool,
    #[serde(default = "on")]
    pub dying_pulse: bool,
}

fn on() -> bool {
    true
}

impl Default for TokenMarkers {
    fn default() -> Self {
        Self {
            bloodied: false,
            hp_bars: false,
            kill_moments: true,
            victory: true,
            dying_pulse: true,
        }
    }
}

#[derive(Default, Clone, serde::Serialize)]
struct Selection {
    row: Option<Uuid>,
    seq: u64,
    by: &'static str,
}

#[derive(serde::Serialize, Deserialize)]
struct Saved {
    saved: u64,
    tokens: Vec<String>,
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn load_sessions(store: &PathBuf) -> Vec<String> {
    let Ok(bytes) = std::fs::read(store) else {
        return Vec::new();
    };
    let Ok(plain) = vault::protect(&bytes, false) else {
        return Vec::new();
    };
    match serde_json::from_slice::<Saved>(&plain) {
        Ok(saved) if unix_now().saturating_sub(saved.saved) < owlbear::SESSION_IDLE.as_secs() => {
            saved.tokens
        }
        _ => Vec::new(),
    }
}

impl Link {
    /// Save the sessions when they changed, or about hourly while an extension uses them.
    /// A failed write only means the next restart asks for a code again.
    fn persist(&self) {
        let now = Instant::now();
        let tokens = {
            let mut pairing = self.pairing.lock().unwrap();
            if !pairing.needs_save(now) {
                return;
            }
            pairing.saved(now);
            pairing.tokens()
        };
        let write = || -> Result<(), Error> {
            if tokens.is_empty() {
                if self.store.exists() {
                    std::fs::remove_file(&self.store)?;
                }
                return Ok(());
            }
            let plain = serde_json::to_vec(&Saved {
                saved: unix_now(),
                tokens,
            })?;
            std::fs::write(&self.store, vault::protect(&plain, true)?)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&self.store, std::fs::Permissions::from_mode(0o600))?;
            }
            Ok(())
        };
        let _ = write();
    }
    /// What the DM dashboard shows: the port, the current code and whether an extension is connected.
    pub fn status(&self) -> Value {
        let pairing = self.pairing.lock().unwrap();
        let now = Instant::now();
        json!({"port":self.port,"code":pairing.code(),"sessions":pairing.sessions(),
            "last_seen":pairing.last_seen(now),"markers":*self.markers.lock().unwrap()})
    }
    pub fn new_code(&self) -> Value {
        self.pairing.lock().unwrap().new_code();
        self.status()
    }
    /// The latest map or dashboard selection, for the dashboard's state.
    pub fn selection(&self) -> Value {
        json!(*self.selection.lock().unwrap())
    }
    /// Record a selection made on one side.
    fn select(&self, row: Option<Uuid>, by: &'static str) -> Value {
        let mut selection = self.selection.lock().unwrap();
        if selection.row != row || selection.by != by {
            selection.row = row;
            selection.seq += 1;
            selection.by = by;
        }
        json!(*selection)
    }
    /// The HP-on-tokens choice the dashboard last sent, for its own state check.
    pub fn markers(&self) -> Value {
        json!(*self.markers.lock().unwrap())
    }
    /// The dashboard's Settings changed (or it just opened): the extension follows on its next poll.
    pub fn set_markers(&self, markers: TokenMarkers) -> Value {
        *self.markers.lock().unwrap() = Some(markers);
        self.markers()
    }
    /// The dashboard selected a row: the extension selects its token.
    pub fn dashboard_select(&self, row: Option<Uuid>) -> Value {
        self.select(row, "dashboard")
    }
    pub fn disconnect(&self) -> Value {
        self.pairing.lock().unwrap().revoke_all();
        self.persist();
        self.status()
    }
}

/// Bind the bridge on 127.0.0.1, preferring the well-known port, and serve it in the background.
pub async fn start(host: lan::Shared, room: Uuid, store: PathBuf) -> Result<Link, Error> {
    let listener =
        match tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, owlbear::PREFERRED_PORT)).await {
            Ok(listener) => listener,
            Err(_) => tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?,
        };
    let mut pairing = Pairing::new();
    pairing.restore(load_sessions(&store), Instant::now());
    let link = Link {
        port: listener.local_addr()?.port(),
        pairing: Arc::new(Mutex::new(pairing)),
        host,
        room,
        store,
        selection: Arc::default(),
        markers: Arc::default(),
    };
    let app = Router::new()
        .route("/obr/bridge", get(bridge))
        .route("/obr/api/{action}", post(api))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(link.clone());
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(link)
}

fn hardened(mut response: Response) -> Response {
    for (key, value) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
        (
            "content-security-policy",
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        ),
    ] {
        response.headers_mut().insert(key, value.parse().unwrap());
    }
    response
}

fn header_text<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

fn refuse(status: StatusCode, message: &str) -> Response {
    hardened((status, Json(json!({"error": message}))).into_response())
}

async fn bridge(State(link): State<Link>, headers: HeaderMap) -> Response {
    if !owlbear::host_allowed(header_text(&headers, header::HOST), link.port) {
        return refuse(StatusCode::FORBIDDEN, "Open the bridge at 127.0.0.1.");
    }
    hardened(
        (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            owlbear::bridge_page(),
        )
            .into_response(),
    )
}

#[derive(Deserialize)]
struct ApiRequest {
    #[serde(default)]
    token: String,
    #[serde(default)]
    code: String,
    #[serde(default)]
    reports: Vec<InsideReport>,
    #[serde(default)]
    spots: Vec<SpotReport>,
    #[serde(default)]
    row: Option<Uuid>,
    #[serde(default)]
    amount: u32,
    #[serde(default)]
    healing: bool,
}

async fn api(
    State(link): State<Link>,
    Path(action): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !owlbear::host_allowed(header_text(&headers, header::HOST), link.port)
        || !owlbear::api_origin_allowed(header_text(&headers, header::ORIGIN), link.port)
    {
        return refuse(
            StatusCode::FORBIDDEN,
            "Requests must come from the bridge window.",
        );
    }
    let Ok(request) = serde_json::from_slice::<ApiRequest>(&body) else {
        return refuse(StatusCode::BAD_REQUEST, "Invalid request.");
    };
    let now = Instant::now();
    if action == "pair" {
        let result = link.pairing.lock().unwrap().pair(&request.code, now);
        link.persist();
        return match result {
            Ok(token) => {
                hardened(Json(json!({"token": token, "room_id": link.room})).into_response())
            }
            Err(error) => refuse(StatusCode::UNAUTHORIZED, &error.to_string()),
        };
    }
    let allowed = link.pairing.lock().unwrap().check(&request.token, now);
    link.persist();
    if !allowed {
        return refuse(
            StatusCode::UNAUTHORIZED,
            "Not paired. Enter the code from the DM dashboard.",
        );
    }
    let mut host = link.host.lock().await;
    let result = match action.as_str() {
        "status" => Ok(json!({"room_id": link.room, "role": "dm", "paired": true})),
        "table" => table(&host.service, link.room).map(|mut view| {
            view["selected"] = link.selection();
            view["markers"] = link.markers();
            view
        }),
        "select" => Ok(link.select(request.row, "map")),
        // R95: damage or healing from a token's right-click menu. Enemies change HP like the
        // dashboard's quick damage; players get an offer on their sheet.
        "hp" => match request.row {
            None => Err("Pick a linked token.".into()),
            Some(row) => host
                .service
                .map_hp(
                    Principal::LocalHost,
                    link.room,
                    row,
                    request.healing,
                    request.amount,
                )
                .map_err(Error::from)
                .and_then(|op| {
                    host.command(Principal::LocalHost, Uuid::new_v4(), op)
                        .map_err(Error::from)
                })
                .map(|_| json!({"ok": true})),
        },
        "inside" => host
            .service
            .report_inside(Principal::LocalHost, link.room, request.reports)
            .map(|()| json!({"ok": true}))
            .map_err(Error::from),
        // R109: where enemy tokens stand, so the dashboard can save them with a prepared fight.
        "spots" => host
            .service
            .report_spots(Principal::LocalHost, link.room, request.spots)
            .map(|()| json!({"ok": true}))
            .map_err(Error::from),
        _ => return refuse(StatusCode::NOT_FOUND, "Unknown request."),
    };
    match result {
        Ok(value) => hardened(Json(value).into_response()),
        Err(error) => refuse(StatusCode::CONFLICT, &error.to_string()),
    }
}

fn table(service: &RoomService, room: Uuid) -> Result<Value, Error> {
    Ok(service.table_view(Principal::LocalHost, room)?)
}
