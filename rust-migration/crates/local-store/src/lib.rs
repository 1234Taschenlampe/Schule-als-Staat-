//! An opt-in file for synthetic demo snapshots, not a production database.
//!
//! Use a dedicated, trusted local directory and one shared store instance per
//! process. The caller must enforce that its schema accepts only fixture data.
//! The store does not encrypt data or authenticate file contents.

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::value::RawValue;
use std::{
    error::Error as StdError,
    fmt,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    marker::PhantomData,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

const MARKER: &str = "roth-vegas-synthetic";
const FILE_NAME: &str = "roth-vegas-demo.json";
const MAX_BYTES: usize = 1024 * 1024;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Only implement for explicitly synthetic test schemas with data minimization.
/// Validate invariants and fixture identifiers. Do not write real credentials,
/// names, identifiers, payment data, or session tokens with this crate.
pub trait FixtureState: Serialize + DeserializeOwned {
    /// Discriminator unique to the schema. Not a path.
    const KIND: &'static str;
    /// Change whenever the payload is backwards-incompatible, starting at 1.
    const VERSION: u32;
    fn validate_fixture(&self) -> bool;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreError {
    Configuration,
    Oversize,
    InvalidDocument,
    WrongKind,
    UnsupportedVersion,
    InvalidFixture,
    Conflict,
    RevisionExhausted,
    Io(io::ErrorKind),
    /// Replace succeeded but durable directory synchronization was not confirmed.
    /// On this result, read the current revision rather than resubmitting blindly.
    Durability(io::ErrorKind),
}

impl fmt::Display for StoreError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "Synthetic snapshot: {self:?}")
    }
}
impl StdError for StoreError {}

impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        Self::Io(error.kind())
    }
}

/// A verified committed revision. Revisions start at 1.
#[derive(Debug, PartialEq, Eq)]
pub struct Snapshot<T> {
    pub revision: u64,
    pub payload: T,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadEnvelope<'a> {
    marker: &'a str,
    kind: &'a str,
    version: u32,
    revision: u64,
    #[serde(borrow)]
    payload: &'a RawValue,
}

#[derive(Serialize)]
struct WriteEnvelope<'a, T> {
    marker: &'static str,
    kind: &'static str,
    version: u32,
    revision: u64,
    payload: &'a T,
}

pub struct FixtureStore<T> {
    dir: PathBuf,
    path: PathBuf,
    max_bytes: usize,
    mutex: Mutex<()>,
    marker: PhantomData<T>,
}

impl<T: FixtureState> FixtureStore<T> {
    /// Does not create directories or files. The absolute path must identify a
    /// dedicated local directory, not shared or writable by another process.
    pub fn new(dir: impl AsRef<Path>, max_bytes: usize) -> Result<Self, StoreError> {
        let dir = dir.as_ref();
        if !dir.is_absolute()
            || !(256..=MAX_BYTES).contains(&max_bytes)
            || T::VERSION == 0
            || T::KIND.is_empty()
            || T::KIND.len() > 64
            || !T::KIND
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        {
            return Err(StoreError::Configuration);
        }
        let info = fs::symlink_metadata(dir)?;
        if !info.is_dir() {
            return Err(StoreError::Configuration);
        }
        Ok(Self {
            dir: dir.to_owned(),
            path: dir.join(FILE_NAME),
            max_bytes,
            mutex: Mutex::new(()),
            marker: PhantomData,
        })
    }

    /// Missing is distinct from malformed, oversized, or incompatible state.
    pub fn read(&self) -> Result<Option<Snapshot<T>>, StoreError> {
        let _guard = self.mutex.lock().map_err(|_| StoreError::Configuration)?;
        self.read_locked()
    }

