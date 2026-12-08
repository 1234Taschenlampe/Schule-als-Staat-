# Synthetic Rust civic polls

This crate implements an isolated mechanics slice of the existing polls. All account
identifiers and flags are supplied from trusted synthetic server-side state. Never
construct an identity from unsanitized HTTP form fields or put real school roster
data into this store.

Legacy references at main `393ad3ac79932b8acbaa8c16d994df42f151b2f4`:

- `supabase/v4_voting.sql`: latest-50 catalog, self participation indicator, title
  and option limits, verified option belongs to poll, one vote per account,
  administrative create/close/eligibility and classic admin-only aggregate tally.
- `supabase/migrations/20261104_roster_scoped_vote_authorization.sql`: approval
  alone is insufficient; an active roster member or designated admin is required.
- `supabase/migrations/20261103_student_preview_write_guard.sql`: preview cutoff
  for ordinary members without school assignments. Set a trusted epoch cutoff
  via `Civics::with_preview_cutoff` to exercise this branch. Normal synthetic
  runs use `new` and do not hardcode a dated preview event.

`ResultsPolicy::AdminLive` models classic V4 admin-only tallies before and after
close. `ResultsPolicy::AfterClose` is an explicit stricter mode: even the admin
gets no aggregate until closure. After closure any authenticated seeded account
can view the anonymous aggregate in that mode. Catalog responses never expose
counts; the store keeps a set of participants separately from per-option
counters, never an identity-to-choice pair. Aggregate counts may still be
revealing for small groups, and live changes can reveal timing. This is not a
cryptographic anonymous voting protocol.

The mutex makes participation, aggregate updates and closing atomic in this
isolated process. It is not PostgreSQL RLS, persistence, distributed
concurrency, or a full port of competition UIs and their data. Existing SQL,
event rules, sessions and deployment are untouched. Poll/option identifiers are
synthetic integers rather than legacy UUIDs.

Run `cargo test --offline -p roth-civics` from the cargo workspace.
