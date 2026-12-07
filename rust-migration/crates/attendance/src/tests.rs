use super::*;

const NOW: u64 = 1_800_000_000;
const ADMIN: Uuid = Uuid::from_u128(993);
const CHECKER: Uuid = Uuid::from_u128(994);
const OTHER_CHECKER: Uuid = Uuid::from_u128(995);
const NEW: Uuid = Uuid::from_u128(996);
const USER: Uuid = Uuid::from_u128(1);
const OTHER_USER: Uuid = Uuid::from_u128(2);
const MISSING: Uuid = Uuid::from_u128(999);

fn member(id: Uuid, role: Role, school_verified: bool, number: Option<&str>) -> Member {
    Member {
        id,
        role,
        school_verified,
        sas_number: number.map(str::to_owned),
    }
}

fn service() -> Attendance {
    Attendance::new([
        member(ADMIN, Role::Admin, true, None),
        member(CHECKER, Role::Checker, true, None),
        member(OTHER_CHECKER, Role::Checker, true, None),
        member(NEW, Role::Member, false, None),
        member(USER, Role::Member, true, Some("00001")),
        member(OTHER_USER, Role::Member, true, Some("00002")),
    ])
    .unwrap()
}

#[test]
fn roster_and_session_lists_are_scoped_to_creator_or_admin() {
    let a = service();
    let ours = a.create_session(CHECKER, "Testtermin", 30, NOW).unwrap();
    let theirs = a
        .create_session(OTHER_CHECKER, "Andere Aufsicht", 30, NOW + 1)
        .unwrap();
    assert_eq!(a.list_sessions(CHECKER, NOW).unwrap()[0].id, ours);
    assert_eq!(
        a.list_sessions(OTHER_CHECKER, NOW + 1).unwrap()[0].id,
        theirs
    );
    let list = a.list_sessions(ADMIN, NOW + 1).unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].id, theirs);
    assert_eq!(
        a.session_roster(CHECKER, theirs).err(),
        Some(AttendanceError::NotFound)
    );
    assert_eq!(
        a.session_roster(CHECKER, MISSING).err(),
        Some(AttendanceError::NotFound)
    );
    assert_eq!(
        a.session_roster(USER, ours).err(),
        Some(AttendanceError::Forbidden)
    );
    assert_eq!(
        a.session_roster(MISSING, ours).err(),
        Some(AttendanceError::Forbidden)
    );
    assert!(a.session_roster(ADMIN, theirs).unwrap().is_empty());
    assert_eq!(
        a.list_sessions(USER, NOW).err(),
        Some(AttendanceError::Forbidden)
    );
}

#[test]
fn only_authorized_checker_or_admin_may_create_and_close_sessions() {
    let a = service();
    assert_eq!(
        a.create_session(USER, "Testtermin", 30, NOW),
        Err(AttendanceError::Forbidden)
    );
    assert_eq!(
        a.create_session(MISSING, "Testtermin", 30, NOW),
        Err(AttendanceError::Forbidden)
    );
    for (title, duration, now) in [
        ("ab", 30, NOW),
        ("ab\nc", 30, NOW),
        ("Gültig", 4, NOW),
        ("Gültig", 481, NOW),
        ("Gültig", 5, u64::MAX),
    ] {
        assert_eq!(
            a.create_session(CHECKER, title, duration, now),
            Err(AttendanceError::InvalidSession)
        );
    }
    let id = a.create_session(CHECKER, "  Testtermin  ", 5, NOW).unwrap();
    let info = a.list_sessions(CHECKER, NOW).unwrap().remove(0);
    assert_eq!(info.title, "Testtermin");
    assert!(info.is_open);
    assert_eq!(info.ends_at, NOW + 300);
    assert_eq!(
        a.close_session(OTHER_CHECKER, id),
        Err(AttendanceError::NotFound)
    );
    assert_eq!(a.close_session(USER, id), Err(AttendanceError::Forbidden));
    a.close_session(ADMIN, id).unwrap();
    assert!(!a.list_sessions(CHECKER, NOW).unwrap()[0].is_open);
}

