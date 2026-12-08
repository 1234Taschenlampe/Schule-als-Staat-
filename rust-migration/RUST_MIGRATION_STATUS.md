# Abnahmestand Issue #76

**Ausführbarer Teilstand. Keine vollständige Migration und kein Go-live.**
Die Integrationsbasis und die belegbare Abweichung vom Worker stehen in
[BASELINE.md](BASELINE.md). Unveränderte Originaldateien sind mit diesem Stand
kein Rust-Port. Der neue Code liegt ausschließlich unter `rust-migration/`.

| Alt-Funktion / Abnahme | Neue Implementierung und Beleg | Offen / Priorität |
|---|---|---|
| Login und eigene Sitzung, Profil, Logout | apps/local, apps/web; echte lokale HTTP-Sitzungen, Rotation, Rollenprüfung, CSRF, begrenzte Fehlversuche, Browser auf Desktop und Mobil | P0 Echte Supabase-Sitzungen, Original-Login und Schulzugang sowie Reset, Passwortwechsel und Rechtsstatus fehlen. Eigenprofil/Authentifizierungsantwort nur per isoliertem HTTP-Vertrag geprüft. |
| Navigation, Responsive, Barrierefreiheit, einmaliges Onboarding | apps/web: Rust SSR ohne JavaScript-Geschäftslogik, Originalwappen, mobile Leiste mit fünf Zielen, Desktop-Seitenleiste, Originalfarbwerte und Schnellzugriffe. Verwaltungsstart ohne Bürger-Guthaben. | Freiwilliger Rollenrundgang mit Fortschritt pro Konto im laufenden Prozess und Wiederansicht ohne Reset. P1 Persistenz nach Prozessende, WCAG-Vollprüfung, alle Originalansichten, clientseitiges WASM fehlen. |
| Bürgerkonto / SAS-Nr. / digitaler Ausweis | apps/local: eigenes Wallet, synthetische SAS-Nr. und eigene Testkennung; Testausweis mit vier Vorlagen und optionaler freier Farbe, ohne Identitätsänderung. HTTP- und Chromium-Abnahme | P0 Reale UUID/RLS und gedruckter QR am Gerät nicht abgenommen; kein Ausweis-Kamera-Port. Eigene 5-stellige SAS-Nr. inklusive führender Null oder NULL für Konten ohne Nr. im HTTP-Mock nachgewiesen. |
| QR-Zahlung / Wallet / Rückbuchung | crates/bank, apps/local, apps/web: Kasse stellt QR aus, Bürger sieht serverseitig bestimmten Betrag und Empfänger, bestätigt, Guthaben ändert sich, Admin bucht zurück; echte SVG-QR-Dekodierung im Browsertest; Einzelbuchung, Parallelität, fehlendes Guthaben, Ablauf und Rückbuchung in Banktests | P0 atomare produktive PostgreSQL-RPCs, echte Idempotenzverträge, RLS, Alt-Zahlungslink, Kamera, persistenter Audit und Restart fehlen. Raw-Test-QR ist nicht der Produktivlink. |
| Bargeld, Gast, Audit, Steuern, Inventar, Auszahlung | crates/bank und lokale Webroute: Kasse erfasst Test-Barbeleg, Admin sieht ihn, Bürger/Operator haben keinen Zugriff. Nochmaliges Absenden bucht nicht doppelt; beim bereits verwendeten Formular mit verändertem Betrag Konflikt. Kein digitaler Guthabeneffekt. Gast-Wallet auf Domänenebene; separates Admin-Journal und eigene digitale Testbelege zeigen zugehörige Rückbuchungen. Anonyme Admin-ViSA-Fixtures mit Statusprüfung; Kasse und Admin korrigieren synthetische Lagerbestände im erlaubten Geschäft mit Revision und Verlauf, ohne Buchung. Separater HTTP-Test vergleicht Buchungsflüsse mit einem lokalen Modell des Altvertrags. | P0 Gast-Webanbindung, persistentes Bargeldbuch und produktive Buchungsrechte fehlen. Keine echte ViSA-Antragstellung, kein Steuer-, Verkauf/Bestand-Abgleich, Auszahlungs- oder produktiver Audit-Port. |
| Text-Fehlermeldung und Admin | apps/local, apps/web: sitzungsgeschützte Eingabe, Admin-Leseliste und sechs Zustände, CSRF und Escaping, nachgewiesen per HTTP und Chromium | P1 DB-Persistenz, Status-Historie, Aufbewahrung, Bilder und Support-Kommunikation fehlen. Keine Dateien oder Nachrichten versandt. |
| Rollen und Verwaltungen | Native Testrollen Bürger, Kasse, Operator und Admin in HTTP und Chromium; Bankkern mit mehreren Rollen und scoping-Tests; separater Admin-only Testkonten-Lesebereich mit Suche, Rollenfilter und Detail | P0 keine vollständige Rollen-/Rechteparität, Polizei/Parlament/Gast nicht im Portal integriert, Rechte nicht an Supabase angebunden. |
| Lesende Legacy-Verträge | crates/legacy-read: eigenes Auth-Subjekt, eigener Profildatensatz (ID/Systemrolle), scalar my_sas_number, getrennte my_school_roles per Loopback-Fixture; 10 HTTP-Vertragstests mit echten lokalen TCP-Verbindungen | P0 Kein Portal-Wiring, echter Login, produktiver HTTP-Client oder RLS-Nachweis. Noch keine Zahlungs-/Abstimmungs-Schreibverträge. |
| Android Portal und Offline-Admin | crates/offline-admin: SASROSTER1 AES-GCM, 991 synthetische Datensätze, Alt-QR-Suche, lokale Schlüsselcallback-Grenze, Sperren, erneutes Öffnen nach Prozessneustart; Offline-CLI prüft Rahmen, ohne Namen/Schlüssel zu lesen | P0 vorhandene Android-Keystore/RSA-Brücke, native Speicherung, Kamera, Gerätetest, Release-Signatur und Update/APK fehlen. Android-Build nicht belegt. |
| Cloudflare/WASM | apps/worker: Rust/wasm32 Workers-Laufzeit mit Health-Endpunkt; Release-WASM und Worker-Bundle, lokale workerd-Laufzeit mit 200/404/404 geprüft | P0 Edge-Auth/RPC/Ratelimits und API-Routen fehlen; kein Cloudflare-Deployment oder produktiver Canary. |
| Abstimmungen / Anwesenheit / Arbeitszeiten | crates/civics, crates/attendance; lokale Testwahl (eine Stimme, keine Zwischensummen, nur Aggregate nach Abschluss) sowie kurzlebiger Test-Anwesenheits-QR, Operator-Scan per Eingabe und einmalige Buchung. Listenwahl, Laufzeit, Schließen, autorisierte pseudonyme Teilnehmerliste und eigene Verlaufseinträge. Rust-, HTTP- und Chromium-Tests einschließlich QR-Dekodierung. | P0 Persistenz über Legacy-RPC/RLS, echtes Rollen-/Schulregister und gedruckte Alt-QRs fehlen. Arbeitszeit: getrennte Tageskonten, stabiler Testausweis, Operator-Eingabe und separate Admin-Testuhr. P1 echte Ausweise, Zeitquelle, automatische Kamera, Persistenz und weitere produktive Rollen-/Sitzungsregeln fehlen. |
| Shops, Räume, Veranstaltungen, Blog, Schwarzes Brett, Fundbüro, Ausweis-Shop | Lokale Bereichssuche, 47 öffentliche Raumnummern mit vorhandenen Planpositionen, Raumreservierungen mit Antrag, Freigabe und atomarer Konfliktsperre, synthetische Shop-/Terminlisten mit Admin-Erfassung, Bearbeitung und Archivierung sowie privaten Testveranstaltungsanmeldungen. Schwarzes Brett und Blog mit Admin-Entwürfen und Fundbüro mit Erfassung, Schließung und Rollenprüfung. | P1 keine produktiven Daten, kein visueller Original-Raumplan, keine produktiven Shop-/Veranstaltungsdaten, kein realer Lagerbestand/Checkout und keine Datei-Uploads oder native Ausweis-Shop-Bestellungen. |
| Speicherung in isolierter Vorschau | crates/local-store: typisierte, größenbegrenzte, versionierte synthetische Snapshots; optional für vorgegebene Testeinträge in Blog, Brett und Fundbüro verdrahtet und im Linux-Prozess-Neustarttest belegt | P0 keine Persistenz von Guthaben, Wahl, Sitzungen, freien Texten oder Schulidentität. Windows-Dateimodus nicht ausgeführt. |
| ViSA / Mail / Webhooks / Integrationen / NFC / Provisioning | Legacy- und Quellreferenzen inventarisiert, neue CLI nur für Offline-Transfer-Framing | P1 keine Edge-Function-Parität, keine Versand-, Transaktions- oder Webhooks (auch keine neuen Konten oder Ressourcen). Gast-ViSA nur feste Admin-Testfälle ohne echtes Backend. |
| Abhängigkeiten und Rollback | Cargo.lock, native Loopback-Startanleitung, kein automatisches Deployment, dokumentierter Rückweg | P0 Freigabe- und Rückkehrtest im genehmigten Staging; verbindliche Free-Tier-Kapazität bei späterer Veröffentlichung prüfen. |

