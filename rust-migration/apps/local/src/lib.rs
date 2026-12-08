#![forbid(unsafe_code)]

use axum::{
    Form, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
};
use roth_bank::{Actor, Bank, Role};
use roth_vegas_web as web;
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

mod admin;
mod civic;
mod directory;
mod guest;
mod hours;
mod inventory;
mod onboarding;
mod preferences;
mod rooms;
mod social;
mod transactions;

const TTL: u64 = 3600;
const PASSWORD: &str = "nur-lokal";
const HOSTS: &[&str] = &["127.0.0.1", "localhost"];
const COOKIE: &str = "roth_local_sid";

#[derive(Clone)]
struct Session {
    actor: Option<Actor>,
    csrf: String,
    expires: u64,
    confirmation: Option<(String, String)>,
}
struct Report {
    id: u64,
    title: String,
    description: String,
    status: &'static str,
}

#[derive(Default)]
struct Memory {
    sessions: HashMap<String, Session>,
    reports: Vec<Report>,
    failed_logins: Vec<u64>,
    onboarding_steps: HashMap<u64, usize>,
    card_designs: HashMap<u64, preferences::CardDesign>,
}
#[derive(Clone)]
struct App {
    memory: Arc<Mutex<Memory>>,
    bank: Arc<Bank>,
    attendance: Arc<roth_attendance::Attendance>,
    civics: Arc<roth_civics::Civics>,
    hours: Arc<Mutex<hours::Hours>>,
    rooms: Arc<Mutex<rooms::Rooms>>,
    guests: Arc<Mutex<guest::Guests>>,
    inventory: Arc<Mutex<inventory::Inventory>>,
    catalog: Arc<Mutex<directory::Catalog>>,
    social: Arc<Mutex<social::Social>>,
}
#[derive(Deserialize)]
struct Input {
    csrf: String,
    login: Option<String>,
    password: Option<String>,
    token: Option<String>,
    nonce: Option<String>,
    amount: Option<String>,
    title: Option<String>,
    description: Option<String>,
    #[serde(default)]
    original_tx: Option<u64>,
}

pub fn app() -> Router {
    app_with_social(social::Social::seeded())
}

/// Open an isolated snapshot of predefined synthetic social entries.
pub fn app_with_social_snapshot(
    directory: &std::path::Path,
) -> Result<Router, roth_local_store::StoreError> {
    Ok(app_with_social(social::Social::persisted(directory)?))
}

fn app_with_social(social: social::Social) -> Router {
    let bank = Bank::new((1..=994).map(|id| (id, if id <= 991 { 1_000 } else { 0 })))
        .expect("valid synthetic opening balances");
    Router::new()
        .route(
            "/healthz",
            get(|| async { "roth-local: synthetic loopback only" }),
        )
        .route(
            "/app.css",
            get(|| async { ([("content-type", "text/css; charset=utf-8")], web::CSS) }),
        )
        .route(
            "/emblem.webp",
            get(|| async { ([("content-type", "image/webp")], web::EMBLEM) }),
        )
        .route("/", get(home))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/id", get(preferences::view).post(preferences::save))
        .route("/profile", get(profile))
        .route("/pay", get(pay_view).post(pay))
        .route("/cash", get(cash_view).post(cash))
        .route("/cash-sales", get(cash_sales_view).post(record_cash_sale))
        .route("/refund", post(refund))
        .route("/report", get(report_view).post(report))
        .route("/admin", get(admin))
        .route("/admin/reports/status", post(report_status))
        .route(
            "/attendance",
            get(civic::attendance_view).post(civic::attendance_action),
        )
        .route("/attendance/{list}", get(civic::attendance_details))
        .route("/votes", get(civic::vote_view).post(civic::vote_action))
        .route("/areas", get(directory::areas))
        .route("/map", get(directory::map))
        .route("/shops", get(directory::shops).post(directory::shop_action))
        .route(
            "/events",
            get(directory::events).post(directory::event_action),
        )
        .route("/hours", get(hours::view).post(hours::action))
        .merge(social::routes())
        .merge(admin::routes())
        .merge(transactions::routes())
        .merge(guest::routes())
        .merge(inventory::routes())
        .merge(onboarding::routes())
        .route("/rooms", get(rooms::view).post(rooms::action))
        .layer(DefaultBodyLimit::max(8_192))
        .layer(axum::middleware::from_fn(local_headers))
        .with_state(App {
            memory: Arc::new(Mutex::new(Memory::default())),
            bank: Arc::new(bank),
            attendance: Arc::new(civic::attendance_seed()),
            civics: Arc::new(civic::voting_seed()),
            hours: Arc::new(Mutex::new(hours::Hours::seeded())),
            guests: Arc::new(Mutex::new(guest::Guests::default())),
            inventory: Arc::new(Mutex::new(inventory::Inventory::default())),
            rooms: Arc::new(Mutex::new(rooms::Rooms::default())),
            catalog: Arc::new(Mutex::new(directory::Catalog::seeded())),
            social: Arc::new(Mutex::new(social)),
        })
}

