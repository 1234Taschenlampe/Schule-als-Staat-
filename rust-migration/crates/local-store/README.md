# Synthetic local snapshots

`FixtureStore<T>` lets an expressly isolated local preview keep a bounded
JSON snapshot. It requires a dedicated, existing, trusted **absolute** local
directory; opening a store does not create files. Real school records, login
material, personal data or production payment state must not be stored here.

Implement `FixtureState` for a narrow typed fixture with `#[serde(deny_unknown_fields)]`,
a unique schema identifier, a positive schema version, and a validator. Share **one
store instance** per snapshot between the preview request handlers. The generic
store cannot distinguish real data from fixtures on its own.

On start, call `read()`. Only `Ok(None)` means there is no snapshot; treat
errors as failures, not permission to overwrite. For a change use
`replace(Some(revision), &fixture)` (or `None` on first write). It bounds
serialization and reading, validates data on both paths, and rejects stale
revisions. Updates write a new mode-0600 file on Unix, sync, then replace the
snapshot in the same directory by rename, without deleting the old file
first. Unix also syncs the directory; a failed directory sync is reported
separately because the replacement may already be visible. The caller should
reload to reconcile. Windows does not get the same power-loss durability claim.
A hard process interruption before replacement can leave an unused temporary
file in the demo directory; readers ignore it.

No cross-process locking, security against a hostile writer in this directory,
encryption, or real database migration. Do not mount this directory into
Cloudflare, Supabase or production. To exercise process restart from a workspace
with this package registered:

```sh
data_dir=$(mktemp -d)
cargo run --locked -p roth-local-store --example fixture_restart -- "$data_dir"
cargo run --locked -p roth-local-store --example fixture_restart -- "$data_dir"
rm -r -- "$data_dir"
```
