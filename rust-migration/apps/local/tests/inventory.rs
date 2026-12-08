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

const URL: &str = "/shop-stock";

#[tokio::test]
async fn stock_and_movements_are_scoped_to_admin_or_assigned_test_cashier() {
    let app = roth_local::app();
    assert_eq!(call(&app, "GET", URL, "", "").await.0, 403);
    for login in ["test-0001", "test-operator"] {
        let (cookie, csrf) = session(&app, login).await;
        assert_eq!(call(&app, "GET", URL, &cookie, "").await.0, 403);
        assert_eq!(
            call(
                &app,
                "POST",
                URL,
                &cookie,
                &format!("csrf={csrf}&id=1&quantity=25&revision=0")
            )
            .await
            .0,
            403
        );
    }
    let (cash, token) = session(&app, "test-kasse").await;
    let (admin, csrf) = session(&app, "test-admin").await;
    assert_eq!(
        call(
            &app,
            "POST",
            URL,
            &cash,
            &format!("csrf={csrf}&id=1&quantity=25&revision=0")
        )
        .await
        .0,
        403
    );
    assert_eq!(
        call(
            &app,
            "POST",
            URL,
            &cash,
            &format!("csrf={token}&id=3&quantity=25&revision=0")
        )
        .await
        .0,
        404
    );
    assert_eq!(
        call(
            &app,
            "POST",
            URL,
            &admin,
            &format!("csrf={csrf}&id=3&quantity=25&revision=0")
        )
        .await
        .0,
        303
    );
    let response = call(&app, "GET", URL, &cash, "").await;
    assert_eq!(response.0, 200);
    assert!(response.2.contains("Test-Brezel") && !response.2.contains("Holzbausatz"));
    let admin_page = call(&app, "GET", URL, &admin, "").await.2;
    assert!(admin_page.contains("Test-Holzbausatz: 6 → 25 Stück"));
}

#[tokio::test]
async fn stock_integer_and_revision_are_validated_without_ledger_effect() {
    let app = roth_local::app();
    let (cash, csrf) = session(&app, "test-kasse").await;
    for (quantity, status) in [
        ("-1", 400),
        ("1.2", 400),
        ("1000001", 400),
        ("12", 303),
        ("9", 409),
    ] {
        assert_eq!(
            call(
                &app,
                "POST",
                URL,
                &cash,
                &format!("csrf={csrf}&id=1&quantity={quantity}&revision=0")
            )
            .await
            .0,
            status
        );
    }
    assert_eq!(
        call(
            &app,
            "POST",
            URL,
            &cash,
            &format!("csrf={csrf}&id=1&quantity=0&revision=1")
        )
        .await
        .0,
        303
    );
    let html = call(&app, "GET", URL, &cash, "").await.2;
    assert!(
        html.contains("Bestand: 0 Stück")
            && html.contains("24 → 12 Stück")
            && html.contains("12 → 0 Stück")
    );
    assert!(
        call(&app, "GET", "/cash-sales", &cash, "")
            .await
            .2
            .contains("Noch keine Test-Barverkäufe")
    );
}
