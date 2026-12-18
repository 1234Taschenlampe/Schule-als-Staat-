# Roth Vegas: Stand und Freigabe

Der offizielle Name ist **Roth Vegas**. „Schule als Staat“ bezeichnet das Schulprojekt; technische IDs, URLs, Konten und Tabellen werden nicht umbenannt.

## Geprüfte Ausgangslage

- Offiziell: https://schule-als-staat.schule-als-staat-jfe.workers.dev/
- Beobachteter Worker vor dieser Etappe: SHA-256 `734d75a9ad1e4628fea271a103591805377701470fbdb96a02bc3fa50309236b`.
- Ausgangsbasis für Änderungen: GitHub-Entwurf [#65](https://github.com/1234Taschenlampe/Schule-als-Staat-/pull/65), Commit `0819a6034b92c90de098f1efc60b9b15d7ae61ab`. `main` begann auf `393ad3ac79932b8acbaa8c16d994df42f151b2f4`.
- Der laufende Worker enthält drei ViSA-Vorort-Dateien, die in diesem Git-Ausgangsstand fehlen. Außerdem unterscheiden sich Live- und Git-Fassungen mehrerer Module (Rollen, Anwesenheit, Guthabenausgabe, Zusatzfunktionen und physischer Kartenshop). Kein Komplettaustausch und keine automatische Übernahme abweichender Dateien. Für diese Prüffassung wurden die acht bereits veröffentlichten Dateien bytegenau zurückgeführt. Der Voll-Build und die getrennte Asset-Auslieferung sind dennoch nicht dasselbe: die Live-Worker-Laufzeit bleibt unangetastet.
- Historische Screens und Rechtstexte sind keine Quelle für den aktuellen Produktzustand. Die Projektflagge bleibt das bereitgestellte grün-weiße Original.

## Rollen und Aufgabengrenzen

| Konto/Funktion | Portalzugriff | Serverseitige Grenze / offene Abnahme |
|---|---|---|
| Bürger im Vorschauzustand | Eigener Ausweis, Design, Profil; keine vorzeitige Freischaltung von Guthaben, Abstimmen oder Kaufen | Eigene Datensätze, eingeschränkte Spalten, bestehende Datenbank-Vorschau-Sperren; keine Umgehung durch die Oberfläche |
| Bürger mit zugewiesener Funktion | Nur vorhandene Funktionen entsprechend der konkreten Zuteilung | Zuordnungen serverseitig nachweisen; eine Berufsbezeichnung allein ist keine neue Berechtigung |
| Kassenpersonal | Bestehende Kasse, eigene Anfragen und vorgesehene Bürgerfunktionen | Serversperren, Rollen/RPCs, Status und Ablauf; keine neue Berechtigung |
| Händler/Operator | Bestehende Geschäftsfunktionen, zugelassene Rollenverwaltung/Anwesenheit | Zuweisung und Scope je Geschäft prüfen; keine fremden Kassen durch Navigation freigeben |
| Administration | Getrennte Verwaltungsübersicht: Konten, Rollen, Geschäftsbetrieb, Abstimmungen, Anwesenheit, Finanzen und bestehende Systemansichten | Eigene Bürgerwege werden nicht gerendert; dedizierte Sperre für Admin-Ausstellung separat als Migration zu verifizieren. Unterstützte Prüf- und Verwaltungswege bleiben getrennt. |
| Polizei/Parlament | Keine pauschale Freigabe aus der Rollenbezeichnung | Funktion und konkrete RPC getrennt bestätigen; keine erweiterten Rechte ohne fachliche Prüfung |
| Gäste/ViSA | Öffentliches ViSA bleibt im Portal pausiert; bestehenden separaten Vor-Ort-Kanal nicht verändern | Bestehende Pfade separat abnehmen; Stripe-Code ausschließlich isoliert testen |
| Testkonten | Dieselben Rechte wie die jeweilige Testrolle, nur in der Testumgebung | Keine kopierten Schülerdaten, keine produktiven Testbuchungen oder Konten |

Die Spalte „Portalzugriff“ ist keine umfassend bestätigte Datenbank-ACL. Die Metadatenprüfung und noch nicht abgenommene RPC-Befunde liegen in [Sicherheitsprüfung](ROTH_VEGAS_SECURITY_VERIFICATION.md).

## Prüfungen und Stopps vor Rollout

- [OWASP ASVS 5.0](https://asvs.owasp.org/), [OWASP Top 10:2025](https://owasp.org/projects/top-ten/) und [OWASP API Security Top 10](https://owasp.org/API-Security/) sind Prüfmaßstäbe, keine hier behauptete Zertifizierung. [WCAG 2.2](https://www.w3.org/TR/WCAG22/) ist das Barrierefreiheitsziel; automatische Browserprüfungen ersetzen keine manuelle Prüfung.
- Gestaltungsentscheidungen: Ausweis zuerst als Karte, Verwaltungswege als flache Listen, Zahlung mit separater Prüfansicht. Eigene Flagge, Farben und Bezeichnungen; keine fremden Marken übernommen.
- Browser-/DB-Tests nur mit synthetischen Konten und Transaktionen. `node scripts/build-worker.mjs && node scripts/smoke-worker-local.mjs`: 3.000 normale öffentliche Abrufe über Loopback, 24 parallele Clients, kein Netzwerkzugriff aus dem Worker, keine DB oder Live-Last. Das misst keine Produktionskapazität für 991 Konten. Realistischer Anmelde-, Abstimmungs- und Zahlungstest bleibt an ein isoliertes Backend mit realistischen Limits gebunden.
- [NFC](NFC_PAYMENT.md): Pilot in der Portalintegration standardmäßig ausgeschaltet; echte Geräte und ein beschreibbarer NDEF-Tag fehlen. Interne Auszahlung setzt weiter Serverzustand und Bestätigung voraus.
- [Stripe](VISA_STRIPE_SANDBOX.md): isolierter Testentwurf; keine Freigabe von Apple Pay, Google Pay, Alipay, Terminal oder Tap to Pay in Produktion.
- Die Testumgebung muss vor einem produktiven ACL-/Finanzwechsel mit Schema, synthetischen Rollen und einem geprüften Backup/Wiederherstellungsweg bereitstehen. Nicht neu anlegen, wenn dadurch Kosten entstehen. Keine realen 991 Konten als Testbestand verwenden.

## Sichere Auslieferung

`scripts/deploy-worker-safe.mjs` benötigt die erwartete SHA des laufenden Workers, eine ausdrückliche Liste der freigegebenen Pfade und einen neuen privaten Backup-Dateipfad. Es erhält Extrapfade und Laufzeit unverändert, vergleicht den Stand vor dem Schreiben nochmals und verifiziert den kompletten Worker per Read-back. Die API hat dafür keine in diesem Ablauf verwendete atomare Compare-and-swap-Sperre: nur ein Release gleichzeitig. Basisabweichung heißt stoppen, nicht erzwingen. Sicherung nicht in den öffentlichen Git-Verlauf oder ein Artefakt laden.

## Erste Auslieferung, 2. Dezember 2026

- [Git-Stand e5d077d](https://github.com/1234Taschenlampe/Schule-als-Staat-/commit/e5d077d4a8f9707f91971cc6810e5ca0491efbce). Abgenommene Teiländerung: separate Verwaltungsübersicht, keine eigenen Bürgerwege für das reine Administratorkonto, vorhandene Mitarbeiter- und Druckwege bleiben erhalten.
- Eine Datenbankmigration für fünf eigene Ausweis-/Anwesenheitsfunktionen wurde nach der Definitionensicherung eingespielt und per Definition und unveränderten ACL/Ownern verifiziert. Sie ändert keine Schülerdatensätze und widerruft keine bereits ausgestellten Codes. Die separate Checkout-Migration wurde nicht angewendet.
- Worker-Version `f63bd481-1926-49a2-8a94-3bee131453d3`; Deployment `5acf44f8-31e1-4f63-9320-08b7f8862672`; vorherige Version `f1370b20-f3ac-4e6c-9d26-02a888fda6c6`. HTTPS-Read-back der vier neuen Assets plus acht parallel bestehenden Assets war bytegenau. Keine Zahlung, kein NFC-Betrieb und kein produktives Testkonto.
- 88 lokale Prüfungen bestanden, darunter Rollenbrowser, PGlite-Datenbankfixtures, NFC-Integration mit Simulation und Stripe-Sandboxfixtures. 3.000 normale lokale Abrufe ohne Fehler. Hardware, echtes Lastverhalten und Live-Ende-zu-Ende mit freigegebenen Konten stehen aus.
- Zwei GitHub-Browserjobs scheiterten vor Testbeginn: der wechselnde Runner hat Ubuntu 26.04, Playwright 1.56.1 unterstützt diese Kombination nicht. Browserjobs auf Ubuntu 24.04 gebunden; erneute Ausführung noch abzuwarten. Keine Zusammenführung in `main` vor überprüftem CI- und Abgleichstatus.

## Produktionsabgleich, 3. Dezember 2026

- Die 35 öffentlichen Dateien im statischen Build von Commit `79284bd` stimmen bytegenau mit dem Worker überein, einschließlich Startseite, aller Web-Module und sieben Flaggen. Auch der HTTPS-Pfad `/` stimmt überein. `.nojekyll` ist nur Build-Metadatum und gehört nicht zu den öffentlichen Worker-Dateien. Kein erneuter Upload; Worker-Version bleibt `f63bd481-1926-49a2-8a94-3bee131453d3`.
- Die geprüfte Eingabevalidierung für den bestehenden Kassen-Endpunkt wurde in Supabase als Migration `20261203061041` (`harden_shop_checkout_inputs`) veröffentlicht. Abweichende Definition hätte die Migration gestoppt. Vorherigen Funktionskörper gesichert und in einer isolierten Datenbank erfolgreich wiederhergestellt. Rücklesung: neue Prüfsumme `9620495b1d6713f2a52b31e3eb6a89b9`, unveränderte Berechtigungen, unveränderter Owner und unveränderter Suchpfad. Keine Schülerdatensätze, Buchungen oder Zahlungen zu Testzwecken verändert oder angelegt.
- Der davon getrennte Schutz gegen doppelte Kassenbuchungen und die Login-Quote sind weiterhin in `staging/`. Die acht geprüften Workflows auf `79284bd` ersetzen nicht die noch offene Edge-/Client-Freigabe. Der Auslieferungsabgleich hat weder Staging-Code noch NFC oder Echtgeldfunktionen aktiviert.

## Cache- und Build-Korrektur, 18. Dezember 2026

- Die beiden Build-Skripte und der selektive Deploy-Allowlist enthalten jetzt `admin-mfa.js` sowie `sas-recovery.html`, `.js` und `.css`. Die vier Dateien waren live bereits vorhanden und stimmten per SHA-256 mit dem Git-Stand überein.
- Produktiv wurde ausschließlich die Cache-Control-Bedingung erweitert: alle HTML-Seiten, `config.js`, `app.js`, das MFA-Skript und die drei Recovery-Dateien erhalten `no-store`. Alle 44 bestehenden Assets, API-Runtime und übrigen Header bleiben unverändert. Kein Austausch durch den vollständigen Git-Build.
- Statischer Build und Worker-Build erfolgreich; 3.000 lokale GET/HEAD-Abrufe ohne Fehler sowie je 24 gezielte GET/HEAD-Tests am generierten und am gepatchten Live-Worker. Cloudflare-Read-back bytegenau; öffentliche Anmeldeseite im HTTPS-Browser sichtbar. Keine produktiven Konten, DB-Änderungen oder Transaktionen als Teil dieses Releases.
- Aktive Version `6194d906-10dd-40bd-b0f8-a15e88b9e552`, Deployment `3805eb2c-f168-42bd-bea1-3985724cc340`, Traffic 100 %. Vorversion `d74cf614-7f66-4169-92e3-0891d306e40f` und privates Quellbackup für Rollback; SHA-256 nach Release `28c2055d3201dd4850e751e40acc92d8d8c98bde3933b478e8c6a340cf3d3612`.
