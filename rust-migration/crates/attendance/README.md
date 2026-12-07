# Rust attendance domain (isolated)

Reference: `attendance.js`, `supabase/v12_attendance_qr.sql`,
`supabase/v13_operator_capabilities.sql`, `supabase/v14_attendance_roster.sql`
in the untouched legacy app.

- An administrator or explicitly authorized attendance checker can open a
  session (5–480 minutes) and close it. Checkers may list, scan and read only
  their own sessions; administrators can act across sessions. This deliberately
  narrows the legacy checker-wide list and scan scope. A generic school operator
  should not be mapped to Checker absent an existing attendance capability.
- School-verified users may issue only their own short-lived QR bearer pass:
  `SAS-ATTEND:` and 64 hex characters sourced from the OS CSPRNG. The core retains
  only the SHA-256 digest, enforces the two-minute expiry and a six-second
  issuance floor (also after consumption), and invalidates a replaced pass.
- One service lock covers token consumption and marking attendance, so concurrent
  presentations cannot double-book. The first mark's timestamp survives
  later scans; replaying a consumed pass cannot mark another session.
- The roster returns only SAS pseudonyms and scan timestamps. No names, UUIDs
  of participants or scan operators, or token values. Self-history returns only
  the titles and times of the authenticated user's own attendance.
- Route adapters **must** use a verified server-side actor ID and server
  clock; no caller-supplied identity, role, verification status or time.
  Do not log, cache or pass the QR credential in a request URL. Reconfirm
  verified status/capability against the authoritative directory before
  production adapter operations; the fixed in-memory snapshot has no live revocation.
- This module uses in-memory state for synthetic testing only. It is not a
  replacement for persistent SQL, RLS or multi-instance RPC transactions.
  Existing SQL is unchanged; SQL-backed attendance, real browser/camera,
  printed-card identity confirmation, explicit cross-checker delegation,
  production audit/retention and operational work-hours flows are not ported.

Run `cargo test -p roth-attendance`. Tests include 991 generated participants,
scoped authorization, malformed/expired/replaced passes, concurrent
presentation, session closure and pseudonymous self-history.
