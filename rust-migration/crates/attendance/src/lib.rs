//! Isolated, in-memory attendance domain. No production transport or storage.
#![forbid(unsafe_code)]

use sha2::{Digest, Sha256};
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::sync::Mutex;
use uuid::{Builder, Uuid};
use zeroize::Zeroizing;

const PREFIX: &str = "SAS-ATTEND:";
const HEX: &[u8; 16] = b"0123456789abcdef";
const PASS_TTL_SECONDS: u64 = 120;
const REFRESH_COOLDOWN_SECONDS: u64 = 6;
const MAX_SESSION_MINUTES: u16 = 480;
const MAX_EVENTS: usize = 40;
const MAX_STORED_EVENTS: usize = 1_000;
const MAX_HISTORY: usize = 20;
type TokenHash = [u8; 32];

/// Load only from a trusted server data source, never from a request body.
pub struct Member {
    pub id: Uuid,
    pub role: Role,
    pub school_verified: bool,
    pub sas_number: Option<String>,
}

/// Checker represents an explicit capability, not a blanket operator role.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Role {
    Member,
    Checker,
    Admin,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttendanceError {
    Forbidden,
    NotFound,
    Closed,
    InvalidSession,
    InvalidPass,
    PassCooldown,
    InvalidDirectory,
    Unavailable,
}

impl fmt::Display for AttendanceError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(match self {
            Self::Forbidden => "attendance operation is not authorized",
            Self::NotFound => "attendance session not found",
            Self::Closed => "attendance session is not open",
            Self::InvalidSession => "invalid attendance session",
            Self::InvalidPass => "invalid, expired or used attendance pass",
            Self::PassCooldown => "wait before requesting a fresh attendance pass",
            Self::InvalidDirectory => "invalid attendance membership directory",
            Self::Unavailable => "attendance service unavailable",
        })
    }
}

impl std::error::Error for AttendanceError {}

/// Short-lived bearer credential. No Debug, Clone, Display or serialization.
pub struct AttendancePass {
    qr: Zeroizing<String>,
}

impl AttendancePass {
    pub fn as_qr(&self) -> &str {
        &self.qr
    }
}

#[derive(Clone, Eq, PartialEq)]
pub struct SessionSummary {
    pub id: Uuid,
    pub title: String,
    pub created_at: u64,
    pub ends_at: u64,
    pub is_open: bool,
    pub scans: usize,
}

/// Never returns names, user UUIDs, scanner IDs, hashes or school profiles.
#[derive(Clone, Eq, PartialEq)]
pub struct RosterEntry {
    pub sas_number: Option<String>,
    pub scanned_at: u64,
}

#[derive(Clone, Eq, PartialEq)]
pub struct HistoryEntry {
    pub title: String,
    pub scanned_at: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ScanOutcome {
    Recorded,
    AlreadyPresent,
}

pub struct Attendance {
    members: HashMap<Uuid, Member>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    sessions: HashMap<Uuid, Session>,
    passes: HashMap<TokenHash, PassRecord>,
    issued: HashMap<Uuid, LastIssue>,
}

struct Session {
    owner: Uuid,
    title: String,
    created_at: u64,
    ends_at: u64,
    closed: bool,
    marks: BTreeMap<Uuid, u64>,
}

impl Session {
    fn is_open(&self, now: u64) -> bool {
        !self.closed && self.created_at <= now && now < self.ends_at
    }
}

struct PassRecord {
    user_id: Uuid,
    issued_at: u64,
    expires_at: u64,
}

struct LastIssue {
    at: u64,
    active_hash: Option<TokenHash>,
}

impl Attendance {
    /// Build from a trusted directory. Actor IDs come from verified server-side
    /// sessions and clock arguments are server Unix seconds, never client input.
    pub fn new(rows: impl IntoIterator<Item = Member>) -> Result<Self, AttendanceError> {
        let mut members = HashMap::new();
        let mut numbers = HashSet::new();
        for row in rows {
            if row.id.is_nil() || members.contains_key(&row.id) {
                return Err(AttendanceError::InvalidDirectory);
            }
            if let Some(number) = &row.sas_number {
                if number.len() != 5
                    || !number.bytes().all(|c| c.is_ascii_digit())
                    || !numbers.insert(number.clone())
                {
                    return Err(AttendanceError::InvalidDirectory);
                }
            }
            members.insert(row.id, row);
        }
        Ok(Self {
            members,
            state: Mutex::new(State::default()),
        })
    }

