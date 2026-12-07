# Roth Vegas: ausführbare Rust-Migration (Issue #76)

**Isolierte Entwicklung, nicht produktionsreif.** Sie läuft über eine native
Rust-HTTP-Anwendung nur auf IPv4-Loopback. Das vorhandene Portal, seine
Rollenzuweisungen, Konten, Guthaben, QR-Codes, Supabase und die Android-App bleiben
unverändert. Kein Code hier liest produktive Daten. Die Vorschau startet jedes
Mal mit ausschließlich synthetischen Konten, Buchungen und Fehlermeldungen; sie
veröffentlicht nichts und ein Neustart verwirft alle Vorschauänderungen.

## Lokal starten
1. Rust stable, getestet mit **1.100.1**; keine Konten, Tokens oder Datenbank nötig.
2. Im Repository: `cd rust-migration`, dann `cargo run --locked -p roth-local`.
3. Im Browser `http://127.0.0.1:8080` öffnen. Wenn der Port belegt ist, vorher
   beispielsweise `ROTH_LOCAL_PORT=18076` setzen (PowerShell:
   `$env:ROTH_LOCAL_PORT = '18076'`).
4. **Nur** synthetische Zugangsdaten: `test-0001` bis `test-0991`,
   `test-kasse`, `test-operator` und `test-admin`; jeweils `nur-lokal`. Keine echten Zugangsdaten
   eingeben. Rollen und Kontozugriff werden auf dem Server durchgesetzt.
5. Als Kasse eine Testzahlung anlegen. Den UUID-Code in einem zweiten
   Browserprofil beim Bürger unter **Bezahlen** eintragen, Betrag und Empfänger
   prüfen und erst dann bestätigen. Der angezeigte QR-Code kodiert denselben
   lokalen Testwert. Als Admin kann man im Bereich **Verwaltung** die
   Belegnummer zurückbuchen und Test-Fehlermeldungen lesen.
6. Unter **Anwesenheit** öffnet der Operator eine Testliste. Der Bürger erstellt
   seinen zwei Minuten gültigen Testcode, der Operator erfasst ihn per
   manueller Eingabe. Unter **Abstimmungen** öffnet und schließt der Admin eine
   Testwahl mit zwei Optionen. Ergebnisse sind erst nach Schließung sichtbar.

## Abnahme reproduzieren
```sh
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo run --locked -p roth-bank --example isolated_audit
rustup target add wasm32-unknown-unknown
cargo build --locked --release --target wasm32-unknown-unknown -p roth-edge -p roth-vegas-web -p roth-offline-admin
```

Der Browser-Test und dessen optionale Abhängigkeiten stehen unter
[`apps/web/README.md`](apps/web/README.md). Der Lasttest erfordert Python 3 und
den laufenden lokalen Server: `python3 scripts/load_loopback.py --port 8080`.
Er akzeptiert keine Remote-URL und erwartet eine spezifische Vorschau-Kennung.

Der Worker verwendet `workers-rs` und bietet aktuell ausschließlich
`GET /healthz`. Die Browser-UI ist serverseitig in Rust gerendert, keine
clientseitige WASM-Anwendung. Das Kompilieren der Renderer-Bibliothek für WASM
ist nicht gleichbedeutend mit einem Browser-WASM-Frontend. Die Wrangler-Konfiguration
dient der lokalen Entwicklung; **nicht deployen**. Das Bundle wurde mit
`worker-build 0.9.0 --release --no-opt -- --locked` und den passenden lokalen
Werkzeugen (wasm-bindgen 0.2.130, esbuild 0.28.2) erstellt. Im Worker-Verzeichnis
kann Miniflare lokal installiert werden (`npm install --no-save --ignore-scripts miniflare@4.20260730.0`
in einem separaten Testordner). Dann `MINIFLARE_DIR=/pfad/node_modules/miniflare node apps/worker/local-smoke.cjs`
ausführen. Keine Cloudflare-Anmeldung erforderlich.

## Freigabe und Rückweg
Keine Produktion umgestellt: Der aktuelle Rückweg ist schlicht, Vorschauprozess
beenden und Zweig/Draft nicht mergen. Vor einer späteren Freigabe fehlen
Legacy-Parität, Revisionsabgleich, isoliert getestete Auth/PostgreSQL-RPCs, RLS,
Alt-QR/Handy/Kamera, native Update-Signaturen und eine Rückkehrprobe auf einer
genehmigten Staging-Installation. Produktiv nur mit gesonderter Freigabe und
nachgewiesenem vorherigen Worker-Deployment, Datenbank-Sicherung und
rückwärtskompatiblen SQL-Migrationen; Anwendung und Schema jeweils separiert
zurückrollen können. Cloudflare Workers bleibt alleiniger offizieller Host.

Siehe [Status](RUST_MIGRATION_STATUS.md) und [Legacy-Vergleich](BASELINE.md).
