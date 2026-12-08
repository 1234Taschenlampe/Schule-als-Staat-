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

async fn sign_in(app: &Router, login: &str) -> String {
    let (status, anon, html) = request(app, "GET", "/", "", "").await;
    assert_eq!(status, 200);
    let csrf = csrf(&html);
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

async fn signed_in(app: &Router) -> String {
    sign_in(app, "test-0001").await
}

#[tokio::test]
async fn directory_and_catalog_routes_require_a_session() {
    let app = roth_local::app();
    let cookie = signed_in(&app).await;
    for path in ["/areas", "/map", "/shops", "/events"] {
        assert_eq!(request(&app, "GET", path, "", "").await.0, 403);
        assert_eq!(request(&app, "GET", path, &cookie, "").await.0, 200);
        let post = request(&app, "POST", path, &cookie, "csrf=invalid&action=create")
            .await
            .0;
        assert_eq!(
            post,
            if matches!(path, "/areas" | "/map") {
                405
            } else {
                403
            }
        );
    }
}

#[tokio::test]
async fn directory_search_is_case_insensitive_and_labelled() {
    let app = roth_local::app();
    let cookie = signed_in(&app).await;
    let (_, _, html) = request(&app, "GET", "/areas?q=RAUMPLAN", &cookie, "").await;
    assert!(html.contains("href=\"/map\"><strong>Raumplan</strong>"));
    assert!(!html.contains("<strong>Geschäfte</strong>"));
    assert!(html.contains("<label for=\"directory-search\">Suchen</label>"));
    let (_, _, hub) = request(&app, "GET", "/areas", &cookie, "").await;
    for href in ["/bulletin", "/blog", "/lost"] {
        assert!(hub.contains(&format!("href=\"{href}\"")));
    }
    let (_, _, escaped) = request(&app, "GET", "/areas?q=%22%3Csvg%3E", &cookie, "").await;
    assert!(escaped.contains("value=\"&quot;&lt;svg&gt;\""));
    assert!(!escaped.contains("<svg>"));
    assert!(escaped.contains("Kein passender Bereich."));
}

#[tokio::test]
async fn room_plan_has_47_public_labels_and_does_not_invent_d102_coordinates() {
    let app = roth_local::app();
    let cookie = signed_in(&app).await;
    let (_, _, html) = request(&app, "GET", "/map", &cookie, "").await;
    assert!(html.contains("47 Klassenräume gefunden."));
    assert_eq!(html.matches("<div id=\"room-").count(), 47);
    let (_, _, html) = request(&app, "GET", "/map?floor=5", &cookie, "").await;
    assert!(html.contains("14 Klassenräume gefunden."));
    assert!(html.contains("id=\"room-D102\"><dt>D102</dt>"));
    assert!(html.contains("kein separat belegter Raumpunkt"));
    assert!(!html.contains("href=\"#room-D102\""));
    assert!(html.contains("href=\"#room-D103\""));
    assert!(!html.contains("id=\"room-A003\""));
    let (_, _, html) = request(&app, "GET", "/map?q=d102&floor=5", &cookie, "").await;
    assert!(html.contains("1 Klassenraum gefunden."));
    assert!(!html.contains("id=\"room-D103\""));
}

#[tokio::test]
async fn shop_and_event_entries_are_disclosed_as_fixtures() {
    let app = roth_local::app();
    let cookie = signed_in(&app).await;
    let (_, _, shop) = request(&app, "GET", "/shops?q=WERKSTATT", &cookie, "").await;
    assert!(shop.contains("Ausschließlich erfundene Beispiele, keine Live-Daten."));
    assert!(shop.contains("Demo-Werkstatt"));
    assert!(!shop.contains("Test-Bäckerei"));
    let (_, _, event) = request(&app, "GET", "/events?q=ABschluss", &cookie, "").await;
    assert!(event.contains("Abschlussrunde (Demo)"));
    assert!(!event.contains("Eröffnung (Demo)"));
}

#[tokio::test]
async fn event_admin_lifecycle_rsvp_and_csrf_through_router() {
    let app = roth_local::app();
    let admin = sign_in(&app, "test-admin").await;
    let primary = signed_in(&app).await;
    let other = sign_in(&app, "test-0002").await;
    let admin_page = request(&app, "GET", "/events", &admin, "").await.2;
    let admin_csrf = csrf(&admin_page);
    let primary_page = request(&app, "GET", "/events", &primary, "").await.2;
    let primary_report = request(&app, "GET", "/report", &primary, "").await.2;
    let primary_csrf = csrf(&primary_report);
    assert!(!primary_page.contains("Neuen Eintrag anlegen"));
    let create = "&action=create&title=Probe+%3Csvg%3E&meta=A003&detail=Nur+Test&start=2099-12-01T10%3A05&end=2099-12-01T11%3A07";
    for (cookie, token) in [
        ("", admin_csrf),
        (&admin[..], "invalid"),
        (&primary[..], primary_csrf),
    ] {
        assert_eq!(
            request(
                &app,
                "POST",
                "/events",
                cookie,
                &format!("csrf={token}{create}")
            )
            .await
            .0,
            403
        );
    }
    for bad_end in [
        "2099-12-01T09%3A05",
        "2099-02-29T11%3A05",
        "2099-12-01T10%3A05",
    ] {
        let invalid = create.replace("2099-12-01T11%3A07", bad_end);
        assert_eq!(
            request(
                &app,
                "POST",
                "/events",
                &admin,
                &format!("csrf={admin_csrf}{invalid}")
            )
            .await
            .0,
            422
        );
    }
    assert_eq!(
        request(
            &app,
            "POST",
            "/events",
            &admin,
            &format!("csrf={admin_csrf}{create}")
        )
        .await
        .0,
        303
    );
    let citizen_html = request(&app, "GET", "/events?q=probe", &primary, "")
        .await
        .2;
    assert!(citizen_html.contains("id=\"catalog-item-7\""));
    assert!(citizen_html.contains("Probe &lt;svg&gt;"));
    assert!(citizen_html.contains("01.12.2099 · 10:05 Uhr"));
    assert!(!citizen_html.contains("<svg>"));
    let join = format!("csrf={primary_csrf}&action=join&id=7");
    for _ in 0..2 {
        assert_eq!(
            request(&app, "POST", "/events", &primary, &join).await.0,
            303
        );
    }
    assert!(
        request(&app, "GET", "/events?q=probe", &primary, "")
            .await
            .2
            .contains("Du nimmst teil.")
    );
    let other_html = request(&app, "GET", "/events?q=probe", &other, "").await.2;
    assert!(!other_html.contains("Du nimmst teil."));
    assert!(!other_html.contains("Test-Anmeldungen:"));
    assert!(
        request(&app, "GET", "/events?q=probe", &admin, "")
            .await
            .2
            .contains("Test-Anmeldungen: 1")
    );
    let edit = create
        .replace("action=create", "action=edit&id=7")
        .replace("Probe+", "Update+");
    assert_eq!(
        request(
            &app,
            "POST",
            "/events",
            &admin,
            &format!("csrf={admin_csrf}{edit}")
        )
        .await
        .0,
        303
    );
    let updated = request(&app, "GET", "/events?q=update", &primary, "")
        .await
        .2;
    assert!(updated.contains("Update &lt;svg&gt;"));
    assert!(updated.contains("Du nimmst teil."));
    let leave = format!("csrf={primary_csrf}&action=leave&id=7");
    assert_eq!(
        request(&app, "POST", "/events", &primary, &leave).await.0,
        303
    );
    assert!(
        request(&app, "GET", "/events?q=update", &admin, "")
            .await
            .2
            .contains("Test-Anmeldungen: 0")
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/events",
            &admin,
            &format!("csrf={admin_csrf}&action=archive&id=7")
        )
        .await
        .0,
        303
    );
    assert!(
        !request(&app, "GET", "/events?q=update", &primary, "")
            .await
            .2
            .contains("catalog-item-7")
    );
    assert_eq!(
        request(&app, "POST", "/events", &primary, &join).await.0,
        404
    );
    assert!(
        request(&app, "GET", "/events?q=update", &admin, "")
            .await
            .2
            .contains("Archiviert")
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/events",
            &admin,
            &format!("csrf={admin_csrf}&action=restore&id=7")
        )
        .await
        .0,
        303
    );
    assert!(
        request(&app, "GET", "/events?q=update", &primary, "")
            .await
            .2
            .contains("catalog-item-7")
    );
}

