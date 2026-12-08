//! Device-local reader for the legacy SASROSTER1 transfer protocol.
//! No filesystem, network, Android Keystore, or production integrations.
#![forbid(unsafe_code)]

mod session;
mod transfer;

pub use session::{OfflineAdminSession, SealedRosterStore, SessionError};
pub use transfer::{inspect_envelope, read_bounded_transfer, TransferReadError};

use aes_gcm::{aead::AeadInPlace, Aes256Gcm, KeyInit, Nonce, Tag};
use serde::Deserialize;
use std::{collections::HashSet, fmt};
use unicode_general_category::{get_general_category, GeneralCategory};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};
use zeroize::{Zeroize, Zeroizing};

/// Keystore output is an AES-256 key; RSA remains in the platform keystore.
pub type TransferKey = Zeroizing<[u8; 32]>;
pub const MAGIC: &[u8; 10] = b"SASROSTER1";
pub const WRAPPED_KEY_BYTES: usize = 256;
pub const MAX_TRANSFER_BYTES: usize = 512 * 1024;
pub const EXPECTED_COUNT: usize = 991;
const NONCE_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
const PREFIX_BYTES: usize = MAGIC.len() + WRAPPED_KEY_BYTES + NONCE_BYTES;
const MAX_INPUT_UNITS: usize = 120;
const MAX_SEARCH_RESULTS: usize = 20;
const LIFETIME_MS: u64 = 24 * 60 * 60 * 1000;
const ACCOUNT_SUFFIX: &str = "@accounts.schule-als-staat.invalid";

/// A new install validates issuance time. An installed transfer may be reopened
/// after 24 hours; only the trusted device storage should invoke that mode.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OpenMode {
    Import { now_ms: u64 },
    Installed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RosterError {
    Envelope,
    UnavailableKey,
    Authentication,
    Payload,
    Expired,
}

impl fmt::Display for RosterError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(match self {
            Self::Envelope => "invalid or oversized roster transfer",
            Self::UnavailableKey => "device key unavailable",
            Self::Authentication => "roster transfer failed integrity verification",
            Self::Payload => "invalid or incomplete roster payload",
            Self::Expired => "roster transfer outside import time window",
        })
    }
}

impl std::error::Error for RosterError {}

/// Keep this value on the device and only as long as it is unlocked.
/// Intentionally not Debug, Clone, Serialize, or iterable without a lookup.
pub struct LocalRoster {
    entries: Vec<RosterEntry>,
}

/// No debug or serialization implementations to prevent accidental PII logs.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RosterEntry {
    login_id: String,
    first_name: String,
    last_name: String,
    #[serde(default)]
    local_number: String,
    #[serde(default)]
    class_label: String,
    #[serde(default)]
    card_code: String,
    #[serde(skip)]
    account: String,
    #[serde(skip)]
    name_index: String,
    #[serde(skip)]
    reverse_name_index: String,
}

impl Drop for RosterEntry {
    fn drop(&mut self) {
        self.login_id.zeroize();
        self.first_name.zeroize();
        self.last_name.zeroize();
        self.local_number.zeroize();
        self.class_label.zeroize();
        self.card_code.zeroize();
        self.account.zeroize();
        self.name_index.zeroize();
        self.reverse_name_index.zeroize();
    }
}

pub struct SearchMatches<'a> {
    pub entries: Vec<&'a RosterEntry>,
    pub has_more: bool,
}

impl RosterEntry {
    pub fn first_name(&self) -> &str {
        &self.first_name
    }

    pub fn last_name(&self) -> &str {
        &self.last_name
    }

    pub fn login_id(&self) -> &str {
        &self.login_id
    }

    pub fn account(&self) -> &str {
        &self.account
    }

    pub fn class_label(&self) -> Option<&str> {
        present(&self.class_label)
    }

