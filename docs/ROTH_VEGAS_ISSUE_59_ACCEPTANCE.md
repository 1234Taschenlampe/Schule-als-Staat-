# Roth Vegas: Abnahme von Anmeldung und Kassenbuchungen

Stand 2. Dezember 2026. Nur Metadaten und Funktionsquellcode in Produktion gelesen. Keine echten Anmeldungen, Buchungen, Lasttests oder Änderungen an der Produktion.

## Bestätigter Stand

- Die installierte Edge-Funktion `sas-login-short` (Version 2) fragt die Bürgerliste vor dem Passwortdienst ab. In dieser Version gibt es vorher keine geteilte Quote. Die bereits in einem Arbeitsbranch vorbereitete Quota-RPC und deren privates Schema sind im Live-Katalog nicht vorhanden.
- Die für eindeutige Wiederholungen vorbereiteten Kassen-RPCs sind im Live-Katalog nicht vorhanden. Das sagt nichts über andere Buchungsarten oder vorhandene Zahlungsfreigaben aus.
- Auf Commit `92fa40f` meldeten alle acht ausgelösten GitHub-Workflows Erfolg, darunter beide Browser-Workflows und der Android-Build. Dieser Nachweis gilt für diesen Commit und nicht für spätere Änderungen oder echte Endgeräte.

## Änderungen in dieser Prüffassung

`staging/issue-59/` übernimmt die Kandidaten aus den vorhandenen Issue-59-Branches, nicht aus alten Produktiv-Backups. Der Ordner ist absichtlich außerhalb von `supabase/functions` und `supabase/migrations`. Der kurze Login behält das Format der aktiven Edge-Version und begrenzt den Request beim Lesen. Der Kandidat prüft die Quote vor dem Roster-Zugriff und gibt bei fehlender Quote keinen Zugriff frei. Keine Klartextkennung in den Zählern.

Die Kassenprüfung kombiniert die neue Eingabevalidierung mit der bisherigen Replay-Implementierung: Derselbe Schlüssel für denselben Vorgang liefert den vorhandenen Beleg zurück. Eine Wiederholung mit geänderten Beträgen oder Waren wird nicht akzeptiert. Rechte werden auch beim Abruf eines vorhandenen Belegs geprüft. Alte Kassen-RPCs werden ausschließlich im isolierten Cutover-Test gesperrt: Die laufenden Clients bleiben unverändert.

## Verifizierte Tests

Zwölf lokale Checks waren erfolgreich. Darunter war ein echter Parallelitätstest mit zwei Verbindungen zu einer wegwerfbaren PostgreSQL-17.12-Instanz: Die zweite Verbindung wartete auf die erste Transaktion, erhielt denselben Beleg und der Bestand sank genau einmal. Eine Kassenbuchung und ein gespeicherter Beleg blieben zurück. Die Anmeldung wurde mit simuliertem Auth-Dienst geprüft, nicht mit dem echten Supabase-Dienst. Ein eigener CI-Job wiederholt den PostgreSQL-Test.

## Abnahme vor Freigabe

1. **Anmeldung:** In einer [lokalen, unabhängigen Supabase-Umgebung](https://supabase.com/docs/guides/functions/development-environment) synthetische Kurz- und Langkennungen verwenden und positive Anmeldung, einheitliche Ablehnung, Gateway-Konfiguration und 429/503 verifizieren. Die Kandidatenquote schützt nur den Roster-Lookup dieses Endpunkts. Gemeinsam genutzte Schulnetze, Burst und Auswirkung eines stark ausgelasteten globalen Fensters gegenüber normaler Nutzung messen. Kurz- und Langkennungen werden separat gehasht, und der direkte Auth-Pfad ist von dieser Zusatzquote nicht erfasst. Eine globale Sättigung muss als Verfügbarkeitsrisiko bewertet werden.
2. **Kasse:** Browser-Clients auf einen unveränderten Schlüssel bei Wiederholung umstellen. Den Bestand und das Journal bei parallelen Buchungen, Antwortverlust, Rückbuchungen und einem Browser-Neustart abgleichen. Reale PostgreSQL-Parallelität ist ein eigener Test, kein Schluss aus PGlite. Synthetische Gast- und Personalrollen ergänzen. Alte Berechtigungen erst nach geprüfter Client-Umstellung ändern.
3. **Rollout:** Altes Edge-Bundle und SQL-Rechte sichern, Unterschiede zur installierten Fassung prüfen, getrennt ausrollen und lesend bestätigen. Kein paralleler Stripe-, NFC- oder persönlicher Identitätsrollout. Keine Schülerkonten in die Testumgebung kopieren. Beim Rückfall zuerst einen funktionsfähigen Client/Edge-Pfad wiederherstellen und Belegzuordnungen für den Abgleich behalten.

Lokale Tests ohne echten Auth-Dienst: `node --experimental-strip-types --test tests/issue-59-login.mjs tests/issue-59-db.mjs` (PGlite 0.6.1 erforderlich). Die PostgreSQL-Prüfung benötigt zusätzlich den Node-Treiber `pg` und eine frische, wegwerfbare Loopback-Instanz mit den in der CI definierten Testzugangsdaten.
