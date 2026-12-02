//! R108: serves the bundled SRD rules database to the DM dashboard, which (unlike the player
//! sheet) does not embed it. Same capability and `null` origin checks as the other local routes.
use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};

use super::Local;

const RULES_DB: &[u8] = include_bytes!("../../../content/rules/srd-rules.json");

pub(super) fn routes() -> Router<Local> {
    Router::new().route("/{cap}/rules/{action}", post(request).options(request))
}

async fn request(
    State(local): State<Local>,
    Path((cap, action)): Path<(String, String)>,
    headers: HeaderMap,
    method: Method,
) -> Response {
    use std::sync::atomic::Ordering;
    if cap != local.cap
        || headers.get("origin").and_then(|v| v.to_str().ok()) != Some("null")
        || local.detached.load(Ordering::Relaxed)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = if method == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else if action == "db" {
        ([(header::CONTENT_TYPE, "application/json")], RULES_DB).into_response()
    } else {
        StatusCode::NOT_FOUND.into_response()
    };
    super::local_headers(&mut response);
    response
}
