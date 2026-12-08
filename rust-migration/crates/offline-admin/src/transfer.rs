use crate::{RosterError, MAGIC, MAX_TRANSFER_BYTES, PREFIX_BYTES, TAG_BYTES};
use std::io::Read;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransferReadError {
    Unreadable,
    Oversized,
}

/// Bounded read of encrypted transfer bytes, never materializes plaintext.
pub fn read_bounded_transfer(reader: impl Read) -> Result<Vec<u8>, TransferReadError> {
    let mut buffer = Vec::new();
    reader
        .take((MAX_TRANSFER_BYTES + 1) as u64)
        .read_to_end(&mut buffer)
        .map_err(|_| TransferReadError::Unreadable)?;
    if buffer.len() > MAX_TRANSFER_BYTES {
        return Err(TransferReadError::Oversized);
    }
    Ok(buffer)
}

/// Reports framing and ciphertext-file byte count only. This is not a
/// cryptographic check or proof that a roster is present, complete, or valid.
pub fn inspect_envelope(sealed: &[u8]) -> Result<usize, RosterError> {
    if sealed.len() <= PREFIX_BYTES + TAG_BYTES
        || sealed.len() > MAX_TRANSFER_BYTES
        || !sealed.starts_with(MAGIC)
    {
        return Err(RosterError::Envelope);
    }
    Ok(sealed.len())
}
