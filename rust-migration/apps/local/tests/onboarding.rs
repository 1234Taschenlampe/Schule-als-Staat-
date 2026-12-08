use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use tower::ServiceExt;

async fn request(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    body: &str,
) -> (StatusCode, String, String) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("Host", "127.0.0.1:8080")
                .header("Cookie", cookie)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(Body::from(body.to_owned()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let cookie = response
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or_default()
        .to_owned();
    let bytes = to_bytes(response.into_body(), 100_000).await.unwrap();
    (status, cookie, String::from_utf8(bytes.to_vec()).unwrap())
}

async fn signed_in(app: &Router, login: &str) -> String {
    let (status, anon, html) = request(app, "GET", "/", "", "").await;
    assert_eq!(status, 200);
    let csrf = html
        .split_once("name=\"csrf\" value=\"")
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0;
    let (status, cookie, _) = request(
        app,
        "POST",
        "/login",
        &anon,
        &format!("csrf={csrf}&login={login}&password=nur-lokal"),
    )
    .await;
    assert_eq!(status, 303);
    assert_ne!(anon, cookie);
    cookie
}

fn csrf(html: &str) -> &str {
    html.split_once("name=\"csrf\" value=\"")
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0
}

#[tokio::test]
async fn progress_survives_logout_and_replay_does_not_reset_it() {
    let app = roth_local::app();
    let cookie = signed_in(&app, "test-0001").await;
    for step in 1..=6 {
        let (_, _, html) = request(&app, "GET", "/guide", &cookie, "").await;
        assert!(html.contains(&format!("Schritt {step} von 6")));
        let body = format!("csrf={}&step={step}", csrf(&html));
        assert_eq!(request(&app, "POST", "/guide", &cookie, &body).await.0, 303);
        assert_eq!(request(&app, "POST", "/guide", &cookie, &body).await.0, 303);
    }
    let (_, _, profile) = request(&app, "GET", "/profile", &cookie, "").await;
    assert!(profile.contains(r#"href="/guide">Rundgang"#));
    let logout = format!("csrf={}", csrf(&profile));
    assert_eq!(
        request(&app, "POST", "/logout", &cookie, &logout).await.0,
        303
    );
    assert_eq!(request(&app, "GET", "/guide", &cookie, "").await.0, 403);
    let relogin = signed_in(&app, "test-0001").await;
    let (_, _, done) = request(&app, "GET", "/guide", &relogin, "").await;
    assert!(done.contains("<h1>Rundgang abgeschlossen</h1>"));
    let (_, _, replay) = request(&app, "GET", "/guide?replay=1", &relogin, "").await;
    assert!(replay.contains("Schritt 1 von 6"));
    assert!(!replay.contains("method=\"post\""));
    let (_, _, replay_last) = request(&app, "GET", "/guide?replay=1&step=6", &relogin, "").await;
    assert!(replay_last.contains("Schritt 6 von 6"));
    let (_, _, after_replay) = request(&app, "GET", "/guide", &relogin, "").await;
    assert!(after_replay.contains("<h1>Rundgang abgeschlossen</h1>"));
    let other = signed_in(&app, "test-0002").await;
    let (_, _, fresh) = request(&app, "GET", "/guide", &other, "").await;
    assert!(fresh.contains("Schritt 1 von 6"));
}

#[tokio::test]
async fn role_specific_steps_are_reachable_and_cannot_be_skipped() {
    let app = roth_local::app();
    for (login, second_link, count) in [
        ("test-0001", "/id", 6),
        ("test-kasse", "/cash", 4),
        ("test-admin", "/admin", 5),
        ("test-operator", "/id", 5),
    ] {
        let cookie = signed_in(&app, login).await;
        let (_, _, first) = request(&app, "GET", "/guide?step=99&replay=1", &cookie, "").await;
        assert!(first.contains(&format!("Schritt 1 von {count}")));
        let csrf = csrf(&first);
        let invalid = format!("csrf={csrf}&step=2");
        assert_eq!(
            request(&app, "POST", "/guide", &cookie, &invalid).await.0,
            409
        );
        let valid = format!("csrf={csrf}&step=1");
        assert_eq!(
            request(&app, "POST", "/guide", &cookie, &valid).await.0,
            303
        );
        let (_, _, second) = request(&app, "GET", "/guide", &cookie, "").await;
        assert!(second.contains(&format!("Schritt 2 von {count}")));
        assert!(second.contains(&format!(r#"href="{second_link}" target="_blank""#)));
        assert_eq!(request(&app, "GET", second_link, &cookie, "").await.0, 200);
        let (_, _, back) = request(&app, "GET", "/guide?step=1", &cookie, "").await;
        assert!(back.contains(r#"href="/guide?step=2">Weiter"#));
    }
}

#[tokio::test]
async fn only_signed_in_csrf_valid_progress_can_change() {
    let app = roth_local::app();
    assert_eq!(request(&app, "GET", "/guide", "", "").await.0, 403);
    assert_eq!(
        request(&app, "POST", "/guide", "", "csrf=forged&step=1")
            .await
            .0,
        403
    );
    let cookie = signed_in(&app, "test-0001").await;
    assert_eq!(
        request(&app, "POST", "/guide", &cookie, "csrf=forged&step=1")
            .await
            .0,
        403
    );
    let (_, _, still_first) = request(&app, "GET", "/guide", &cookie, "").await;
    assert!(still_first.contains("Schritt 1 von 6"));
}
