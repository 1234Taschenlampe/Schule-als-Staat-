use super::*;
use axum::extract::{Path, Query};
use roth_attendance::{Attendance, AttendanceError, Member, Role as AttendanceRole, ScanOutcome};

fn directory_id(account: u64) -> Uuid {
    Uuid::from_u128(0x1287_6d00_0000_4000_8000_0000_0000_0000 | u128::from(account))
}

pub(super) fn attendance_seed() -> Attendance {
    Attendance::new((1..=994).map(|id| Member {
        id: directory_id(id),
        role: match id {
            993 => AttendanceRole::Admin,
            994 => AttendanceRole::Checker,
            _ => AttendanceRole::Member,
        },
        school_verified: (1..=991).contains(&id),
        sas_number: (id <= 991).then(|| format!("{:05}", 50_000 + id)),
    }))
    .expect("valid synthetic attendance directory")
}

#[derive(Deserialize)]
pub(super) struct CivicInput {
    csrf: String,
    action: String,
    title: Option<String>,
    session: Option<String>,
    token: Option<String>,
    poll: Option<u64>,
    option: Option<u64>,
    option_one: Option<String>,
    option_two: Option<String>,
    minutes: Option<u16>,
}

#[derive(Default)]
struct AttendanceFeedback<'a> {
    selected: Option<Uuid>,
    status: Option<&'a str>,
    error: Option<&'a str>,
    pass: Option<&'a str>,
}

fn attendance_page(
    app: &App,
    session: &Session,
    actor: Actor,
    feedback: AttendanceFeedback<'_>,
) -> Response {
    let manager = matches!(actor.role, Role::Admin | Role::Operator);
    let list = if manager {
        match app
            .attendance
            .list_sessions(directory_id(actor.account), now())
        {
            Ok(list) => list,
            Err(_) => {
                return fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Anwesenheit derzeit nicht verfügbar.",
                );
            }
        }
    } else {
        Vec::new()
    };
    let active = feedback
        .selected
        .and_then(|id| list.iter().find(|entry| entry.id == id && entry.is_open))
        .or_else(|| list.iter().find(|entry| entry.is_open));
    let selected = active.map(|entry| entry.id.to_string());
    let lists = list
        .iter()
        .map(|entry| web::AttendanceList {
            id: entry.id.to_string(),
            title: &entry.title,
            open: entry.is_open,
            scans: entry.scans,
        })
        .collect::<Vec<_>>();
    let history = if actor.role == Role::Citizen {
        match app.attendance.my_history(directory_id(actor.account)) {
            Ok(items) => items.into_iter().map(|item| item.title).collect(),
            Err(_) => {
                return fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Anwesenheit derzeit nicht verfügbar.",
                );
            }
        }
    } else {
        Vec::new()
    };
    let html = web::attendance(web::AttendanceView {
        csrf: &session.csrf,
        session: selected.as_deref(),
        can_open: manager,
        can_issue_pass: actor.role == Role::Citizen,
        can_scan: manager,
        pass: feedback.pass,
        count: active.map(|s| s.scans),
        status: feedback.status,
        error: feedback.error,
        lists: &lists,
        history: &history,
    });
    if feedback.error.is_some() {
        (StatusCode::CONFLICT, Html(html)).into_response()
    } else {
        page(html)
    }
}

#[derive(Deserialize)]
pub(super) struct AttendanceQuery {
    list: Option<String>,
}

pub(super) async fn attendance_view(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<AttendanceQuery>,
) -> Response {
    let Some((_, session, a)) = actor(&app, &headers, None) else {
        return denied();
    };
    if !matches!(a.role, Role::Citizen | Role::Admin | Role::Operator) {
        return denied();
    }
    let selected = match query.list {
        Some(id) => match Uuid::parse_str(&id) {
            Ok(id) => Some(id),
            Err(_) => return fail(StatusCode::BAD_REQUEST, "Ungültige Test-Listennummer."),
        },
        None => None,
    };
    attendance_page(
        &app,
        &session,
        a,
        AttendanceFeedback {
            selected,
            ..AttendanceFeedback::default()
        },
    )
}

