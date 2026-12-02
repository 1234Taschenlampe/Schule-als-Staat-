# Roth Vegas: Abnahme von Anmeldung und Kassenbuchungen

Stand 2. Dezember 2026. Nur Metadaten und Funktionsquellcode in Produktion gelesen. Keine echten Anmeldungen, Buchungen, Lasttests oder Änderungen an der Produktion.

## Bestätigter Stand

- Die installierte Edge-Funktion `sas-login-short` (Version 2) fragt die Bürgerliste vor dem Passwortdienst ab. In dieser Version gibt es vorher keine geteilte Quote. Die bereits in einem Arbeitsbranch vorbereitete Quota-RPC und deren privates Schema sind im Live-Katalog nicht vorhanden.
- Die für eindeutige Wiederholungen vorbereiteten Kassen-RPCs sind im Live-Katalog nicht vorhanden. Das sagt nichts über andere Buchungsarten oder vorhandene Zahlungsfreigaben aus.
- Auf Commit `92fa40f` meldeten alle acht ausgelösten GitHub-Workflows Erfolg, darunter beide Browser-Workflows und der Android-Build. Auch auf Commit `900da35` waren alle acht ausgelösten Workflows erfolgreich, einschließlich des Jobs `postgres-concurrency`. Der folgende Commit `d9b0a84` bestätigte auch beide isolierten Browser-Kassenflüsse in allen acht grünen Workflows. Auf `289b37e` waren erneut alle acht Workflows grün, mit kombiniertem Kassenlauf. Kein Nachweis für spätere Stände oder echte Endgeräte.

## Änderungen in dieser Prüffassung

`staging/issue-59/` übernimmt die Kandidaten aus den vorhandenen Issue-59-Branches, nicht aus alten Produktiv-Backups. Der Ordner ist absichtlich außerhalb von `supabase/functions` und `supabase/migrations`. Der kurze Login behält das Format der aktiven Edge-Version und begrenzt den Request beim Lesen. Der Kandidat prüft die Quote vor dem Roster-Zugriff und gibt bei fehlender Quote keinen Zugriff frei. Keine Klartextkennung in den Zählern.

Die Kassenprüfung kombiniert die neue Eingabevalidierung mit der bisherigen Replay-Implementierung: Derselbe Schlüssel für denselben Vorgang liefert den vorhandenen Beleg zurück. Eine Wiederholung mit geänderten Beträgen oder Waren wird nicht akzeptiert. Rechte werden auch beim Abruf eines vorhandenen Belegs geprüft. Alte Kassen-RPCs werden ausschließlich im isolierten Cutover-Test gesperrt: Die laufenden Clients bleiben unverändert.

Der Kassen-Client liegt getrennt unter `staging/issue-59/client/`. In einer wegwerfbaren Kopie des Branches lässt sich `portal.patch` mit `git apply --check` prüfen und anschließend anwenden; erst danach `sale-retry.js` aus diesem Verzeichnis in die Kopie legen. Die normale Auslieferung enthält weder Patch noch Modul. Für den isolierten Test ausschließlich Testkonfiguration und synthetische Auth-/Kassenkonten verwenden, nicht die normale `config.js` der Produktion.

Der Client ruft nur die abgesicherten Kassen-RPCs auf. Bei Antwortverlust bleibt die Referenz erhalten. „Erneut versuchen“ sendet denselben Vorgang statt einer neuen Buchung; neue oder geänderte Eingaben bleiben während eines ungeklärten Vorgangs gesperrt. Der Shop speichert dafür Artikel-IDs, Stückzahl und Zahlungsart; die Bargeldbeschreibung und der Betrag werden nicht im Klartext gespeichert und müssen nach dem Neuladen wieder eingegeben werden. Ohne nutzbaren Browserspeicher wird keine neue Buchung gesendet. Bei geschlossenem oder gewechseltem Tab, gelöschtem Speicher oder einem anderen Gerät muss das Personal vor einem erneuten Verkauf die Journalbuchung abgleichen. [Sitzungsspeicher ist tabgebunden.](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage)

## Verifizierte Tests

Zwölf lokale Checks waren erfolgreich. Darunter war ein echter Parallelitätstest mit zwei Verbindungen zu einer wegwerfbaren PostgreSQL-17.12-Instanz: Die zweite Verbindung wartete auf die erste Transaktion, erhielt denselben Beleg und der Bestand sank genau einmal. Eine Kassenbuchung und ein gespeicherter Beleg blieben zurück. Die ersten Anmeldetests verwendeten einen simulierten Auth-Dienst. Ein eigener CI-Job wiederholt den PostgreSQL-Test.

Der kombinierte Browser-Test lief zusätzlich mit Chromium, PostgREST 16.6 und einer frischen PostgreSQL-17.12-Instanz im Loopback-Netz. Der Test kappte je eine Antwort nach dem Speichern. Nach Neuladen rief der Browser denselben Barbeleg und denselben QR-Link ab. Die Datenbank enthielt genau einen Barverkauf, einen QR-Verkauf mit einer Zahlungsanforderung und zwei Replay-Belege. Der QR wurde nicht bezahlt, der Bestand blieb unverändert. Ein angemeldetes Bürgerkonto ohne Kassenrechte und der anonyme Aufruf wurden wie vorgesehen abgewiesen; der alte Bar-RPC war im Test gesperrt.

