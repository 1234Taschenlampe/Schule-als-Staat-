use roth_local_store::{FixtureState, FixtureStore, Snapshot, StoreError};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

static DIR_SEQUENCE: AtomicU64 = AtomicU64::new(0);

struct TestDir(PathBuf);

impl TestDir {
    fn new() -> Self {
        loop {
            let path = std::env::temp_dir().join(format!(
                "roth-local-store-{}-{}",
                std::process::id(),
                DIR_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => panic!("test directory: {e}"),
            }
        }
    }

    fn file(&self) -> PathBuf {
        self.0.join("roth-vegas-demo.json")
    }

    fn store(&self) -> FixtureStore<Fixture> {
        FixtureStore::new(&self.0, 256).unwrap()
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Fixture {
    counters: Vec<u16>,
}

impl FixtureState for Fixture {
    const KIND: &'static str = "synthetic-counters";
    const VERSION: u32 = 1;

    fn validate_fixture(&self) -> bool {
        self.counters.len() <= 100 && self.counters.iter().all(|n| *n <= 991)
    }
}

impl Fixture {
    fn of(n: u16) -> Self {
        Self { counters: vec![n] }
    }
}

#[test]
fn revision_survives_reopen_and_compare_and_replace() {
    let dir = TestDir::new();
    let store = dir.store();
    assert_eq!(store.read(), Ok(None));
    assert_eq!(
        store.replace(Some(1), &Fixture::of(2)),
        Err(StoreError::Conflict)
    );
    assert_eq!(store.replace(None, &Fixture::of(3)), Ok(1));
    drop(store);
    let reopened = dir.store();
    assert_eq!(
        reopened.read(),
        Ok(Some(Snapshot {
            revision: 1,
            payload: Fixture::of(3)
        }))
    );
    assert_eq!(
        reopened.replace(None, &Fixture::of(10)),
        Err(StoreError::Conflict)
    );
    assert_eq!(reopened.replace(Some(1), &Fixture::of(10)), Ok(2));
    assert_eq!(
        dir.store().read(),
        Ok(Some(Snapshot {
            revision: 2,
            payload: Fixture::of(10)
        }))
    );
    assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
}

#[test]
fn stale_parallel_writers_cannot_silently_overwrite() {
    let dir = TestDir::new();
    let store = Arc::new(dir.store());
    assert_eq!(store.replace(None, &Fixture::of(0)), Ok(1));
    let jobs: Vec<_> = (1..=16)
        .map(|n| {
            let store = Arc::clone(&store);
            std::thread::spawn(move || store.replace(Some(1), &Fixture::of(n)))
        })
        .collect();
    let outcomes: Vec<_> = jobs.into_iter().map(|j| j.join().unwrap()).collect();
    assert_eq!(outcomes.iter().filter(|o| **o == Ok(2)).count(), 1);
    assert_eq!(
        outcomes
            .iter()
            .filter(|o| **o == Err(StoreError::Conflict))
            .count(),
        15
    );
    assert_eq!(dir.store().read().unwrap().unwrap().revision, 2);
}

#[test]
fn invalid_or_oversized_new_payload_does_not_replace_valid_bytes() {
    let dir = TestDir::new();
    let store = dir.store();
    assert_eq!(store.replace(None, &Fixture::of(1)), Ok(1));
    let old = fs::read(dir.file()).unwrap();
    assert_eq!(
        store.replace(Some(1), &Fixture::of(1000)),
        Err(StoreError::InvalidFixture)
    );
    assert_eq!(
        store.replace(
            Some(1),
            &Fixture {
                counters: vec![991; 100]
            }
        ),
        Err(StoreError::Oversize)
    );
    assert_eq!(fs::read(dir.file()).unwrap(), old);
    assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
}

#[test]
fn corrupt_wrong_kind_or_newer_snapshot_is_preserved() {
    let dir = TestDir::new();
    let store = dir.store();
    store.replace(None, &Fixture::of(1)).unwrap();
    let valid = fs::read_to_string(dir.file()).unwrap();
    let samples = [
        ("{".to_owned(), StoreError::InvalidDocument),
        (
            valid.replace("synthetic-counters", "fixture-other"),
            StoreError::WrongKind,
        ),
        (
            valid.replace(r#""version":1"#, r#""version":2"#),
            StoreError::UnsupportedVersion,
        ),
        (
            valid.replace(r#""revision":1"#, r#""revision":0"#),
            StoreError::InvalidDocument,
        ),
        (
            valid.replace(r#""counters":[1]"#, r#""counters":[992]"#),
            StoreError::InvalidFixture,
        ),
        (
            valid.replace(
                r#""counters":[1]"#,
                r#""counters":[1],"personal_data":"invalid""#,
            ),
            StoreError::InvalidDocument,
        ),
        ("x".repeat(257), StoreError::Oversize),
    ];
    for (sample, expected) in samples {
        fs::write(dir.file(), &sample).unwrap();
        assert_eq!(store.read(), Err(expected));
        assert_eq!(store.replace(None, &Fixture::of(0)), Err(expected));
        assert_eq!(fs::read_to_string(dir.file()).unwrap(), sample);
    }
}

#[test]
fn revision_overflow_is_rejected() {
    let dir = TestDir::new();
    let store = dir.store();
    store.replace(None, &Fixture::of(0)).unwrap();
    let max = fs::read_to_string(dir.file())
        .unwrap()
        .replace(r#""revision":1"#, &format!(r#""revision":{}"#, u64::MAX));
    fs::write(dir.file(), &max).unwrap();
    assert_eq!(
        store.replace(Some(u64::MAX), &Fixture::of(1)),
        Err(StoreError::RevisionExhausted)
    );
    assert_eq!(fs::read_to_string(dir.file()).unwrap(), max);
}

#[cfg(unix)]
#[test]
fn symlink_not_followed_and_snapshot_is_owner_only() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let dir = TestDir::new();
    let store = dir.store();
    store.replace(None, &Fixture::of(0)).unwrap();
    assert_eq!(
        fs::metadata(dir.file()).unwrap().permissions().mode() & 0o077,
        0
    );
    fs::remove_file(dir.file()).unwrap();
    let sentinel = dir.0.join("unrelated");
    fs::write(&sentinel, "unchanged").unwrap();
    symlink(&sentinel, dir.file()).unwrap();
    assert_eq!(store.read(), Err(StoreError::InvalidDocument));
    assert_eq!(
        store.replace(None, &Fixture::of(0)),
        Err(StoreError::InvalidDocument)
    );
    assert_eq!(fs::read_to_string(sentinel).unwrap(), "unchanged");
}
