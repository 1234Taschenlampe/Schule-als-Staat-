use std::{
    net::{Ipv4Addr, SocketAddrV4},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
};
use roth_legacy_read::{LegacyFixtureClient, ReadError, SystemRole};

const SUBJECT: &str = "00000000-0000-4000-8000-000000000001";
const OTHER: &str = "00000000-0000-4000-8000-000000000002";
const TOKEN: &str = "roth-fixture-session";
const MEMBER: &str = r#"{"operator":false,"can_check_attendance":false,"jobs":[]}"#;
const OPERATOR: &str = r#"{"operator":true,"can_check_attendance":true,"jobs":[{"slug":"operator","label":"Operator","tier":80}]}"#;

#[derive(Clone, Copy, Default)]
enum Case {
    #[default]
    Member,
    Staff,
    Expired,
    Anonymous,
    Forbidden,
    Duplicate,
    WrongSubject,
    UnknownRole,
    MissingRoles,
    InconsistentRoles,
    NonNumeric,
    NumericJson,
    Redirect,
    Large,
    Slow,
}

async fn mock(State((case, hits)): State<(Case, Arc<AtomicUsize>)>, req: Request) -> Response {
    hits.fetch_add(1, Ordering::SeqCst);
    assert_eq!(req.headers()["apikey"], "roth-fixture-public");
    assert_eq!(req.headers()["authorization"], format!("Bearer {TOKEN}"));
    let (parts, body) = req.into_parts();
    let path = parts.uri.path();
    if path.starts_with("/rest/v1/rpc/") {
        assert_eq!(parts.method, Method::POST);
        assert!(parts.uri.query().is_none());
        assert_eq!(parts.headers["content-type"], "application/json");
        assert_eq!(to_bytes(body, 3).await.unwrap(), "{}");
    } else {
        assert_eq!(parts.method, Method::GET);
        assert!(to_bytes(body, 0).await.unwrap().is_empty());
    }
    let json: String = match path {
        "/auth/v1/user" => match case {
            Case::Expired => return StatusCode::UNAUTHORIZED.into_response(),
            Case::Slow => {
                tokio::time::sleep(Duration::from_secs(5)).await;
                unreachable!()
            }
            Case::Redirect => {
                return (
                    StatusCode::FOUND,
                    [("location", "/unexpected-redirect-destination")],
                )
                    .into_response();
            }
            _ => format!(
                r#"{{"id":"{SUBJECT}","is_anonymous":{},"user_metadata":{{"role":"admin","operator":true}},"email":"discard@example.invalid"}}"#,
                matches!(case, Case::Anonymous)
            ),
        },
        "/rest/v1/profiles" => {
            assert_eq!(
                parts.uri.query().unwrap(),
                format!("select=id,role&id=eq.{SUBJECT}")
            );
            let id = if matches!(case, Case::WrongSubject) {
                OTHER
            } else {
                SUBJECT
            };
            let role = if matches!(case, Case::UnknownRole) {
                "unexpected"
            } else {
                "member"
            };
            let profile = format!(r#"{{"id":"{id}","role":"{role}"}}"#);
            if matches!(case, Case::Duplicate) {
                format!("[{profile},{profile}]")
            } else {
                format!("[{profile}]")
            }
        }
        "/rest/v1/rpc/my_sas_number" => match case {
            Case::Forbidden => return StatusCode::FORBIDDEN.into_response(),
            Case::Staff => "null".into(),
            Case::NonNumeric => r#""0X014""#.into(),
            Case::NumericJson => "10014".into(),
            Case::Large => format!(r#""{}""#, "0".repeat(33_000)),
            _ => r#""00014""#.into(),
        },
        "/rest/v1/rpc/my_school_roles" => match case {
            Case::Staff => OPERATOR.into(),
            Case::MissingRoles => r#"{"jobs":[]}"#.into(),
            Case::InconsistentRoles => {
                r#"{"operator":true,"can_check_attendance":true,"jobs":[]}"#.into()
            }
            _ => MEMBER.into(),
        },
        _ => panic!("unexpected fixture request: {path}"),
    };
    ([("content-type", "application/json")], Body::from(json)).into_response()
}

async fn start(
    case: Case,
) -> (
    LegacyFixtureClient,
    Arc<AtomicUsize>,
    tokio::task::JoinHandle<()>,
) {
    let count = Arc::new(AtomicUsize::new(0));
    let state = (case, count.clone());
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let std::net::SocketAddr::V4(addr) = listener.local_addr().unwrap() else {
        unreachable!()
    };
    let task = tokio::spawn(async move {
        axum::serve(listener, Router::new().fallback(mock).with_state(state))
            .await
            .unwrap();
    });
    (LegacyFixtureClient::new(addr).unwrap(), count, task)
}

#[tokio::test]
async fn own_profile_keeps_leading_zero_and_ignores_user_metadata() {
    let (reader, hits, task) = start(Case::Member).await;
    let snapshot = reader.read_self(TOKEN).await.unwrap();
    assert_eq!(snapshot.id().to_string(), SUBJECT);
    assert_eq!(snapshot.sas_number(), Some("00014"));
    assert_eq!(snapshot.system_role(), SystemRole::Member);
    assert!(!snapshot.is_operator());
    assert!(!snapshot.can_check_attendance());
    assert!(snapshot.jobs().is_empty());
    assert_eq!(hits.load(Ordering::SeqCst), 4);
    task.abort();
}

#[tokio::test]
async fn staff_can_have_no_sas_number_and_operator_is_not_admin_or_cashier() {
    let (reader, _, task) = start(Case::Staff).await;
    let snapshot = reader.read_self(TOKEN).await.unwrap();
    assert_eq!(snapshot.sas_number(), None);
    assert_eq!(snapshot.system_role(), SystemRole::Member);
    assert!(snapshot.is_operator());
    assert!(snapshot.can_check_attendance());
    assert_eq!(snapshot.jobs()[0].slug(), "operator");
    assert_eq!(snapshot.jobs()[0].label(), "Operator");
    assert_eq!(snapshot.jobs()[0].tier(), 80);
    task.abort();
}

async fn rejects(case: Case, error: ReadError, requests: usize) {
    let (reader, hits, task) = start(case).await;
    assert_eq!(reader.read_self(TOKEN).await, Err(error));
    assert_eq!(hits.load(Ordering::SeqCst), requests);
    task.abort();
}

#[tokio::test]
async fn authentication_failure_stops_before_data_api() {
    rejects(Case::Expired, ReadError::NotAuthenticated, 1).await;
    rejects(Case::Anonymous, ReadError::NotAuthenticated, 1).await;
}

#[tokio::test]
async fn data_api_denial_stops_without_partial_result() {
    rejects(Case::Forbidden, ReadError::Denied, 3).await;
}

#[tokio::test]
async fn rejects_duplicate_or_mismatched_profile_and_unknown_system_role() {
    for case in [Case::Duplicate, Case::WrongSubject, Case::UnknownRole] {
        rejects(case, ReadError::InvalidResponse, 2).await;
    }
}

#[tokio::test]
async fn invalid_sas_or_roles_does_not_fall_back_to_permissive_defaults() {
    for case in [Case::NonNumeric, Case::NumericJson] {
        rejects(case, ReadError::InvalidResponse, 3).await;
    }
    for case in [Case::MissingRoles, Case::InconsistentRoles] {
        rejects(case, ReadError::InvalidResponse, 4).await;
    }
}

#[tokio::test]
async fn fixture_tokens_only_no_injected_headers() {
    let (reader, hits, task) = start(Case::Member).await;
    for invalid in [
        "",
        "opaque.nonfixture.value",
        "roth-fixture-",
        "roth-fixture-a\r\nb",
    ] {
        assert_eq!(
            reader.read_self(invalid).await,
            Err(ReadError::NotAuthenticated)
        );
    }
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    task.abort();
}

#[test]
fn only_loopback_and_a_real_port() {
    for addr in [
        SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 80),
        SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0),
    ] {
        assert!(matches!(
            LegacyFixtureClient::new(addr),
            Err(ReadError::BadFixtureConfiguration)
        ));
    }
}

#[tokio::test]
async fn no_redirects_and_bounded_body() {
    rejects(Case::Redirect, ReadError::InvalidResponse, 1).await;
    rejects(Case::Large, ReadError::InvalidResponse, 3).await;
}

#[tokio::test]
async fn timeout_fails_closed() {
    rejects(Case::Slow, ReadError::Unavailable, 1).await;
}