PostgREST prüfte die Signatur temporärer Test-Tokens. Token-Ausstellung, Supabase-SDK, Katalog und restliche Profil-/Anmeldedaten waren Fixtures. Kein echter Supabase-Auth- oder Rollen-Lebenszyklus, kein Gast-/Besucher-Konto und kein produktiver End-to-End-Test. Der Browser-Workflow wiederholt den Test mit einem per SHA-256 geprüften PostgREST-Binary.

Der nächste Integrationslauf verwendete zusätzlich den echten, isolierten [Supabase-Auth-Dienst v2.199.0](https://github.com/supabase/auth/releases/tag/v2.199.0) und PostgreSQL 17.12. Kurz- und Langkennung lieferten jeweils eine gültige Sitzung für dasselbe synthetische Konto. Der Auth-Dienst bestätigte die Benutzer-ID und erneuerte die Sitzung. Unbekannte Kennung und falsches Passwort erhielten dieselbe Fehlermeldung. Bei erreichter Quote sowie bei fehlendem Zugriff auf die Quota-Funktion wurden weder Bürgerliste noch Auth aufgerufen. Der Schwellenwert wurde im Test gesetzt, nicht durch massenhafte Anfragen erreicht.

Dabei lief der unveränderte Kandidaten-Handler in einem Node-Test mit simuliertem Deno-Einstieg. Ein schlanker Adapter ersetzte den Supabase-SDK-Zugriff, las aber aus echter Testdatenbank unter `service_role`. Cloud-Edge-Gateway, Deno-Bundling und der SDK-Zugriff auf PostgREST sind damit noch nicht abgenommen. Der neue CI-Job wiederholt die Prüfung mit Testdaten, ohne SMTP oder produktive Zugangsdaten.

## Abnahme vor Freigabe

1. **Anmeldung:** In einer [lokalen, unabhängigen Supabase-Umgebung](https://supabase.com/docs/guides/functions/development-environment) den bereits bestandenen Funktionstest mit realer Edge-Laufzeit, SDK und Gateway-Konfiguration ergänzen. Die Kandidatenquote schützt nur den Roster-Lookup dieses Endpunkts. Gemeinsam genutzte Schulnetze, Burst und Auswirkung eines stark ausgelasteten globalen Fensters gegenüber normaler Nutzung messen. Kurz- und Langkennungen werden separat gehasht, und der direkte Auth-Pfad ist von dieser Zusatzquote nicht erfasst. Eine globale Sättigung muss als Verfügbarkeitsrisiko bewertet werden.
2. **Kasse:** Die nun getestete PostgREST-/SQL-Strecke noch mit echten Sitzungen eines isolierten Supabase-Auth-Dienstes abnehmen. Redaktionell und technisch prüfen, wie das Personal nach einem geschlossenen Tab ungeklärte Belege im Journal findet. Bestand und Journal bei Rückbuchungen abgleichen, Gast- und Personalrollen ergänzen. Alte Berechtigungen erst nach geprüfter Client-Umstellung ändern.
3. **Rollout:** Altes Edge-Bundle und SQL-Rechte sichern, Unterschiede zur installierten Fassung prüfen, getrennt ausrollen und lesend bestätigen. Kein paralleler Stripe-, NFC- oder persönlicher Identitätsrollout. Keine Schülerkonten in die Testumgebung kopieren. Beim Rückfall zuerst einen funktionsfähigen Client/Edge-Pfad wiederherstellen und Belegzuordnungen für den Abgleich behalten.

Lokale Tests ohne echten Auth-Dienst: `node --experimental-strip-types --test tests/issue-59-login.mjs tests/issue-59-db.mjs` (PGlite 0.6.1 erforderlich). Die PostgreSQL-Prüfung benötigt zusätzlich den Node-Treiber `pg` und eine frische, wegwerfbare Loopback-Instanz mit den in der CI definierten Testzugangsdaten.

Kombinierter Test: `ISSUE59_LOCAL_POSTGRES=1 ISSUE59_LOCAL_POSTGRES_PORT=<Loopback-Port> ISSUE59_POSTGREST_BIN=<geprüfter-lokaler-Pfad> node --test tests/issue-59-postgrest-browser.mjs`. Benötigt Playwright/Chromium und `pg` (Versionen im Workflow `visa-inventory-ux.yml`). Für diesen Lauf eine eigene leere Instanz nutzen, nicht die bereits befüllte Parallelitäts-Instanz.

Auth-Integration: `ISSUE59_LOCAL_POSTGRES=1 ISSUE59_LOCAL_POSTGRES_PORT=<Loopback-Port> ISSUE59_AUTH_BIN=<geprüftes-lokales-auth-Binary> node --experimental-strip-types --test tests/issue-59-auth-integration.mjs`. Das Binary und sein Ordner `migrations/` müssen aus derselben geprüften Version kommen; siehe den Job `local-auth-integration` in `verify.yml`. Benötigt `pg` und eine eigene leere Instanz.
