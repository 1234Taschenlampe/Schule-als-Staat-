//! Isolated, anonymous examples of the guest ViSA administration list.
//! Status vocabulary follows v20/v21; nothing contacts mail or payment systems.

use super::{App, actor, denied, fail, page};
use axum::{
    Form, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use roth_bank::Role;
use serde::Deserialize;
use std::fmt::Write as _;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    PendingEmail,
    AwaitingPayment,
    PaidFixture,
    ApprovedFixture,
    RejectedFixture,
}
impl Status {
    fn label(self) -> &'static str {
        match self {
            Self::PendingEmail => "E-Mail-Bestätigung ausstehend",
            Self::AwaitingPayment => "Zahlungsbestätigung ausstehend",
            Self::PaidFixture => "Zahlung im Test bestätigt",
            Self::ApprovedFixture => "Im Test genehmigt",
            Self::RejectedFixture => "Im Test abgelehnt",
        }
    }
}

struct Application {
    id: u32,
    entry: &'static str,
    status: Status,
}
pub(super) struct Guests([Application; 3]);
impl Default for Guests {
    fn default() -> Self {
        Self([
            Application {
                id: 1,
                entry: "12.07.2027",
                status: Status::PendingEmail,
            },
            Application {
                id: 2,
                entry: "13.07.2027",
                status: Status::AwaitingPayment,
            },
            Application {
                id: 3,
                entry: "15.07.2027",
                status: Status::PaidFixture,
            },
        ])
    }
}

#[derive(Default, Deserialize)]
struct Filter {
    open: Option<bool>,
}
#[derive(Deserialize)]
struct Change {
    csrf: String,
    id: u32,
    decision: String,
}

pub(super) fn routes() -> Router<App> {
    Router::new().route("/admin/guest-visa", get(view).post(decide))
}

async fn view(
    State(app): State<App>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Response {
    let Some((_, session, _)) =
        actor(&app, &headers, None).filter(|(_, _, a)| a.role == Role::Admin)
    else {
        return denied();
    };
    let Some(guests) = app.guests.lock().ok() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Lokale Testanträge nicht verfügbar.",
        );
    };
    let mut body = String::from(
        r#"<p>Nur fest vorgegebene, anonyme Testfälle. Es werden keine echten Anträge, persönlichen Daten, E-Mails oder Zahlungen verarbeitet.</p><p><a href="/admin/guest-visa">Alle Testanträge</a> · <a href="/admin/guest-visa?open=true">Offene Testanträge</a></p>"#,
    );
    for a in &guests.0 {
        if filter.open == Some(true)
            && matches!(a.status, Status::ApprovedFixture | Status::RejectedFixture)
        {
            continue;
        }
        let Application { id, entry, status } = a;
        write!(body, r#"<article aria-labelledby="guest-{id}"><h2 id="guest-{id}">Testantrag {id}</h2><p>Beispiel-Einreisedatum: {entry}</p><p>Status: {}</p>"#,status.label()).expect("write string");
        if *status == Status::PaidFixture {
            write!(body, r#"<form method="post" action="/admin/guest-visa"><input type="hidden" name="csrf" value="{}"><input type="hidden" name="id" value="{id}"><button type="submit" name="decision" value="approve">Im Test genehmigen</button><button type="submit" class="secondary" name="decision" value="reject">Im Test ablehnen</button></form>"#,session.csrf).expect("write string");
        }
        body.push_str("</article>");
    }
    page(roth_vegas_web::feature_page(
        "Gast-ViSA-Testanträge",
        "/profile",
        &body,
    ))
}

async fn decide(State(app): State<App>, headers: HeaderMap, Form(input): Form<Change>) -> Response {
    if actor(&app, &headers, Some(&input.csrf)).is_none_or(|(_, _, a)| a.role != Role::Admin) {
        return denied();
    }
    let next = match input.decision.as_str() {
        "approve" => Status::ApprovedFixture,
        "reject" => Status::RejectedFixture,
        _ => return fail(StatusCode::BAD_REQUEST, "Unbekannte Testentscheidung."),
    };
    let Some(mut guests) = app.guests.lock().ok() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Lokale Testanträge nicht verfügbar.",
        );
    };
    let Some(a) = guests.0.iter_mut().find(|a| a.id == input.id) else {
        return fail(StatusCode::NOT_FOUND, "Testantrag nicht gefunden.");
    };
    if a.status == next {
        return Redirect::to("/admin/guest-visa").into_response();
    }
    if a.status != Status::PaidFixture {
        return fail(
            StatusCode::CONFLICT,
            "Nur zahlungsbestätigte, offene Testanträge können entschieden werden.",
        );
    }
    a.status = next;
    Redirect::to("/admin/guest-visa").into_response()
}