    pub fn create_session(
        &self,
        actor: Uuid,
        title: &str,
        minutes: u16,
        now: u64,
    ) -> Result<Uuid, AttendanceError> {
        self.checker(actor)?;
        if title.len() > 400 {
            return Err(AttendanceError::InvalidSession);
        }
        let title = title.trim();
        if !(3..=100).contains(&title.chars().count())
            || title.chars().any(|c| c.is_control())
            || !(5..=MAX_SESSION_MINUTES).contains(&minutes)
        {
            return Err(AttendanceError::InvalidSession);
        }
        let ends_at = now
            .checked_add(u64::from(minutes) * 60)
            .ok_or(AttendanceError::InvalidSession)?;
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| AttendanceError::Unavailable)?;
        let id = Builder::from_random_bytes(bytes).into_uuid();
        let mut state = self.lock()?;
        if state.sessions.len() >= MAX_STORED_EVENTS || state.sessions.contains_key(&id) {
            return Err(AttendanceError::Unavailable);
        }
        state.sessions.insert(
            id,
            Session {
                owner: actor,
                title: title.to_owned(),
                created_at: now,
                ends_at,
                closed: false,
                marks: BTreeMap::new(),
            },
        );
        Ok(id)
    }

    pub fn close_session(&self, actor: Uuid, id: Uuid) -> Result<(), AttendanceError> {
        let role = self.checker(actor)?;
        let mut state = self.lock()?;
        let session = state
            .sessions
            .get_mut(&id)
            .filter(|s| scoped(role, actor, s))
            .ok_or(AttendanceError::NotFound)?;
        session.closed = true;
        Ok(())
    }

    pub fn list_sessions(
        &self,
        actor: Uuid,
        now: u64,
    ) -> Result<Vec<SessionSummary>, AttendanceError> {
        let role = self.checker(actor)?;
        let state = self.lock()?;
        let mut sessions = state
            .sessions
            .iter()
            .filter(|(_, s)| scoped(role, actor, s))
            .collect::<Vec<_>>();
        sessions.sort_unstable_by_key(|(id, s)| Reverse((s.created_at, **id)));
        Ok(sessions
            .into_iter()
            .take(MAX_EVENTS)
            .map(|(id, s)| SessionSummary {
                id: *id,
                title: s.title.clone(),
                created_at: s.created_at,
                ends_at: s.ends_at,
                is_open: s.is_open(now),
                scans: s.marks.len(),
            })
            .collect())
    }

    pub fn issue_self_pass(
        &self,
        actor: Uuid,
        now: u64,
    ) -> Result<AttendancePass, AttendanceError> {
        if !self.member(actor)?.school_verified {
            return Err(AttendanceError::Forbidden);
        }
        let expires_at = now
            .checked_add(PASS_TTL_SECONDS)
            .ok_or(AttendanceError::Unavailable)?;
        let mut state = self.lock()?;
        if let Some(last) = state.issued.get(&actor) {
            if now
                .checked_sub(last.at)
                .filter(|elapsed| *elapsed >= REFRESH_COOLDOWN_SECONDS)
                .is_none()
            {
                return Err(AttendanceError::PassCooldown);
            }
        }

        let mut bytes = Zeroizing::new([0; 32]);
        getrandom::fill(bytes.as_mut()).map_err(|_| AttendanceError::Unavailable)?;
        let mut qr = Zeroizing::new(String::with_capacity(PREFIX.len() + 64));
        qr.push_str(PREFIX);
        for b in bytes.iter() {
            qr.push(HEX[usize::from(b >> 4)] as char);
            qr.push(HEX[usize::from(b & 0x0f)] as char);
        }
        let hash = code_hash(&qr)?;
        if state.passes.contains_key(&hash) {
            return Err(AttendanceError::Unavailable);
        }
        if let Some(previous) = state.issued.get(&actor).and_then(|last| last.active_hash) {
            state.passes.remove(&previous);
        }
        state.issued.insert(
            actor,
            LastIssue {
                at: now,
                active_hash: Some(hash),
            },
        );
        state.passes.insert(
            hash,
            PassRecord {
                user_id: actor,
                issued_at: now,
                expires_at,
            },
        );
        Ok(AttendancePass { qr })
    }