#[test]
fn pass_is_opaque_canonical_hash_only_and_requires_verified_self() {
    let a = service();
    assert_eq!(
        a.issue_self_pass(NEW, NOW).err(),
        Some(AttendanceError::Forbidden)
    );
    assert_eq!(
        a.issue_self_pass(MISSING, NOW).err(),
        Some(AttendanceError::Forbidden)
    );
    let one = a.issue_self_pass(USER, NOW).unwrap();
    let two = a.issue_self_pass(OTHER_USER, NOW).unwrap();
    assert_ne!(one.as_qr(), two.as_qr());
    let raw = one.as_qr().strip_prefix(PREFIX).unwrap();
    assert_eq!(raw.len(), 64);
    assert!(raw
        .bytes()
        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
    let hash: TokenHash = Sha256::digest(raw.as_bytes()).into();
    assert_eq!(a.lock().unwrap().passes[&hash].user_id, USER);
    assert_eq!(
        a.issue_self_pass(USER, NOW + 5).err(),
        Some(AttendanceError::PassCooldown)
    );
}

#[test]
fn replacing_a_pass_invalidates_the_previous_one_and_expiry_is_exact() {
    let a = service();
    let id = a.create_session(CHECKER, "Testtermin", 30, NOW).unwrap();
    let old = a.issue_self_pass(USER, NOW).unwrap();
    let new = a.issue_self_pass(USER, NOW + 6).unwrap();
    assert_eq!(
        a.scan(CHECKER, id, old.as_qr(), NOW + 7),
        Err(AttendanceError::InvalidPass)
    );
    assert_eq!(
        a.scan(CHECKER, id, new.as_qr(), NOW + 126),
        Err(AttendanceError::InvalidPass)
    );
    let last = a.issue_self_pass(USER, NOW + 126).unwrap();
    assert_eq!(
        a.scan(CHECKER, id, last.as_qr(), NOW + 245),
        Ok(ScanOutcome::Recorded)
    );
    assert_eq!(
        a.scan(CHECKER, id, last.as_qr(), NOW + 245),
        Err(AttendanceError::InvalidPass)
    );
}

#[test]
fn refused_scans_do_not_consume_valid_token_and_out_of_scope_ids_do_not_leak() {
    let a = service();
    let id = a.create_session(CHECKER, "Testtermin", 30, NOW).unwrap();
    let closed = a
        .create_session(CHECKER, "Geschlossener Testtermin", 30, NOW)
        .unwrap();
    a.close_session(CHECKER, closed).unwrap();
    let pass = a.issue_self_pass(USER, NOW).unwrap();
    assert_eq!(
        a.scan(USER, id, pass.as_qr(), NOW),
        Err(AttendanceError::Forbidden)
    );
    assert_eq!(
        a.scan(OTHER_CHECKER, id, pass.as_qr(), NOW),
        Err(AttendanceError::NotFound)
    );
    assert_eq!(
        a.scan(CHECKER, MISSING, pass.as_qr(), NOW),
        Err(AttendanceError::NotFound)
    );
    assert_eq!(
        a.scan(CHECKER, closed, pass.as_qr(), NOW),
        Err(AttendanceError::Closed)
    );
    assert_eq!(
        a.scan(CHECKER, id, "irrelevant", NOW),
        Err(AttendanceError::InvalidPass)
    );
    let raw = pass
        .as_qr()
        .strip_prefix(PREFIX)
        .unwrap()
        .to_ascii_uppercase();
    assert_eq!(a.scan(ADMIN, id, &raw, NOW), Ok(ScanOutcome::Recorded));
}

#[test]
fn one_record_per_session_but_allows_participant_in_later_sessions() {
    let a = service();
    let first = a.create_session(CHECKER, "Testtermin A", 30, NOW).unwrap();
    let next = a.create_session(CHECKER, "Testtermin B", 30, NOW).unwrap();
    let one = a.issue_self_pass(USER, NOW).unwrap();
    assert_eq!(
        a.scan(CHECKER, first, one.as_qr(), NOW + 1),
        Ok(ScanOutcome::Recorded)
    );
    assert_eq!(
        a.scan(CHECKER, next, one.as_qr(), NOW + 1),
        Err(AttendanceError::InvalidPass)
    );
    assert_eq!(
        a.issue_self_pass(USER, NOW + 5).err(),
        Some(AttendanceError::PassCooldown)
    );
    let two = a.issue_self_pass(USER, NOW + 6).unwrap();
    assert_eq!(
        a.scan(CHECKER, first, two.as_qr(), NOW + 7),
        Ok(ScanOutcome::AlreadyPresent)
    );
    assert_eq!(
        a.scan(CHECKER, next, two.as_qr(), NOW + 7),
        Err(AttendanceError::InvalidPass)
    );
    let three = a.issue_self_pass(USER, NOW + 12).unwrap();
    assert_eq!(
        a.scan(CHECKER, next, three.as_qr(), NOW + 16),
        Ok(ScanOutcome::Recorded)
    );
    let roster = a.session_roster(CHECKER, first).unwrap();
    assert_eq!(roster.len(), 1);
    assert_eq!(roster[0].sas_number.as_deref(), Some("00001"));
    assert_eq!(roster[0].scanned_at, NOW + 1);
    assert!(a.my_history(OTHER_USER).unwrap().is_empty());
    let history = a.my_history(USER).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].title, "Testtermin B");
    assert_eq!(history[0].scanned_at, NOW + 16);
}