#[tokio::test]
async fn shop_admin_mutation_never_acts_on_event_and_never_grants_operator_rights() {
    let app = roth_local::app();
    let admin = sign_in(&app, "test-admin").await;
    let operator = sign_in(&app, "test-operator").await;
    let dash_a = request(&app, "GET", "/shops", &admin, "").await.2;
    let dash_o = request(&app, "GET", "/report", &operator, "").await.2;
    let admin_csrf = csrf(&dash_a);
    let operator_csrf = csrf(&dash_o);
    let new = "&action=create&title=Stand+Test&meta=Z004&detail=Beschreibung";
    assert_eq!(
        request(
            &app,
            "POST",
            "/shops",
            &operator,
            &format!("csrf={operator_csrf}{new}")
        )
        .await
        .0,
        403
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/shops",
            &admin,
            &format!("csrf={admin_csrf}{new}")
        )
        .await
        .0,
        303
    );
    let shop = request(&app, "GET", "/shops?q=z004", &operator, "").await.2;
    assert!(shop.contains("Stand Test"));
    assert!(!shop.contains("Archivieren"));
    let edit = new
        .replace("action=create", "action=edit&id=7")
        .replace("Stand+Test", "Stand+Update");
    assert_eq!(
        request(
            &app,
            "POST",
            "/shops",
            &admin,
            &format!("csrf={admin_csrf}{edit}")
        )
        .await
        .0,
        303
    );
    assert!(
        request(&app, "GET", "/shops?q=z004", &operator, "")
            .await
            .2
            .contains("Stand Update")
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/shops",
            &admin,
            &format!("csrf={admin_csrf}&action=archive&id=4")
        )
        .await
        .0,
        404
    );
    assert_eq!(
        request(
            &app,
            "POST",
            "/shops",
            &admin,
            &format!("csrf={admin_csrf}&action=archive&id=7")
        )
        .await
        .0,
        303
    );
    assert!(
        !request(&app, "GET", "/shops?q=z004", &operator, "")
            .await
            .2
            .contains("Stand Update")
    );
}

#[tokio::test]
async fn hours_shortcut_is_limited_to_allowed_roles() {
    let app = roth_local::app();
    for (login, allowed) in [
        ("test-0001", true),
        ("test-admin", true),
        ("test-operator", true),
        ("test-kasse", false),
    ] {
        let cookie = sign_in(&app, login).await;
        assert_eq!(
            request(&app, "GET", "/areas?q=arbeitszeit", &cookie, "")
                .await
                .2
                .contains("href=\"/hours\""),
            allowed
        );
    }
}
