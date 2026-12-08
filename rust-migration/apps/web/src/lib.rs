#![forbid(unsafe_code)]

//! Server-side presentation only. The HTTP adapter authenticates, authorizes,
//! validates CSRF and input, and owns all state and payment decisions.
use std::fmt::Write as _;

mod civic;
pub use civic::{
    attendance, attendance_roster, voting, AttendanceList, AttendanceView, PollView, VoteOption,
    VotingView,
};

pub const CSS: &str = include_str!("app.css");
pub const EMBLEM: &[u8] = include_bytes!("wappen.webp");

fn escaped(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => result.push_str("&amp;"),
            '<' => result.push_str("&lt;"),
            '>' => result.push_str("&gt;"),
            '"' => result.push_str("&quot;"),
            '\'' => result.push_str("&#39;"),
            '\0' => result.push('�'),
            _ => result.push(c),
        }
    }
    result
}

fn hidden(name: &'static str, value: &str) -> String {
    format!(
        r#"<input type="hidden" name="{name}" value="{}">"#,
        escaped(value)
    )
}

fn form(action: &'static str, csrf: &str, body: &str) -> String {
    let csrf = hidden("csrf", csrf);
    format!(r#"<form method="post" action="{action}">{csrf}{body}</form>"#)
}

fn icon(name: &str) -> &'static str {
    match name {
        "Start" => "M3 11l9-8 9 8v9h-6v-6H9v6H3z",
        "Bereiche" => "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
        "Bezahlen" => "M3 5h18v14H3z M3 9h18 M7 15h4",
        "Ausweis" | "Mein Ausweis" => "M3 5h18v14H3z M7 9h3v3H7z M6 16h5 M14 9h4 M14 13h4",
        "Raumplan" => "M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z M9 3v15 M15 6v15",
        "Geschäfte" => "M3 8h18 M5 8v12h14V8 M4 8l2-4h12l2 4 M9 20v-6h6v6",
        _ => "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
    }
}

fn nav_link(url: &str, label: &str, current: &str) -> String {
    let active = if current == url {
        r#" aria-current="page""#
    } else {
        ""
    };
    format!(
        r#"<a href="{url}"{active}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="{}"/></svg><span>{label}</span></a>"#,
        icon(label)
    )
}

