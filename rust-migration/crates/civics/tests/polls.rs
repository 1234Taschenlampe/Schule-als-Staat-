use roth_civics::{
    Civics, Eligibility, Error, PollId, PollStatus, ResultsPolicy, SessionNotice, VoterScope,
};
use std::sync::{Arc, Barrier};

const ADMIN: u64 = 1;
const STUDENT: u64 = 2;
const OTHER_STUDENT: u64 = 3;
const NON_ROSTER: u64 = 4;
const INACTIVE: u64 = 5;
const ASSIGNED: u64 = 6;
const UNAPPROVED: u64 = 7;

const fn eligibility(scope: VoterScope, approved: bool, school_assignment: bool) -> Eligibility {
    Eligibility {
        scope,
        approved,
        school_assignment,
    }
}

fn civics(cutoff: Option<u64>) -> Civics {
    Civics::with_preview_cutoff(
        [
            (ADMIN, eligibility(VoterScope::Admin, true, false)),
            (
                STUDENT,
                eligibility(VoterScope::ActiveRosterMember, true, false),
            ),
            (
                OTHER_STUDENT,
                eligibility(VoterScope::ActiveRosterMember, true, false),
            ),
            (NON_ROSTER, eligibility(VoterScope::Other, true, true)),
            (
                INACTIVE,
                eligibility(VoterScope::InactiveRosterMember, true, true),
            ),
            (
                ASSIGNED,
                eligibility(VoterScope::ActiveRosterMember, true, true),
            ),
            (
                UNAPPROVED,
                eligibility(VoterScope::ActiveRosterMember, false, false),
            ),
        ],
        cutoff,
    )
    .unwrap()
}

fn poll(store: &Civics, policy: ResultsPolicy) -> PollId {
    store
        .create_poll(
            ADMIN,
            "Open poll",
            "Synthetic",
            &["First", "Second"],
            policy,
            1,
        )
        .unwrap()
}

fn options(store: &Civics, poll: PollId) -> (u64, u64) {
    let v = store.catalog(STUDENT).unwrap();
    let poll = v.iter().find(|p| p.id == poll).unwrap();
    (poll.options[0].id, poll.options[1].id)
}

#[test]
fn catalog_gives_each_account_its_own_participation_only() {
    let store = civics(None);
    let id = poll(&store, ResultsPolicy::AdminLive);
    let (_, second) = options(&store, id);
    assert!(!store.catalog(STUDENT).unwrap()[0].has_voted);
    store.vote(STUDENT, id, second, 2).unwrap();
    let own = store.catalog(STUDENT).unwrap();
    let other = store.catalog(OTHER_STUDENT).unwrap();
    assert!(own[0].has_voted);
    assert!(!other[0].has_voted);
    assert_eq!(own[0].options, other[0].options);
    assert_eq!(store.catalog(99), Err(Error::UnknownActor));
}

#[test]
fn classic_admin_gets_aggregate_but_no_other_account_gets_results() {
    let store = civics(None);
    let id = poll(&store, ResultsPolicy::AdminLive);
    let (first, _) = options(&store, id);
    store.vote(STUDENT, id, first, 2).unwrap();
    store.vote(OTHER_STUDENT, id, first, 2).unwrap();
    assert_eq!(store.results(STUDENT, id), Err(Error::Forbidden));
    let live = store.results(ADMIN, id).unwrap();
    assert_eq!(live.status, PollStatus::Open);
    assert_eq!(live.total, 2);
    assert_eq!((live.options[0].count, live.options[1].count), (2, 0));
    store.close_poll(ADMIN, id, 3).unwrap();
    assert_eq!(store.results(ADMIN, id).unwrap().total, 2);
    assert_eq!(store.results(STUDENT, id), Err(Error::Forbidden));
}