async fn local_headers(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    if !valid_origin(req.headers()) {
        return fail(StatusCode::FORBIDDEN, "Nur direkter lokaler Zugriff.");
    }
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    for (name, value) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "same-origin"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        ),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    res
}

fn valid_origin(headers: &HeaderMap) -> bool {
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let parse_host = |name| HOSTS.contains(&name);
    let valid_host = host.rsplit_once(':').map_or_else(
        || parse_host(host),
        |(name, port)| parse_host(name) && port.parse::<u16>().is_ok(),
    );
    valid_host
        && headers.get("origin").is_none_or(|origin| {
            origin
                .to_str()
                .is_ok_and(|origin| origin == format!("http://{host}"))
        })
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock")
        .as_secs()
}
fn fresh() -> String {
    Uuid::new_v4().to_string()
}
fn fail(code: StatusCode, details: &str) -> Response {
    (code, Html(web::error(code.as_u16(), details))).into_response()
}
fn page(body: String) -> Response {
    Html(body).into_response()
}
fn cookie_id(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("cookie")?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(key, value)| (key == COOKIE).then_some(value))
}
fn set_cookie(mut response: Response, id: &str, seconds: u64) -> Response {
    let value = format!("{COOKIE}={id}; Path=/; Max-Age={seconds}; HttpOnly; SameSite=Strict");
    response.headers_mut().insert(
        "set-cookie",
        HeaderValue::from_str(&value).expect("ASCII cookie"),
    );
    response
}
fn new_session(memory: &mut Memory, actor: Option<Actor>) -> Option<(String, Session)> {
    memory.sessions.retain(|_, s| s.expires > now());
    if memory.sessions.len() >= 5_000 {
        return None;
    }
    let id = fresh();
    let session = Session {
        actor,
        csrf: fresh(),
        expires: now() + TTL,
        confirmation: None,
    };
    memory.sessions.insert(id.clone(), session.clone());
    Some((id, session))
}
fn session(app: &App, headers: &HeaderMap) -> Option<(String, Session)> {
    let id = cookie_id(headers)?;
    let memory = app.memory.lock().unwrap();
    let s = memory.sessions.get(id)?;
    (s.expires > now()).then(|| (id.to_owned(), s.clone()))
}
fn actor(app: &App, headers: &HeaderMap, csrf: Option<&str>) -> Option<(String, Session, Actor)> {
    let (id, s) = session(app, headers)?;
    let actor = s.actor?;
    csrf.is_none_or(|token| token == s.csrf)
        .then_some((id, s, actor))
}
fn denied() -> Response {
    fail(
        StatusCode::FORBIDDEN,
        "Für diese Aktion fehlt die Anmeldung oder Berechtigung.",
    )
}
fn role_name(role: Role) -> &'static str {
    match role {
        Role::Admin => "Admin",
        Role::Cashier => "Kasse",
        Role::Operator => "Operator",
        _ => "Bürger",
    }
}
fn account_for(login: &str) -> Option<Actor> {
    match login {
        "test-operator" => Some(Actor {
            account: 994,
            role: Role::Operator,
        }),
        "test-kasse" => Some(Actor {
            account: 992,
            role: Role::Cashier,
        }),
        "test-admin" => Some(Actor {
            account: 993,
            role: Role::Admin,
        }),
        value => {
            let code = value.strip_prefix("test-")?;
            if code.len() != 4 || !code.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let account = code.parse::<u64>().ok()?;
            (1..=991).contains(&account).then_some(Actor {
                account,
                role: Role::Citizen,
            })
        }
    }
}

