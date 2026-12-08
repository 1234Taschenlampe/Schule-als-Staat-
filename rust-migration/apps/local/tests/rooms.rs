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

async fn booking_token(app: &Router, cookie: &str) -> String {
    let (status, _, html) = request(app, "GET", "/rooms", cookie, "").await;
    assert_eq!(status, 200);
    csrf(&html).into()
}

fn booking(token: &str, room: &str, start_hour: &str, end_hour: &str, purpose: &str) -> String {
    format!(
        "csrf={token}&action=request&room={room}&start=2099-12-01T{start_hour}%3A00&end=2099-12-01T{end_hour}%3A00&purpose={purpose}"
    )
}

async fn decision(app: &Router, cookie: &str, token: &str, verb: &str, id: u64) -> StatusCode {
    request(
        app,
        "POST",
        "/rooms",
        cookie,
        &format!("csrf={token}&action={verb}&id={id}"),
    )
    .await
    .0
}

#[tokio::test]
async fn room_request_validation_and_private_owner_withdrawal() {
    let app = roth_local::app();
    let owner = sign_in(&app, "test-0001").await;
    let other = sign_in(&app, "test-0002").await;
    let admin = sign_in(&app, "test-admin").await;
    let t_owner = booking_token(&app, &owner).await;
    let t_other = booking_token(&app, &other).await;
    let t_admin = booking_token(&app, &admin).await;
    let html = request(&app, "GET", "/rooms?room=D102", &owner, "").await.2;
    assert!(html.contains("value=\"D102\" selected"));
    assert_eq!(html.matches("<option").count(), 48);
    assert_eq!(request(&app, "GET", "/rooms", "", "").await.0, 403);
    let primary = booking(&t_owner, "D102", "10", "11", "Orga+%3Csvg%3E");
    for (cookie, body, expected) in [
        ("", primary.clone(), 403),
        (&owner, booking("invalid", "D102", "10", "11", "Test"), 403),
        (&owner, booking(&t_owner, "Z003", "10", "11", "Test"), 422),
        (&owner, booking(&t_owner, "D102", "09", "18", "Test"), 422),
        (&owner, booking(&t_owner, "D102", "09", "09", "Test"), 422),
        (&owner, booking(&t_owner, "D102", "10", "11", "xy"), 422),
        (
            &owner,
            booking(&t_owner, "D102", "10", "11", "Te%00st"),
            422,
        ),
        (
            &owner,
            booking(&t_owner, "D102", "10", "11", &"X".repeat(181)),
            422,
        ),
        (&owner, primary.clone(), 303),
        (&owner, primary, 303),
    ] {
        assert_eq!(
            request(&app, "POST", "/rooms", cookie, &body).await.0,
            expected
        );
    }
    let own_page = request(&app, "GET", "/rooms", &owner, "").await.2;
    assert_eq!(own_page.matches("id=\"booking-1\"").count(), 1);
    assert!(!own_page.contains("id=\"booking-2\""));
    assert!(own_page.contains("Orga &lt;svg&gt;"));
    assert!(!own_page.contains("<svg>"));
    let other_page = request(&app, "GET", "/rooms", &other, "").await.2;
    assert!(!other_page.contains("Orga &lt;svg"));
    assert_eq!(decision(&app, &other, &t_other, "withdraw", 1).await, 404);
    assert_eq!(decision(&app, &owner, &t_owner, "approve", 1).await, 403);
    assert_eq!(decision(&app, &admin, &t_admin, "withdraw", 1).await, 403);
    assert_eq!(decision(&app, &owner, &t_owner, "withdraw", 1).await, 303);
    assert!(
        !request(&app, "GET", "/rooms", &admin, "")
            .await
            .2
            .contains("Orga &lt;svg")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approved_conflicts_are_atomic_and_boundaries_and_other_rooms_are_allowed() {
    let app = roth_local::app();
    let owner = sign_in(&app, "test-0001").await;
    let other = sign_in(&app, "test-0002").await;
    let admin = sign_in(&app, "test-admin").await;
    let owner_token = booking_token(&app, &owner).await;
    let other_token = booking_token(&app, &other).await;
    let admin_token = booking_token(&app, &admin).await;
    for (cookie, token, room, start, end, purpose) in [
        (&owner, &owner_token, "A003", "10", "12", "Antrag+Eins"),
        (&other, &other_token, "A003", "11", "12", "Antrag+Zwei"),
        (&other, &other_token, "A003", "12", "13", "Direkt+danach"),
        (&other, &other_token, "D102", "11", "12", "Anderer+Raum"),
    ] {
        assert_eq!(
            request(
                &app,
                "POST",
                "/rooms",
                cookie,
                &booking(token, room, start, end, purpose)
            )
            .await
            .0,
            303
        );
    }
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(2));
    let approve = |id| {
        let (app, admin, token, ready) = (
            app.clone(),
            admin.clone(),
            admin_token.clone(),
            barrier.clone(),
        );
        tokio::spawn(async move {
            ready.wait().await;
            decision(&app, &admin, &token, "approve", id).await
        })
    };
    let (first, second) = tokio::join!(approve(1), approve(2));
    let (first, second) = (first.unwrap(), second.unwrap());
    let (approved, pending, approved_purpose, pending_purpose) = if first == 303 {
        assert_eq!(second, 409);
        (1, 2, "Antrag Eins", "Antrag Zwei")
    } else {
        assert_eq!(first, 409);
        assert_eq!(second, 303);
        (2, 1, "Antrag Zwei", "Antrag Eins")
    };
    assert_eq!(
        decision(&app, &admin, &admin_token, "approve", 3).await,
        303
    );
    assert_eq!(
        decision(&app, &admin, &admin_token, "approve", 4).await,
        303
    );
    assert_eq!(
        decision(&app, &admin, &admin_token, "reject", pending).await,
        303
    );
    let pending_owner = if pending == 1 { &owner } else { &other };
    let approved_owner = if approved == 1 { &owner } else { &other };
    let approved_token = if approved == 1 {
        &owner_token
    } else {
        &other_token
    };
    let pending_html = request(&app, "GET", "/rooms", pending_owner, "").await.2;
    assert!(pending_html.contains("Abgelehnt"));
    assert!(pending_html.contains(pending_purpose));
    let approved_html = request(&app, "GET", "/rooms", approved_owner, "").await.2;
    assert!(!approved_html.contains(pending_purpose));
    assert!(approved_html.contains(approved_purpose));
    assert!(approved_html.contains("Direkt danach"));
    assert!(approved_html.contains("Anderer Raum"));
    assert_eq!(
        decision(&app, approved_owner, approved_token, "withdraw", approved).await,
        409
    );
    assert_eq!(
        decision(&app, &admin, &admin_token, "reject", approved).await,
        409
    );
}
