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

#[tokio::test]
async fn admin_accounts_require_an_admin_session_and_are_read_only() {
    let app = roth_local::app();
    let admin = signed_in(&app, "test-admin").await;
    for login in ["test-0001", "test-kasse", "test-operator"] {
        let session = signed_in(&app, login).await;
        for path in [
            "/admin/accounts",
            "/admin/accounts/1",
            "/admin/accounts?page=xx",
            "/admin/accounts/nope",
        ] {
            assert_eq!(request(&app, "GET", path, &session, "").await.0, 403);
        }
    }
    for path in ["/admin/accounts", "/admin/accounts/1"] {
        assert_eq!(request(&app, "GET", path, "", "").await.0, 403);
        assert_eq!(request(&app, "GET", path, &admin, "").await.0, 200);
        assert_eq!(request(&app, "POST", path, &admin, "").await.0, 405);
    }
}

#[tokio::test]
async fn searches_by_test_identifiers_and_filters_by_role() {
    let app = roth_local::app();
    let admin = signed_in(&app, "test-admin").await;
    for query in ["test-0001", "50001"] {
        let (_, _, html) = request(
            &app,
            "GET",
            &format!("/admin/accounts?q={query}"),
            &admin,
            "",
        )
        .await;
        assert!(html.contains("1 Testkonten gefunden."));
        assert!(html.contains(r#"href="/admin/accounts/1">TEST-0001 · SAS 50001"#));
        assert!(!html.contains(r#"href="/admin/accounts/2">"#));
    }
    let (_, _, filtered) = request(&app, "GET", "/admin/accounts?role=cashier", &admin, "").await;
    assert!(
        filtered.contains(r#"href="/admin/accounts/992">TEST-0992 · SAS 50992 · Kassenpersonal"#)
    );
    assert!(!filtered.contains(r#"href="/admin/accounts/993">"#));
    let (_, _, escaped) = request(&app, "GET", "/admin/accounts?q=%22%3Csvg%3E", &admin, "").await;
    assert!(escaped.contains(r#"value="&quot;&lt;svg&gt;""#));
    assert!(!escaped.contains("<svg>"));
    let (status, _, _) =
        request(&app, "GET", "/admin/accounts?role=%22%3Csvg%3E", &admin, "").await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn account_pages_are_bounded_and_details_never_reveal_login_information() {
    let app = roth_local::app();
    let admin = signed_in(&app, "test-admin").await;
    let (_, _, html) = request(&app, "GET", "/admin/accounts", &admin, "").await;
    assert!(html.contains("994 Testkonten gefunden."));
    assert!(html.contains("Seite 1 von 40"));
    assert_eq!(html.matches(r#"href="/admin/accounts/"#).count(), 25);
    let (_, _, last) = request(
        &app,
        "GET",
        "/admin/accounts?q=test&role=citizen&page=2147483648",
        &admin,
        "",
    )
    .await;
    assert!(last.contains("Seite 40 von 40"));
    assert_eq!(last.matches(r#"href="/admin/accounts/"#).count(), 16);
    assert!(last.contains(r#"href="/admin/accounts?q=test&amp;role=citizen&amp;page=39""#));
    let (_, _, detail) = request(&app, "GET", "/admin/accounts/993", &admin, "").await;
    assert!(detail.contains("<dd>TEST-0993</dd>"));
    assert!(detail.contains("<dd>Administration</dd>"));
    assert!(detail.contains("<dt>Testguthaben</dt><dd>0,00</dd>"));
    assert!(!detail.contains("nur-lokal"));
    assert!(!detail.contains("test-admin"));
    for account in ["0", "995", "x"] {
        assert_eq!(
            request(
                &app,
                "GET",
                &format!("/admin/accounts/{account}"),
                &admin,
                ""
            )
            .await
            .0,
            404
        );
    }
}
