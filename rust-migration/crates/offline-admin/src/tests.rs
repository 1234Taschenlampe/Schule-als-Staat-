use super::*;
use serde_json::{json, Value};
use std::io::Read;

const NOW: u64 = 1_800_000_000_000;
const KEY: [u8; 32] = [42; 32]; // synthetic test key, never for a real transfer
const WRAPPED: [u8; WRAPPED_KEY_BYTES] = [11; WRAPPED_KEY_BYTES];

fn fixture() -> Value {
    // All participants are generated. No production key, account or roster.
    let alphabet = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let rows = (0..EXPECTED_COUNT)
        .map(|mut n| {
            let code = format!("{n:016x}");
            let number = format!("{n:05}");
            let mut id = [b'A'; 10];
            for v in id.iter_mut().rev() {
                *v = alphabet[n % alphabet.len()];
                n /= alphabet.len();
            }
            json!({
                "login_id": format!("SAS-{}", std::str::from_utf8(&id).unwrap()),
                "first_name": if number == "00000" { "  Jörg  " } else { "Synthetisch" },
                "last_name": if number == "00000" { "Straße" } else { "Testperson" },
                "local_number": number,
                "class_label": "10A",
                "card_code": code,
            })
        })
        .collect::<Vec<_>>();
    json!({ "issued_ms": NOW, "citizens": rows })
}

fn seal(payload: &Value) -> Vec<u8> {
    let cipher = Aes256Gcm::new_from_slice(&KEY).unwrap();
    let nonce = [12; NONCE_BYTES];
    let mut buffer = serde_json::to_vec(payload).unwrap();
    let tag = cipher
        .encrypt_in_place_detached(Nonce::from_slice(&nonce), MAGIC, &mut buffer)
        .unwrap();
    [MAGIC.as_slice(), &WRAPPED, &nonce, &buffer, &tag].concat()
}

fn open(sealed: &[u8], mode: OpenMode) -> Result<LocalRoster, RosterError> {
    LocalRoster::open(sealed, mode, |wrapped| {
        assert_eq!(*wrapped, WRAPPED);
        Some(Zeroizing::new(KEY))
    })
}

#[test]
fn legacy_envelope_retains_991_unique_rows_and_number_zeroes() {
    let roster = open(&seal(&fixture()), OpenMode::Import { now_ms: NOW }).unwrap();
    assert_eq!(roster.len(), EXPECTED_COUNT);
    assert!(!roster.is_empty());
    let row = roster.find_number("00000").unwrap();
    assert_eq!(row.local_number(), Some("00000"));
    assert_eq!(row.class_label(), Some("10A"));
    assert_eq!(row.first_name(), "Jörg");
    assert_eq!(row.last_name(), "Straße");
    assert_eq!(row.login_id(), "SAS-AAAAAAAAAA");
    assert_eq!(
        row.account(),
        "aaaaaaaaaa@accounts.schule-als-staat.invalid"
    );
    assert!(roster.find_number("0").is_none());
    assert!(roster.find_number("10000").is_none());
}

#[test]
fn search_matches_legacy_nfd_reversed_name_prefix_and_caps() {
    let roster = open(&seal(&fixture()), OpenMode::Installed).unwrap();
    for q in [
        "jorg strasse",
        "STRASSE JO\u{308}RG",
        "straße",
        "SAS-AAAAAAAAAA",
    ] {
        let r = roster.search(q);
        assert_eq!(r.entries.len(), 1);
        assert_eq!(r.entries[0].local_number(), Some("00000"));
        assert!(!r.has_more);
    }
    assert_eq!(roster.search("0000").entries.len(), 10);
    assert!(roster.search("   ").entries.is_empty());
    assert!(roster.search(&"X".repeat(121)).entries.is_empty());
    assert!(roster.search("nicht vorhanden").entries.is_empty());
    let broad = roster.search("testperson");
    assert_eq!(broad.entries.len(), 20);
    assert!(broad.has_more);
}