async fn home(State(app): State<App>, headers: HeaderMap) -> Response {
    if let Some((_, s)) = session(&app, &headers) {
        if let Some(a) = s.actor {
            return match app.bank.balance(a, a.account) {
                Ok(amount) => page(web::dashboard(&s.csrf, role_name(a.role), amount)),
                Err(_) => fail(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Testguthaben derzeit nicht verfügbar.",
                ),
            };
        }
        return page(web::login(&s.csrf, None));
    }
    let Some((id, s)) = new_session(&mut app.memory.lock().unwrap(), None) else {
        return fail(StatusCode::SERVICE_UNAVAILABLE, "Sitzungslimit erreicht.");
    };
    set_cookie(page(web::login(&s.csrf, None)), &id, TTL)
}
async fn login(State(app): State<App>, headers: HeaderMap, Form(input): Form<Input>) -> Response {
    let Some((id, s)) = session(&app, &headers) else {
        return denied();
    };
    if s.actor.is_some() || input.csrf != s.csrf {
        return denied();
    }
    let mut memory = app.memory.lock().unwrap();
    if memory
        .sessions
        .get(&id)
        .is_none_or(|current| current.expires <= now() || current.actor.is_some())
    {
        return denied();
    }
    memory.failed_logins.retain(|time| *time + 60 > now());
    if memory.failed_logins.len() >= 25 {
        return fail(
            StatusCode::TOO_MANY_REQUESTS,
            "Zu viele Fehlversuche. Bitte kurz warten.",
        );
    }
    let Some(a) = input
        .login
        .as_deref()
        .and_then(account_for)
        .filter(|_| input.password.as_deref() == Some(PASSWORD))
    else {
        memory.failed_logins.push(now());
        return (
            StatusCode::UNAUTHORIZED,
            Html(web::login(
                &s.csrf,
                Some("Lokale Test-Anmeldedaten stimmen nicht."),
            )),
        )
            .into_response();
    };
    memory.sessions.remove(&id);
    let Some((next, _)) = new_session(&mut memory, Some(a)) else {
        return fail(StatusCode::SERVICE_UNAVAILABLE, "Sitzungslimit erreicht.");
    };
    set_cookie(Redirect::to("/").into_response(), &next, TTL)
}
async fn logout(State(app): State<App>, headers: HeaderMap, Form(input): Form<Input>) -> Response {
    let Some((id, _, _)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    app.memory.lock().unwrap().sessions.remove(&id);
    set_cookie(Redirect::to("/").into_response(), "", 0)
}
async fn profile(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, None) else {
        return denied();
    };
    page(web::profile(&s.csrf, role_name(a.role)))
}
async fn pay_view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, s, _)) = actor(&app, &headers, None) else {
        return denied();
    };
    page(web::payment(&s.csrf, None))
}
async fn pay(State(app): State<App>, headers: HeaderMap, Form(input): Form<Input>) -> Response {
    let Some((id, s, a)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    let Some(token) = input.token.filter(|t| Uuid::parse_str(t).is_ok()) else {
        return (
            StatusCode::BAD_REQUEST,
            Html(web::payment(
                &s.csrf,
                Some("Ungültiges Test-Zahlungstoken."),
            )),
        )
            .into_response();
    };
    if let Some(nonce) = input.nonce {
        let mut memory = app.memory.lock().unwrap();
        let Some(active) = memory.sessions.get_mut(&id) else {
            return denied();
        };
        if active.confirmation.as_ref() != Some(&(token.clone(), nonce.clone())) {
            return denied();
        }
        return match app.bank.pay(a, &token, now(), &nonce) {
            Ok(receipt) => {
                active.confirmation = None;
                page(web::receipt(&s.csrf, &receipt.id.to_string()))
            }
            Err(_) => fail(
                StatusCode::CONFLICT,
                "Zahlung nicht möglich: Status, Ablauf und Guthaben prüfen.",
            ),
        };
    }
    match app.bank.inspect_payment(a, &token, now()) {
        Ok(payment) => {
            let nonce = fresh();
            let mut memory = app.memory.lock().unwrap();
            let Some(active) = memory.sessions.get_mut(&id) else {
                return denied();
            };
            active.confirmation = Some((token.clone(), nonce.clone()));
            page(web::confirm_payment(
                &s.csrf,
                &token,
                &nonce,
                &format!("Testkonto {}", payment.recipient),
                payment.amount,
            ))
        }
        Err(_) => fail(StatusCode::NOT_FOUND, "Offene Testzahlung nicht gefunden."),
    }
}
async fn cash_view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, None) else {
        return denied();
    };
    if !matches!(a.role, Role::Cashier | Role::Admin) {
        return denied();
    }
    page(web::create_payment(&s.csrf, None))
}
async fn cash(State(app): State<App>, headers: HeaderMap, Form(input): Form<Input>) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    if !matches!(a.role, Role::Cashier | Role::Admin) {
        return denied();
    }
    let Some(amount) = input
        .amount
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|v| (1..=100_000).contains(v))
    else {
        return (
            StatusCode::BAD_REQUEST,
            Html(web::create_payment(
                &s.csrf,
                Some("Gib einen gültigen Betrag in Cent ein."),
            )),
        )
            .into_response();
    };
    let token = fresh();
    match app
        .bank
        .create_payment(a, a.account, amount, &token, now(), now() + 300, &token)
    {
        Ok(_) => page(web::payment_token(&s.csrf, &token, amount)),
        Err(_) => fail(
            StatusCode::CONFLICT,
            "Testzahlung konnte nicht angelegt werden.",
        ),
    }
}
async fn cash_sales_view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, None) else {
        return denied();
    };
    if !matches!(a.role, Role::Cashier | Role::Admin) {
        return denied();
    }
    cash_sales_page(&app, &s, a, None)
}

