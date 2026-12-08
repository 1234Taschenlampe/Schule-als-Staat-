//! Loopback-only reader for a synthetic replica of the legacy Supabase API.
//! Not wired to the portal and not a production client.

use std::{
    net::{Ipv4Addr, SocketAddrV4},
    time::Duration,
};

use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, StatusCode,
    body::Bytes,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HOST, HeaderValue},
};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, de::DeserializeOwned};
use uuid::Uuid;

const DEADLINE: Duration = Duration::from_secs(2);
const BODY_LIMIT: usize = 32 * 1024;
const MOCK_API_KEY: &str = "roth-fixture-public";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReadError {
    BadFixtureConfiguration,
    NotAuthenticated,
    Denied,
    Unavailable,
    InvalidResponse,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SystemRole {
    Member,
    Cashier,
    Admin,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct Job {
    slug: String,
    label: String,
    tier: u8,
}

impl Job {
    pub fn slug(&self) -> &str {
        &self.slug
    }

    pub fn label(&self) -> &str {
        &self.label
    }

    pub fn tier(&self) -> u8 {
        self.tier
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct OwnSnapshot {
    id: Uuid,
    system_role: SystemRole,
    sas_number: Option<String>,
    roles: SchoolRoles,
}

impl OwnSnapshot {
    pub fn id(&self) -> Uuid {
        self.id
    }

    pub fn system_role(&self) -> SystemRole {
        self.system_role
    }

    pub fn sas_number(&self) -> Option<&str> {
        self.sas_number.as_deref()
    }

    pub fn is_operator(&self) -> bool {
        self.roles.operator
    }

    pub fn can_check_attendance(&self) -> bool {
        self.roles.can_check_attendance
    }

    pub fn jobs(&self) -> &[Job] {
        &self.roles.jobs
    }
}

#[derive(Deserialize)]
struct Identity {
    id: Uuid,
    is_anonymous: bool,
}

#[derive(Deserialize)]
struct Profile {
    id: Uuid,
    role: SystemRole,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
struct SchoolRoles {
    operator: bool,
    can_check_attendance: bool,
    jobs: Vec<Job>,
}

pub struct LegacyFixtureClient {
    addr: SocketAddrV4,
}

impl LegacyFixtureClient {
    pub fn new(addr: SocketAddrV4) -> Result<Self, ReadError> {
        if *addr.ip() != Ipv4Addr::LOCALHOST || addr.port() == 0 {
            return Err(ReadError::BadFixtureConfiguration);
        }
        Ok(Self { addr })
    }

    /// Reads only the authenticated fixture subject. Never trusts token payloads,
    /// caller-supplied UUIDs, names, client-side metadata or cached role flags.
    pub async fn read_self(&self, fixture_token: &str) -> Result<OwnSnapshot, ReadError> {
        let suffix = fixture_token
            .strip_prefix("roth-fixture-")
            .filter(|s| {
                (1..=64).contains(&s.len())
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
            .ok_or(ReadError::NotAuthenticated)?;
        let mut auth = HeaderValue::from_str(&format!("Bearer roth-fixture-{suffix}"))
            .map_err(|_| ReadError::NotAuthenticated)?;
        auth.set_sensitive(true);
        let identity: Identity = self.get("/auth/v1/user", &auth).await?;
        if identity.is_anonymous || identity.id.is_nil() {
            return Err(ReadError::NotAuthenticated);
        }

        let query = format!("/rest/v1/profiles?select=id,role&id=eq.{}", identity.id);
        let profiles: Vec<Profile> = self.get(&query, &auth).await?;
        let [profile] = profiles.as_slice() else {
            return Err(ReadError::InvalidResponse);
        };
        if profile.id != identity.id {
            return Err(ReadError::InvalidResponse);
        }

        let sas_number: Option<String> = self.rpc("/rest/v1/rpc/my_sas_number", &auth).await?;
        if sas_number
            .as_ref()
            .is_some_and(|s| s.len() != 5 || !s.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(ReadError::InvalidResponse);
        }
        let roles: SchoolRoles = self.rpc("/rest/v1/rpc/my_school_roles", &auth).await?;
        if roles.operator != roles.jobs.iter().any(|job| job.slug == "operator") {
            return Err(ReadError::InvalidResponse);
        }

        Ok(OwnSnapshot {
            id: identity.id,
            system_role: profile.role,
            sas_number,
            roles,
        })
    }

    async fn get<T: DeserializeOwned>(
        &self,
        path: &str,
        auth: &HeaderValue,
    ) -> Result<T, ReadError> {
        self.json(Method::GET, path, auth, Bytes::new()).await
    }

    async fn rpc<T: DeserializeOwned>(
        &self,
        path: &str,
        auth: &HeaderValue,
    ) -> Result<T, ReadError> {
        self.json(Method::POST, path, auth, Bytes::from_static(b"{}"))
            .await
    }

    async fn json<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        auth: &HeaderValue,
        body: Bytes,
    ) -> Result<T, ReadError> {
        let json = tokio::time::timeout(DEADLINE, async {
            // Fixed destination. No DNS, environment proxy, redirects or custom path.
            let stream = tokio::net::TcpStream::connect(self.addr)
                .await
                .map_err(|_| ReadError::Unavailable)?;
            let (mut client, connection) =
                hyper::client::conn::http1::handshake(TokioIo::new(stream))
                    .await
                    .map_err(|_| ReadError::Unavailable)?;
            let task = tokio::spawn(async move {
                let _ = connection.await;
            });
            let _task = AbortOnDrop(task.abort_handle());
            let mut builder = Request::builder()
                .uri(path)
                .header(HOST, self.addr.to_string())
                .header(ACCEPT, "application/json")
                .header(AUTHORIZATION, auth.clone())
                .header("apikey", MOCK_API_KEY);
            if method == Method::POST {
                builder = builder.header(CONTENT_TYPE, "application/json");
            }
            let request = builder
                .method(method)
                .body(Full::new(body))
                .map_err(|_| ReadError::InvalidResponse)?;
            let response = client
                .send_request(request)
                .await
                .map_err(|_| ReadError::Unavailable)?;
            match response.status() {
                StatusCode::OK => (),
                StatusCode::UNAUTHORIZED => return Err(ReadError::NotAuthenticated),
                StatusCode::FORBIDDEN => return Err(ReadError::Denied),
                code if code.is_server_error() => return Err(ReadError::Unavailable),
                _ => return Err(ReadError::InvalidResponse),
            }
            Limited::new(response.into_body(), BODY_LIMIT)
                .collect()
                .await
                .map(|body| body.to_bytes())
                .map_err(|_| ReadError::InvalidResponse)
        })
        .await
        .map_err(|_| ReadError::Unavailable)??;
        serde_json::from_slice(&json).map_err(|_| ReadError::InvalidResponse)
    }
}

struct AbortOnDrop(tokio::task::AbortHandle);
impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}