#[test]
fn qr_has_only_exact_roster_codes_and_supports_legacy_48_hex() {
    let mut payload = fixture();
    payload["citizens"][0]["card_code"] = json!("abcdef".repeat(8).to_uppercase());
    let roster = open(&seal(&payload), OpenMode::Installed).unwrap();
    for q in [
        " Sas-Id:SAS-aaaaaaaaaa ".to_owned(),
        "SAS-ID:00000".to_owned(),
        "aaaaaaaaaa@ACCOUNTS.SCHULE-ALS-STAAT.INVALID".to_owned(),
        format!("sas-id:{}", "abCdeF".repeat(8)),
    ] {
        assert_eq!(roster.find_qr(&q).unwrap().local_number(), Some("00000"));
    }
    assert_eq!(
        roster.find_qr("0000000000000001").unwrap().local_number(),
        Some("00001")
    );
    for q in [
        "",
        "sas-id:",
        "0000",
        "sas-id: 00000",
        "https://example.test/?id=00000",
        "SAS-あ",
    ] {
        assert!(roster.find_qr(q).is_none());
    }
}

#[test]
fn incoming_transfer_checks_time_and_installed_transfer_can_reopen() {
    let sealed = seal(&fixture());
    for elapsed in [0, LIFETIME_MS] {
        assert!(open(
            &sealed,
            OpenMode::Import {
                now_ms: NOW + elapsed
            }
        )
        .is_ok());
    }
    for now_ms in [NOW - 1, NOW + LIFETIME_MS + 1] {
        assert_eq!(
            open(&sealed, OpenMode::Import { now_ms }).err(),
            Some(RosterError::Expired)
        );
    }
    assert!(open(&sealed, OpenMode::Installed).is_ok());
}

#[test]
fn framing_errors_skip_key_provider_and_tampering_is_rejected() {
    for invalid in [
        vec![],
        vec![0; MAX_TRANSFER_BYTES + 1],
        vec![0; PREFIX_BYTES + TAG_BYTES + 1],
    ] {
        assert_eq!(
            LocalRoster::open(&invalid, OpenMode::Installed, |_| panic!(
                "unexpected unwrap"
            ))
            .err(),
            Some(RosterError::Envelope)
        );
    }
    let mut sealed = seal(&fixture());
    assert_eq!(
        LocalRoster::open(&sealed, OpenMode::Installed, |_| None).err(),
        Some(RosterError::UnavailableKey)
    );
    let last = sealed.len() - 1;
    sealed[last] ^= 0x80;
    assert_eq!(
        open(&sealed, OpenMode::Installed).err(),
        Some(RosterError::Authentication)
    );
}

#[test]
fn incomplete_duplicate_and_unapproved_fields_are_rejected() {
    let rejected = |value| {
        assert_eq!(
            open(&seal(&value), OpenMode::Installed).err(),
            Some(RosterError::Payload)
        );
    };
    rejected(json!({"issued_ms":NOW,"citizens":[]}));
    for field in ["login_id", "local_number", "card_code"] {
        let mut bad = fixture();
        bad["citizens"][0][field] = bad["citizens"][1][field].clone();
        rejected(bad);
    }
    let mut bad = fixture();
    bad["citizens"][0]["start_pin"] = json!("test-fixture-only");
    rejected(bad);
    let mut bad = fixture();
    bad["citizens"][0]["first_name"] = json!("Synthetisch\u{200b}");
    rejected(bad);
    let mut bad = fixture();
    bad["citizens"][0]["first_name"] = json!("🧪".repeat(61));
    rejected(bad);
    let mut bad = fixture();
    bad["citizens"][0]["local_number"] = json!(0);
    rejected(bad);
    let mut bad = fixture();
    bad["citizens"][0]["login_id"] = json!("SAS-AAAAAAOAAA");
    rejected(bad);
}

#[test]
fn optional_lookup_values_may_be_absent_and_never_match_empty() {
    let mut valid = fixture();
    let row = valid["citizens"][0].as_object_mut().unwrap();
    for field in ["local_number", "class_label", "card_code"] {
        row.remove(field);
    }
    let roster = open(&seal(&valid), OpenMode::Installed).unwrap();
    let row = roster.find_qr("SAS-AAAAAAAAAA").unwrap();
    assert_eq!(row.local_number(), None);
    assert_eq!(row.class_label(), None);
    assert!(roster.find_qr("").is_none());
}