    pub fn scan(
        &self,
        actor: Uuid,
        session_id: Uuid,
        code: &str,
        now: u64,
    ) -> Result<ScanOutcome, AttendanceError> {
        let role = self.checker(actor)?;
        let mut state = self.lock()?;
        let State {
            sessions,
            passes,
            issued,
        } = &mut *state;
        let session = sessions
            .get_mut(&session_id)
            .filter(|s| scoped(role, actor, s))
            .ok_or(AttendanceError::NotFound)?;
        if !session.is_open(now) {
            return Err(AttendanceError::Closed);
        }
        let hash = code_hash(code)?;
        let pass = passes.get(&hash).ok_or(AttendanceError::InvalidPass)?;
        if now < pass.issued_at || now >= pass.expires_at {
            return Err(AttendanceError::InvalidPass);
        }
        let subject = pass.user_id;
        if !self.member(subject)?.school_verified {
            return Err(AttendanceError::InvalidPass);
        }
        let result = match session.marks.entry(subject) {
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(now);
                ScanOutcome::Recorded
            }
            std::collections::btree_map::Entry::Occupied(_) => ScanOutcome::AlreadyPresent,
        };
        passes.remove(&hash);
        if let Some(last) = issued.get_mut(&subject) {
            last.active_hash = None;
        }
        Ok(result)
    }

    pub fn session_roster(
        &self,
        actor: Uuid,
        id: Uuid,
    ) -> Result<Vec<RosterEntry>, AttendanceError> {
        let role = self.checker(actor)?;
        let state = self.lock()?;
        let session = state
            .sessions
            .get(&id)
            .filter(|s| scoped(role, actor, s))
            .ok_or(AttendanceError::NotFound)?;
        let mut records = session.marks.iter().collect::<Vec<_>>();
        records.sort_unstable_by_key(|(id, time)| Reverse((**time, **id)));
        Ok(records
            .into_iter()
            .map(|(id, time)| RosterEntry {
                sas_number: self.members.get(id).and_then(|m| m.sas_number.clone()),
                scanned_at: *time,
            })
            .collect())
    }

    pub fn my_history(&self, actor: Uuid) -> Result<Vec<HistoryEntry>, AttendanceError> {
        self.member(actor)?;
        let state = self.lock()?;
        let mut history = state
            .sessions
            .iter()
            .filter_map(|(id, session)| {
                session
                    .marks
                    .get(&actor)
                    .map(|time| (*time, *id, &session.title))
            })
            .collect::<Vec<_>>();
        history.sort_unstable_by_key(|(time, id, _)| Reverse((*time, *id)));
        Ok(history
            .into_iter()
            .take(MAX_HISTORY)
            .map(|(scanned_at, _, title)| HistoryEntry {
                title: title.clone(),
                scanned_at,
            })
            .collect())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, State>, AttendanceError> {
        self.state.lock().map_err(|_| AttendanceError::Unavailable)
    }

    fn member(&self, actor: Uuid) -> Result<&Member, AttendanceError> {
        self.members.get(&actor).ok_or(AttendanceError::Forbidden)
    }

    fn checker(&self, actor: Uuid) -> Result<Role, AttendanceError> {
        match self.member(actor)?.role {
            Role::Member => Err(AttendanceError::Forbidden),
            allowed => Ok(allowed),
        }
    }
}

fn scoped(role: Role, actor: Uuid, session: &Session) -> bool {
    role == Role::Admin || (role == Role::Checker && session.owner == actor)
}

fn code_hash(input: &str) -> Result<TokenHash, AttendanceError> {
    if input.len() > 128 {
        return Err(AttendanceError::InvalidPass);
    }
    let input = input.trim();
    let raw = if input
        .get(..PREFIX.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(PREFIX))
    {
        &input[PREFIX.len()..]
    } else {
        input
    };
    if raw.len() != 64 || !raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(AttendanceError::InvalidPass);
    }
    let mut lower = Zeroizing::new([0u8; 64]);
    for (out, byte) in lower.iter_mut().zip(raw.bytes()) {
        *out = byte.to_ascii_lowercase();
    }
    Ok(Sha256::digest(lower.as_slice()).into())
}

#[cfg(test)]
mod tests;
