//! Read-only administration of the same synthetic accounts used by local login.

use super::{App, account_for, actor, denied, fail, page};
use axum::{
    Router,
    extract::{Path, Query, State, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::get,
};
use roth_bank::{Actor, Role};
use serde::Deserialize;
use std::fmt::Write;

const PAGE_SIZE: usize = 25;
const LIST_PATH: &str = "/admin/accounts";
const ROLES: &[(&str, &str, Role)] = &[
    ("citizen", "Bürgerkonto", Role::Citizen),
    ("cashier", "Kassenpersonal", Role::Cashier),
    ("admin", "Administration", Role::Admin),
    ("operator", "Operator", Role::Operator),
];

#[derive(Default, Deserialize)]
struct Filter {
    q: Option<String>,
    role: Option<String>,
    page: Option<usize>,
}

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route(LIST_PATH, get(accounts))
        .route("/admin/accounts/{account}", get(detail))
}

fn account_by_id(id: u64) -> Option<Actor> {
    match id {
        1..=991 => account_for(&format!("test-{id:04}")),
        992 => account_for("test-kasse"),
        993 => account_for("test-admin"),
        994 => account_for("test-operator"),
        _ => None,
    }
}

fn display_role(role: Role) -> &'static str {
    ROLES
        .iter()
        .find_map(|&(_, label, entry)| (entry == role).then_some(label))
        .unwrap_or("Andere Rolle")
}

fn ids(a: Actor) -> (String, String) {
    (
        format!("TEST-{:04}", a.account),
        format!("{:05}", 50_000 + a.account),
    )
}

fn escape(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c if !c.is_control() => out.push(c),
            _ => (),
        }
    }
    out
}

fn url_value(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(b));
        } else {
            write!(out, "%{b:02X}").expect("String writing");
        }
    }
    out
}

async fn accounts(
    State(app): State<App>,
    headers: HeaderMap,
    filter: Result<Query<Filter>, QueryRejection>,
) -> Response {
    if !actor(&app, &headers, None).is_some_and(|(_, _, a)| a.role == Role::Admin) {
        return denied();
    }
    let Ok(Query(filter)) = filter else {
        return fail(StatusCode::BAD_REQUEST, "Ungültiger Suchfilter.");
    };
    let q: String = filter
        .q
        .as_deref()
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    let role_key = filter.role.as_deref().unwrap_or_default();
    let role = if role_key.is_empty() {
        None
    } else {
        let Some(&(_, _, role)) = ROLES.iter().find(|&&(key, _, _)| key == role_key) else {
            return fail(StatusCode::BAD_REQUEST, "Unbekannter Rollenfilter.");
        };
        Some(role)
    };
    let needle = q.to_lowercase();
    let entries: Vec<_> = (1..=994)
        .filter_map(account_by_id)
        .filter(|a| role.is_none_or(|role| a.role == role))
        .map(|a| (a, ids(a)))
        .filter(|(a, (citizen, sas))| {
            citizen.to_ascii_lowercase().contains(&needle)
                || sas.contains(&needle)
                || display_role(a.role).to_lowercase().contains(&needle)
        })
        .collect();
    let count = entries.len();
    let pages = count.div_ceil(PAGE_SIZE).max(1);
    let current = filter.page.unwrap_or(1).clamp(1, pages);
    let query_attr = escape(&q);
    let mut body = format!(
        r#"<p><a href="/admin">Zur Verwaltung</a></p><p>Nur lokale Testkonten. Hier werden keine Namen, Anmeldedaten oder Passwörter angezeigt. Rollen lassen sich in dieser Vorschau nicht ändern.</p><form method="get" action="{LIST_PATH}"><label for="account-q">Bürgerkennung, SAS-Nummer oder Rolle</label><input id="account-q" type="search" name="q" value="{query_attr}" maxlength="64"><label for="account-role">Rolle</label><select id="account-role" name="role"><option value="">Alle Rollen</option>"#
    );
    for &(key, label, _) in ROLES {
        let selected = if key == role_key { " selected" } else { "" };
        write!(body, r#"<option value="{key}"{selected}>{label}</option>"#)
            .expect("String writing");
    }
    write!(
        body,
        r#"</select><button type="submit">Suchen</button></form><p>{count} Testkonten gefunden.</p>"#
    )
    .expect("String writing");
    if count > 0 {
        body.push_str(r#"<section class="module-list" aria-label="Gefundene Konten">"#);
        for (a, (citizen, sas)) in entries
            .iter()
            .skip((current - 1) * PAGE_SIZE)
            .take(PAGE_SIZE)
        {
            write!(
                body,
                r#"<p><a href="{LIST_PATH}/{}">{citizen} · SAS {sas} · {}</a></p>"#,
                a.account,
                display_role(a.role),
            )
            .expect("String writing");
        }
        write!(body, "</section><p>Seite {current} von {pages}</p>").expect("String writing");
        if pages > 1 {
            body.push_str(r#"<nav aria-label="Kontoliste umblättern">"#);
            let query_url = url_value(&q);
            let mut add_link = |index, label| {
                write!(
                    body,
                    r#"<a href="{LIST_PATH}?q={query_url}&amp;role={role_key}&amp;page={index}">{label}</a>"#
                )
                .expect("String writing");
            };
            if current > 1 {
                add_link(current - 1, "Vorherige Seite");
            }
            if current < pages {
                add_link(current + 1, "Nächste Seite");
            }
            body.push_str("</nav>");
        }
    }
    page(roth_vegas_web::feature_page(
        "Kontenübersicht",
        "admin",
        &body,
    ))
}

async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    Path(account): Path<String>,
) -> Response {
    let Some((_, _, admin)) = actor(&app, &headers, None).filter(|(_, _, a)| a.role == Role::Admin)
    else {
        return denied();
    };
    let Some(entry) = account.parse::<u64>().ok().and_then(account_by_id) else {
        return fail(StatusCode::NOT_FOUND, "Testkonto nicht gefunden.");
    };
    let (citizen, sas) = ids(entry);
    let Ok(balance) = app.bank.balance(admin, entry.account) else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Testguthaben derzeit nicht verfügbar.",
        );
    };
    let cents = balance.unsigned_abs();
    let balance_display = format!(
        "{}{},{:02}",
        if balance < 0 { "−" } else { "" },
        cents / 100,
        cents % 100
    );
    let role = display_role(entry.role);
    let body = format!(
        r#"<p><a href="{LIST_PATH}">Zur Kontenübersicht</a></p><h2>{citizen}</h2><dl class="details"><div><dt>Bürgerkennung</dt><dd>{citizen}</dd></div><div><dt>SAS-Nummer</dt><dd>{sas}</dd></div><div><dt>Rolle</dt><dd>{role}</dd></div><div><dt>Testguthaben</dt><dd>{balance_display}</dd></div></dl><p>Synthetisches Testkonto. Die Angaben sind hier nur lesbar.</p>"#
    );
    page(roth_vegas_web::feature_page("Testkonto", "admin", &body))
}
