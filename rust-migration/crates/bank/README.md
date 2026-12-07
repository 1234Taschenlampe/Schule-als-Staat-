# Synthetic Rust bank

This crate implements a dependency-free transactional model that the isolated demo can use.
It never connects to Supabase, Cloudflare or any existing wallet. Existing production SQL and
RLS are not modified. Account IDs here are synthetic integers, not production identifiers.

- Server-sourced actor and strictly verified role, integer units, checked debit and credit.
- Cashier/admin issue a payment request; cashiers can only target their own wallet, and an
  authenticated seeded payer can review before settling it. Payment amounts are capped at
  1,000,000 minor units and expiry at 600 seconds, as in the classic SQL schema. An admin
  may choose a synthetic recipient for the isolated preview, not a feature of that classic RPC. The canonical lowercase UUID matches the shape of the existing
  `?pay=<uuid>` link. The adapter supplies the token, takes it only from the canonical route
  and checks its cryptographic source; the model does not parse URLs.
- Idempotency keys are scoped to actor and business intent. Exact retries return the original
  outcome. A token can only debit one payer; checked debit and credit are under one lock.
- Full refund by admin or the issuing cashier reverses the original payment at most once.
  The original remains in the audit. An insufficient destination wallet prevents reversal;
  no overdraft, payout, or credit creation.
- Cashiers record completed physical sales separately and only see their own cash log;
  the administrator sees the cash log and general financial audit. Cash sales never
  change digital wallets and neither store customer identity nor process payments.
- The administrator alone can inspect the general digital financial audit. Other actors can only see
  their own balance and inspect a payment using its opaque token.

Run the suite with `cargo test -p roth-bank` from the Cargo workspace. State, receipts,
and retry keys are process-local. The mutex test is not a distributed/SQL concurrency
test. Supabase transaction/RLS parity, persistence/restart, legacy refund/settlement
constraints (including the legacy same-payer settlement replay without a key), taxes, till/cash inventory, report exports, and Stripe/ViSA webhooks remain
separate work. Do not deploy this crate as production financial storage.

For a read-only stdout example based on a freshly constructed synthetic ledger:

    cargo run --offline -p roth-bank --example isolated_audit

It demonstrates QR review, guest payment and replay, refund and replay, and a separate
physical cash entry. No runtime inputs, real account IDs, or external calls are involved.