fn page(title: &str, current: &'static str, body: &str, authenticated: bool) -> String {
    let nav = if authenticated {
        [
            ("/", "Start"),
            ("/areas", "Bereiche"),
            ("/pay", "Bezahlen"),
            ("/id", "Ausweis"),
            ("/profile", "Profil"),
        ]
        .into_iter()
        .map(|(url, label)| nav_link(url, label, current))
        .collect::<String>()
    } else {
        String::new()
    };
    let sidebar = if authenticated {
        format!(
            r#"<aside class="desk"><a class="brand" href="/"><img src="/emblem.webp" alt="">Roth Vegas</a><nav aria-label="Hauptnavigation Desktop">{nav}</nav></aside>"#
        )
    } else {
        String::new()
    };
    let mobile = if authenticated {
        format!(r#"<nav class="dock" aria-label="Mobile Hauptnavigation">{nav}</nav>"#)
    } else {
        String::new()
    };
    let body_class = if authenticated { "portal" } else { "entry" };
    let title = escaped(title);
    format!(
        r##"<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="same-origin"><meta name="robots" content="noindex,nofollow"><title>{title} · Roth Vegas</title><link rel="stylesheet" href="/app.css"></head>
<body class="{body_class}"><a class="skip" href="#content">Zum Inhalt</a>{sidebar}<header class="topbar"><div class="wrap"><a class="brand" href="/"><img src="/emblem.webp" alt="">Roth Vegas</a><small>Lokale Vorschau</small></div></header>
<main id="content" class="wrap" tabindex="-1"><h1>{title}</h1>{body}</main>
<footer><div class="wrap">Isolierte Rust-Vorschau · Nur synthetische Testdaten</div></footer>{mobile}</body></html>"##
    )
}

/// Shell for local Rust feature pages; callers construct their trusted markup.
pub fn feature_page(title: &str, active: &'static str, trusted_html: &str) -> String {
    page(title, active, trusted_html, true)
}

fn message(text: Option<&str>, error: bool) -> String {
    let (class, role) = if error {
        ("message error", "alert")
    } else {
        ("message", "status")
    };
    text.map_or_else(String::new, |text| {
        format!(r#"<p class="{class}" role="{role}">{}</p>"#, escaped(text))
    })
}

fn amount(value: i64) -> String {
    let units = value.unsigned_abs();
    let sign = if value.is_negative() { "−" } else { "" };
    format!("{sign}{},{:02}", units / 100, units % 100)
}

fn details(rows: &[(&str, &str)]) -> String {
    let mut body = String::from(r#"<dl class="details">"#);
    for &(label, value) in rows {
        write!(
            body,
            "<div><dt>{}</dt><dd>{}</dd></div>",
            escaped(label),
            escaped(value)
        )
        .expect("String writing");
    }
    body.push_str("</dl>");
    body
}

fn role_name(role: &str) -> &str {
    match role {
        "citizen" | "member" => "Bürgerkonto",
        "guest" => "Gastkonto",
        "operator" => "Operator",
        "admin" => "Administration",
        "cashier" => "Kassenpersonal",
        "merchant" => "Händlerkonto",
        "police" => "Polizei",
        "parliament" => "Parlament",
        _ => role,
    }
}

pub fn login(csrf: &str, error: Option<&str>) -> String {
    let form = form(
        "/login",
        csrf,
        r#"<label for="login">SAS-Login</label><input id="login" name="login" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" aria-describedby="login-help" required>
<p class="help" id="login-help">Verwende ein synthetisches Testkonto. Im Original ist die sechsstellige Login-Nummer von der fünfstelligen SAS-Nummer getrennt.</p>
<label for="password">Passwort</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
<button type="submit">Anmelden</button>"#,
    );
    page(
        "Anmeldung",
        "/",
        &format!("{}{form}", message(error, true)),
        false,
    )
}

pub fn dashboard(_csrf: &str, role: &str, balance_minor: i64) -> String {
    let summary = format!(
        r#"<section class="balance"><h2>Verfügbares Guthaben</h2><strong>{}</strong><p>Schulwährung · nur lokale Testdaten</p></section>"#,
        amount(balance_minor)
    );
    let shortcuts = [
        ("/pay", "Bezahlen"),
        ("/id", "Mein Ausweis"),
        ("/map", "Raumplan"),
        ("/shops", "Geschäfte"),
    ]
    .into_iter()
    .map(|(url, label)| nav_link(url, label, ""))
    .collect::<String>();
    let cashier = if matches!(role, "cashier" | "admin" | "Kasse" | "Admin") {
        r#"<p><a href="/cash">Zur Kasse</a></p>"#
    } else {
        ""
    };
    let administrative = if matches!(role, "admin" | "Admin") {
        r#"<p><a href="/admin">Zur Verwaltung</a></p>"#
    } else {
        ""
    };
    let civic = if matches!(
        role,
        "citizen" | "member" | "Bürger" | "operator" | "Operator" | "admin" | "Admin"
    ) {
        r#"<p><a href="/attendance">Anwesenheit</a></p><p><a href="/votes">Abstimmungen</a></p>"#
    } else {
        ""
    };
    if !administrative.is_empty() {
        return page(
            "Start",
            "/",
            &format!(
                r#"<h2>Verwaltungsübersicht</h2><p>Konten, Finanzen und Schulbetrieb.</p><h2>Finanzen und Administration</h2><section class="module-list">{administrative}{cashier}</section><h2>Schulbetrieb</h2><section class="module-list">{civic}<p><a href="/areas">Alle Bereiche</a></p></section>"#
            ),
            true,
        );
    }
    page(
        "Start",
        "/",
        &format!(
            r#"{summary}<section class="shortcuts" aria-label="Wichtige Funktionen">{shortcuts}</section><h2>Aktuelles und Aufgaben</h2><section class="module-list">{cashier}{administrative}{civic}<p><a href="/areas">Alle Bereiche</a></p></section>"#
        ),
        true,
    )
}

pub fn payment(csrf: &str, error: Option<&str>) -> String {
    let form = form(
        "/pay",
        csrf,
        r#"<label for="token">Zahlungscode</label>
<input id="token" name="token" type="text" autocomplete="off" spellcheck="false" maxlength="36" aria-describedby="token-help" required>
<p class="help" id="token-help">Gib den Code für die Zahlung ein. Im nächsten Schritt prüfst du Betrag und Empfänger.</p>
<button type="submit">Zahlung prüfen</button>"#,
    );
    page(
        "Bezahlen",
        "/pay",
        &format!("{}{form}", message(error, true)),
        true,
    )
}

pub fn confirm_payment(
    csrf: &str,
    token: &str,
    nonce: &str,
    recipient: &str,
    amount_minor: i64,
) -> String {
    let summary = details(&[("Empfänger", recipient), ("Betrag", &amount(amount_minor))]);
    let fields = format!(
        r#"{}{}<button type="submit">Zahlung bestätigen</button>"#,
        hidden("token", token),
        hidden("nonce", nonce)
    );
    let form = form("/pay", csrf, &fields);
    page(
        "Zahlung bestätigen",
        "/pay",
        &format!(
            r#"<p>Prüfe Betrag und Empfänger, bevor du bestätigst.</p>{summary}{form}<p><a href="/pay">Abbrechen</a></p>"#
        ),
        true,
    )
}

pub fn receipt(_csrf: &str, receipt_id: &str) -> String {
    let summary = details(&[("Belegnummer", receipt_id)]);
    page(
        "Zahlung abgeschlossen",
        "/pay",
        &format!(r#"{summary}<p><a href="/">Zum Start</a></p>"#),
        true,
    )
}

pub fn refund_receipt(_csrf: &str, receipt_id: &str) -> String {
    let summary = details(&[("Belegnummer", receipt_id)]);
    page(
        "Rückbuchung abgeschlossen",
        "",
        &format!(r#"{summary}<p><a href="/admin">Zur Verwaltung</a></p>"#),
        true,
    )
}

pub fn identity(_csrf: &str, sas: &str, citizen_id: &str) -> String {
    let sas = if sas.is_empty() {
        "Nicht zugewiesen"
    } else {
        sas
    };
    let summary = details(&[("SAS-Nummer", sas), ("Bürgerkennung", citizen_id)]);
    page(
        "Bürgerausweis",
        "/id",
        &format!(
            r#"{summary}<p class="help">Kein amtlicher Ausweis. Eine Prüfung gedruckter QR-Ausweise ist hier noch nicht verfügbar.</p>"#
        ),
        true,
    )
}

pub fn profile(csrf: &str, role: &str) -> String {
    let summary = details(&[("Rolle", role_name(role))]);
    let form = form(
        "/logout",
        csrf,
        r#"<button type="submit" class="secondary">Abmelden</button>"#,
    );
    page(
        "Profil",
        "/profile",
        &format!(
            r#"{summary}<p><a href="/report">Fehler melden</a></p><p><a href="/guide">Rundgang</a></p><p><a href="/transactions">Eigene Kontobewegungen</a></p><p class="help">Wenn du dein Passwort vergessen hast, melde dich beim SAS IT-Support.</p>{form}"#
        ),
        true,
    )
}

pub fn report(csrf: &str, status: Option<&str>) -> String {
    let form = form(
        "/report",
        csrf,
        r#"<label for="title">Titel</label><input id="title" name="title" maxlength="120" type="text" required>
<label for="description">Beschreibung</label><textarea id="description" name="description" rows="6" maxlength="2000" aria-describedby="report-help" required></textarea>
<p id="report-help" class="help">Beschreibe kurz, was du gemacht hast und was passiert ist. Keine Namen oder Zugangsdaten eintragen.</p>
<button type="submit">Fehler melden</button>"#,
    );
    page(
        "Fehler melden",
        "/profile",
        &format!("{}{form}", message(status, false)),
        true,
    )
}

pub const REPORT_STATES: [(&str, &str); 6] = [
    ("new", "Neu"),
    ("reviewing", "Wird geprüft"),
    ("confirmed", "Bestätigt"),
    ("in_progress", "In Bearbeitung"),
    ("resolved", "Gelöst"),
    ("rejected", "Abgelehnt"),
];

pub struct ReportRow<'a> {
    pub id: u64,
    pub status: &'a str,
    pub title: &'a str,
    pub description: &'a str,
}

pub fn administrative(csrf: &str, reports: &[ReportRow<'_>], status: Option<&str>) -> String {
    let mut list = String::new();
    if reports.is_empty() {
        list.push_str("<p>Keine Meldungen vorhanden.</p>");
    }
    for report in reports {
        let id = report.id;
        let mut options = String::new();
        for (code, label) in REPORT_STATES {
            let selected = if report.status == code {
                " selected"
            } else {
                ""
            };
            write!(
                options,
                r#"<option value="{code}"{selected}>{label}</option>"#
            )
            .unwrap();
        }
        let status_form = form(
            "/admin/reports/status",
            csrf,
            &format!(
                r#"<input type="hidden" name="id" value="{id}">
<label for="status-{id}">Status für Meldung {id}</label>
<select id="status-{id}" name="status">{options}</select>
<button type="submit">Status speichern</button>"#
            ),
        );
        write!(
            list,
            "<section><h3>{}</h3><p>{}</p>{status_form}</section>",
            escaped(report.title),
            escaped(report.description)
        )
        .expect("String writing");
    }
    let refund = form(
        "/refund",
        csrf,
        r#"<label for="original_tx">Ursprüngliche Belegnummer</label>
<input id="original_tx" name="original_tx" type="text" autocomplete="off" spellcheck="false" maxlength="64" required aria-describedby="refund-help">
<p class="help" id="refund-help">Eine erfolgreiche Rückbuchung wird im lokalen Testkonto direkt ausgeführt. Prüfe die Belegnummer vor dem Absenden.</p>
<button type="submit">Zahlung zurückbuchen</button>"#,
    );
    page(
        "Verwaltung",
        "",
        &format!(
            r#"{}<p><a href="/admin/accounts">Testkonten ansehen</a></p><p><a href="/admin/transactions">Digitale Testbelege</a></p><p><a href="/admin/guest-visa">Gast-ViSA-Testanträge</a></p><p><a href="/shop-stock">Test-Lagerbestand</a></p><h2>Fehlermeldungen</h2>{list}<h2>Rückbuchung</h2>{refund}"#,
            message(status, false)
        ),
        true,
    )
}

pub fn error(status: u16, details: &str) -> String {
    let title = match status {
        400 => "Ungültige Eingabe",
        401 => "Anmeldung erforderlich",
        403 => "Kein Zugriff",
        404 => "Seite nicht gefunden",
        409 => "Vorgang nicht möglich",
        429 => "Zu viele Versuche",
        _ => "Seite nicht verfügbar",
    };
    let summary = message(Some(details), true);
    page(
        title,
        "",
        &format!(r#"{summary}<p><a href="/">Zum Start</a></p>"#),
        false,
    )
}

pub fn create_payment(csrf: &str, error: Option<&str>) -> String {
    let form = form(
        "/cash",
        csrf,
        r#"<p>Die Vorschau bucht die Zahlung erst nach Bestätigung auf dein synthetisches Kassenkonto.</p>
<label for="amount">Betrag in kleinster Währungseinheit</label>
<input id="amount" name="amount" type="text" inputmode="numeric" pattern="[1-9][0-9]*" maxlength="12" required>
<button type="submit">Zahlungscode erstellen</button>"#,
    );
    page(
        "Zahlungscode erstellen",
        "/pay",
        &format!(
            r#"{}{form}<p><a href="/cash-sales">Zum separaten Bargeldbuch</a></p><p><a href="/shop-stock">Zum Test-Lagerbestand</a></p>"#,
            message(error, true)
        ),
        true,
    )
}

pub fn cash_sales(csrf: &str, nonce: &str, sales: &[(u64, i64)], receipt: Option<u64>) -> String {
    let nonce = hidden("nonce", nonce);
    let inputs = format!(
        r#"{nonce}<label for="cash-amount">Barbetrag in Cent</label>
<input id="cash-amount" name="amount" type="number" inputmode="numeric" min="1" max="100000" required>
<button type="submit">Test-Barverkauf erfassen</button>"#
    );
    let entry = form("/cash-sales", csrf, &inputs);
    let mut list = String::new();
    for (id, value) in sales {
        write!(list, "<li>Beleg {id}: {} · bar</li>", amount(*value)).expect("String writing");
    }
    let list = if list.is_empty() {
        "<p>Noch keine Test-Barverkäufe.</p>".to_owned()
    } else {
        format!("<ul>{list}</ul>")
    };
    let notice = receipt.map(|id| format!("Test-Barverkauf erfasst. Beleg {id}."));
    page(
        "Bargeldbuch",
        "/pay",
        &format!(
            r#"<p>Nur lokale Testbuchungen. Digitales Guthaben ändert sich nicht.</p>{}{entry}<h2>Letzte Barverkäufe</h2>{list}<p><a href="/cash">Zu den digitalen Zahlungscodes</a></p>"#,
            message(notice.as_deref(), false)
        ),
        true,
    )
}

fn token_qr(token: &str) -> Option<String> {
    // Keep the preview QR scoped to the opaque payment identifier. In
    // particular, never inject supplied text into the SVG DOM or link it.
    if token.len() != 36
        || !token.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || matches!(b, b'a'..=b'f')
            }
        })
    {
        return None;
    }
    encoded_qr(token, "QR-Code mit dem Zahlungscode der Testumgebung")
}

/// Encode the synthetic work code, never a real school or payment identifier.
pub fn work_qr(token: &str) -> Option<String> {
    let id = token.strip_prefix("SAS-TEST-WORK:")?;
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return None;
    }
    encoded_qr(token, "QR-Code des Test-Arbeitsausweises")
}

fn encoded_qr(token: &str, label: &'static str) -> Option<String> {
    use qrcode::{Color, QrCode};

    if token.is_empty() || token.len() > 128 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return None;
    }
    let label = escaped(label);
    let code = QrCode::new(token.as_bytes()).ok()?;
    let width = code.width();
    let side = width + 8;
    let display = side * 5;
    let mut dark = String::new();
    for y in 0..width {
        for x in 0..width {
            if code[(x, y)] == Color::Dark {
                write!(dark, "M{},{}h1v1h-1z", x + 4, y + 4).expect("String writing");
            }
        }
    }
    Some(format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" class="payment-qr" role="img" aria-label="{label}" viewBox="0 0 {side} {side}" width="{display}" height="{display}" shape-rendering="crispEdges"><rect width="{side}" height="{side}" fill="white"/><path d="{dark}" fill="black"/></svg>"#
    ))
}

