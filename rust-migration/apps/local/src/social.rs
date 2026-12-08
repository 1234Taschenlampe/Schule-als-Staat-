//! Isolated counterpart to portal posts and lost property.
use super::{App, actor, denied, fail, page};
use axum::{
    Form, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use roth_bank::{Actor, Role};
use roth_local_store::{FixtureState, FixtureStore, Snapshot, StoreError};
use serde::{Deserialize, Serialize};
use std::{fmt::Write as _, path::Path};

const CAPACITY: usize = 300;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
enum Board {
    Bulletin,
    Blog,
    Lost,
}

impl Board {
    const fn path(self) -> &'static str {
        match self {
            Self::Bulletin => "/bulletin",
            Self::Blog => "/blog",
            Self::Lost => "/lost",
        }
    }

    const fn title(self) -> &'static str {
        match self {
            Self::Bulletin => "Schwarzes Brett",
            Self::Blog => "Projektblog",
            Self::Lost => "Fundbüro",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
enum Kind {
    Published,
    Draft,
    Lost,
    Found,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: u64,
    board: Board,
    author: u64,
    kind: Kind,
    title: String,
    body: String,
    location: String,
    resolved: bool,
}

impl Entry {
    fn visible(&self, user: Actor) -> bool {
        self.kind != Kind::Draft || user.role == Role::Admin
    }

    fn removable(&self, user: Actor) -> bool {
        user.role == Role::Admin
            || self.board == Board::Lost && self.author == user.account && !self.resolved
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entries {
    entries: Vec<Entry>,
    next: u64,
}

impl Entries {
    fn seeded() -> Self {
        Self {
            next: 4,
            entries: [Board::Bulletin, Board::Blog, Board::Lost]
                .into_iter()
                .enumerate()
                .map(|(i, board)| {
                    template(
                        i as u64 + 1,
                        board,
                        0,
                        if board == Board::Lost {
                            Kind::Found
                        } else {
                            Kind::Published
                        },
                    )
                })
                .collect(),
        }
    }
}

fn template(id: u64, board: Board, author: u64, kind: Kind) -> Entry {
    let (title, body, location) = match (board, author == 0) {
        (Board::Bulletin, true) => (
            "Test-Aushang",
            "Willkommen zur synthetischen Projektwoche.",
            "",
        ),
        (Board::Blog, true) => (
            "Projektblog zum Ausprobieren",
            "Hier stehen nur erfundene Beiträge.",
            "",
        ),
        (Board::Lost, true) => (
            "Test-Schlüsselanhänger",
            "Ein erfundener Gegenstand. Bitte keine echten Kontaktdaten einstellen.",
            "",
        ),
        (Board::Bulletin, false) => (
            "Test-Aushang: Pflanzenbörse",
            "Die fiktive Pflanzenbörse öffnet um zehn Uhr.",
            "",
        ),
        (Board::Blog, false) => (
            "Testbeitrag: Projekttagebuch",
            "Heute hat das fiktive Team das Portal getestet.",
            "",
        ),
        (Board::Lost, false) => (
            "Testfund: Blauer Stift",
            "Ein rein fiktiver Gegenstand für den Test.",
            "Beispielraum",
        ),
    };
    Entry {
        id,
        board,
        author,
        kind,
        title: title.into(),
        body: body.into(),
        location: location.into(),
        resolved: false,
    }
}

impl FixtureState for Entries {
    const KIND: &'static str = "social";
    const VERSION: u32 = 1;

    fn validate_fixture(&self) -> bool {
        self.entries.len() <= CAPACITY
            && self.next >= 4
            && self.entries.windows(2).all(|pair| pair[0].id < pair[1].id)
            && self.entries.iter().all(|e| {
                let allowed = match (e.board, e.kind, e.id) {
                    (Board::Bulletin, Kind::Published, 1)
                    | (Board::Blog, Kind::Published, 2)
                    | (Board::Lost, Kind::Found, 3) => e.author == 0,
                    (Board::Lost, Kind::Found | Kind::Lost, 4..) => (1..=994).contains(&e.author),
                    (Board::Bulletin | Board::Blog, Kind::Draft | Kind::Published, 4..) => {
                        e.author == 993
                    }
                    _ => false,
                };
                let fixed = template(e.id, e.board, e.author, e.kind);
                allowed
                    && e.id < self.next
                    && (!e.resolved || e.board == Board::Lost)
                    && e.title == fixed.title
                    && e.body == fixed.body
                    && e.location == fixed.location
            })
    }
}

pub(super) struct Social {
    state: Entries,
    snapshot: Option<FixtureStore<Entries>>,
    revision: Option<u64>,
}

impl Social {
    pub(super) fn seeded() -> Self {
        Self {
            state: Entries::seeded(),
            snapshot: None,
            revision: None,
        }
    }

    pub(super) fn persisted(dir: &Path) -> Result<Self, StoreError> {
        let snapshot = FixtureStore::new(dir, 256 * 1024)?;
        let (state, revision) = match snapshot.read()? {
            Some(Snapshot { payload, revision }) => (payload, Some(revision)),
            None => (Entries::seeded(), None),
        };
        Ok(Self {
            state,
            snapshot: Some(snapshot),
            revision,
        })
    }

    fn commit(&mut self, next: Entries) -> Result<(), StoreError> {
        if let Some(snapshot) = &self.snapshot {
            match snapshot.replace(self.revision, &next) {
                Ok(revision) => self.revision = Some(revision),
                Err(error @ StoreError::Durability(_)) => {
                    // The replacement happened. Re-read rather than encouraging duplicate writes.
                    if let Ok(Some(Snapshot { payload, revision })) = snapshot.read() {
                        self.state = payload;
                        self.revision = Some(revision);
                    }
                    return Err(error);
                }
                Err(error) => return Err(error),
            }
        }
        self.state = next;
        Ok(())
    }
}

#[derive(Deserialize)]
struct Change {
    csrf: String,
    action: String,
    id: Option<u64>,
    kind: Option<String>,
    title: Option<String>,
    body: Option<String>,
    location: Option<String>,
    fixture: Option<String>,
}

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/bulletin", get(bulletin_view).post(bulletin_change))
        .route("/blog", get(blog_view).post(blog_change))
        .route("/lost", get(lost_view).post(lost_change))
}

macro_rules! handlers {
    ($view:ident, $change:ident, $board:ident) => {
        async fn $view(State(app): State<App>, headers: HeaderMap) -> Response {
            render_board(&app, &headers, Board::$board)
        }
        async fn $change(
            State(app): State<App>,
            headers: HeaderMap,
            Form(form): Form<Change>,
        ) -> Response {
            match tokio::task::spawn_blocking(move || {
                change_board(&app, &headers, Board::$board, form)
            })
            .await
            {
                Ok(response) => response,
                Err(_) => fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Test-Speicher nicht verfügbar.",
                ),
            }
        }
    };
}
handlers!(bulletin_view, bulletin_change, Bulletin);
handlers!(blog_view, blog_change, Blog);
handlers!(lost_view, lost_change, Lost);

fn escape(value: &str) -> String {
    let mut result = String::new();
    for c in value.chars() {
        match c {
            '&' => result.push_str("&amp;"),
            '<' => result.push_str("&lt;"),
            '>' => result.push_str("&gt;"),
            '"' => result.push_str("&quot;"),
            '\'' => result.push_str("&#39;"),
            _ => result.push(c),
        }
    }
    result
}

fn form_start(path: &str, csrf: &str, action: &str) -> String {
    format!(
        r#"<form method="post" action="{path}"><input type="hidden" name="csrf" value="{}"><input type="hidden" name="action" value="{action}">"#,
        escape(csrf)
    )
}

fn render_board(app: &App, headers: &HeaderMap, board: Board) -> Response {
    let Some((_, session, user)) = actor(app, headers, None) else {
        return denied();
    };
    let Ok(store) = app.social.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Speicher nicht verfügbar.",
        );
    };
    let title = board.title();
    let path = board.path();
    let mut html = String::from(
        r#"<nav aria-label="Schulleben"><a href="/bulletin">Schwarzes Brett</a><a href="/blog">Projektblog</a><a href="/lost">Fundbüro</a></nav><p>Lokale Vorschau. Nur erfundene Inhalte, keine Namen oder Kontaktdaten.</p>"#,
    );
    let durable = store.snapshot.is_some();
    if durable {
        html.push_str("<p>Testdatei aktiv. Nur der vorgegebene Beispieltext wird gespeichert.</p>");
    }
    if board == Board::Lost || user.role == Role::Admin {
        html.push_str(&form_start(path, &session.csrf, "create"));
        let kind = if board == Board::Lost {
            r#"<label for="entry-kind">Meldung</label><select id="entry-kind" name="kind"><option value="lost">Verloren</option><option value="found">Gefunden</option></select>"#
        } else {
            r#"<label for="entry-kind">Sichtbarkeit</label><select id="entry-kind" name="kind"><option value="published">Veröffentlicht</option><option value="draft">Entwurf, nur Admin</option></select>"#
        };
        html.push_str(kind);
        if durable {
            let fixed = template(4, board, user.account, Kind::Published);
            let _ = write!(
                html,
                r#"<label for="entry-fixture">Beispiel</label><select id="entry-fixture" name="fixture"><option value="example">{}</option></select>"#,
                escape(&fixed.title)
            );
        } else {
            if board == Board::Lost {
                html.push_str(r#"<label for="entry-location">Ort (optional)</label><input id="entry-location" name="location" maxlength="120">"#);
            }
            let (max_title, max_body) = if board == Board::Lost {
                (120, 1200)
            } else {
                (140, 4000)
            };
            let _ = write!(
                html,
                r#"<label for="entry-title">Titel</label><input id="entry-title" name="title" minlength="4" maxlength="{max_title}" required><label for="entry-body">Beschreibung</label><textarea id="entry-body" name="body" maxlength="{max_body}" required></textarea>"#
            );
        }
        html.push_str(r#"<button type="submit">Eintrag speichern</button></form>"#);
    }
    html.push_str("<h2>Einträge</h2>");
    for e in store
        .state
        .entries
        .iter()
        .rev()
        .filter(|e| e.board == board && e.visible(user))
    {
        let kind = match e.kind {
            Kind::Draft => "Entwurf · nur Admin",
            Kind::Found => "Gefunden",
            Kind::Lost => "Verloren",
            Kind::Published => "Veröffentlicht",
        };
        let status = if board != Board::Lost {
            ""
        } else if e.resolved {
            " · Erledigt"
        } else {
            " · Offen"
        };
        let _ = write!(
            html,
            "<article><h3>{}</h3><p>{kind}{status}</p><p>{}</p>",
            escape(&e.title),
            escape(&e.body)
        );
        if !e.location.is_empty() {
            let _ = write!(html, "<p>Ort: {}</p>", escape(&e.location));
        }
        if e.removable(user) {
            html.push_str(&form_start(path, &session.csrf, "delete"));
            let _ = write!(
                html,
                r#"<input type="hidden" name="id" value="{}"><button type="submit">Eintrag löschen</button></form>"#,
                e.id
            );
        }
        if user.role == Role::Admin && e.kind == Kind::Draft {
            html.push_str(&form_start(path, &session.csrf, "publish"));
            let _ = write!(
                html,
                r#"<input type="hidden" name="id" value="{}"><button type="submit">Entwurf veröffentlichen</button></form>"#,
                e.id
            );
        }
        if user.role == Role::Admin && board == Board::Lost && !e.resolved {
            html.push_str(&form_start(path, &session.csrf, "resolve"));
            let _ = write!(
                html,
                r#"<input type="hidden" name="id" value="{}"><button type="submit">Als erledigt markieren</button></form>"#,
                e.id
            );
        }
        html.push_str("</article><hr>");
    }
    page(super::web::feature_page(title, "/areas", &html))
}

fn change_board(app: &App, headers: &HeaderMap, board: Board, form: Change) -> Response {
    let Some((_, _, user)) = actor(app, headers, Some(&form.csrf)) else {
        return denied();
    };
    if (board != Board::Lost || form.action == "resolve") && user.role != Role::Admin {
        return denied();
    }
    let Ok(mut store) = app.social.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Speicher nicht verfügbar.",
        );
    };
    let mut next = store.state.clone();
    match form.action.as_str() {
        "create" => {
            if next.entries.len() >= CAPACITY {
                return fail(StatusCode::CONFLICT, "Test-Speicher ist voll.");
            }
            let Some(kind) = (match (board, form.kind.as_deref()) {
                (Board::Lost, Some("lost")) => Some(Kind::Lost),
                (Board::Lost, Some("found")) => Some(Kind::Found),
                (Board::Bulletin | Board::Blog, Some("published")) => Some(Kind::Published),
                (Board::Bulletin | Board::Blog, Some("draft")) => Some(Kind::Draft),
                _ => None,
            }) else {
                return fail(StatusCode::BAD_REQUEST, "Eintragsart ungültig.");
            };
            let id = next.next;
            let Some(sequential) = id.checked_add(1) else {
                return fail(StatusCode::CONFLICT, "Kein freier Test-Eintrag.");
            };
            let entry = if store.snapshot.is_some() {
                if form.fixture.as_deref() != Some("example")
                    || form.title.is_some()
                    || form.body.is_some()
                    || form.location.is_some()
                {
                    return fail(
                        StatusCode::BAD_REQUEST,
                        "Nur der vorgegebene Beispieltext ist erlaubt.",
                    );
                }
                template(id, board, user.account, kind)
            } else {
                let (max_title, min_body, max_body) = if board == Board::Lost {
                    (120, 5, 1200)
                } else {
                    (140, 4, 4000)
                };
                let Some(title) = clean(form.title, 4, max_title) else {
                    return fail(StatusCode::BAD_REQUEST, "Titellänge ungültig.");
                };
                let Some(body) = clean(form.body, min_body, max_body) else {
                    return fail(StatusCode::BAD_REQUEST, "Beschreibungslänge ungültig.");
                };
                let Some(location) = clean(
                    Some(form.location.unwrap_or_default()),
                    0,
                    if board == Board::Lost { 120 } else { 0 },
                ) else {
                    return fail(StatusCode::BAD_REQUEST, "Ort ungültig.");
                };
                Entry {
                    id,
                    board,
                    author: user.account,
                    kind,
                    title,
                    body,
                    location,
                    resolved: false,
                }
            };
            next.next = sequential;
            next.entries.push(entry);
        }
        "delete" | "resolve" | "publish" => {
            let Some(pos) = next
                .entries
                .iter()
                .position(|e| e.board == board && Some(e.id) == form.id)
            else {
                return fail(StatusCode::NOT_FOUND, "Eintrag nicht gefunden.");
            };
            match form.action.as_str() {
                "resolve" if board == Board::Lost && user.role == Role::Admin => {
                    next.entries[pos].resolved = true;
                }
                "delete" if next.entries[pos].removable(user) => {
                    next.entries.remove(pos);
                }
                "publish" if next.entries[pos].kind == Kind::Draft && user.role == Role::Admin => {
                    next.entries[pos].kind = Kind::Published;
                }
                _ => return denied(),
            }
        }
        _ => return fail(StatusCode::BAD_REQUEST, "Unbekannte Aktion."),
    }
    match store.commit(next) {
        Ok(()) => Redirect::to(board.path()).into_response(),
        Err(StoreError::Conflict) => fail(
            StatusCode::CONFLICT,
            "Testdatei wurde geändert. Starte die lokale Vorschau neu.",
        ),
        Err(StoreError::Durability(_)) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Testdatei ersetzt, Dauerhaftigkeit nicht bestätigt. Bitte erst die Übersicht neu laden.",
        ),
        Err(_) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Testdatei konnte nicht gespeichert werden.",
        ),
    }
}

fn clean(value: Option<String>, min: usize, max: usize) -> Option<String> {
    let value = value.as_deref()?.trim();
    ((min..=max).contains(&value.chars().count())
        && value
            .chars()
            .all(|c| !c.is_control() || matches!(c, '\t' | '\r' | '\n')))
    .then(|| value.to_owned())
}