pub(super) async fn attendance_details(
    State(app): State<App>,
    Path(list): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some((_, _, a)) = actor(&app, &headers, None)
        .filter(|(_, _, a)| matches!(a.role, Role::Admin | Role::Operator))
    else {
        return denied();
    };
    let Ok(list) = Uuid::parse_str(&list) else {
        return fail(StatusCode::BAD_REQUEST, "Ungültige Test-Listennummer.");
    };
    match app.attendance.session_roster(directory_id(a.account), list) {
        Ok(records) => page(web::attendance_roster(
            &records
                .into_iter()
                .map(|row| row.sas_number)
                .collect::<Vec<_>>(),
        )),
        Err(AttendanceError::NotFound) => {
            fail(StatusCode::NOT_FOUND, "Anwesenheitsliste nicht gefunden.")
        }
        Err(_) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Anwesenheit derzeit nicht verfügbar.",
        ),
    }
}

fn attendance_error(error: AttendanceError) -> &'static str {
    match error {
        AttendanceError::PassCooldown => {
            "Bitte warte kurz, bevor du einen neuen Testcode erstellst."
        }
        AttendanceError::InvalidPass => "Der Testcode ist ungültig oder abgelaufen.",
        AttendanceError::Closed => "Diese Anwesenheitsliste ist geschlossen.",
        _ => "Anwesenheitsaktion nicht möglich. Prüfe Liste und Testcode.",
    }
}

pub(super) async fn attendance_action(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<CivicInput>,
) -> Response {
    let Some((_, session, a)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    let id = directory_id(a.account);
    let manager = matches!(a.role, Role::Admin | Role::Operator);
    let t = now();
    let result = match input.action.as_str() {
        "open" if manager => {
            let duration = input.minutes.unwrap_or(30);
            if !matches!(duration, 30 | 60 | 120 | 240) {
                return fail(StatusCode::BAD_REQUEST, "Wähle eine angebotene Testdauer.");
            }
            app.attendance
                .create_session(id, input.title.as_deref().unwrap_or("").trim(), duration, t)
                .map(|list| AttendanceFeedback {
                    selected: Some(list),
                    status: Some("Test-Anwesenheitsliste geöffnet."),
                    ..AttendanceFeedback::default()
                })
        }
        "pass" if a.role == Role::Citizen => match app.attendance.issue_self_pass(id, t) {
            Ok(pass) => {
                return attendance_page(
                    &app,
                    &session,
                    a,
                    AttendanceFeedback {
                        pass: Some(pass.as_qr()),
                        status: Some("Testcode gilt zwei Minuten."),
                        ..AttendanceFeedback::default()
                    },
                );
            }
            Err(e) => Err(e),
        },
        "scan" | "close" if manager => {
            let Some(list) = input.session.and_then(|s| Uuid::parse_str(&s).ok()) else {
                return fail(StatusCode::BAD_REQUEST, "Ungültige Test-Listennummer.");
            };
            if input.action == "close" {
                app.attendance
                    .close_session(id, list)
                    .map(|()| AttendanceFeedback {
                        status: Some("Anwesenheitsliste geschlossen."),
                        ..AttendanceFeedback::default()
                    })
            } else {
                app.attendance
                    .scan(id, list, input.token.as_deref().unwrap_or("").trim(), t)
                    .map(|outcome| AttendanceFeedback {
                        selected: Some(list),
                        status: Some(match outcome {
                            ScanOutcome::Recorded => "Teilnahme erfasst.",
                            ScanOutcome::AlreadyPresent => "Teilnahme war bereits erfasst.",
                        }),
                        ..AttendanceFeedback::default()
                    })
            }
        }
        _ => return denied(),
    };
    match result {
        Ok(feedback) => attendance_page(&app, &session, a, feedback),
        Err(AttendanceError::Forbidden) => denied(),
        Err(AttendanceError::NotFound) => {
            fail(StatusCode::NOT_FOUND, "Anwesenheitsliste nicht gefunden.")
        }
        Err(e) => attendance_page(
            &app,
            &session,
            a,
            AttendanceFeedback {
                error: Some(attendance_error(e)),
                ..AttendanceFeedback::default()
            },
        ),
    }
}

use roth_civics::{Civics, Eligibility, PollStatus, ResultsPolicy, SessionNotice, VoterScope};

pub(super) fn voting_seed() -> Civics {
    Civics::new((1..=994).map(|id| {
        (
            id,
            Eligibility {
                scope: match id {
                    1..=991 => VoterScope::ActiveRosterMember,
                    993 => VoterScope::Admin,
                    _ => VoterScope::Other,
                },
                approved: id <= 991 || id == 993,
                school_assignment: id <= 991,
            },
        )
    }))
    .expect("valid synthetic voting directory")
}

struct OptionDisplay {
    id: String,
    label: String,
    votes: Option<u64>,
}

fn vote_page(
    app: &App,
    session: &Session,
    a: Actor,
    status: Option<&str>,
    error: Option<&str>,
) -> Response {
    let Ok(items) = app.civics.catalog(a.account) else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Testabstimmungen derzeit nicht verfügbar.",
        );
    };
    let data = items
        .into_iter()
        .map(|poll| {
            let counts = app
                .civics
                .results(a.account, poll.id)
                .ok()
                .map(|r| r.options);
            let options = poll
                .options
                .into_iter()
                .map(|option| OptionDisplay {
                    id: option.id.to_string(),
                    label: option.label,
                    votes: counts
                        .as_ref()
                        .and_then(|v| v.iter().find(|c| c.id == option.id))
                        .map(|c| c.count),
                })
                .collect::<Vec<_>>();
            (
                poll.id.to_string(),
                poll.title,
                poll.status == PollStatus::Open,
                options,
            )
        })
        .collect::<Vec<_>>();
    let options = data
        .iter()
        .map(|(_, _, _, opts)| {
            opts.iter()
                .map(|o| web::VoteOption {
                    id: &o.id,
                    label: &o.label,
                    votes: o.votes,
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let polls = data
        .iter()
        .zip(&options)
        .map(|((id, title, open, _), opts)| web::PollView {
            id,
            title,
            open: *open,
            options: opts,
        })
        .collect::<Vec<_>>();
    let can_vote = a.role == Role::Citizen
        && app.civics.session_notice(a.account, now()).ok() == Some(SessionNotice::Eligible);
    let html = web::voting(web::VotingView {
        csrf: &session.csrf,
        polls: &polls,
        can_open: a.role == Role::Admin,
        can_close: a.role == Role::Admin,
        can_vote,
        status,
        error,
    });
    if error.is_some() {
        (StatusCode::CONFLICT, Html(html)).into_response()
    } else {
        page(html)
    }
}

pub(super) async fn vote_view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, session, a)) = actor(&app, &headers, None) else {
        return denied();
    };
    if !matches!(a.role, Role::Citizen | Role::Admin | Role::Operator) {
        return denied();
    }
    vote_page(&app, &session, a, None, None)
}

