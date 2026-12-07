//! Optional session and storage boundary for a native admin application.

use crate::{
    read_bounded_transfer, LocalRoster, OpenMode, RosterError, TransferKey, TransferReadError,
    WRAPPED_KEY_BYTES,
};
use std::io::Read;

/// Host-only storage contract: use device-private, excluded-from-backup storage
/// and atomically replace the sealed file. Implementations never see a parsed
/// roster. A failed replacement must keep the previous encrypted file.
pub trait SealedRosterStore {
    type Reader: Read;
    type Error;

    fn load_sealed(&self) -> Result<Option<Self::Reader>, Self::Error>;
    fn replace_sealed(&mut self, sealed: &[u8]) -> Result<(), Self::Error>;
}

/// Platform I/O failures deliberately carry no path, device or roster details.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SessionError {
    NoInstalledRoster,
    Store,
    Transfer(RosterError),
}

impl From<RosterError> for SessionError {
    fn from(error: RosterError) -> Self {
        Self::Transfer(error)
    }
}

/// A fresh process starts locked, even if an encrypted roster already exists.
/// Native code owns device-credential prompts and must call lock() on background,
/// credential loss and timeout. The key callback must be gated by the OS, not UI.
pub struct OfflineAdminSession<S> {
    store: S,
    open: Option<LocalRoster>,
}

impl<S: SealedRosterStore> OfflineAdminSession<S> {
    pub fn new(store: S) -> Self {
        Self { store, open: None }
    }

    pub fn lock(&mut self) {
        self.open = None;
    }

    pub fn roster(&self) -> Option<&LocalRoster> {
        self.open.as_ref()
    }

    pub fn into_store(self) -> S {
        self.store
    }

    pub fn reopen(
        &mut self,
        unwrap: impl FnOnce(&[u8; WRAPPED_KEY_BYTES]) -> Option<TransferKey>,
    ) -> Result<(), SessionError> {
        self.lock();
        let reader = self
            .store
            .load_sealed()
            .map_err(|_| SessionError::Store)?
            .ok_or(SessionError::NoInstalledRoster)?;
        let sealed = read_bounded_transfer(reader).map_err(map_read_error)?;
        self.open = Some(LocalRoster::open(&sealed, OpenMode::Installed, unwrap)?);
        Ok(())
    }

    pub fn install(
        &mut self,
        source: impl Read,
        now_ms: u64,
        unwrap: impl FnOnce(&[u8; WRAPPED_KEY_BYTES]) -> Option<TransferKey>,
    ) -> Result<(), SessionError> {
        self.lock();
        let sealed = read_bounded_transfer(source).map_err(map_read_error)?;
        let roster = LocalRoster::open(&sealed, OpenMode::Import { now_ms }, unwrap)?;
        self.store
            .replace_sealed(&sealed)
            .map_err(|_| SessionError::Store)?;
        self.open = Some(roster);
        Ok(())
    }
}

fn map_read_error(error: TransferReadError) -> SessionError {
    match error {
        TransferReadError::Unreadable => SessionError::Store,
        TransferReadError::Oversized => SessionError::Transfer(RosterError::Envelope),
    }
}
