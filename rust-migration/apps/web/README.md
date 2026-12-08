# Rust web views for the isolated migration preview

The Rust server renders full HTML pages and an external stylesheet; form actions
work without JavaScript. The browser does not carry business rules or amounts
during confirmation. The HTTP adapter owns authentication and authorization,
CSRF verification, transaction decisions, input limits and storage.

Implemented presentation: login, citizen dashboard, text ID, cashier payment
code, payer review and receipt, profile/logout, text-only report, admin report
triage and refund form; attendance list/capture with temporary citizen pass; and
voting with citizen ballot, Admin creation/closing and post-close aggregate
results. The cashier QR encodes the synthetic UUID only. It
does not claim compatibility with published payment URLs or printed citizen
IDs. The citizen ID displays the exact projected SAS number, preserving leading
zeros. There is no browser camera integration or production ID QR in these views.
A separate client-side Rust/WASM interface is not built by this package.

Run unit checks from the migration root:

```sh
cargo test -p roth-vegas-web
cargo clippy -p roth-vegas-web --all-targets -- -D warnings
```

With a built synthetic preview, run the browser checks. Run server and test
from the same shell in environments with per-command loopback isolation:

```sh
ROTH_LOCAL_PORT=18076 ./target/debug/roth-local &
child=$!
trap 'kill "$child" 2>/dev/null || true' EXIT
for n in 1 2 3 4 5; do
  curl -fsS -o /dev/null http://127.0.0.1:18076/ && break
  sleep 1
done
python apps/web/tests/local_browser.py http://127.0.0.1:18076 --chromium /path/to/chromium
```

This optional test uses Python Playwright and local Chromium, optionally Pillow
and zxing-cpp to decode the actual rasterized QR. No production host is accepted.
A working `chromium` on PATH can be used without `--chromium`. Add `--civic` for the attendance and voting
workflows.

## Verified overnight preview

- Rust formatting check, strict Clippy and ten web unit tests passed.
- Real headless Chromium passed end-to-end with separate desktop cashier/school
  admin contexts and a 375 CSS pixel mobile citizen context. The rendered code
  was decoded by zxing-cpp to the exact synthetic payment UUID. The mobile
  balance changed from 10,00 to 7,75 after a reviewed payment and returned to
  10,00 after the administrator refunded it. ID, report/triage, logout, keyboard
  skip link and narrow-page overflow checks also passed.
- A separate Operator context opened a synthetic attendance list. The mobile
  citizen issued a temporary pass; a screenshot of the actual rendered QR
  decoded to the exact `SAS-ATTEND:` value. Operator manual input recorded one
  attendance. Admin opened a poll, the citizen cast a vote and could not see
  interim totals; after Admin closed it the citizen could see the 1/0 result.
- The system Chromium executable was incomplete and the Playwright browser CDN
  was unavailable in the test runtime. The successful run used the local
  `@sparticuz/chromium@131.0.1` binary with `zxing-cpp==2.3.0`.
- Physical cameras, browsers other than Chromium and production/printed QR
  formats are not attested by these tests.

Der Browserlauf mit `--civic --cash-book` prüft zusätzlich Anwesenheit,
Abstimmung und das separate Bargeldbuch.
