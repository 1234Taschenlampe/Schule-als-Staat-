# Abnahmestand Issue #76

**Ausführbarer Teilstand. Keine vollständige Migration und kein Go-live.**
Die Integrationsbasis und die belegbare Abweichung vom Worker stehen in
[BASELINE.md](BASELINE.md). Unveränderte Originaldateien sind mit diesem Stand
kein Rust-Port. Der neue Code liegt ausschließlich unter `rust-migration/`.

| Alt-Funktion / Abnahme | Neue Implementierung und Beleg | Offen / Priorität |
|---|---|---|
| Login und eigene Sitzung, Profil, Logout | apps/local, apps/web; echte lokale HTTP-Sitzungen, Rotation, Rollenprüfung, CSRF, begrenzte Fehlversuche, Browser auf Desktop und Mobil | P0 Supabase Auth/JWT/Logout, Original-Login und Schulzugang unverändert übernehmen; Reset, Passwortwechsel und Rechtsstatus fehlen. |
| Navigation, Responsive, Barrierefreiheit, einmaliges Onboarding | apps/web: Rust SSR ohne handgeschriebene JS-Geschäftslogik, 375px/1280px und Tastatur-Sprunglink im Chromium | P1 Onboarding, WCAG-Vollprüfung, alle Originalansichten, clientseitiges WASM fehlen. |
| Bürgerkonto / SAS-Nr. / digitaler Ausweis | apps/local: eigenes Wallet, synthetische SAS-Nr. und eigene Testkennung; HTTP- und Chromium-Abnahme | P0 reale UUID/RLS, führende Null in echten Altkennungen und gedruckter QR am Gerät nicht abgenommen; kein Ausweis-Kamera-Port. |
| QR-Zahlung / Wallet / Rückbuchung | crates/bank, apps/local, apps/web: Kasse stellt QR aus, Bürger sieht serverseitig bestimmten Betrag und Empfänger, bestätigt, Guthaben ändert sich, Admin bucht zurück; echte SVG-QR-Dekodierung im Browsertest; Einzelbuchung, Parallelität, fehlendes Guthaben, Ablauf und Rückbuchung in Banktests | P0 atomare produktive PostgreSQL-RPCs, echte Idempotenzverträge, RLS, Alt-Zahlungslink, Kamera, persistenter Audit und Restart fehlen. Raw-Test-QR ist nicht der Produktivlink. |
| Bargeld, Gast, Audit, Steuern, Inventar, Auszahlung | crates/bank: getrenntes Kassenbuch mit Rollenprüfung, Gast-Wallet auf Domänenebene; Audit-Beispiel | P0 keine Bargeld-/Gast-Webanbindung; kein ViSA-, Steuer-, Inventar-, Auszahlungs- oder produktiver Audit-Port. |
| Text-Fehlermeldung und Admin | apps/local, apps/web: Eingabe, Zuordnung zur angemeldeten Sitzung, Admin-Leseliste und Escaping, nachgewiesen per HTTP und Chromium | P1 DB-Persistenz, Zustandswechsel, Aufbewahrung, Bilder und Support-Kommunikation fehlen. Keine Dateien oder Nachrichten versandt. |
| Rollen und Verwaltungen | Native Testrollen Bürger, Kasse und Admin in HTTP und Chromium; Bankkern mit mehreren Rollen und scoping-Tests | P0 keine vollständige Rollen-/Rechteparität, Operator/Polizei/Parlament/Gast nicht im Portal integriert, Rechte nicht an Supabase angebunden. |
| Android Portal und Offline-Admin | crates/offline-admin: SASROSTER1 AES-GCM, 991 synthetische Datensätze, Alt-QR-Suche, lokale Schlüsselcallback-Grenze, Sperren, erneutes Öffnen nach Prozessneustart; Offline-CLI prüft Rahmen, ohne Namen/Schlüssel zu lesen | P0 vorhandene Android-Keystore/RSA-Brücke, native Speicherung, Kamera, Gerätetest, Release-Signatur und Update/APK fehlen. Android-Build nicht belegt. |
| Cloudflare/WASM | apps/worker: Rust/wasm32 Workers-Laufzeit mit Health-Endpunkt; Rust-Release-Build wasm32 für drei Pakete | P0 Edge-Auth/RPC/Ratelimits und API-Routen fehlen; kein Cloudflare-Deployment oder produktiver Canary. |
| Abstimmungen / Anwesenheit / Arbeitszeiten | Legacy in BASELINE inventarisiert | P1 noch nicht portiert, keine Produktiv- oder Geräteabnahme. |
| Shops, Räume, Veranstaltungen, Blog, Schwarzes Brett, Fundbüro, Ausweis-Shop | Legacy in BASELINE inventarisiert | P1 noch nicht portiert. Alte offene Drafts nicht als neue Funktionen gezählt. |
| ViSA / Mail / Webhooks / Integrationen / NFC / Provisioning | Legacy- und Quellreferenzen inventarisiert, neue CLI nur für Offline-Transfer-Framing | P1 keine Edge-Function-Parität, keine Versand-, Transaktions- oder Webhooks (auch keine neuen Konten oder Ressourcen). |
| Abhängigkeiten und Rollback | Cargo.lock, native Loopback-Startanleitung, kein automatisches Deployment, dokumentierter Rückweg | P0 Freigabe- und Rückkehrtest im genehmigten Staging; verbindliche Free-Tier-Kapazität bei späterer Veröffentlichung prüfen. |

## Gemessene und tatsächlich ausgeführte Prüfungen
- `cargo test --locked --workspace`: 36 Rust-Tests (13 Bank, 11 Offline,
  8 Web, 4 HTTP). Die 17 Legacy-Quelltests davon getrennt.
- Chromium-E2E: drei getrennte Browserprofile für Kasse, Bürger und Admin,
  1280 px und 375 px. QR per ZXing aus dem Bild dekodiert und mit UUID
  abgeglichen. Guthaben 10,00 → 7,75 → 10,00 nach Rückbuchung; Textmeldung,
  Admin-Ansicht, Ausweis, Abmeldung und Tastatursprung. Erste Ausführung fand
  bei normalem Form-POST einen Referrer/Origin-Fehler, der vor dem erfolgreichen
  Wiederholungslauf korrigiert wurde. Keine physische Kamera verwendet.
- Isolierter Loopback-Lasttest: 991 unterschiedliche synthetische Bürger,
  3.000 HTTP-Anfragen, 32 parallele Clients, 0 Fehler, 2,634 s, p95 62,77 ms
  (Debug-Build auf diesem Rechner, keine Worker-/Postgres-Kapazitätsaussage).
  Profil: lokale Anmeldung und Ausweis, kein kombinierter Bank-Lasttest.
- Rust-stable Release-Compile für `wasm32-unknown-unknown`: `roth-edge`,
  `roth-vegas-web` und `roth-offline-admin` erfolgreich. Worker-Bundling und
  Emulation stehen getrennt vom Roh-WASM-Build.
- Repo-eigene Prüfung auf vertrauliche Exporte ohne Treffer. Kein Ersatz für
  eine vollständige Secret-/Abhängigkeitsprüfung.
- Keine aktive Produktions-API, Produktionstabelle, echte Kamera, Android-App,
  SMTP-Verbindung, Gebühren, kontenbezogene Daten geschrieben oder getestet.