    pub fn local_number(&self) -> Option<&str> {
        present(&self.local_number)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Payload {
    issued_ms: u64,
    citizens: Vec<RosterEntry>,
}

impl LocalRoster {
    /// Bounded AES-GCM verification and strict decoding of a SASROSTER1 envelope.
    /// The callback must unwrap via the original authorized device's RSA
    /// keystore: RSA-OAEP(SHA-256, MGF1-SHA-1), with the default empty label.
    /// The public enrollment key can encrypt but does NOT authenticate a sender.
    /// Import only a transfer delivered by the authorized roster operator.
    pub fn open(
        sealed: &[u8],
        mode: OpenMode,
        unwrap: impl FnOnce(&[u8; WRAPPED_KEY_BYTES]) -> Option<TransferKey>,
    ) -> Result<Self, RosterError> {
        inspect_envelope(sealed)?;
        let wrapped = sealed[MAGIC.len()..MAGIC.len() + WRAPPED_KEY_BYTES]
            .try_into()
            .map_err(|_| RosterError::Envelope)?;
        let key = unwrap(wrapped).ok_or(RosterError::UnavailableKey)?;
        let cipher =
            Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| RosterError::UnavailableKey)?;
        let nonce = Nonce::from_slice(&sealed[MAGIC.len() + WRAPPED_KEY_BYTES..PREFIX_BYTES]);
        let tag_offset = sealed.len() - TAG_BYTES;
        let mut plain = Zeroizing::new(sealed[PREFIX_BYTES..tag_offset].to_vec());
        cipher
            .decrypt_in_place_detached(
                nonce,
                MAGIC,
                plain.as_mut_slice(),
                Tag::from_slice(&sealed[tag_offset..]),
            )
            .map_err(|_| RosterError::Authentication)?;
        Self::parse(&plain, mode)
    }

    fn parse(plain: &[u8], mode: OpenMode) -> Result<Self, RosterError> {
        // Never propagate serde's errors: unexpected field names can be sensitive.
        let mut payload: Payload =
            serde_json::from_slice(plain).map_err(|_| RosterError::Payload)?;
        if let OpenMode::Import { now_ms } = mode {
            if now_ms
                .checked_sub(payload.issued_ms)
                .filter(|&age| age <= LIFETIME_MS)
                .is_none()
            {
                return Err(RosterError::Expired);
            }
        }
        if payload.citizens.len() != EXPECTED_COUNT {
            return Err(RosterError::Payload);
        }
        for row in &mut payload.citizens {
            let first = trim_legacy(&row.first_name);
            let last = trim_legacy(&row.last_name);
            if !valid_name(first) || !valid_name(last) {
                return Err(RosterError::Payload);
            }
            row.name_index = combined_name(first, last);
            row.reverse_name_index = combined_name(last, first);
            if first.len() != row.first_name.len() {
                let first = first.to_owned();
                row.first_name.zeroize();
                row.first_name = first;
            }
            if last.len() != row.last_name.len() {
                let last = last.to_owned();
                row.last_name.zeroize();
                row.last_name = last;
            }
            row.card_code.make_ascii_lowercase();
            if !valid_login(&row.login_id)
                || (!row.local_number.is_empty() && !valid_number(&row.local_number))
                || (!row.class_label.is_empty()
                    && (row.class_label.len() > 16
                        || !row
                            .class_label
                            .bytes()
                            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b' ')))
                || (!row.card_code.is_empty()
                    && (!matches!(row.card_code.len(), 16 | 48)
                        || !row.card_code.bytes().all(|c| c.is_ascii_hexdigit())))
            {
                return Err(RosterError::Payload);
            }
            row.account = row.login_id[4..].to_ascii_lowercase();
            row.account.push_str(ACCOUNT_SUFFIX);
        }
        let mut ids = HashSet::with_capacity(EXPECTED_COUNT);
        let mut numbers = HashSet::with_capacity(EXPECTED_COUNT);
        let mut codes = HashSet::with_capacity(EXPECTED_COUNT);
        for row in &payload.citizens {
            if !ids.insert(&row.login_id)
                || (!row.local_number.is_empty() && !numbers.insert(&row.local_number))
                || (!row.card_code.is_empty() && !codes.insert(&row.card_code))
            {
                return Err(RosterError::Payload);
            }
        }
        Ok(Self {
            entries: payload.citizens,
        })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Retains leading zeroes, never parses the pseudonym as an integer.
    pub fn find_number(&self, number: &str) -> Option<&RosterEntry> {
        valid_number(number)
            .then(|| self.entries.iter().find(|row| row.local_number == number))
            .flatten()
    }

    /// Matches the legacy raw IDs, account strings, 5-digit numbers and
    /// 16/48-hex card tokens, optionally prefixed with SAS-ID:. No URLs.
    pub fn find_qr(&self, scan: &str) -> Option<&RosterEntry> {
        if scan.encode_utf16().take(MAX_INPUT_UNITS + 1).count() > MAX_INPUT_UNITS {
            return None;
        }
        let scan = trim_legacy(scan);
        let code = if scan
            .get(..7)
            .is_some_and(|p| p.eq_ignore_ascii_case("sas-id:"))
        {
            scan.get(7..)?
        } else {
            scan
        };
        if code.is_empty() || !code.is_ascii() {
            return None;
        }
        self.entries.iter().find(|row| {
            row.login_id.eq_ignore_ascii_case(code)
                || row.account.eq_ignore_ascii_case(code)
                || row.local_number == code
                || row.card_code.eq_ignore_ascii_case(code)
        })
    }

    /// Name substring (both orders), login/account substring, or number prefix.
    /// Empty queries cannot enumerate the roster; broad queries show 20 at most.
    pub fn search(&self, input: &str) -> SearchMatches<'_> {
        let mut results = SearchMatches {
            entries: Vec::new(),
            has_more: false,
        };
        if input.encode_utf16().take(MAX_INPUT_UNITS + 1).count() > MAX_INPUT_UNITS {
            return results;
        }
        let query = Zeroizing::new(normalize(trim_legacy(input)));
        if query.is_empty() {
            return results;
        }
        let query = &**query;
        for row in &self.entries {
            if row.name_index.contains(query)
                || row.reverse_name_index.contains(query)
                || contains_ascii_case_insensitive(&row.login_id, query)
                || row.account.contains(query)
                || row.local_number.starts_with(query)
            {
                if results.entries.len() == MAX_SEARCH_RESULTS {
                    results.has_more = true;
                    break;
                }
                results.entries.push(row);
            }
        }
        results
    }
}