#[test]
fn legacy_python_aes_gcm_vector_authenticates_before_payload_rejection() {
    // Independently generated with Python cryptography.hazmat's AESGCM.
    // The plaintext {"issued_ms":1,"citizens":[]} intentionally lacks rows.
    let hex = "3c20bf68b690a77fd22ce4a98bd8544fe0bff35d8a1e310f1a5dbed860cab3159d959d4a775b394c8ebf465b67";
    let bytes = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect::<Vec<_>>();
    let nonce: [u8; NONCE_BYTES] = std::array::from_fn(|i| i as u8);
    let sealed = [MAGIC.as_slice(), &WRAPPED, &nonce, &bytes].concat();
    let result = LocalRoster::open(&sealed, OpenMode::Installed, |_| {
        Some(Zeroizing::new(std::array::from_fn(|i| i as u8)))
    });
    assert_eq!(result.err(), Some(RosterError::Payload));
}

#[derive(Default)]
struct MemoryStore {
    sealed: Option<Vec<u8>>,
    fail_write: bool,
}

impl SealedRosterStore for MemoryStore {
    type Reader = std::io::Cursor<Vec<u8>>;
    type Error = ();

    fn load_sealed(&self) -> Result<Option<Self::Reader>, Self::Error> {
        Ok(self.sealed.clone().map(std::io::Cursor::new))
    }

    fn replace_sealed(&mut self, sealed: &[u8]) -> Result<(), Self::Error> {
        if self.fail_write {
            return Err(());
        }
        self.sealed = Some(sealed.to_vec());
        Ok(())
    }
}

#[test]
fn encrypted_install_lock_and_restart_require_fresh_device_key() {
    let key = |_: &[u8; WRAPPED_KEY_BYTES]| Some(Zeroizing::new(KEY));
    let sealed = seal(&fixture());
    let mut session = OfflineAdminSession::new(MemoryStore::default());
    assert!(session.roster().is_none());
    assert_eq!(
        session.reopen(|_| panic!("missing file cannot call key")),
        Err(SessionError::NoInstalledRoster)
    );
    session.install(sealed.as_slice(), NOW, key).unwrap();
    assert!(session.roster().unwrap().find_number("00000").is_some());
    session.lock();
    assert!(session.roster().is_none());
    let store = session.into_store();
    assert!(store.sealed.as_ref() == Some(&sealed));
    let mut session = OfflineAdminSession::new(store);
    assert!(session.roster().is_none());
    assert_eq!(
        session.reopen(|_| None),
        Err(SessionError::Transfer(RosterError::UnavailableKey))
    );
    assert!(session.roster().is_none());
    session.reopen(key).unwrap();
    assert!(session.roster().unwrap().find_number("00000").is_some());
}

#[test]
fn failed_import_keeps_previous_sealed_bytes_and_leaves_session_locked() {
    let key = |_: &[u8; WRAPPED_KEY_BYTES]| Some(Zeroizing::new(KEY));
    let mut previous = fixture();
    previous["issued_ms"] = json!(NOW - 1);
    let previous = seal(&previous);
    let mut session = OfflineAdminSession::new(MemoryStore {
        sealed: Some(previous.clone()),
        fail_write: true,
    });
    let candidate = seal(&fixture());
    assert_eq!(
        session.install(candidate.as_slice(), NOW, key),
        Err(SessionError::Store)
    );
    assert!(session.roster().is_none());
    assert_eq!(
        session.install(b"bad".as_slice(), NOW, |_| panic!(
            "invalid frame must not call key"
        )),
        Err(SessionError::Transfer(RosterError::Envelope))
    );
    assert_eq!(
        session.install(candidate.as_slice(), NOW - 1, key),
        Err(SessionError::Transfer(RosterError::Expired))
    );
    assert!(session.roster().is_none());
    assert!(session.into_store().sealed.as_ref() == Some(&previous));
}

#[test]
fn frame_inspection_is_bounded_and_deliberately_does_not_verify_authentication() {
    let oversized = std::io::repeat(0).take((MAX_TRANSFER_BYTES + 2) as u64);
    assert_eq!(
        read_bounded_transfer(oversized),
        Err(TransferReadError::Oversized)
    );
    let mut sealed = seal(&fixture());
    assert_eq!(inspect_envelope(&sealed), Ok(sealed.len()));
    let last = sealed.len() - 1;
    sealed[last] ^= 0x80;
    assert_eq!(inspect_envelope(&sealed), Ok(sealed.len()));
    assert_eq!(
        open(&sealed, OpenMode::Installed).err(),
        Some(RosterError::Authentication)
    );
}
