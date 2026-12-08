# Offline admin Rust core

This is a local library, not an Android application or APK. It reads the wire
format of the offline admin implementation in PR #74 (source commit
`719c6b8dabd1522acee00302945cae4b794d217b`): `LocalRoster.java` and
`scripts/seal-android-roster.py`.

- Legacy envelope: `SASROSTER1` magic, 256-byte RSA-wrapped AES-256 key,
  12-byte nonce, AES-256-GCM ciphertext and 16-byte tag, with magic as AAD.
- The calling platform supplies RSA-OAEP SHA-256 / MGF1 SHA-1 unwrapping from
  its existing authenticated Android Keystore alias `sas-local-roster-v1`.
  Never export the device private key or move the plaintext roster off-device.
  The caller must enforce device confirmation and clear the opened roster when
  re-locking. First imports validate the issue time against 24 hours; reopening a
  trusted installed file intentionally bypasses the import-age check.
- Validates exactly 991 unique roster entries and rejects unknown fields,
  forbidden name characters, duplicate optional numbers/tokens, malformed
  envelopes and oversized payloads. Production files made by the legacy sealer
  use these exact JSON fields. Hand-edited/nonconforming JSON tolerated by the
  old reader is intentionally rejected. No count, class or account renumbering.
- Name (either order, accents/case normalized), 5-digit number with leading
  zeroes, citizen ID/account, and exact legacy raw/prefixed QR lookup. Printed
  token lookup still requires token mapping to be present in the device roster.
- This format protects confidentiality/integrity against outsiders without
  the key, but knowing the enrollment public key lets a sender produce a new
  encrypted transfer; GCM does not attest who issued it. Require trusted
  transfer provenance. The Rust core itself neither saves nor transmits anything.

Run `cargo test -p roth-offline-admin` from the migration workspace. All inputs
in the tests are synthetic. Android JNI/FFI, native camera and UI, device lock
and atomic encrypted storage integration, update/signing compatibility, and
device-level checks with the original keys remain open. No real roster,
phone, credential or existing installation was used.

`OfflineAdminSession` adds a lock/reopen/import boundary. Its storage contract
accepts only sealed bytes and requires atomic replace on the platform. New
processes start locked; each reopen requires a new successful unwrap. The
session tests use an in-memory encrypted store and a synthetic unwrap callback.
The real mobile bridge still has to call `lock()` at app lock/lifecycle events.

Optional offline framing inspector:
`cargo run -p roth-offline-admin --bin roth-roster-inspect -- /local/path/roster.sas`.
It only reports the header format and byte count. It does not unwrap, verify
cryptographic integrity, read names or send anything over the network. A passing
framing check does not imply the file is a usable roster.