fn present(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

fn trim_legacy(s: &str) -> &str {
    s.trim_matches(|c| c <= '\u{20}')
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.encode_utf16().count() <= MAX_INPUT_UNITS
        && !name
            .chars()
            .any(|c| c.is_control() || get_general_category(c) == GeneralCategory::Format)
}

fn valid_login(login: &str) -> bool {
    login.strip_prefix("SAS-").is_some_and(|id| {
        id.len() == 10
            && id
                .bytes()
                .all(|c| matches!(c, b'A'..=b'H' | b'J'..=b'N' | b'P'..=b'Z' | b'2'..=b'9'))
    })
}

fn valid_number(number: &str) -> bool {
    number.len() == 5 && number.bytes().all(|c| c.is_ascii_digit())
}

fn normalize(value: &str) -> String {
    let nfd: Zeroizing<String> =
        Zeroizing::new(value.nfd().filter(|&c| !is_combining_mark(c)).collect());
    let lower = Zeroizing::new(nfd.to_lowercase());
    lower.replace('ß', "ss")
}

fn combined_name(first: &str, second: &str) -> String {
    let name = Zeroizing::new(format!("{first} {second}"));
    normalize(&name)
}

fn contains_ascii_case_insensitive(value: &str, query: &str) -> bool {
    value
        .as_bytes()
        .windows(query.len())
        .any(|part| part.eq_ignore_ascii_case(query.as_bytes()))
}

#[cfg(test)]
mod tests;