pub fn payment_token(_csrf: &str, token: &str, amount_minor: i64) -> String {
    let summary = details(&[("Zahlungscode", token), ("Betrag", &amount(amount_minor))]);
    let qr = token_qr(token).unwrap_or_default();
    page(
        "Zahlungscode",
        "/pay",
        &format!(
            "{summary}{qr}<p>Mit dem Code kann der Zahlende die Zahlungsdaten vor dem Bestätigen prüfen.</p><p class=\"help\">Die Vorschau kodiert nur den Test-Zahlungscode, keinen produktiven Zahlungslink. Du kannst den Code auch manuell eingeben.</p>"
        ),
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_and_attribute_contexts_encode_markup_metacharacters() {
        let special = "<&>\"'";
        let doc = confirm_payment(special, special, special, special, 509);
        assert!(doc.contains("&lt;&amp;&gt;&quot;&#39;"));
        assert!(!doc.contains(special));
        assert!(doc.contains("5,09"));
        assert!(!doc.contains(r#"name="amount""#));
        assert!(!doc.contains(r#"name="recipient""#));
    }

    #[test]
    fn login_is_post_and_not_a_link_with_credentials() {
        let doc = login("synthetic-value", None);
        assert!(doc.contains(r#"method="post" action="/login""#));
        assert!(doc.contains(r#"autocomplete="current-password""#));
        assert!(doc.contains(r#"lang="de""#));
        assert!(doc.contains(r##" href="#content""##));
        assert!(!doc.contains("<script"));
    }

    #[test]
    fn dashboard_and_profile_include_navigation_and_protected_actions() {
        assert!(dashboard("csrf", "citizen", 2500).contains("25,00"));
        let doc = profile("synthetic-csrf", "admin");
        assert!(doc.contains(r#"href="/profile" aria-current="page""#));
        assert!(doc.contains(r#"method="post" action="/logout""#));
        assert!(doc.contains(r#"name="csrf" value="synthetic-csrf""#));
        assert!(doc.contains("Administration"));
    }

    #[test]
    fn shows_leading_zero_in_sas_number_and_no_fake_qr() {
        let doc = identity("unused", "00123", "SYNTHETIC0");
        assert!(doc.contains("00123"));
        assert!(!doc.contains("class=\"payment-qr\""));
        assert!(!doc.contains("src=\"data:image"));
        assert!(doc.contains("noch nicht verfügbar"));
    }

    #[test]
    fn only_cashiers_and_admins_see_tills_navigation() {
        for role in ["cashier", "admin", "Kasse", "Admin"] {
            assert!(dashboard("csrf", role, 0).contains(r#"href="/cash""#));
        }
        for role in ["citizen", "Bürger", "operator", "guest", "not-cashier"] {
            assert!(!dashboard("csrf", role, 0).contains(r#"href="/cash""#));
        }
    }

    #[test]
    fn administrative_report_text_is_escaped_and_refund_is_post() {
        let doc = administrative(
            "csrf",
            &[ReportRow {
                id: 1,
                status: "new",
                title: "<&>",
                description: "test & kontrollieren",
            }],
            None,
        );
        assert!(doc.contains("&lt;&amp;&gt;"));
        assert!(!doc.contains("<&>"));
        assert!(doc.contains(r#"method="post" action="/refund""#));
        assert!(doc.contains(r#"name="original_tx""#));
        assert!(dashboard("csrf", "Admin", 0).contains(r#"href="/admin""#));
        assert!(!dashboard("csrf", "Kasse", 0).contains(r#"href="/admin""#));
    }

    #[test]
    fn synthetic_payment_token_has_inline_qr_and_manual_fallback() {
        let token = "00000000-0000-4000-8000-000000000001";
        let doc = payment_token("csrf", token, 100);
        assert!(doc.contains("<svg"));
        assert!(doc.contains("viewBox="));
        assert!(doc.contains("h1v1h-1z"));
        assert!(doc.contains(token));
        assert!(doc.contains("keinen produktiven Zahlungslink"));
        let malformed = payment_token("csrf", "<&>", 100);
        assert!(!malformed.contains("class=\"payment-qr\""));
        assert!(malformed.contains("&lt;&amp;&gt;"));
    }

    #[test]
    fn exact_minor_unit_display_without_overflow() {
        assert_eq!(amount(i64::MIN), "−92233720368547758,08");
        assert_eq!(amount(0), "0,00");
        assert_eq!(amount(1), "0,01");
    }
}
