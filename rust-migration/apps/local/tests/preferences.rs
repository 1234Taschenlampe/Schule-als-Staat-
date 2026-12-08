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
async fn color_choice_only_changes_the_current_synthetic_account() {
    let app = roth_local::app();
    let (own, csrf) = session(&app, "test-0001").await;
    let (peer, _) = session(&app, "test-0002").await;
    for (design, color, expected) in [
        ("blue", "", "#224c80"),
        ("forest", "", "#1e5e3e"),
        ("mono", "", "#363b3d"),
        ("custom", "%23EaD85B", "#ead85b"),
    ] {
        let data = format!("csrf={csrf}&design={design}&color={color}");
        assert_eq!(call(&app, "POST", "/id", &own, &data).await.0, 303);
        let html = call(&app, "GET", "/id", &own, "").await.2;
        assert!(html.contains(&format!("value=\"{design}\" selected")));
        assert!(html.contains(&format!("fill=\"{expected}\"")));
        assert!(html.contains("<dd>50001</dd>") && html.contains("<dd>TEST-0001</dd>"));
        assert!(!html.contains("<dd>50002</dd>"));
    }
    let html = call(&app, "GET", "/id", &peer, "").await.2;
    assert!(html.contains("value=\"classic\" selected"));
    assert!(!html.contains("#ead85b"));
    assert_eq!(
        call(&app, "POST", "/logout", &own, &format!("csrf={csrf}"))
            .await
            .0,
        303
    );
    let (own, csrf) = session(&app, "test-0001").await;
    assert!(
        call(&app, "GET", "/id", &own, "")
            .await
            .2
            .contains("#ead85b")
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/id",
            &own,
            &format!("csrf={csrf}&design=classic")
        )
        .await
        .0,
        303
    );
    assert!(
        call(&app, "GET", "/id", &own, "")
            .await
            .2
            .contains("value=\"classic\" selected")
    );
}

#[tokio::test]
async fn only_signed_in_citizens_can_set_desktop_or_mobile_preview_color() {
    let app = roth_local::app();
    let (own, csrf) = session(&app, "test-0001").await;
    let (admin, admin_csrf) = session(&app, "test-admin").await;
    let (_, _, admin_view) = call(&app, "GET", "/id", &admin, "").await;
    assert!(!admin_view.contains("Ausweisdesign speichern"));
    assert_eq!(
        call(
            &app,
            "POST",
            "/id",
            &admin,
            &format!("csrf={admin_csrf}&design=blue")
        )
        .await
        .0,
        403
    );
    for cookie in ["", &own] {
        assert_eq!(
            call(&app, "POST", "/id", cookie, "csrf=wrong&design=blue")
                .await
                .0,
            403
        );
    }
    for value in [
        "design=gold",
        "design=custom",
        "design=custom&color=%23ff%22%22ff",
    ] {
        assert_eq!(
            call(&app, "POST", "/id", &own, &format!("csrf={csrf}&{value}"))
                .await
                .0,
            400
        );
    }
    let unknown = format!("csrf={csrf}&design=blue&account=2&name=ignored");
    assert_eq!(call(&app, "POST", "/id", &own, &unknown).await.0, 422);
    let html = call(&app, "GET", "/id", &own, "").await.2;
    assert!(html.contains("value=\"classic\" selected"));
    assert!(html.contains("<dd>50001</dd>"));
}
