# Roth Vegas: Sicherheitsabnahme für die Beta

**Stand 2. Dezember 2026.** Umfang: Quellcode, Supabase-Migrationshistorie, Advisor-Hinweise und lesende PostgreSQL-Katalogabfragen. Keine Schülerkonten verwendet, keine Anwendungsdaten gelesen, keine Live-Änderungen und keine aktiven Angriffstests. Das ist keine vollständige Sicherheitsfreigabe.

## Belegt

- Fünf Prüfgruppen in [`tests/roth-security-catalog.sql`](../tests/roth-security-catalog.sql) bestanden: RLS für öffentliche Anwendungstabellen, kein `TRUNCATE` für Browserrollen, keine anonyme Ausführung der geprüften Zahlungs-RPCs, installierte Schutz-Trigger und getrennte Ausweis-Spaltenrechte.
- Ausweis: Das eigene Kartendesign ist mit der Browserrolle lesbar, Name und Klasse nicht. Die Beta fragt nur das Design ab, statt die Spaltenrechte zu lockern. Ein erfolgreicher sichtbarer Ladevorgang auf einem echten Gerät ist damit noch nicht nachgewiesen.
- Zahlungen: Die Datenbank schützt die Vorabversion gegen Wallet-Schreibzugriffe gewöhnlicher Bürger. Buchungsjournal, Abgleich und Audit-Trigger waren installiert; daraus folgt keine Ende-zu-Ende-Freigabe für Zahlungen.
- Checkout: Die Beta-Migration prüft Eingaben vor der Buchung. Ihre neue Vorbedingung verhindert, dass sie einen unerwartet geänderten Funktionskörper überschreibt. Der am Prüftag installierte Körper entspricht der unterstützten Ausgangsversion; die Eingabevalidierung wurde am 3. Dezember eingespielt und lesend verifiziert. Der Schutz gegen Doppelbuchungen ist davon getrennt und nicht live.

Die gezielte Nachprüfung von Login-Quota, Kassen-Wiederholung und CI steht in der [Abnahme zu Issue #59](ROTH_VEGAS_ISSUE_59_ACCEPTANCE.md).

## Vor Freigabe offen

1. **Berechtigungen:** [Advisor zu privilegierten RPCs](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) einzeln gegen Rolle, Besitz und Eingabe prüfen. Ein Hinweis oder fehlende RLS-Policy allein weist kein Datenleck nach. Mit synthetischen Konten in Staging die vorgesehenen Rollen, den eigenen Ausweis und die erlaubten Zahlungsschritte Ende zu Ende prüfen.
2. **Login und Wiederholungen:** Die separaten Änderungen aus [Issue #59](https://github.com/1234Taschenlampe/Schule-als-Staat-/issues/59) für Login-Quota sowie einmalige Kassenbuchung müssen mit Beta, Datenbank und Clients zusammengeführt und getrennt abgenommen werden. In Staging gleichzeitige Buchungen, verlorene Antworten und kontrollierte Wiederholungen prüfen. Den alten Kassen-Zugriff erst nach erfolgreicher Umstellung der Clients sperren.
3. **SQL-Injection und Ausgabe:** Statische Durchsicht privilegierter SQL- und Edge-Eingabepfade fortsetzen. SQL-Werte gebunden übergeben, dynamische Identifikatoren explizit zulassen und Nutzereingaben im Browser als Text ausgeben. Die Katalogprüfung belegt diese Eigenschaften nicht.
4. **Edge-/Anmeldeschutz:** Gateway-JWT-Einstellung je Funktion gegen deren Zweck und eigene Autorisierung prüfen. Ein Webhook, ein öffentlicher Login und ein interner Aufruf brauchen unterschiedliche Kontrollen. Die [Advisor-Empfehlung zu kompromittierten Passwörtern](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) gegen den gebuchten Tarif prüfen; keine kostenpflichtige Änderung.
5. **Veröffentlichung:** Produktionsstand, Datenbankschema und Rückfallweg dokumentieren. Veröffentlichung und Freischaltung von Schüler- oder Zahlungsfunktionen bleiben getrennte Entscheidungen. Keine Freischaltung und kein Ausbau personenbezogener Felder allein zur Fehlerbehebung.

Die Katalogdatei liefert ausschließlich benannte Statuswerte. Ein roter Status soll die Abnahme blockieren, bis die erwartete Sicherheitsgrenze geklärt ist; er soll nicht automatisch Änderungen an Live-Berechtigungen auslösen.
