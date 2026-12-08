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

struct PrivateTestDir(std::path::PathBuf);

impl PrivateTestDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("roth-social-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn file(&self) -> std::path::PathBuf {
        self.0.join("roth-vegas-demo.json")
    }
}

impl Drop for PrivateTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn fixture_draft_survives_reload_and_publishes_to_other_roles() {
    let dir = PrivateTestDir::new();
    let app = roth_local::app_with_social_snapshot(&dir.0).unwrap();
    let (admin, token) = identity(&app, "test-admin").await;
    assert!(!dir.file().exists());
    let board = request(&app, "GET", "/blog", &admin, "").await.2;
    assert!(board.contains("Testdatei aktiv"));
    assert!(!board.contains("entry-title"));
    let create = format!("csrf={token}&action=create&kind=draft&fixture=example");
    assert_eq!(
        request(
            &app,
            "POST",
            "/blog",
            &admin,
            &format!("{create}&title=Custom+sentinel")
        )
        .await
        .0,
        400,
    );
    assert!(!dir.file().exists());
    assert_eq!(request(&app, "POST", "/blog", &admin, &create).await.0, 303);
    let fixture = std::fs::read_to_string(dir.file()).unwrap();
    assert!(fixture.contains("Testbeitrag: Projekttagebuch"));
    for forbidden in ["Custom sentinel", "test-admin", "nur-lokal", &token, &admin] {
        assert!(!fixture.contains(forbidden));
    }
    drop(app);
    let app = roth_local::app_with_social_snapshot(&dir.0).unwrap();
    assert_eq!(request(&app, "GET", "/blog", &admin, "").await.0, 403);
    let (admin, token) = identity(&app, "test-admin").await;
    let (citizen, citizen_token) = identity(&app, "test-0001").await;
    assert!(
        request(&app, "GET", "/blog", &admin, "")
            .await
            .2
            .contains("<h3>Testbeitrag: Projekttagebuch</h3>")
    );
    assert!(
        !request(&app, "GET", "/blog", &citizen, "")
            .await
            .2
            .contains("<h3>Testbeitrag: Projekttagebuch</h3>")
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/blog",
            &citizen,
            &format!("csrf={citizen_token}&action=publish&id=4")
        )
        .await
        .0,
        403,
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/blog",
            &admin,
            &format!("csrf={token}&action=publish&id=4")
        )
        .await
        .0,
        303,
    );
    drop(app);
    let app = roth_local::app_with_social_snapshot(&dir.0).unwrap();
    let (citizen, _) = identity(&app, "test-0001").await;
    assert!(
        request(&app, "GET", "/blog", &citizen, "")
            .await
            .2
            .contains("<h3>Testbeitrag: Projekttagebuch</h3>")
    );
}

#[tokio::test]
async fn disk_failure_rolls_back_mutation_and_tampered_snapshot_is_not_overwritten() {
    let dir = PrivateTestDir::new();
    let app = roth_local::app_with_social_snapshot(&dir.0).unwrap();
    let (citizen, token) = identity(&app, "test-0001").await;
    let create = format!("csrf={token}&action=create&kind=found&fixture=example");
    std::fs::create_dir(dir.file()).unwrap();
    assert_eq!(
        request(&app, "POST", "/lost", &citizen, &create).await.0,
        503
    );
    assert!(
        !request(&app, "GET", "/lost", &citizen, "")
            .await
            .2
            .contains("<h3>Testfund: Blauer Stift</h3>")
    );
    std::fs::remove_dir(dir.file()).unwrap();
    assert_eq!(
        request(&app, "POST", "/lost", &citizen, &create).await.0,
        303
    );
    let fixture = std::fs::read_to_string(dir.file()).unwrap();
    let tampered = fixture.replace("Testfund: Blauer Stift", "Tampered fixture");
    assert_ne!(fixture, tampered);
    std::fs::write(dir.file(), &tampered).unwrap();
    assert!(roth_local::app_with_social_snapshot(&dir.0).is_err());
    assert_eq!(std::fs::read_to_string(dir.file()).unwrap(), tampered);
}

#[tokio::test]
async fn resolved_lost_fixture_stays_resolved_after_restart() {
    let dir = PrivateTestDir::new();
    let app = roth_local::app_with_social_snapshot(&dir.0).unwrap();
    let (owner, owner_token) = identity(&app, "test-0001").await;
    let (admin, admin_token) = identity(&app, "test-admin").await;
    let create = format!("csrf={owner_token}&action=create&kind=lost&fixture=example");
    assert_eq!(request(&app, "POST", "/lost", &owner, &create).await.0, 303);
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &owner,
            &format!("csrf={owner_token}&action=resolve&id=4")
        )
        .await
        .0,
        403,
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &admin,
            &format!("csrf={admin_token}&action=resolve&id=4")
        )
        .await
        .0,
        303,
    );
    drop(app);
    let app = roth_local::app_with_social_snapshot(&dir.0).unwrap();
    let (owner, token) = identity(&app, "test-0001").await;
    let html = request(&app, "GET", "/lost", &owner, "").await.2;
    assert!(html.contains("Verloren · Erledigt"));
    assert_eq!(
        request(
            &app,
            "POST",
            "/lost",
            &owner,
            &format!("csrf={token}&action=delete&id=4")
        )
        .await
        .0,
        403,
    );
}
