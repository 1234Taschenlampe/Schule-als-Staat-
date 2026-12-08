//! Own digital statement and separately authorized administrative audit.
use super::{App, actor, denied, fail, page, web};
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::get,
};
use roth_bank::{Money, ReceiptKind, Role};
use std::fmt::Write as _;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/transactions", get(wallet_history))
        .route("/admin/transactions", get(admin_audit))
}

fn units(amount: Money) -> String {
    format!("{},{:02}", amount / 100, amount % 100)
}

fn note(kind: ReceiptKind, refunded: bool) -> String {
    match kind {
        ReceiptKind::Payment if refunded => "Zahlung · zurückgebucht".to_owned(),
        ReceiptKind::Payment => "Zahlung".to_owned(),
        ReceiptKind::Refund { original } => format!("Rückbuchung zu Beleg {original}"),
    }
}

async fn wallet_history(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, _, user)) = actor(&app, &headers, None) else {
        return denied();
    };
    let Ok(entries) = app.bank.transaction_history(user) else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Digitale Buchungen sind nicht verfügbar.",
        );
    };
    let mut body = String::from(
        "<p>Bis zu 60 digitale Testbuchungen deines Kontos. Bargeld gehört nicht dazu.</p>",
    );
    if entries.is_empty() {
        body.push_str("<p>Noch keine digitalen Buchungen.</p>");
    } else {
        body.push_str(r#"<dl class="details">"#);
        for entry in entries {
            let tx = entry.receipt;
            let (sign, direction, other) = if tx.payer == user.account {
                ("−", "an", tx.recipient)
            } else {
                ("+", "von", tx.payer)
            };
            write!(
                body,
                "<div><dt>Beleg {} · {}</dt><dd>{sign}{} {direction} Testkonto {other}</dd></div>",
                tx.id,
                note(tx.kind, entry.original_refunded),
                units(tx.amount)
            )
            .unwrap();
        }
        body.push_str("</dl>");
    }
    page(web::feature_page("Digitale Buchungen", "/profile", &body))
}

async fn admin_audit(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, _, user)) = actor(&app, &headers, None).filter(|(_, _, a)| a.role == Role::Admin)
    else {
        return denied();
    };
    let Ok(entries) = app.bank.recent_audit(user) else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Digitales Journal ist nicht verfügbar.",
        );
    };
    let mut body = String::from(
        r#"<p><a href="/admin">Zur Verwaltung</a></p><p>Bis zu 60 letzte digitale Belege, nur synthetische Testkonten. Rückbuchungen bleiben als eigene Einträge erhalten.</p>"#,
    );
    if entries.is_empty() {
        body.push_str("<p>Noch keine digitalen Buchungen.</p>");
    } else {
        body.push_str(r#"<dl class="details">"#);
        for entry in entries {
            let tx = entry.receipt;
            write!(body, "<div><dt>Beleg {} · {}</dt><dd>{} von Testkonto {} an Testkonto {} · erfasst durch Testkonto {}</dd></div>", tx.id, note(tx.kind, false), units(tx.amount), tx.payer, tx.recipient, entry.actor).unwrap();
        }
        body.push_str("</dl>");
    }
    page(web::feature_page("Digitales Buchungsjournal", "", &body))
}