pub(super) async fn vote_action(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<CivicInput>,
) -> Response {
    let Some((_, session, a)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    let t = now();
    let result = match input.action.as_str() {
        "open" if a.role == Role::Admin => app
            .civics
            .create_poll(
                a.account,
                input.title.as_deref().unwrap_or(""),
                "",
                &[
                    input.option_one.as_deref().unwrap_or(""),
                    input.option_two.as_deref().unwrap_or(""),
                ],
                ResultsPolicy::AfterClose,
                t,
            )
            .map(|_| "Testabstimmung geöffnet."),
        "close" if a.role == Role::Admin => app
            .civics
            .close_poll(a.account, input.poll.unwrap_or(0), t)
            .map(|_| "Testabstimmung geschlossen."),
        "cast" if a.role == Role::Citizen => app
            .civics
            .vote(
                a.account,
                input.poll.unwrap_or(0),
                input.option.unwrap_or(0),
                t,
            )
            .map(|_| "Teststimme erfasst."),
        _ => return denied(),
    };
    match result {
        Ok(status) => vote_page(&app, &session, a, Some(status), None),
        Err(roth_civics::Error::AlreadyVoted) => vote_page(
            &app,
            &session,
            a,
            None,
            Some("Du hast in dieser Testabstimmung bereits gewählt."),
        ),
        Err(_) => vote_page(
            &app,
            &session,
            a,
            None,
            Some("Aktion nicht möglich. Prüfe Angaben und Status der Testabstimmung."),
        ),
    }
}
