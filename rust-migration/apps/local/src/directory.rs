//! Server-rendered module directory and process-local catalogs for the isolated Rust portal.
//! School room labels are public design references; events and shops are fixtures.

use super::{App, actor, denied, fail, now, page};
use axum::{
    Form,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
};
use roth_bank::Role;
use serde::Deserialize;
use std::{collections::BTreeSet, fmt::Write};

struct Room {
    code: &'static str,
    label: &'static str,
    page: u8,
    point: Option<(f64, f64)>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CatalogKind {
    Shop,
    Event,
}

impl CatalogKind {
    const fn path(self) -> &'static str {
        match self {
            Self::Shop => "/shops",
            Self::Event => "/events",
        }
    }

    const fn title(self) -> &'static str {
        match self {
            Self::Shop => "Geschäfte",
            Self::Event => "Veranstaltungen",
        }
    }
}

struct Listing {
    id: u64,
    kind: CatalogKind,
    title: String,
    meta: String,
    detail: String,
    start: String,
    end: String,
    starts_at: u64,
    archived: bool,
    attendees: BTreeSet<u64>,
}

pub(super) struct Catalog {
    entries: Vec<Listing>,
    next_id: u64,
}

impl Catalog {
    pub(super) fn seeded() -> Self {
        use CatalogKind::{Event, Shop};
        let entries = [
            (
                Shop,
                "Test-Bäckerei",
                "A003 · Erdgeschoss",
                "Beispiel für einen Verkaufsstand. Hier wird nichts bestellt oder bezahlt.",
                "",
                "",
            ),
            (
                Shop,
                "Demo-Werkstatt",
                "C106 · 1. Obergeschoss",
                "Beispiel für einen Werkstand. Es gibt keinen echten Warenbestand.",
                "",
                "",
            ),
            (
                Shop,
                "Test-Lesecafé",
                "D201 · 2. Obergeschoss",
                "Beispiel für einen Treffpunkt mit Kasse. Kein echter Betrieb.",
                "",
                "",
            ),
            (
                Event,
                "Eröffnung (Demo)",
                "",
                "Beispieltermin für die Eröffnung der Projektwoche. Nicht bestätigt.",
                "2027-07-12T09:00",
                "2027-07-12T10:00",
            ),
            (
                Event,
                "Werkstattführung (Demo)",
                "C106",
                "Beispieltermin für einen Werkstattbesuch. Nur eine Testanmeldung.",
                "2027-07-14T11:00",
                "2027-07-14T12:00",
            ),
            (
                Event,
                "Abschlussrunde (Demo)",
                "",
                "Beispieltermin zum Ende der Projektwoche. Nicht bestätigt.",
                "2027-07-16T12:00",
                "2027-07-16T13:00",
            ),
        ]
        .into_iter()
        .enumerate()
        .map(|(i, (kind, title, meta, detail, start, end))| Listing {
            id: i as u64 + 1,
            kind,
            title: title.into(),
            meta: meta.into(),
            detail: detail.into(),
            start: start.into(),
            end: end.into(),
            starts_at: parse_utc(start).unwrap_or_default(),
            archived: false,
            attendees: BTreeSet::new(),
        })
        .collect();
        Self {
            entries,
            next_id: 7,
        }
    }
}

#[derive(Default, Deserialize)]
pub(super) struct Filters {
    q: Option<String>,
    floor: Option<u8>,
}

impl Filters {
    fn query(&self) -> String {
        self.q
            .as_deref()
            .unwrap_or_default()
            .trim()
            .chars()
            .take(64)
            .collect()
    }
    fn floor(&self) -> u8 {
        self.floor
            .filter(|floor| (4..=6).contains(floor))
            .unwrap_or_default()
    }
}

