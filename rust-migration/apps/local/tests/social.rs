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
    let resp = app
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
    let status = resp.status();
    let cookie = resp
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .unwrap_or_default()
        .to_owned();
    let html =
        String::from_utf8(to_bytes(resp.into_body(), 512_000).await.unwrap().to_vec()).unwrap();
    (status, cookie, html)
}
fn csrf(html: &str) -> &str {
    html.split_once(r#"name="csrf" value=""#)
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0
}
async fn identity(app: &Router, login: &str) -> (String, String) {
    let (_, anon, html) = request(app, "GET", "/", "", "").await;
    let (status, authed, _) = request(
        app,
        "POST",
        "/login",
        &anon,
        &format!("csrf={}&login={login}&password=nur-lokal", csrf(&html)),
    )
    .await;
    assert_eq!(status, 303);
    let (_, _, html) = request(app, "GET", "/report", &authed, "").await;
    (authed, csrf(&html).into())
}

#[tokio::test]
async fn authenticated_boards_enforce_admin_and_draft_scopes_and_escape_html() {
    let app = roth_local::app();
    let (citizen, c) = identity(&app, "test-0001").await;
    let (admin, a) = identity(&app, "test-admin").await;
    let (operator, o) = identity(&app, "test-operator").await;
    for path in ["/bulletin", "/blog", "/lost"] {
        assert_eq!(request(&app, "GET", path, "", "").await.0, 403);
        assert_eq!(request(&app, "GET", path, &citizen, "").await.0, 200);
    }
    let post = |csrf: &str, kind: &str| {
        format!(
            "csrf={csrf}&action=create&kind={kind}&title=Geheimer+Testentwurf&body=Nur+%3CBeispiel%3E"
        )
    };
    assert_eq!(
        request(&app, "POST", "/blog", &citizen, &post(&c, "draft"))
            .await
            .0,
        403
    );
    assert_eq!(
        request(&app, "POST", "/blog", &operator, &post(&o, "published"))
            .await
            .0,
        403
    );
    assert_eq!(
        request(&app, "POST", "/blog", &admin, &post("wrong", "draft"))
            .await
            .0,
        403
    );
    assert_eq!(
        request(&app, "POST", "/blog", &admin, &post(&a, "draft"))
            .await
            .0,
        303
    );
    let (_, _, a_html) = request(&app, "GET", "/blog", &admin, "").await;
    assert!(a_html.contains("Geheimer Testentwurf") && a_html.contains("&lt;Beispiel&gt;"));
    assert!(!a_html.contains("<Beispiel>"));
    let (_, _, c_html) = request(&app, "GET", "/blog", &citizen, "").await;
    assert!(!c_html.contains("Geheimer Testentwurf"));
    assert_eq!(
        request(
            &app,
            "POST",
            "/bulletin",
            &admin,
            &format!("csrf={a}&action=delete&id=4")
        )
        .await
        .0,
        404
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/blog",
            &admin,
            &format!("csrf={a}&action=delete&id=4")
        )
        .await
        .0,
        303
    );
    assert!(
        !request(&app, "GET", "/blog", &admin, "")
            .await
            .2
            .contains("Geheimer Testentwurf")
    );
}

#[tokio::test]
async fn lost_property_has_owner_scoped_removal_and_admin_resolution() {
    let app = roth_local::app();
    let (owner, a) = identity(&app, "test-0001").await;
    let (other, b) = identity(&app, "test-0002").await;
    let (admin, c) = identity(&app, "test-admin").await;
    let create = format!(
        "csrf={a}&action=create&kind=found&title=Test+Stift&body=Fiktiver+Stift&location=Raum+123"
    );
    assert_eq!(request(&app, "POST", "/lost", &owner, &create).await.0, 303);
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &other,
            &format!("csrf={b}&action=delete&id=4")
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &owner,
            &format!("csrf={a}&action=resolve&id=4")
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &owner,
            &format!("csrf={a}&action=delete&id=4")
        )
        .await
        .0,
        303
    );
    assert_eq!(request(&app, "POST", "/lost", &owner, &create).await.0, 303);
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &admin,
            &format!("csrf={c}&action=resolve&id=5")
        )
        .await
        .0,
        303
    );
    let (_, _, html) = request(&app, "GET", "/lost", &other, "").await;
    assert!(
        html.contains("Test Stift")
            && html.contains("Raum 123")
            && html.contains("Gefunden · Erledigt")
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &owner,
            &format!("csrf={a}&action=delete&id=5")
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &admin,
            &format!("csrf={c}&action=delete&id=5")
        )
        .await
        .0,
        303
    );
}