#[test]
fn strict_aggregate_waits_for_close_even_for_administration() {
    let store = civics(None);
    let id = poll(&store, ResultsPolicy::AfterClose);
    let (first, second) = options(&store, id);
    store.vote(STUDENT, id, first, 2).unwrap();
    store.vote(OTHER_STUDENT, id, second, 2).unwrap();
    assert_eq!(store.results(STUDENT, id), Err(Error::ResultsWithheld));
    assert_eq!(store.results(ADMIN, id), Err(Error::ResultsWithheld));
    assert_eq!(store.close_poll(STUDENT, id, 3), Err(Error::Forbidden));
    store.close_poll(ADMIN, id, 3).unwrap();
    let closed = store.results(STUDENT, id).unwrap();
    assert_eq!(closed.status, PollStatus::Closed);
    assert_eq!(closed.total, 2);
    assert!(closed.options.iter().all(|c| c.count == 1));
    assert_eq!(store.results(99, id), Err(Error::UnknownActor));
    assert_eq!(store.vote(ASSIGNED, id, first, 4), Err(Error::PollClosed));
}

#[test]
fn approval_only_allows_active_roster_or_designated_seed_admin() {
    let store = civics(None);
    let id = poll(&store, ResultsPolicy::AdminLive);
    let (first, _) = options(&store, id);
    for actor in [NON_ROSTER, INACTIVE, UNAPPROVED] {
        assert_eq!(
            store.session_notice(actor, 2),
            Ok(SessionNotice::NotEligible)
        );
        assert_eq!(store.vote(actor, id, first, 2), Err(Error::NotEligible));
    }
    assert_eq!(store.vote(99, id, first, 2), Err(Error::UnknownActor));
    assert_eq!(
        store.set_eligibility(STUDENT, UNAPPROVED, true),
        Err(Error::Forbidden)
    );
    store.set_eligibility(ADMIN, UNAPPROVED, true).unwrap();
    store.vote(UNAPPROVED, id, first, 2).unwrap();
    store.vote(ADMIN, id, first, 2).unwrap();
    store.set_eligibility(ADMIN, OTHER_STUDENT, false).unwrap();
    assert_eq!(
        store.vote(OTHER_STUDENT, id, first, 2),
        Err(Error::NotEligible)
    );
    assert_eq!(store.results(ADMIN, id).unwrap().total, 2);
}

#[test]
fn preview_cutoff_is_enforced_at_the_exact_epoch_boundary() {
    let store = civics(Some(100));
    let id = poll(&store, ResultsPolicy::AdminLive);
    let (first, _) = options(&store, id);
    assert_eq!(
        store.session_notice(STUDENT, 99),
        Ok(SessionNotice::Eligible)
    );
    assert_eq!(
        store.session_notice(STUDENT, 100),
        Ok(SessionNotice::PreviewWindowClosed)
    );
    assert_eq!(
        store.vote(STUDENT, id, first, 100),
        Err(Error::PreviewWindowClosed)
    );
    assert_eq!(
        store.session_notice(ASSIGNED, 100),
        Ok(SessionNotice::Eligible)
    );
    store.vote(OTHER_STUDENT, id, first, 99).unwrap();
    store.vote(ASSIGNED, id, first, 100).unwrap();
    store.vote(ADMIN, id, first, 100).unwrap();
    assert_eq!(store.results(ADMIN, id).unwrap().total, 3);
}

#[test]
fn cross_poll_options_are_rejected_without_using_the_ballot() {
    let store = civics(None);
    let target = poll(&store, ResultsPolicy::AdminLive);
    let foreign = poll(&store, ResultsPolicy::AfterClose);
    let (first, second) = options(&store, target);
    let (foreign_first, _) = options(&store, foreign);
    assert_ne!(first, foreign_first);
    assert_eq!(
        store.vote(STUDENT, target, foreign_first, 2),
        Err(Error::InvalidOption)
    );
    assert!(
        !store
            .catalog(STUDENT)
            .unwrap()
            .iter()
            .find(|p| p.id == target)
            .unwrap()
            .has_voted
    );
    store.vote(STUDENT, target, second, 2).unwrap();
    assert_eq!(
        store.vote(STUDENT, target, first, 2),
        Err(Error::AlreadyVoted)
    );
    let r = store.results(ADMIN, target).unwrap();
    assert_eq!((r.options[0].count, r.options[1].count), (0, 1));
}

