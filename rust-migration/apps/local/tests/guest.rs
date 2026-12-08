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

const URL: &str = "/admin/guest-visa";

#[tokio::test]
async fn fixture_guest_list_and_decisions_require_admin_and_session_csrf() {
    let app = roth_local::app();
    assert_eq!(call(&app, "GET", URL, "", "").await.0, 403);
    for login in ["test-0001", "test-kasse", "test-operator"] {
        let (cookie, csrf) = session(&app, login).await;
        assert_eq!(call(&app, "GET", URL, &cookie, "").await.0, 403);
        assert_eq!(
            call(
                &app,
                "POST",
                URL,
                &cookie,
                &format!("csrf={csrf}&id=3&decision=approve")
            )
            .await
            .0,
            403
        );
    }
    let (admin, csrf) = session(&app, "test-admin").await;
    let (other, _other_csrf) = session(&app, "test-admin").await;
    assert_eq!(
        call(
            &app,
            "POST",
            URL,
            &other,
            &format!("csrf={csrf}&id=3&decision=approve")
        )
        .await
        .0,
        403
    );
    let list = call(&app, "GET", URL, &admin, "").await;
    assert_eq!(list.0, 200);
    assert!(list.2.contains("anonyme Testfälle") && list.2.contains("Zahlung im Test bestätigt"));
    assert_eq!(list.2.matches("Im Test genehmigen").count(), 1);
    assert!(!list.2.contains("name=\"contact_email\""));
}

#[tokio::test]
async fn only_ready_fixtures_may_be_decided_and_same_decision_is_idempotent() {
    let app = roth_local::app();
    let (admin, csrf) = session(&app, "test-admin").await;
    for (id, decision, status) in [
        (1, "approve", 409),
        (2, "reject", 409),
        (4, "approve", 404),
        (3, "paid", 400),
        (3, "approve", 303),
        (3, "approve", 303),
        (3, "reject", 409),
    ] {
        assert_eq!(
            call(
                &app,
                "POST",
                URL,
                &admin,
                &format!("csrf={csrf}&id={id}&decision={decision}")
            )
            .await
            .0,
            status
        );
    }
    let all = call(&app, "GET", URL, &admin, "").await.2;
    assert!(all.contains("Testantrag 3") && all.contains("Im Test genehmigt"));
    let open = call(&app, "GET", "/admin/guest-visa?open=true", &admin, "")
        .await
        .2;
    assert_eq!(open.matches("Testantrag 3").count(), 0);
    assert!(open.contains("Testantrag 1") && open.contains("Testantrag 2"));
}
