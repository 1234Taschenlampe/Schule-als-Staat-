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

async fn signed_in(app: &Router) -> String {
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
        &format!("csrf={csrf}&login=test-0001&password=nur-lokal"),
    )
    .await;
    assert_eq!(status, 303);
    assert_ne!(anon, cookie);
    cookie
}

#[tokio::test]
async fn directory_and_catalog_routes_require_a_session_and_have_no_writes() {
    let app = roth_local::app();
    let cookie = signed_in(&app).await;
    for path in ["/areas", "/map", "/shops", "/events"] {
        assert_eq!(request(&app, "GET", path, "", "").await.0, 403);
        assert_eq!(request(&app, "GET", path, &cookie, "").await.0, 200);
        assert_eq!(request(&app, "POST", path, &cookie, "").await.0, 405);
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