## Gemessene und tatsächlich ausgeführte Prüfungen
- `cargo test --locked --workspace`: 109 Rust-Tests (14 Bank, 11 Offline,
  10 Web, 38 lokale HTTP-/Modultests, 10 Abstimmung, 10 Anwesenheit,
  10 Loopback-Vertragstests, 6 Fixture-Snapshot). Die 17 Legacy-Quelltests davon getrennt.
- Chromium-E2E: drei getrennte Browserprofile für Kasse, Bürger und Admin,
  1280 px und 375 px. QR per ZXing aus dem Bild dekodiert und mit UUID
  abgeglichen. Guthaben 10,00 → 7,75 → 10,00 nach Rückbuchung; Textmeldung,
  Admin-Ansicht, Ausweis, Abmeldung und Tastatursprung. Erweiterung mit
  getrenntem Operator: SAS-ATTEND-Testcode aus Bild dekodiert, eine Teilnahme
  erfasst; Abstimmung ohne Zwischensummen, nach Schließung 1:0. Erste Ausführung fand
  bei normalem Form-POST einen Referrer/Origin-Fehler, der vor dem erfolgreichen
  Wiederholungslauf korrigiert wurde. Zusätzlich Test-Barbeleg im Browser erfasst, als Admin sichtbar, Bürgerzugriff abgewiesen, digitales Guthaben unverändert. Keine physische Kamera verwendet. Lokale Arbeitszeit im 375-px-Browser mit dekodiertem, stabilem Testausweis, getrennten Tageswerten und verifizierten Rollen getestet.
  Weitere Browserläufe prüften den Shop- und Terminkatalog, private Teilnahmen,
  Raumreservierung, Kollision und Rückzug sowie den Rollenrundgang mit
  Ab- und Wiederanmeldung. Ausweisfarbe, eigene Buchungen, Admin-Journal,
  Gast-Testfallentscheidung und private Anwesenheitseinträge ebenfalls im
  Browser geprüft. Test-Lagerbestand von Kasse und Admin mit separaten
  Rollen im Chromium geprüft. Die automatisierte axe-core-Stichprobe für
  WCAG-Regeln (20 Ansichten/Rollen/Breiten, kein automatisierter Fund)
  ist kein vollständiger Barrierefreiheitsnachweis.
