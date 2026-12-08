# Roth Vegas: ausführbare Rust-Migration (Issue #76)

**Isolierte Entwicklung, nicht produktionsreif.** Sie läuft über eine native
Rust-HTTP-Anwendung nur auf IPv4-Loopback. Das vorhandene Portal, seine
Rollenzuweisungen, Konten, Guthaben, QR-Codes, Supabase und die Android-App bleiben
unverändert. Kein Code hier liest produktive Daten. Die Vorschau startet jedes
Mal mit ausschließlich synthetischen Konten, Buchungen und Fehlermeldungen; sie
veröffentlicht nichts. Standardmäßig verwirft ein Neustart alle Änderungen.
Nur für vorgegebene soziale Testeinträge ist unten optional ein lokaler
Speichermodus beschrieben.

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
   Belegnummer zurückbuchen, Test-Fehlermeldungen bearbeiten und Testkonten
   durchsuchen. Die Kontenübersicht kann keine Rechte ändern.
6. Unter **Anwesenheit** öffnet der Operator eine Testliste. Der Bürger erstellt
   seinen zwei Minuten gültigen Testcode, der Operator erfasst ihn per
   manueller Eingabe. Unter **Abstimmungen** öffnet und schließt der Admin eine
   Testwahl mit zwei Optionen. Ergebnisse sind erst nach Schließung sichtbar.
   Der Operator kann seine Listen auswählen, schließen und die erfassten
   SAS-Testnummern nachsehen. Bürger sehen nur ihre eigenen Teilnahmen.
7. **Zur Kasse → Zum separaten Bargeldbuch**: Einen Test-Barverkauf erfassen
   (z. B. 175 Cent). Das digitale Guthaben bleibt gleich. Die Kasse sieht eigene
   Belege, Admin alle; eine Wiederholung desselben Formulars bucht nicht doppelt.
   Wie alle Vorschau-Buchungen gehen diese Belege beim Neustart verloren.
8. **Bereiche** enthält die lokale Suche, Raumdaten, Shop-/Terminbeispiele
   sowie Schwarzes Brett, Blog und Fundbüro. Inhalte/Buchungen hier nicht
   mit der offiziellen Live-Seite verwechseln. Admin kann Shop- und
   Veranstaltungslisten bearbeiten; An- und Abmeldung für Testveranstaltungen
   ist pro Testkonto getrennt.
9. **Bereiche → Arbeitszeit**: Test-Arbeitsausweis des Bürgers anzeigen,
   als Operator seinen QR-Inhalt eingeben, als Admin die Testuhr um fünf
   Stunden vorstellen und als Operator denselben Code zum Beenden eingeben.
   Der Bürger sieht fünf getrennte Tageswerte. Die Testuhr ändert weder
   Anwesenheit noch Wallet; echter Ausweis oder echte Kamera sind nicht angebunden.
10. **Bereiche → Raumreservierungen**: Test-Raum und Zeit auswählen,
    als Admin genehmigen oder ablehnen. Überlappende Genehmigungen im gleichen
    Raum werden abgewiesen. Anfragen bleiben bis zur Genehmigung privat.
11. Im **Profil** lässt sich der rollenabhängige **Rundgang** freiwillig öffnen.
    Der Abschluss bleibt beim Ab- und Wiederanmelden im laufenden Prozess
    erhalten, ein Besuch startet den Rundgang nicht automatisch.
12. **Profil → Eigene Kontobewegungen** zeigt nur eigene digitale Testbelege,
    Rückbuchungen separat. Admin sieht unter **Verwaltung** ein separates
    Journal und drei feste Gast-ViSA-Testanträge. Letztere sind reine
    Workflow-Tests ohne Kontoanlage, E-Mail, Steuerdaten oder Zahlung.
13. Unter **Ausweis** können Bürger ein Test-Design und eine eigene Farbe
    wählen. Kennungen bleiben unverändert, Änderungen bleiben nur lokal
    bis zum Prozessende.
14. **Kasse → Zum Test-Lagerbestand** verwaltet ganze Stückzahlen im
    zugeordneten Beispielgeschäft. Admin sieht beide Testgeschäfte und
    die Korrekturen. Bestandskorrekturen berühren weder Verkauf noch Guthaben.

### Optional: vorgegebene soziale Testeinträge behalten
Setze `ROTH_SOCIAL_SNAPSHOT_DIR` vor dem Start auf einen absoluten Pfad zu
einem bestehenden, nur für diese Vorschau bestimmten Verzeichnis. Verwende
nur einen lokalen Prozess pro Verzeichnis. Die Datei enthält ausschließlich
vorgegebene soziale Testeinträge und deren Zustände. Freitext, Sitzungen,
Zugangsdaten, Geldbuchungen, Arbeitszeiten und Veranstaltungsanmeldungen
werden nicht gespeichert. Das Dateiformat ist nicht verschlüsselt; hier nie
echte Daten ablegen. Ein Lese-/Schreibfehler wird nicht als Erfolg behandelt.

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
Für einen echten Neustarttest: `python3 scripts/check_social_restart.py /pfad/zu/roth-local`.
Für einen automatisierten Barrierefreiheits-Stichprobentest:
`python3 apps/web/tests/accessibility_browser.py http://127.0.0.1:8080 --chromium /pfad/zu/chromium --axe /pfad/zu/axe.min.js`
mit einer lokal geladenen, überprüften axe-core-Datei (getestet: 4.10.3).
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

## Lesende Alt-API-Verträge (nur Loopback)
`cargo test --locked -p roth-legacy-read` startet synthetische API-Fixtures
auf einem freien lokalen Port und prüft tatsächliche HTTP-Anfragen.
Die Pfade richten sich nach Supabase [Auth getUser](https://supabase.com/docs/reference/javascript/auth-getuser),
[RPC](https://supabase.com/docs/reference/javascript/rpc) und dem belegten
Referenzstand `719c6b8dab` (`supabase/schema.sql`, `supabase/v13_school_roles.sql`,
`staging/issue73-sas-number-identifier-cutover.sql`). Keine Live-Paritätsaussage.

1. `GET /auth/v1/user`: nur authentifizierte, nicht-anonyme Fixture-UUID.
2. `GET /rest/v1/profiles?select=id,role&id=eq.<uuid>`: genau eine eigene Zeile.
   Keine Namen; Systemrolle getrennt von Schulberufen.
3. `POST /rest/v1/rpc/my_sas_number` und `my_school_roles` mit leerem
   JSON-Objekt: nur lesende vorhandene RPCs, kein beliebiger Zielpfad.
4. Eine 5-stellige Kennung bleibt Text, auch wenn sie mit 0 beginnt; NULL wird
   nicht zu einer Ersatznummer. Fehlende, mehrdeutige oder widersprüchliche
   Antworten geben kein vollständiges Profil und keine Privilegien frei.

Der Client akzeptiert ausschließlich 127.0.0.1 und Testtoken mit
`roth-fixture-`-Präfix, ohne DNS, Weiterleitungen oder Proxy; feste
Zeit- und Größenlimits. Kein Produktionsschlüssel, keine Anmeldung, keine
Service-Role, keine Portal-Anbindung. Die Tests ersetzen keinen Nachweis von
echter Supabase-Authentifizierung, RLS oder Datenmigration.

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
