//! Isolated, process-local counterpart to the V5 portal posts and V6 lost property.
use super::{App, actor, denied, fail, page};
use axum::{
    Form, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use roth_bank::{Actor, Role};
use serde::Deserialize;
use std::fmt::Write as _;

const CAPACITY: usize = 300;

#[derive(Clone, Copy, PartialEq, Eq)]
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Published,
    Draft,
    Lost,
    Found,
}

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

pub(super) struct Social {
    entries: Vec<Entry>,
    next: u64,
}

impl Social {
    pub(super) fn seeded() -> Self {
        Self {
            next: 4,
            entries: [
                (
                    Board::Bulletin,
                    Kind::Published,
                    "Test-Aushang",
                    "Willkommen zur synthetischen Projektwoche.",
                ),
                (
                    Board::Blog,
                    Kind::Published,
                    "Projektblog zum Ausprobieren",
                    "Hier stehen nur erfundene Beiträge.",
                ),
                (
                    Board::Lost,
                    Kind::Found,
                    "Test-Schlüsselanhänger",
                    "Ein erfundener Gegenstand. Bitte keine echten Kontaktdaten einstellen.",
                ),
            ]
            .into_iter()
            .enumerate()
            .map(|(i, (board, kind, title, body))| Entry {
                id: i as u64 + 1,
                author: 0,
                board,
                kind,
                title: title.into(),
                body: body.into(),
                location: String::new(),
                resolved: false,
            })
            .collect(),
        }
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
            change_board(&app, &headers, Board::$board, form)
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
    if board == Board::Lost || user.role == Role::Admin {
        html.push_str(&form_start(path, &session.csrf, "create"));
        let kind = if board == Board::Lost {
            r#"<label for="entry-kind">Meldung</label><select id="entry-kind" name="kind"><option value="lost">Verloren</option><option value="found">Gefunden</option></select><label for="entry-location">Ort (optional)</label><input id="entry-location" name="location" maxlength="120">"#
        } else {
            r#"<label for="entry-kind">Sichtbarkeit</label><select id="entry-kind" name="kind"><option value="published">Veröffentlicht</option><option value="draft">Entwurf, nur Admin</option></select>"#
        };
        let (max_title, max_body) = if board == Board::Lost {
            (120, 1200)
        } else {
            (140, 4000)
        };
        let _ = write!(
            html,
            r#"{kind}<label for="entry-title">Titel</label><input id="entry-title" name="title" minlength="4" maxlength="{max_title}" required><label for="entry-body">Beschreibung</label><textarea id="entry-body" name="body" maxlength="{max_body}" required></textarea><button type="submit">Eintrag speichern</button></form>"#
        );
    }
    html.push_str("<h2>Einträge</h2>");
    for e in store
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
    match form.action.as_str() {
        "create" => {
            if store.entries.len() >= CAPACITY {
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
            let id = store.next;
            let Some(next) = id.checked_add(1) else {
                return fail(StatusCode::CONFLICT, "Kein freier Test-Eintrag.");
            };
            store.next = next;
            store.entries.push(Entry {
                id,
                board,
                author: user.account,
                kind,
                title,
                body,
                location,
                resolved: false,
            });
        }
        "delete" | "resolve" => {
            let Some(pos) = store
                .entries
                .iter()
                .position(|e| e.board == board && Some(e.id) == form.id)
            else {
                return fail(StatusCode::NOT_FOUND, "Eintrag nicht gefunden.");
            };
            if form.action == "resolve" && board == Board::Lost {
                store.entries[pos].resolved = true;
            } else if form.action == "delete" && store.entries[pos].removable(user) {
                store.entries.remove(pos);
            } else {
                return denied();
            }
        }
        _ => return fail(StatusCode::BAD_REQUEST, "Unbekannte Aktion."),
    }
    Redirect::to(board.path()).into_response()
}

fn clean(value: Option<String>, min: usize, max: usize) -> Option<String> {
    let value = value.as_deref()?.trim();
    ((min..=max).contains(&value.chars().count())
        && value
            .chars()
            .all(|c| !c.is_control() || matches!(c, '\t' | '\r' | '\n')))
    .then(|| value.to_owned())
}
