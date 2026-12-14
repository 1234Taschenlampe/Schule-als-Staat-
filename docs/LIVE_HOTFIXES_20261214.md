# Live hotfixes, 14 December 2026

The production Worker was patched in place, preserving all other assets. Deployment at 07:11 CET: `1e36e91f-1cee-4702-a581-b164d024e5d8`, version `78a08954-0376-492d-9806-eb5d7b99b567`. Deployment at 07:13 CET: `f33ceefb-730c-42af-9f6d-b321e4465450`, version `9cc8ec8f-d973-4c9a-8ba8-f9d221da7d3a`, 100% traffic. Previous version `79766fec-cee7-42ac-9a4c-cdd86f7403da` retained for rollback.

- 3D card shop: accept the five-digit canonical identifier only; preserve leading zeroes, require matching roster identity and use the five-digit QR. Updated input and cache version.
- IT support: strict five-digit lookup, unique roster match and no obsolete fallback in UI.
- NFC: enabled existing browser-supported link transport, preserving explicit payment confirmation, same-origin validation, cancellation, no tag overwrite and QR/link fallback. Physical device test not performed.
- Verified deployed assets and unchanged aggregate roster counts (991 unique five-digit identifiers). No database writes or production-account login/reset/payment tests were performed. Existing login and reset backend functions are active; full authenticated E2E and hardware tests are still pending.
- Tax remains disabled: the existing checkout computes informational included tax, but a separate tax-account settlement and reversal were not verified. Do not equate tax reporting with complete settlement. No real-money services enabled.

This branch records the targeted changes against the available repository baseline; it is NOT a complete snapshot of the live Worker, which contains additional newer changes. Do not deploy the full branch over production without reconciliation.
