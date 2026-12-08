use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use tower::ServiceExt;

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    body: &str,
) -> (StatusCode, String, String) {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header("Host", "127.0.0.1:8080")
        .header("Cookie", cookie)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(Body::from(body.to_owned()))
        .unwrap();
    let result = app.clone().oneshot(request).await.unwrap();
    let status = result.status();
    let cookie = result
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or_default()
        .to_owned();
    let body = to_bytes(result.into_body(), 100_000).await.unwrap();
    (status, cookie, String::from_utf8(body.to_vec()).unwrap())
}

fn field<'a>(body: &'a str, name: &str) -> &'a str {
    let start = format!(r#"name="{name}" value=""#);
    body.split_once(&start)
        .unwrap_or_else(|| panic!("missing field {name}"))
        .1
        .split_once('"')
        .unwrap()
        .0
}

async fn session(app: &Router, login: &str) -> (String, String) {
    let (status, anon, text) = call(app, "GET", "/", "", "").await;
    assert_eq!(status, 200);
    let csrf = field(&text, "csrf");
    let (status, cookie, _) = call(
        app,
        "POST",
        "/login",
        &anon,
        &format!("csrf={csrf}&login={login}&password=nur-lokal"),
    )
    .await;
    assert_eq!(status, 303);
    assert_ne!(anon, cookie);
    assert_eq!(call(app, "GET", "/id", &anon, "").await.0, 403);
    let (status, _, form) = call(app, "GET", "/report", &cookie, "").await;
    assert_eq!(status, 200);
    (cookie, field(&form, "csrf").to_owned())
}

#[tokio::test]
async fn statement_is_scoped_newest_first_and_refund_is_a_separate_entry() {
    let app = roth_local::app();
    let (payer, payer_csrf) = session(&app, "test-0001").await;
    let (other, _) = session(&app, "test-0002").await;
    let (cash, cash_csrf) = session(&app, "test-kasse").await;
    let (adm, admin_csrf) = session(&app, "test-admin").await;
    let own = "/transactions";
    let audit = "/admin/transactions";
    assert_eq!(call(&app, "GET", own, "", "").await.0, 403);
    assert_eq!(call(&app, "GET", audit, "", "").await.0, 403);
    assert_eq!(call(&app, "GET", audit, &payer, "").await.0, 403);
    assert_eq!(call(&app, "GET", audit, &cash, "").await.0, 403);
    let response = call(
        &app,
        "POST",
        "/cash",
        &cash,
        &format!("csrf={cash_csrf}&amount=125"),
    )
    .await;
    assert_eq!(response.0, 200);
    let token = response
        .2
        .split(|c: char| !c.is_ascii_hexdigit() && c != '-')
        .find(|s| uuid::Uuid::parse_str(s).is_ok())
        .expect("visible UUID");
    let pay = format!("csrf={payer_csrf}&token={token}");
    let review = call(&app, "POST", "/pay", &payer, &pay).await;
    assert_eq!(review.0, 200);
    let confirm = format!("{pay}&nonce={}", field(&review.2, "nonce"));
    assert_eq!(call(&app, "POST", "/pay", &payer, &confirm).await.0, 200);
    let ours = call(&app, "GET", own, &payer, "").await;
    assert_eq!(ours.0, 200);
    assert!(ours.2.contains("−1,25 an Testkonto 992"));
    assert!(!ours.2.contains(token));
    assert!(
        call(&app, "GET", own, &cash, "")
            .await
            .2
            .contains("+1,25 von Testkonto 1")
    );
    assert!(
        call(&app, "GET", "/transactions?account=1", &other, "")
            .await
            .2
            .contains("Noch keine digitalen Buchungen")
    );
    assert!(
        call(&app, "GET", own, &adm, "")
            .await
            .2
            .contains("Noch keine digitalen Buchungen")
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/refund",
            &adm,
            &format!("csrf={admin_csrf}&original_tx=1")
        )
        .await
        .0,
        200
    );
    let ours = call(&app, "GET", own, &payer, "").await.2;
    assert!(ours.contains("+1,25 von Testkonto 992"));
    assert!(
        ours.find("Beleg 2 · Rückbuchung zu Beleg 1").unwrap()
            < ours.find("Beleg 1 · Zahlung · zurückgebucht").unwrap()
    );
    assert!(!ours.contains("erfasst durch"));
    let admin = call(&app, "GET", audit, &adm, "").await.2;
    assert!(admin.contains("erfasst durch Testkonto 993"));
    assert!(admin.contains("Rückbuchung zu Beleg 1"));
    assert!(!admin.contains(token));
    assert_eq!(call(&app, "POST", own, &payer, "csrf=ignored").await.0, 405);
    assert_eq!(call(&app, "POST", audit, &adm, "csrf=ignored").await.0, 405);
}