- Isolierter Loopback-Lasttest: 991 unterschiedliche synthetische Bürger,
  3.000 HTTP-Anfragen, 32 parallele Clients, 0 Fehler, 0,896 s, p95 20,94 ms
  (Linux-Release-Build auf diesem Rechner, keine Worker-/Postgres-Kapazitätsaussage).
  Profil: lokale Anmeldung und Ausweis, kein kombinierter Bank-Lasttest.
- Rust-stable Release-Compile für `wasm32-unknown-unknown`: `roth-edge`,
  `roth-vegas-web` und `roth-offline-admin` erfolgreich. Worker-Bundle erstellt und
  im lokalen workerd (Miniflare 4.20260730.0) geprüft: GET /healthz 200,
  GET / und POST /healthz 404. Alte asynchrone Buildvariante hing im lokalen
  Emulator; die Health-Route hat keine asynchrone Abhängigkeit und nutzt den
  synchronen Rust-WASM-Export. Keine fiktive Auth- oder API-Route.
- Linux x86-64 Release gestartet und getestet. Windows x64 als PE32+
  cross-kompiliert, Importliste geprüft; kein erreichbarer Windows-Rechner
  für einen Laufzeittest. Android-APK nicht erstellt.
- Repo-eigene Prüfung auf vertrauliche Exporte ohne Treffer. Kein Ersatz für
  eine vollständige Secret-/Abhängigkeitsprüfung.
- Keine aktive Produktions-API, Produktionstabelle, echte Kamera, Android-App,
  SMTP-Verbindung, Gebühren, kontenbezogene Daten geschrieben oder getestet.
