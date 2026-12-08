//! Local approximation of the v6 school-place booking contract. No live state.
use super::{
    App, actor, denied,
    directory::{classroom_options, escape, german_date, parse_utc},
    fail, now, page, web,
};
use axum::{
    Form,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
};
use roth_bank::{Actor, Role};
use serde::Deserialize;
use std::fmt::Write as _;

const CAPACITY: usize = 200;
const MAX_DURATION: u64 = 8 * 3600;

#[derive(Clone, Copy, PartialEq, Eq)]
enum BookingStatus {
    Pending,
    Approved,
    Rejected,
}

impl BookingStatus {
    const fn label(self) -> &'static str {
        match self {
            Self::Pending => "Angefragt",
            Self::Approved => "Genehmigt",
            Self::Rejected => "Abgelehnt",
        }
    }
}

struct Booking {
    id: u64,
    room: &'static str,
    owner: u64,
    starts_at: u64,
    ends_at: u64,
    start_label: String,
    end_label: String,
    purpose: String,
    status: BookingStatus,
}

impl Booking {
    fn visible(&self, user: Actor) -> bool {
        user.role == Role::Admin
            || self.owner == user.account
            || self.status == BookingStatus::Approved
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.room == other.room && self.starts_at < other.ends_at && other.starts_at < self.ends_at
    }
}

#[derive(Default)]
pub(super) struct Rooms {
    bookings: Vec<Booking>,
    last_id: u64,
}