fn cash_sales_page(app: &App, s: &Session, a: Actor, receipt: Option<u64>) -> Response {
    let Ok(sales) = app.bank.cash_sales(a) else {
        return denied();
    };
    let sales: Vec<_> = sales
        .into_iter()
        .rev()
        .take(100)
        .map(|sale| (sale.id, sale.amount))
        .collect();
    page(web::cash_sales(&s.csrf, &fresh(), &sales, receipt))
}

async fn record_cash_sale(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<Input>,
) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    if !matches!(a.role, Role::Cashier | Role::Admin) {
        return denied();
    }
    let Some(amount) = input
        .amount
        .filter(|value| {
            !value.is_empty() && value.len() <= 6 && value.bytes().all(|b| b.is_ascii_digit())
        })
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|amount| (1..=100_000).contains(amount))
    else {
        return fail(
            StatusCode::BAD_REQUEST,
            "Gib einen ganzen Betrag von 1 bis 100.000 Cent ein.",
        );
    };
    let Some(key) = input
        .nonce
        .as_deref()
        .filter(|value| value.len() == 36)
        .and_then(|value| Uuid::parse_str(value).ok())
        .filter(|id| id.get_version_num() == 4)
    else {
        return fail(
            StatusCode::BAD_REQUEST,
            "Buchungsschlüssel fehlt oder ist ungültig.",
        );
    };
    match app
        .bank
        .record_cash_sale(a, amount, &format!("cash-sale:{key}"))
    {
        Ok(receipt) => cash_sales_page(&app, &s, a, Some(receipt.id)),
        Err(roth_bank::Error::IdempotencyConflict) => fail(
            StatusCode::CONFLICT,
            "Dieses Formular wurde bereits für einen anderen Betrag verwendet.",
        ),
        Err(_) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Barverkauf nicht gespeichert.",
        ),
    }
}