#[test]
fn title_option_count_option_text_and_duplicate_constraints_apply() {
    let store = civics(None);
    let create = |actor, title: &str, description: &str, options: &[&str]| {
        store.create_poll(
            actor,
            title,
            description,
            options,
            ResultsPolicy::AdminLive,
            1,
        )
    };
    assert_eq!(
        create(STUDENT, "Synthetic", "", &["A", "B"]),
        Err(Error::Forbidden)
    );
    assert_eq!(
        create(ADMIN, "  XY  ", "", &["A", "B"]),
        Err(Error::InvalidTitle)
    );
    assert_eq!(
        create(ADMIN, "Überprüfung", "", &["A"]),
        Err(Error::InvalidOptionCount)
    );
    assert_eq!(
        create(ADMIN, "Überprüfung", "", &["X"; 11]),
        Err(Error::InvalidOptionCount)
    );
    assert_eq!(
        create(ADMIN, "Überprüfung", "", &["A", " "]),
        Err(Error::InvalidOptionLabel)
    );
    assert_eq!(
        create(ADMIN, "Überprüfung", "", &["A", &"ä".repeat(101)]),
        Err(Error::InvalidOptionLabel)
    );
    assert_eq!(
        create(ADMIN, "Überprüfung", "", &["  Ä ", "ä"]),
        Err(Error::DuplicateOption)
    );
    create(ADMIN, "  Überprüfung ", &"ä".repeat(510), &[" A ", " B "]).unwrap();
    let entry = &store.catalog(ADMIN).unwrap()[0];
    assert_eq!(entry.title, "Überprüfung");
    assert_eq!(entry.description.chars().count(), 500);
    assert_eq!(entry.options[0].label, "A");
}

#[test]
fn catalog_limits_to_latest_fifty_and_rejects_retroactive_actions() {
    let store = civics(None);
    for now in 1..=51 {
        store
            .create_poll(
                ADMIN,
                "Synthetic poll",
                "",
                &["A", "B"],
                ResultsPolicy::AdminLive,
                now,
            )
            .unwrap();
    }
    let items = store.catalog(ADMIN).unwrap();
    assert_eq!(items.len(), 50);
    assert_eq!(items[0].created_at, 51);
    assert_eq!(items[49].created_at, 2);
    let latest = items[0].id;
    let first = items[0].options[0].id;
    assert_eq!(
        store.vote(STUDENT, latest, first, 50),
        Err(Error::InvalidTime)
    );
    assert_eq!(store.close_poll(ADMIN, latest, 50), Err(Error::InvalidTime));
    store.close_poll(ADMIN, latest, 51).unwrap();
    assert_eq!(store.close_poll(ADMIN, latest, 52), Err(Error::PollClosed));
}

#[test]
fn parallel_attempts_from_one_account_add_exactly_one_ballot() {
    let store = civics(None);
    let id = poll(&store, ResultsPolicy::AdminLive);
    let (first, second) = options(&store, id);
    let workers = 16;
    let barrier = Arc::new(Barrier::new(workers));
    let tasks = (0..workers)
        .map(|i| {
            let store = store.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                store.vote(STUDENT, id, if i % 2 == 0 { first } else { second }, 2)
            })
        })
        .collect::<Vec<_>>();
    let results = tasks
        .into_iter()
        .map(|t| t.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| **r == Err(Error::AlreadyVoted))
            .count(),
        15
    );
    assert_eq!(store.results(ADMIN, id).unwrap().total, 1);
}

#[test]
fn closure_and_ballots_share_one_atomic_order() {
    let store = civics(None);
    let id = poll(&store, ResultsPolicy::AfterClose);
    let (first, _) = options(&store, id);
    let barrier = Arc::new(Barrier::new(2));
    let vote = {
        let barrier = barrier.clone();
        let store = store.clone();
        std::thread::spawn(move || {
            barrier.wait();
            store.vote(STUDENT, id, first, 2)
        })
    };
    barrier.wait();
    store.close_poll(ADMIN, id, 2).unwrap();
    let vote = vote.join().unwrap();
    assert!(matches!(vote, Ok(()) | Err(Error::PollClosed)));
    assert_eq!(
        store.results(ADMIN, id).unwrap().total,
        u64::from(vote.is_ok())
    );
    assert_eq!(
        store.vote(OTHER_STUDENT, id, first, 3),
        Err(Error::PollClosed)
    );
}