    /// Compare-and-replace. Use `None` only for first initialization.
    /// Never replaces corrupt or unsupported state. Compartments/conflict
    /// checks require one shared instance; this is not cross-process locking.
    pub fn replace(&self, expected: Option<u64>, next: &T) -> Result<u64, StoreError> {
        if !next.validate_fixture() {
            return Err(StoreError::InvalidFixture);
        }
        let _guard = self.mutex.lock().map_err(|_| StoreError::Configuration)?;
        let current = self.read_locked()?.map(|snapshot| snapshot.revision);
        if current != expected {
            return Err(StoreError::Conflict);
        }
        let revision = current
            .unwrap_or_default()
            .checked_add(1)
            .ok_or(StoreError::RevisionExhausted)?;
        let mut bytes = BoundedBuffer {
            bytes: Vec::new(),
            limit: self.max_bytes,
            overflowed: false,
        };
        let res = serde_json::to_writer(
            &mut bytes,
            &WriteEnvelope {
                marker: MARKER,
                kind: T::KIND,
                version: T::VERSION,
                revision,
                payload: next,
            },
        );
        if bytes.overflowed {
            return Err(StoreError::Oversize);
        }
        res.map_err(|_| StoreError::InvalidFixture)?;

        let (mut file, mut tmp) = TemporaryFile::open(&self.dir)?;
        let written = file.write_all(&bytes.bytes).and_then(|_| file.sync_all());
        drop(file); // Close the handle before any cleanup or replacement.
        written?;
        fs::rename(&tmp.path, &self.path)?;
        tmp.installed = true;
        sync_directory(&self.dir)?;
        Ok(revision)
    }

    fn read_locked(&self) -> Result<Option<Snapshot<T>>, StoreError> {
        let meta = match fs::symlink_metadata(&self.path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        if !meta.is_file() {
            return Err(StoreError::InvalidDocument);
        }
        if meta.len() > self.max_bytes as u64 {
            return Err(StoreError::Oversize);
        }
        let mut bytes = Vec::new();
        File::open(&self.path)?
            .take(self.max_bytes as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > self.max_bytes {
            return Err(StoreError::Oversize);
        }
        let envelope: ReadEnvelope<'_> =
            serde_json::from_slice(&bytes).map_err(|_| StoreError::InvalidDocument)?;
        if envelope.marker != MARKER || envelope.kind != T::KIND {
            return Err(StoreError::WrongKind);
        }
        if envelope.version != T::VERSION {
            return Err(StoreError::UnsupportedVersion);
        }
        if envelope.revision == 0 {
            return Err(StoreError::InvalidDocument);
        }
        let payload: T = serde_json::from_str(envelope.payload.get())
            .map_err(|_| StoreError::InvalidDocument)?;
        if !payload.validate_fixture() {
            return Err(StoreError::InvalidFixture);
        }
        Ok(Some(Snapshot {
            revision: envelope.revision,
            payload,
        }))
    }
}

struct BoundedBuffer {
    bytes: Vec<u8>,
    limit: usize,
    overflowed: bool,
}

impl Write for BoundedBuffer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > self.limit - self.bytes.len() {
            self.overflowed = true;
            return Err(io::Error::other("snapshot size limit"));
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct TemporaryFile {
    path: PathBuf,
    installed: bool,
}

impl TemporaryFile {
    fn open(dir: &Path) -> Result<(File, Self), StoreError> {
        for _ in 0..32 {
            let seq = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!(".roth-snapshot-{}-{seq}.tmp", std::process::id()));
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            match opts.open(&path) {
                Ok(file) => {
                    return Ok((
                        file,
                        Self {
                            path,
                            installed: false,
                        },
                    ));
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
        }
        Err(StoreError::Io(io::ErrorKind::AlreadyExists))
    }
}
impl Drop for TemporaryFile {
    fn drop(&mut self) {
        if !self.installed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(unix)]
fn sync_directory(dir: &Path) -> Result<(), StoreError> {
    File::open(dir)
        .and_then(|dir| dir.sync_all())
        .map_err(|error| StoreError::Durability(error.kind()))
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> Result<(), StoreError> {
    // The Rust std portable API cannot fsync a directory on Windows.
    // Atomic pathname replacement and flushed contents, not a guarantee of
    // durability after power loss on that platform.
    Ok(())
}