async fn refund(State(app): State<App>, headers: HeaderMap, Form(input): Form<Input>) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    if !matches!(a.role, Role::Admin) {
        return denied();
    }
    let Some(tx) = input.original_tx else {
        return fail(StatusCode::BAD_REQUEST, "Belegnummer fehlt.");
    };
    match app.bank.refund(a, tx, &format!("refund:{tx}")) {
        Ok(receipt) => page(web::refund_receipt(&s.csrf, &receipt.id.to_string())),
        Err(_) => fail(StatusCode::CONFLICT, "Rückbuchung nicht möglich."),
    }
}
async fn report_view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, s, _)) = actor(&app, &headers, None) else {
        return denied();
    };
    page(web::report(&s.csrf, None))
}
async fn report(State(app): State<App>, headers: HeaderMap, Form(input): Form<Input>) -> Response {
    let Some((_, s, _)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    let title = input.title.unwrap_or_default().trim().to_owned();
    let description = input.description.unwrap_or_default().trim().to_owned();
    if title.is_empty() || title.len() > 120 || description.is_empty() || description.len() > 2_000
    {
        return fail(
            StatusCode::BAD_REQUEST,
            "Titel oder Beschreibung fehlt oder ist zu lang.",
        );
    }
    let mut memory = app.memory.lock().unwrap();
    if memory.reports.len() >= 1_000 {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Lokaler Testspeicher voll.",
        );
    }
    let id = memory.reports.len() as u64 + 1;
    memory.reports.push(Report {
        id,
        title,
        description,
        status: "new",
    });
    page(web::report(
        &s.csrf,
        Some("Testmeldung in dieser laufenden lokalen Vorschau gespeichert."),
    ))
}

async fn admin(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, s, a)) = actor(&app, &headers, None) else {
        return denied();
    };
    if a.role != Role::Admin {
        return denied();
    }
    report_admin_page(&app.memory.lock().unwrap(), &s, None)
}

fn report_admin_page(memory: &Memory, session: &Session, status: Option<&str>) -> Response {
    let reports = memory
        .reports
        .iter()
        .rev()
        .take(100)
        .map(|report| web::ReportRow {
            id: report.id,
            status: report.status,
            title: &report.title,
            description: &report.description,
        })
        .collect::<Vec<_>>();
    page(web::administrative(&session.csrf, &reports, status))
}

#[derive(Deserialize)]
struct ReportStatusInput {
    csrf: String,
    id: u64,
    status: String,
}

async fn report_status(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<ReportStatusInput>,
) -> Response {
    let Some((_, s, _)) =
        actor(&app, &headers, Some(&input.csrf)).filter(|(_, _, a)| a.role == Role::Admin)
    else {
        return denied();
    };
    let Some((status, _)) = web::REPORT_STATES
        .into_iter()
        .find(|(code, _)| *code == input.status)
    else {
        return fail(StatusCode::BAD_REQUEST, "Unbekannter Meldungsstatus.");
    };
    let mut memory = app.memory.lock().unwrap();
    let Some(report) = memory.reports.iter_mut().find(|r| r.id == input.id) else {
        return fail(StatusCode::NOT_FOUND, "Meldung nicht gefunden.");
    };
    report.status = status;
    report_admin_page(&memory, &s, Some("Test-Meldungsstatus gespeichert."))
}
