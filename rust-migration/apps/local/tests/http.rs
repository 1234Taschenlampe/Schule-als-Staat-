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
async fn visit_only_for_logged_in_users_and_separate_ids() {
    let app = roth_local::app();
    assert_eq!(call(&app, "GET", "/id", "", "").await.0, 403);
    let (member, csrf) = session(&app, "test-0001").await;
    let (status, _, page) = call(&app, "GET", "/id", &member, "").await;
    assert_eq!(status, 200);
    assert!(page.contains("50001") && page.contains("TEST-0001"));
    assert_eq!(
        call(&app, "POST", "/logout", &member, "csrf=incorrect")
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, "POST", "/logout", &member, &format!("csrf={csrf}"))
            .await
            .0,
        303
    );
    assert_eq!(call(&app, "GET", "/id", &member, "").await.0, 403);
}

#[tokio::test]
async fn feedback_is_visible_only_to_admin_and_rendered_as_text() {
    let app = roth_local::app();
    let (member, csrf) = session(&app, "test-0002").await;
    let (admin, admin_csrf) = session(&app, "test-admin").await;
    assert_eq!(call(&app, "GET", "/admin", &member, "").await.0, 403);
    let (status, _, _) = call(
        &app,
        "POST",
        "/report",
        &member,
        &format!("csrf={csrf}&title=Test+%3CBeispiel%3E&description=Nur+synthetisch"),
    )
    .await;
    assert_eq!(status, 200);
    let (status, _, page) = call(&app, "GET", "/admin", &admin, "").await;
    assert_eq!(status, 200);
    assert!(page.contains("&lt;Beispiel&gt;") && page.contains("Nur synthetisch"));
    assert!(!page.contains("<Beispiel>"));
    let endpoint = "/admin/reports/status";
    let resolved = "id=1&status=resolved";
    for (cookie, token, expected) in [
        (&member, csrf.as_str(), 403),
        (&admin, "incorrect", 403),
        (&admin, admin_csrf.as_str(), 200),
    ] {
        let response = call(
            &app,
            "POST",
            endpoint,
            cookie,
            &format!("csrf={token}&{resolved}"),
        )
        .await;
        assert_eq!(response.0, expected);
    }
    let unknown = format!("csrf={admin_csrf}&id=1&status=other");
    assert_eq!(call(&app, "POST", endpoint, &admin, &unknown).await.0, 400);
    let response = call(&app, "GET", "/admin", &admin, "").await;
    assert!(response.2.contains(r#"value="resolved" selected"#));
}

#[tokio::test]
async fn user_reviews_payment_and_can_confirm_only_once() {
    let app = roth_local::app();
    let (member, user_csrf) = session(&app, "test-0001").await;
    let (cash, cash_csrf) = session(&app, "test-kasse").await;
    assert_eq!(call(&app, "GET", "/cash", &member, "").await.0, 403);
    let (status, _, token_page) = call(
        &app,
        "POST",
        "/cash",
        &cash,
        &format!("csrf={cash_csrf}&amount=125"),
    )
    .await;
    assert_eq!(status, 200);
    let token = token_page
        .split(|c: char| !c.is_ascii_hexdigit() && c != '-')
        .find(|s| uuid::Uuid::parse_str(s).is_ok())
        .expect("visible UUID");
    let prefix = format!("csrf={user_csrf}&token={token}");
    let (status, _, review) = call(&app, "POST", "/pay", &member, &prefix).await;
    assert_eq!(status, 200);
    assert!(review.contains("1,25") && review.contains("Testkonto 992"));
    let post = format!("{prefix}&nonce={}", field(&review, "nonce"));
    assert_eq!(call(&app, "POST", "/pay", &member, &post).await.0, 200);
    assert_eq!(call(&app, "POST", "/pay", &member, &post).await.0, 403);
    assert!(call(&app, "GET", "/", &member, "").await.2.contains("8,75"));
    let (admin, admin_csrf) = session(&app, "test-admin").await;
    assert_eq!(
        call(
            &app,
            "POST",
            "/refund",
            &admin,
            &format!("csrf={admin_csrf}&original_tx=1")
        )
        .await
        .0,
        200
    );
    assert!(
        call(&app, "GET", "/", &member, "")
            .await
            .2
            .contains("10,00")
    );
}

#[tokio::test]
async fn loopback_middleware_serves_expected_headers() {
    let req = Request::builder()
        .uri("/healthz")
        .header("Host", "localhost:8080")
        .body(Body::empty())
        .unwrap();
    let result = roth_local::app().oneshot(req).await.unwrap();
    assert_eq!(result.status(), 200);
    assert_eq!(result.headers()["cache-control"], "no-store");
    assert!(
        result.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );
}

#[tokio::test]
async fn operator_records_one_attendance_for_student_with_temporary_pass() {
    let a = roth_local::app();
    let (student, student_csrf) = session(&a, "test-0942").await;
    let (operator, operator_csrf) = session(&a, "test-operator").await;
    let (admin, _) = session(&a, "test-admin").await;
    let (peer, _) = session(&a, "test-0943").await;
    let (cash, _) = session(&a, "test-kasse").await;
    assert_eq!(call(&a, "GET", "/attendance", &cash, "").await.0, 403);
    let (_, _, page) = call(
        &a,
        "POST",
        "/attendance",
        &operator,
        &format!("csrf={operator_csrf}&action=open&title=Lokale+Testliste"),
    )
    .await;
    let id = page
        .split_once(r#"name="session""#)
        .unwrap()
        .1
        .split_once(r#"value=""#)
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0;
    assert!(uuid::Uuid::parse_str(id).is_ok());
    let (status, _, page) = call(
        &a,
        "POST",
        "/attendance",
        &student,
        &format!("csrf={student_csrf}&action=pass"),
    )
    .await;
    assert_eq!(status, 200);
    let start = page
        .find("SAS-ATTEND:")
        .expect("temporary attendance token");
    let token = page[start..].split('<').next().unwrap();
    let scan = format!("csrf={operator_csrf}&action=scan&session={id}&token={token}");
    let (status, _, page) = call(&a, "POST", "/attendance", &operator, &scan).await;
    assert_eq!(status, 200);
    assert!(page.contains("Teilnahme erfasst."));
    // A repeat may be reported as already present or a consumed code, but never counts twice.
    let (_, _, page) = call(&a, "POST", "/attendance", &operator, &scan).await;
    assert!(page.contains("Erfasste Teilnahmen</dt><dd>1</dd>"));
    let roster = format!("/attendance/{id}");
    let out = call(&a, "GET", &roster, &operator, "").await;
    assert_eq!(out.0, 200);
    assert!(out.2.contains("50942"));
    assert!(!out.2.contains("TEST-0942"));
    assert_eq!(call(&a, "GET", &roster, &admin, "").await.0, 200);
    assert_eq!(call(&a, "GET", &roster, &student, "").await.0, 403);
    assert!(
        call(&a, "GET", "/attendance", &student, "")
            .await
            .2
            .contains("Lokale Testliste")
    );
    assert!(
        !call(&a, "GET", "/attendance", &peer, "")
            .await
            .2
            .contains("Lokale Testliste")
    );
    let close = |token| format!("csrf={token}&action=close&session={id}");
    assert_eq!(
        call(
            &a,
            "POST",
            "/attendance",
            &student,
            &close(student_csrf.as_str())
        )
        .await
        .0,
        403
    );
    assert_eq!(
        call(&a, "POST", "/attendance", &operator, &close("bad"))
            .await
            .0,
        403
    );
    let response = call(
        &a,
        "POST",
        "/attendance",
        &operator,
        &close(operator_csrf.as_str()),
    )
    .await;
    assert_eq!(response.0, 200);
    assert!(response.2.contains("Anwesenheitsliste geschlossen."));
    assert_eq!(
        call(&a, "POST", "/attendance", &operator, &scan).await.0,
        409
    );
    assert!(
        call(&a, "GET", &roster, &operator, "")
            .await
            .2
            .contains("50942")
    );
}

#[tokio::test]
async fn local_poll_releases_only_aggregate_when_closed() {
    let a = roth_local::app();
    let (student, s) = session(&a, "test-0201").await;
    let (admin, m) = session(&a, "test-admin").await;
    let open = "action=open&title=Schulwahl+Test&option_one=Team+A&option_two=Team+B";
    assert_eq!(
        call(&a, "POST", "/votes", &student, &format!("csrf={s}&{open}"))
            .await
            .0,
        403
    );
    let (status, _, page) = call(&a, "POST", "/votes", &admin, &format!("csrf={m}&{open}")).await;
    assert_eq!(status, 200);
    let id = field(&page, "poll");
    let (_, _, page) = call(&a, "GET", "/votes", &student, "").await;
    let opt = field(&page, "option");
    let vote = format!("csrf={s}&action=cast&poll={id}&option={opt}");
    assert_eq!(call(&a, "POST", "/votes", &student, &vote).await.0, 200);
    assert_eq!(call(&a, "POST", "/votes", &student, &vote).await.0, 409);
    let (_, _, page) = call(&a, "GET", "/votes", &admin, "").await;
    assert!(page.contains("Zwischenergebnisse werden nicht angezeigt."));
    assert_eq!(
        call(
            &a,
            "POST",
            "/votes",
            &admin,
            &format!("csrf={m}&action=close&poll={id}")
        )
        .await
        .0,
        200
    );
    let (_, _, page) = call(&a, "GET", "/votes", &student, "").await;
    assert!(page.contains("Team A</dt><dd>1</dd>"));
    assert!(page.contains("Team B</dt><dd>0</dd>"));
}

#[tokio::test]
async fn cash_sales_are_role_scoped_csrf_protected_and_separate_from_wallet() {
    let app = roth_local::app();
    let (member, member_csrf) = session(&app, "test-0001").await;
    let (operator, _) = session(&app, "test-operator").await;
    let (cash, csrf) = session(&app, "test-kasse").await;
    let (admin, _) = session(&app, "test-admin").await;
    for cookie in [&member, &operator] {
        assert_eq!(call(&app, "GET", "/cash-sales", cookie, "").await.0, 403);
    }
    assert_eq!(
        call(
            &app,
            "POST",
            "/cash-sales",
            &member,
            &format!("csrf={member_csrf}")
        )
        .await
        .0,
        403
    );
    let (status, _, page) = call(&app, "GET", "/cash-sales", &cash, "").await;
    assert_eq!(status, 200);
    let nonce = field(&page, "nonce");
    let send = |csrf: &str, cents: &str| format!("csrf={csrf}&nonce={nonce}&amount={cents}");
    assert_eq!(
        call(&app, "POST", "/cash-sales", &cash, &send("wrong", "175"))
            .await
            .0,
        403
    );
    for invalid in ["0", "%2B175", "1.75", "100001"] {
        assert_eq!(
            call(&app, "POST", "/cash-sales", &cash, &send(&csrf, invalid))
                .await
                .0,
            400
        );
    }
    let (_, _, before) = call(&app, "GET", "/", &cash, "").await;
    for _ in 0..2 {
        let (status, _, page) = call(&app, "POST", "/cash-sales", &cash, &send(&csrf, "175")).await;
        assert_eq!(status, 200);
        assert!(page.contains("Test-Barverkauf erfasst. Beleg 1."));
        assert_eq!(page.matches("Beleg 1: 1,75 · bar").count(), 1);
    }
    assert_eq!(
        call(&app, "POST", "/cash-sales", &cash, &send(&csrf, "176"))
            .await
            .0,
        409
    );
    let (_, _, after) = call(&app, "GET", "/", &cash, "").await;
    assert_eq!(before, after);
    let (status, _, audit) = call(&app, "GET", "/cash-sales", &admin, "").await;
    assert_eq!(status, 200);
    assert_eq!(audit.matches("Beleg 1: 1,75 · bar").count(), 1);
}
