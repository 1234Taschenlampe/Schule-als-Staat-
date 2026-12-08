//! Role-specific local tour. Only account-scoped progress is retained in process memory.

use super::{App, actor, denied, fail, page};
use axum::{
    Form, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use roth_bank::Role;
use serde::Deserialize;

struct Step {
    title: &'static str,
    path: &'static str,
    detail: &'static str,
}

const START: Step = Step {
    title: "Rundgang durch das Portal",
    path: "/",
    detail: "Auf der Startseite findest du die wichtigsten Bereiche für dein Konto.",
};
const ID: Step = Step {
    title: "Dein Bürgerausweis",
    path: "/id",
    detail: "Der digitale Testausweis zeigt Bürgerkennung und SAS-Nummer. Gedruckte Ausweise werden hier nicht geprüft.",
};
const BALANCE: Step = Step {
    title: "Dein Testguthaben",
    path: "/",
    detail: "Auf der Startseite siehst du dein Guthaben in der Schulwährung. Diese Vorschau nutzt nur Testbeträge.",
};
const PAY: Step = Step {
    title: "QR-Zahlungen",
    path: "/pay",
    detail: "Eine Testzahlung erfolgt erst nach deiner Bestätigung. Im Rundgang wird nichts bezahlt.",
};
const VOTE: Step = Step {
    title: "Mitbestimmen",
    path: "/votes",
    detail: "Hier findest du Abstimmungen. Im Rundgang wird keine Stimme abgegeben.",
};
const LOST: Step = Step {
    title: "Fundsachen",
    path: "/lost",
    detail: "Hier kannst du Verlorenes suchen und Gefundenes melden. Im Rundgang wird nichts gespeichert.",
};
const ATTENDANCE: Step = Step {
    title: "Anwesenheit erfassen",
    path: "/attendance",
    detail: "Als Operator kannst du geöffnete Anwesenheitslisten aufrufen und Testcodes erfassen.",
};
const CASHIER: Step = Step {
    title: "Kasse",
    path: "/cash",
    detail: "Hier erstellst du Test-Zahlungsanfragen. Das Bargeldbuch ist vom digitalen Guthaben getrennt.",
};
const CASH_BOOK: Step = Step {
    title: "Bargeldbuch",
    path: "/cash-sales",
    detail: "Barverkäufe werden getrennt von QR-Zahlungen erfasst. Der Rundgang legt keine Buchung an.",
};
const ADMIN: Step = Step {
    title: "Administration",
    path: "/admin",
    detail: "Die Verwaltung zeigt dir Funktionen für den Schulbetrieb sowie eingegangene Fehlermeldungen.",
};
const AREAS: Step = Step {
    title: "Bereiche",
    path: "/areas",
    detail: "Hier findest du die Bereiche des Portals, darunter Geschäfte und Raumplan.",
};
const PROFILE: Step = Step {
    title: "Dein Profil",
    path: "/profile",
    detail: "Im Profil findest du deine Rolle und den Rundgang. Bei vergessenen Passwörtern hilft der SAS IT-Support.",
};

fn steps(role: Role) -> &'static [Step] {
    match role {
        Role::Citizen => &[START, ID, BALANCE, PAY, VOTE, LOST],
        Role::Operator => &[START, ID, ATTENDANCE, VOTE, LOST],
        Role::Cashier => &[START, CASHIER, CASH_BOOK, PROFILE],
        Role::Admin => &[START, ADMIN, CASHIER, CASH_BOOK, PROFILE],
        _ => &[START, AREAS, PROFILE],
    }
}

#[derive(Default, Deserialize)]
struct GuideQuery {
    #[serde(default)]
    step: Option<usize>,
    #[serde(default)]
    replay: Option<u8>,
}

#[derive(Deserialize)]
struct Advance {
    csrf: String,
    step: usize,
}

pub(super) fn routes() -> Router<App> {
    Router::new().route("/guide", get(view).post(advance))
}

async fn view(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<GuideQuery>, QueryRejection>,
) -> Response {
    let Some((_, session, account)) = actor(&app, &headers, None) else {
        return denied();
    };
    let Ok(Query(query)) = query else {
        return fail(StatusCode::BAD_REQUEST, "Ungültiger Rundgang-Schritt.");
    };
    let steps = steps(account.role);
    let total = steps.len();
    let progress = app
        .memory
        .lock()
        .unwrap()
        .onboarding_steps
        .get(&account.account)
        .copied()
        .unwrap_or_default()
        .min(total);
    let replay = query.replay == Some(1) && progress == total;
    // The address is navigational only: it cannot unlock unseen steps or write progress.
    if progress == total && !replay {
        return page(roth_vegas_web::feature_page(
            "Rundgang abgeschlossen",
            "/profile",
            r#"<p>Du hast den Rundgang abgeschlossen. Solange diese lokale Vorschau läuft, bleibt der Abschluss auch nach dem Abmelden gespeichert.</p><p><a href="/guide?replay=1">Rundgang erneut ansehen</a></p><p><a href="/">Zum Portal</a></p>"#,
        ));
    }
    let index = query
        .step
        .unwrap_or(if replay { 1 } else { progress + 1 })
        .clamp(1, if replay { total } else { progress + 1 });
    let Step {
        title,
        path,
        detail,
    } = &steps[index - 1];
    let replay_suffix = if replay { "&amp;replay=1" } else { "" };
    let previous = if index > 1 {
        format!(
            r#"<p><a href="/guide?step={}{replay_suffix}">Zurück</a></p>"#,
            index - 1
        )
    } else {
        String::new()
    };
    let next = if index <= progress && index < total {
        format!(
            r#"<p><a href="/guide?step={}{replay_suffix}">Weiter</a></p>"#,
            index + 1
        )
    } else if replay {
        r#"<p><a href="/">Zum Portal</a></p>"#.to_owned()
    } else {
        let button = if index == total {
            "Abschließen"
        } else {
            "Weiter"
        };
        format!(
            r#"<form method="post" action="/guide"><input type="hidden" name="csrf" value="{}"><input type="hidden" name="step" value="{index}"><button type="submit">{button}</button></form>"#,
            session.csrf
        )
    };
    let leave = if replay {
        ""
    } else {
        r#"<p><a href="/">Später</a></p>"#
    };
    let body = format!(
        r#"<p>Schritt {index} von {total}</p><progress value="{index}" max="{total}" aria-label="Rundgang-Fortschritt">{index} von {total}</progress><h2>{title}</h2><p>{detail}</p><p><a href="{path}" target="_blank" rel="noopener">Bereich ansehen (neuer Tab)</a></p>{next}{previous}{leave}"#
    );
    page(roth_vegas_web::feature_page("Rundgang", "/profile", &body))
}

async fn advance(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<Advance>,
) -> Response {
    let Some((_, _, account)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    let total = steps(account.role).len();
    if input.step == 0 || input.step > total {
        return fail(StatusCode::BAD_REQUEST, "Ungültiger Rundgang-Schritt.");
    }
    let mut memory = app.memory.lock().unwrap();
    let progress = memory.onboarding_steps.entry(account.account).or_default();
    if input.step > *progress + 1 {
        return fail(
            StatusCode::CONFLICT,
            "Schließe zuerst den aktuellen Schritt ab.",
        );
    }
    if input.step == *progress + 1 {
        *progress += 1;
    }
    Redirect::to("/guide").into_response()
}