#[derive(Deserialize)]
pub(super) struct RoomFilter {
    room: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Change {
    csrf: String,
    action: String,
    room: Option<String>,
    start: Option<String>,
    end: Option<String>,
    purpose: Option<String>,
    id: Option<u64>,
}

fn form_open(body: &mut String, csrf: &str, action: &str) {
    write!(body, r#"<form method="post" action="/rooms"><input type="hidden" name="csrf" value="{}"><input type="hidden" name="action" value="{action}">"#, escape(csrf)).unwrap();
}

fn control(body: &mut String, csrf: &str, id: u64, action: &str, label: &str) {
    form_open(body, csrf, action);
    write!(body, r#"<input type="hidden" name="id" value="{id}"><button type="submit">{label}</button></form>"#).unwrap();
}

pub(super) async fn view(
    State(app): State<App>,
    headers: HeaderMap,
    Query(filters): Query<RoomFilter>,
) -> Response {
    let Some((_, session, user)) = actor(&app, &headers, None) else {
        return denied();
    };
    let Ok(store) = app.rooms.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Reservierungen nicht verfügbar.",
        );
    };
    let mut body = String::from(
        r#"<p>Lokale Vorschau, keine echten Reservierungen. Genehmigte Belegungen und ihr Zweck sind für alle Testkonten sichtbar. Bitte keine Namen oder Kontaktdaten eintragen.</p><p><a href="/map">Raumplan öffnen</a></p>"#,
    );
    form_open(&mut body, &session.csrf, "request");
    body.push_str(r#"<label for="booking-room">Raum</label><select id="booking-room" name="room" required><option value="">Raum auswählen</option>"#);
    for (code, label) in classroom_options() {
        let selection = if filters.room.as_deref() == Some(code) {
            " selected"
        } else {
            ""
        };
        write!(
            body,
            r#"<option value="{code}"{selection}>{code} · {label}</option>"#
        )
        .unwrap();
    }
    body.push_str(r#"</select><label for="booking-start">Beginn (deutsche Ortszeit)</label><input id="booking-start" name="start" type="datetime-local" required><label for="booking-end">Ende (deutsche Ortszeit)</label><input id="booking-end" name="end" type="datetime-local" required><label for="booking-purpose">Zweck</label><input id="booking-purpose" name="purpose" minlength="3" maxlength="180" required><button type="submit">Reservierung beantragen</button></form>"#);
    body.push_str(if user.role == Role::Admin {
        "<h2>Alle Reservierungen</h2>"
    } else {
        "<h2>Meine Reservierungen und genehmigte Belegungen</h2>"
    });
    let mut entries: Vec<_> = store.bookings.iter().filter(|e| e.visible(user)).collect();
    entries.sort_by_key(|e| (e.starts_at, e.id));
    if entries.is_empty() {
        body.push_str(r#"<p role="status">Noch keine Reservierungen.</p>"#);
    }
    for e in entries {
        let id = e.id;
        write!(body, r#"<article class="poll" id="booking-{id}"><h3>{}</h3><p><strong>{} bis {}</strong></p><p>{}</p><p>{}</p>"#,
            e.room, german_date(&e.start_label), german_date(&e.end_label), escape(&e.purpose), e.status.label()).unwrap();
        if e.status == BookingStatus::Pending {
            if user.role == Role::Admin {
                control(&mut body, &session.csrf, id, "approve", "Genehmigen");
                control(&mut body, &session.csrf, id, "reject", "Ablehnen");
            }
            if e.owner == user.account {
                control(
                    &mut body,
                    &session.csrf,
                    id,
                    "withdraw",
                    "Antrag zurückziehen",
                );
            }
        }
        body.push_str("</article>");
    }
    page(web::feature_page("Raumreservierungen", "/areas", &body))
}

fn requested(form: &Change, owner: u64, current: u64) -> Option<Booking> {
    let room = form.room.as_deref()?;
    let (room, _) = classroom_options().find(|&(code, _)| code == room)?;
    let start = form.start.as_deref()?;
    let end = form.end.as_deref()?;
    let starts_at = parse_utc(start)?;
    let ends_at = parse_utc(end)?;
    if starts_at <= current || !(1..=MAX_DURATION).contains(&ends_at.checked_sub(starts_at)?) {
        return None;
    }
    let purpose = form.purpose.as_deref()?.trim();
    if !(3..=180).contains(&purpose.chars().count()) || purpose.chars().any(char::is_control) {
        return None;
    }
    Some(Booking {
        id: 0,
        room,
        owner,
        starts_at,
        ends_at,
        start_label: start.to_owned(),
        end_label: end.to_owned(),
        purpose: purpose.to_owned(),
        status: BookingStatus::Pending,
    })
}

pub(super) async fn action(
    State(app): State<App>,
    headers: HeaderMap,
    Form(form): Form<Change>,
) -> Response {
    let Some((_, _, user)) = actor(&app, &headers, Some(&form.csrf)) else {
        return denied();
    };
    let action = form.action.as_str();
    if matches!(action, "approve" | "reject") && user.role != Role::Admin {
        return denied();
    }
    let Ok(mut store) = app.rooms.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Reservierungen nicht verfügbar.",
        );
    };
    let current = now();
    if action == "request" {
        let Some(mut pending) = requested(&form, user.account, current) else {
            return fail(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Wähle einen Raum und eine gültige zukünftige Zeitspanne bis acht Stunden. Der Zweck muss 3 bis 180 Zeichen haben. Zeiten während der Zeitumstellung werden nicht angenommen.",
            );
        };
        if store.bookings.iter().any(|e| {
            e.owner == user.account
                && e.status == BookingStatus::Pending
                && e.room == pending.room
                && e.starts_at == pending.starts_at
                && e.ends_at == pending.ends_at
                && e.purpose == pending.purpose
        }) {
            return Redirect::to("/rooms").into_response();
        }
        if store.bookings.len() >= CAPACITY {
            return fail(StatusCode::CONFLICT, "Der lokale Test-Speicher ist voll.");
        }
        store.last_id += 1;
        pending.id = store.last_id;
        store.bookings.push(pending);
    } else if matches!(action, "approve" | "reject" | "withdraw") {
        let Some(index) = store
            .bookings
            .iter()
            .position(|e| Some(e.id) == form.id && e.visible(user))
        else {
            return fail(
                StatusCode::NOT_FOUND,
                "Der Testantrag wurde nicht gefunden.",
            );
        };
        let entry = &store.bookings[index];
        if action == "withdraw" && entry.owner != user.account {
            return denied();
        }
        if entry.status != BookingStatus::Pending {
            return fail(
                StatusCode::CONFLICT,
                "Nur offene Anträge können bearbeitet werden.",
            );
        }
        if action == "approve" && entry.starts_at <= current {
            return fail(
                StatusCode::CONFLICT,
                "Diese Reservierung hat bereits begonnen.",
            );
        }
        if action == "approve"
            && store
                .bookings
                .iter()
                .any(|e| e.status == BookingStatus::Approved && e.overlaps(entry))
        {
            return fail(
                StatusCode::CONFLICT,
                "Der Raum ist in diesem Zeitraum bereits belegt.",
            );
        }
        match action {
            "approve" => store.bookings[index].status = BookingStatus::Approved,
            "reject" => store.bookings[index].status = BookingStatus::Rejected,
            "withdraw" => {
                store.bookings.remove(index);
            }
            _ => unreachable!(),
        }
    } else {
        return fail(StatusCode::BAD_REQUEST, "Unbekannte Aktion.");
    }
    Redirect::to("/rooms").into_response()
}
