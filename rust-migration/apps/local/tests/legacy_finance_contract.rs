//! Differential check against a small independent model of the documented
//! legacy ledger/receipt visibility contract. No production transport.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use std::collections::BTreeMap;
use tower::ServiceExt;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Actor {
    One,
    Two,
    Cash,
    Admin,
    Operator,
}

impl Actor {
    const ALL: [Self; 5] = [
        Self::One,
        Self::Two,
        Self::Cash,
        Self::Admin,
        Self::Operator,
    ];

    fn login(self) -> &'static str {
        match self {
            Self::One => "test-0001",
            Self::Two => "test-0002",
            Self::Cash => "test-kasse",
            Self::Admin => "test-admin",
            Self::Operator => "test-operator",
        }
    }

    fn key(self) -> u64 {
        match self {
            Self::One => 1,
            Self::Two => 2,
            Self::Cash => 992,
            Self::Admin => 993,
            Self::Operator => 994,
        }
    }
}

#[derive(Clone, Copy)]
enum Change {
    Prepare(Actor, u64),
    Review(Actor),
    Confirm(Actor),
    Replay(Actor),
    Cash(Actor, u64),
    Refund,
}

const CHANGES: [Change; 11] = [
    Change::Prepare(Actor::Cash, 99),
    Change::Review(Actor::One),
    Change::Cash(Actor::Cash, 255),
    Change::Confirm(Actor::One),
    Change::Replay(Actor::One),
    Change::Prepare(Actor::Admin, 250),
    Change::Review(Actor::Two),
    Change::Confirm(Actor::Two),
    Change::Refund,
    Change::Cash(Actor::Admin, 3),
    Change::Replay(Actor::Two),
];

#[derive(Default)]
struct Reference {
    // Separate independent ledgers: this test deliberately does not call Bank.
    digital: Vec<(Actor, Actor, u64)>,
    physical: Vec<(Actor, u64)>,
    balances: BTreeMap<u64, u64>,
    offer: Option<(Actor, u64)>,
}

impl Reference {
    fn new() -> Self {
        Self {
            balances: BTreeMap::from([(1, 1000), (2, 1000), (992, 0), (993, 0), (994, 0)]),
            ..Self::default()
        }
    }

    fn transfer(&mut self, from: Actor, to: Actor, cents: u64) {
        *self.balances.get_mut(&from.key()).unwrap() -= cents;
        *self.balances.get_mut(&to.key()).unwrap() += cents;
        self.digital.push((from, to, cents));
    }

    fn apply(&mut self, change: Change) {
        match change {
            Change::Prepare(to, cents) => self.offer = Some((to, cents)),
            Change::Review(_) | Change::Replay(_) => {}
            Change::Confirm(from) => {
                let (to, cents) = self.offer.take().unwrap();
                self.transfer(from, to, cents);
            }
            Change::Cash(cashier, cents) => self.physical.push((cashier, cents)),
            Change::Refund => {
                let (from, to, cents) = self.digital[0];
                // The Rust preview's reversal layer adds the inverse receipt;
                // it is not claimed to be a schema.sql RPC equivalent.
                self.transfer(to, from, cents);
            }
        }
    }

    fn statement(&self, actor: Actor) -> Vec<String> {
        self.digital
            .iter()
            .rev()
            .filter_map(|&(from, to, cents)| {
                if from == actor {
                    Some(format!("−{} an Testkonto {}", money(cents), to.key()))
                } else if to == actor {
                    Some(format!("+{} von Testkonto {}", money(cents), from.key()))
                } else {
                    None
                }
            })
            .take(60)
            .collect()
    }
}

fn money(v: u64) -> String {
    format!("{},{:02}", v / 100, v % 100)
}

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    body: String,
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
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let cookie = response
        .headers()
        .get("set-cookie")
        .map_or_else(String::new, |value| {
            value.to_str().unwrap().split(';').next().unwrap().into()
        });
    let text = to_bytes(response.into_body(), 262_144).await.unwrap();
    (status, cookie, String::from_utf8(text.to_vec()).unwrap())
}

fn attr<'a>(page: &'a str, name: &str) -> &'a str {
    let marker = format!(r#"name="{name}" value=""#);
    page.split_once(&marker)
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap()
}

fn values<'a>(html: &'a str, open: &str, close: &str) -> Vec<&'a str> {
    html.split(open)
        .skip(1)
        .map(|part| part.split_once(close).unwrap().0)
        .collect()
}