pub(super) fn escape(value: &str) -> String {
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

fn matches(q: &str, values: &[&str]) -> bool {
    q.is_empty() || values.iter().any(|v| v.to_lowercase().contains(q))
}

fn render(title: &str, body: &str) -> String {
    super::web::feature_page(title, "/areas", body)
}

fn search(action: &str, query: &str, floor: u8) -> String {
    let query = escape(query);
    let mut html = format!(
        r#"<form method="get" action="{action}"><label for="directory-search">Suchen</label><input id="directory-search" type="search" name="q" maxlength="64" value="{query}">"#
    );
    if floor != u8::MAX {
        html.push_str(r#"<label for="directory-floor">Stockwerk</label><select id="directory-floor" name="floor">"#);
        for (value, label) in [
            (0, "Alle Stockwerke"),
            (4, "Erdgeschoss"),
            (5, "1. Obergeschoss"),
            (6, "2. Obergeschoss"),
        ] {
            let selected = if value == floor { " selected" } else { "" };
            write!(
                html,
                r#"<option value="{value}"{selected}>{label}</option>"#
            )
            .unwrap();
        }
        html.push_str("</select>");
    }
    html.push_str(r#"<button type="submit">Anzeigen</button></form>"#);
    html
}

pub(super) async fn areas(
    State(app): State<App>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Response {
    let Some((_, _, user)) = actor(&app, &headers, None) else {
        return denied();
    };
    let query = filters.query();
    let q = query.to_lowercase();
    let mut body = search("/areas", &query, u8::MAX);
    type DirectoryGroup = (
        &'static str,
        &'static [(&'static str, &'static str, &'static str)],
    );
    let groups: &[DirectoryGroup] = &[
        (
            "Mein Bereich",
            &[
                ("Ausweis", "/id", "Digitale Testkennung"),
                ("Bezahlen", "/pay", "Zahlungen mit Testguthaben"),
                ("Profil", "/profile", "Lokales Testkonto"),
            ],
        ),
        (
            "Organisation",
            &[
                ("Raumplan", "/map", "Klassenräume nach Stockwerk"),
                ("Raumreservierungen", "/rooms", "Räume zeitlich reservieren"),
                ("Geschäfte", "/shops", "Verkaufsstände mit Beispieldaten"),
            ],
        ),
        (
            "Schulleben",
            &[
                (
                    "Veranstaltungen",
                    "/events",
                    "Termine und Ankündigungen ansehen",
                ),
                ("Schwarzes Brett", "/bulletin", "Mitteilungen lesen"),
                ("Blog", "/blog", "Berichte zur Projektwoche lesen"),
                (
                    "Fundbüro",
                    "/lost",
                    "Fundstücke und Verlustmeldungen ansehen",
                ),
                (
                    "Fehler melden",
                    "/report",
                    "Rückmeldung zur lokalen Vorschau",
                ),
            ],
        ),
        (
            "Staat & Mitbestimmung",
            &[
                ("Abstimmungen", "/votes", "Lokale Testwahl"),
                ("Anwesenheit", "/attendance", "Teilnahme mit Testcode"),
                (
                    "Arbeitszeit",
                    "/hours",
                    "Arbeitszeiten erfassen und ansehen",
                ),
            ],
        ),
    ];
    let mut count = 0;
    for &(heading, entries) in groups {
        let mut rows = String::new();
        for &(name, uri, description) in entries {
            if (uri != "/hours" || user.role != Role::Cashier)
                && matches(&q, &[heading, name, description])
            {
                write!(
                    rows,
                    r#"<li><a href="{uri}"><strong>{name}</strong></a> · {description}</li>"#
                )
                .unwrap();
                count += 1;
            }
        }
        if !rows.is_empty() {
            write!(body, "<section><h2>{heading}</h2><ul>{rows}</ul></section>").unwrap();
        }
    }
    if count == 0 {
        body.push_str(r#"<p role="status">Kein passender Bereich.</p>"#);
    }
    page(render("Bereiche", &body))
}

fn dot_plot(body: &mut String, rooms: &[&Room]) {
    body.push_str(r##"<figure><svg width="100%" viewBox="0 0 1000 480" role="group" aria-labelledby="plan-title" xmlns="http://www.w3.org/2000/svg"><title id="plan-title">Raumpunkte aus dem Referenzplan</title><rect x="1" y="1" width="998" height="478" rx="8" fill="#f3f7f3" stroke="#92a698"/>"##);
    for room in rooms {
        if let Some((x, y)) = room.point {
            let x = x * 10.0;
            let y = y * 4.65;
            write!(
                body,
                r##"<a href="#room-{code}" aria-label="{code}"><circle cx="{x:.2}" cy="{y:.2}" r="8" fill="#194d38" stroke="#fff" stroke-width="2"/><title>{code}</title></a>"##,
                code = room.code
            )
            .unwrap();
        }
    }
    body.push_str("</svg><figcaption>Raumpunkte aus dem Referenzplan; ohne Grundriss und nicht maßstabsgetreu.</figcaption></figure>");
}

pub(super) async fn map(
    State(app): State<App>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Response {
    if actor(&app, &headers, None).is_none() {
        return denied();
    }
    let query = filters.query();
    let q = query.to_lowercase();
    let floor = filters.floor();
    let mut body = search("/map", &query, floor);
    let rooms = ROOMS
        .iter()
        .filter(|r| (floor == 0 || floor == r.page) && matches(&q, &[r.code, r.label]))
        .collect::<Vec<_>>();
    let count = rooms.len();
    let unit = if count == 1 {
        "Klassenraum"
    } else {
        "Klassenräume"
    };
    write!(
        body,
        r#"<p role="status">{count} {unit} gefunden.</p><p>Die Raumbezeichnungen stammen aus dem dokumentierten Schulplan. Reservierungen sind in der Vorschau nur mit Testdaten möglich.</p>"#
    )
    .unwrap();
    if floor != 0 && rooms.iter().any(|r| r.point.is_some()) {
        dot_plot(&mut body, &rooms);
    }
    if !rooms.is_empty() {
        body.push_str(r#"<section aria-labelledby="room-list"><h2 id="room-list">Orte im Schulgebäude</h2><dl class="details">"#);
        for room in rooms {
            let note = if room.point.is_none() {
                " · kein separat belegter Raumpunkt"
            } else {
                ""
            };
            write!(
                body,
                r#"<div id="room-{code}"><dt>{code}</dt><dd>{label}{note}</dd></div>"#,
                code = room.code,
                label = room.label
            )
            .unwrap();
        }
        body.push_str("</dl></section>");
    }
    body.push_str(r#"<p><a href="/rooms">Zu den Raumreservierungen</a></p>"#);
    page(render("Raumplan", &body))
}

mod catalog;
pub(super) use catalog::{german_date, parse_utc};

pub(super) fn classroom_options() -> impl Iterator<Item = (&'static str, &'static str)> {
    ROOMS.iter().map(|room| (room.code, room.label))
}
pub(super) use catalog::{event_action, events, shop_action, shops};

// Public reference: 20261023_rng_official_classrooms_47.sql. D102 has no pin.
const ROOMS: &[Room] = &[
    Room {
        code: "A003",
        label: "Gebäude A · Erdgeschoss",
        page: 4,
        point: Some((41.63, 64.41)),
    },
    Room {
        code: "A006",
        label: "Gebäude A · Erdgeschoss",
        page: 4,
        point: Some((41.5, 57.31)),
    },
    Room {
        code: "A007",
        label: "Gebäude A · Erdgeschoss",
        page: 4,
        point: Some((41.49, 52.8)),
    },
    Room {
        code: "A008",
        label: "Gebäude A · Erdgeschoss",
        page: 4,
        point: Some((41.49, 48.28)),
    },
    Room {
        code: "C002",
        label: "Gebäude C · Erdgeschoss",
        page: 4,
        point: Some((45.63, 40.47)),
    },
    Room {
        code: "C003",
        label: "Gebäude C · Erdgeschoss",
        page: 4,
        point: Some((51.33, 40.47)),
    },
    Room {
        code: "E101",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((41.97, 88.9)),
    },
    Room {
        code: "E103",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((42.91, 94.49)),
    },
    Room {
        code: "E104",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((48.03, 93.12)),
    },
    Room {
        code: "E105",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((48.02, 89.0)),
    },
    Room {
        code: "E106",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((48.14, 83.83)),
    },
    Room {
        code: "E107",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((48.14, 79.49)),
    },
    Room {
        code: "E109",
        label: "Gebäude E · Erdgeschoss",
        page: 4,
        point: Some((41.95, 80.87)),
    },
    Room {
        code: "D102",
        label: "Gebäude D · 1. Obergeschoss",
        page: 5,
        point: None,
    },
    Room {
        code: "D103",
        label: "Gebäude D · 1. Obergeschoss",
        page: 5,
        point: Some((30.23, 20.85)),
    },
    Room {
        code: "D104",
        label: "Gebäude D · 1. Obergeschoss",
        page: 5,
        point: Some((34.57, 15.57)),
    },
    Room {
        code: "D108",
        label: "Gebäude D · 1. Obergeschoss",
        page: 5,
        point: Some((34.58, 9.06)),
    },
    Room {
        code: "C106",
        label: "Gebäude C · 1. Obergeschoss",
        page: 5,
        point: Some((57.7, 26.85)),
    },
    Room {
        code: "C107",
        label: "Gebäude C · 1. Obergeschoss",
        page: 5,
        point: Some((51.29, 26.85)),
    },
    Room {
        code: "A108",
        label: "Gebäude A · 1. Obergeschoss",
        page: 5,
        point: Some((33.16, 62.42)),
    },
    Room {
        code: "A109",
        label: "Gebäude A · 1. Obergeschoss",
        page: 5,
        point: Some((26.52, 62.42)),
    },
    Room {
        code: "A110",
        label: "Gebäude A · 1. Obergeschoss",
        page: 5,
        point: Some((20.43, 62.42)),
    },
    Room {
        code: "A111",
        label: "Gebäude A · 1. Obergeschoss",
        page: 5,
        point: Some((13.06, 62.33)),
    },
    Room {
        code: "A112",
        label: "Gebäude A · 1. Obergeschoss",
        page: 5,
        point: Some((4.85, 62.33)),
    },
    Room {
        code: "A113",
        label: "Gebäude A · 1. Obergeschoss",
        page: 5,
        point: Some((4.85, 66.21)),
    },
    Room {
        code: "E205",
        label: "Gebäude E · 1. Obergeschoss",
        page: 5,
        point: Some((48.12, 94.1)),
    },
    Room {
        code: "E209",
        label: "Gebäude E · 1. Obergeschoss",
        page: 5,
        point: Some((43.01, 78.41)),
    },
    Room {
        code: "D201",
        label: "Gebäude D · 2. Obergeschoss",
        page: 6,
        point: Some((30.26, 21.09)),
    },
    Room {
        code: "D202",
        label: "Gebäude D · 2. Obergeschoss",
        page: 6,
        point: Some((34.14, 19.51)),
    },
    Room {
        code: "D203",
        label: "Gebäude D · 2. Obergeschoss",
        page: 6,
        point: Some((34.41, 15.57)),
    },
    Room {
        code: "D206",
        label: "Gebäude D · 2. Obergeschoss",
        page: 6,
        point: Some((34.41, 9.2)),
    },
    Room {
        code: "C201",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((39.22, 40.28)),
    },
    Room {
        code: "C202",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((45.72, 40.28)),
    },
    Room {
        code: "C203",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((51.67, 40.28)),
    },
    Room {
        code: "C204",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((57.75, 40.28)),
    },
    Room {
        code: "C206",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((57.75, 35.45)),
    },
    Room {
        code: "C210",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((57.52, 26.9)),
    },
    Room {
        code: "C211",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((51.42, 26.9)),
    },
    Room {
        code: "C212",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((45.46, 26.9)),
    },
    Room {
        code: "C213",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((39.03, 26.9)),
    },
    Room {
        code: "C216",
        label: "Gebäude C · 2. Obergeschoss",
        page: 6,
        point: Some((38.98, 35.45)),
    },
    Room {
        code: "A202",
        label: "Gebäude A · 2. Obergeschoss",
        page: 6,
        point: Some((33.23, 66.93)),
    },
    Room {
        code: "A207",
        label: "Gebäude A · 2. Obergeschoss",
        page: 6,
        point: Some((26.6, 62.2)),
    },
    Room {
        code: "A208",
        label: "Gebäude A · 2. Obergeschoss",
        page: 6,
        point: Some((20.25, 62.2)),
    },
    Room {
        code: "A209",
        label: "Gebäude A · 2. Obergeschoss",
        page: 6,
        point: Some((13.3, 62.2)),
    },
    Room {
        code: "A210",
        label: "Gebäude A · 2. Obergeschoss",
        page: 6,
        point: Some((5.1, 62.2)),
    },
    Room {
        code: "A211",
        label: "Gebäude A · 2. Obergeschoss",
        page: 6,
        point: Some((5.08, 66.1)),
    },
];