#[test]
fn simultaneous_presentation_produces_one_attendance_mark() {
    let a = service();
    let id = a.create_session(CHECKER, "Testtermin", 30, NOW).unwrap();
    let token = a.issue_self_pass(USER, NOW).unwrap();
    let gate = std::sync::Barrier::new(8);
    let outcomes = std::thread::scope(|scope| {
        let tasks = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    gate.wait();
                    a.scan(CHECKER, id, token.as_qr(), NOW + 1)
                })
            })
            .collect::<Vec<_>>();
        tasks
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(
        outcomes
            .iter()
            .filter(|x| **x == Ok(ScanOutcome::Recorded))
            .count(),
        1
    );
    assert_eq!(
        outcomes
            .iter()
            .filter(|x| **x == Err(AttendanceError::InvalidPass))
            .count(),
        7
    );
    assert_eq!(a.session_roster(CHECKER, id).unwrap().len(), 1);
}

#[test]
fn synthetic_991_person_roster_preserves_pseudonyms_and_exact_count() {
    let a = Attendance::new(
        (1..=991)
            .map(|i| Member {
                id: Uuid::from_u128(i),
                role: Role::Member,
                school_verified: true,
                sas_number: Some(format!("{i:05}")),
            })
            .chain([member(CHECKER, Role::Checker, true, None)]),
    )
    .unwrap();
    let id = a.create_session(CHECKER, "Testtermin", 30, NOW).unwrap();
    for i in 1..=991 {
        let qr = a.issue_self_pass(Uuid::from_u128(i), NOW).unwrap();
        assert_eq!(
            a.scan(CHECKER, id, qr.as_qr(), NOW),
            Ok(ScanOutcome::Recorded)
        );
    }
    let roster = a.session_roster(CHECKER, id).unwrap();
    assert_eq!(roster.len(), 991);
    assert_eq!(roster.last().unwrap().sas_number.as_deref(), Some("00001"));
    assert_eq!(roster.first().unwrap().sas_number.as_deref(), Some("00991"));
}

#[test]
fn session_boundary_rejects_late_scan_even_with_fresh_pass() {
    let a = service();
    let id = a.create_session(CHECKER, "Testtermin", 5, NOW).unwrap();
    let pass = a.issue_self_pass(USER, NOW + 299).unwrap();
    assert_eq!(
        a.scan(CHECKER, id, pass.as_qr(), NOW + 300),
        Err(AttendanceError::Closed)
    );
    assert!(!a.list_sessions(ADMIN, NOW + 300).unwrap()[0].is_open);
}

#[test]
fn ambiguous_directory_is_rejected_before_service_start() {
    for entries in [
        vec![member(USER, Role::Member, true, Some("1234"))],
        vec![member(Uuid::nil(), Role::Member, true, None)],
        vec![
            member(USER, Role::Member, true, None),
            member(USER, Role::Admin, true, None),
        ],
        vec![
            member(USER, Role::Member, true, Some("00001")),
            member(OTHER_USER, Role::Member, true, Some("00001")),
        ],
    ] {
        assert_eq!(
            Attendance::new(entries).err(),
            Some(AttendanceError::InvalidDirectory)
        );
    }
}