#[tokio::test]
async fn fixture_compares_each_http_snapshot_with_the_legacy_money_model() {
    let app = roth_local::app();
    let mut users = BTreeMap::new();
    for actor in Actor::ALL {
        let (status, anon, login) = call(&app, "GET", "/", "", String::new()).await;
        assert_eq!(status, 200);
        let form = format!(
            "csrf={}&login={}&password=nur-lokal",
            attr(&login, "csrf"),
            actor.login()
        );
        let (status, cookie, _) = call(&app, "POST", "/login", &anon, form).await;
        assert_eq!(status, 303);
        let (_, _, authenticated_form) = call(&app, "GET", "/pay", &cookie, String::new()).await;
        users.insert(
            actor.key(),
            (cookie, attr(&authenticated_form, "csrf").to_owned()),
        );
    }
    let mut model = Reference::new();
    let mut token = String::new();
    let mut nonce = String::new();
    for (step, change) in CHANGES.into_iter().enumerate() {
        let endpoint = match change {
            Change::Prepare(actor, cents) => {
                let (cookie, csrf) = &users[&actor.key()];
                let (status, _, page) = call(
                    &app,
                    "POST",
                    "/cash",
                    cookie,
                    format!("csrf={csrf}&amount={cents}"),
                )
                .await;
                assert_eq!(status, 200);
                token = values(&page, "<dd>", "</dd>")[0].to_owned();
                assert!(uuid::Uuid::parse_str(&token).is_ok());
                None
            }
            Change::Review(actor) => Some((actor, "/pay", format!("token={token}"), 200)),
            Change::Confirm(actor) => {
                Some((actor, "/pay", format!("token={token}&nonce={nonce}"), 200))
            }
            Change::Replay(actor) => {
                Some((actor, "/pay", format!("token={token}&nonce={nonce}"), 403))
            }
            Change::Cash(actor, cents) => {
                let (cookie, _) = &users[&actor.key()];
                let (status, _, page) =
                    call(&app, "GET", "/cash-sales", cookie, String::new()).await;
                assert_eq!(status, 200);
                Some((
                    actor,
                    "/cash-sales",
                    format!("amount={cents}&nonce={}", attr(&page, "nonce")),
                    200,
                ))
            }
            Change::Refund => Some((Actor::Admin, "/refund", "original_tx=1".into(), 200)),
        };
        if let Some((actor, route, fields, expected)) = endpoint {
            let (cookie, csrf) = &users[&actor.key()];
            let (status, _, page) =
                call(&app, "POST", route, cookie, format!("csrf={csrf}&{fields}")).await;
            assert_eq!(status, expected, "step {step}");
            if matches!(change, Change::Review(_)) {
                nonce = attr(&page, "nonce").to_owned();
            }
        }
        model.apply(change);
        for actor in Actor::ALL {
            let (cookie, _) = &users[&actor.key()];
            let (status, _, page) = call(&app, "GET", "/transactions", cookie, String::new()).await;
            assert_eq!(status, 200);
            assert_eq!(
                values(&page, "<dd>", "</dd>"),
                model.statement(actor),
                "step {step}, account {}",
                actor.key()
            );
            assert!(!page.contains(&token));
            if actor != Actor::Admin {
                let (status, _, home) = call(&app, "GET", "/", cookie, String::new()).await;
                assert_eq!(status, 200);
                let heading = "<h2>Verfügbares Guthaben</h2><strong>";
                assert_eq!(
                    values(&home, heading, "</strong>"),
                    [money(model.balances[&actor.key()])]
                );
            }
        }
        for actor in [Actor::Cash, Actor::Admin] {
            let (cookie, _) = &users[&actor.key()];
            let (status, _, page) = call(&app, "GET", "/cash-sales", cookie, String::new()).await;
            assert_eq!(status, 200);
            // Preview admin reconciles all cash. Legacy base RLS is stricter
            // (cashier's own); cashier equality is tested exactly, admin
            // aggregation is checked only as preview-specific behavior.
            let expected: Vec<_> = model
                .physical
                .iter()
                .enumerate()
                .rev()
                .filter(|&(_, &(cashier, _))| actor == Actor::Admin || actor == cashier)
                .map(|(i, &(_, cents))| format!("Beleg {}: {} · bar", i + 1, money(cents)))
                .collect();
            assert_eq!(values(&page, "<li>", "</li>"), expected);
        }
    }
    let (other, _) = &users[&Actor::Operator.key()];
    assert_eq!(
        call(&app, "GET", "/cash-sales", other, String::new())
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, "GET", "/admin/transactions", other, String::new())
            .await
            .0,
        403
    );
}
