# Issue #73 · Lokale Bürgerzuordnung

## APK und Geräteabnahme

Roth Vegas Admin 1.0.0 ist eine eigenständige App mit der Paket-ID `de.schulealsstaat.rothvegas.admin` und `versionCode` 1. Sie lässt sich neben der bisherigen App installieren. Android verwendet für beide Pakete getrennte App-Daten und Keystore-Einträge.

1. Im Verzeichnis `android-app` mit `gradle :app:assembleRelease` bauen. Die APK mit `zipalign -P 16 -f 4` ausrichten und mit `apksigner sign --ks` mit dem dauerhaften Signierschlüssel für **Roth Vegas Admin** signieren. Keystore und Passwort getrennt im autorisierten Signierkontext sichern. Der bisherige öffentliche Download gehört weiterhin zum alten Paket.
2. Kandidaten mit `apksigner verify --print-certs` und `aapt dump badging` prüfen. Für künftige Updates dieser neuen App dieselbe Paket-ID und denselben Schlüssel mit höherem Versionscode verwenden.
3. Auf einem Android-Testgerät installieren, in der neuen App anmelden und QR-Kamera, QR-Bildauswahl, Linknavigation und Kassen-/Rollenabläufe mit synthetischen Testkonten prüfen. Die bisherige Installation kann auf dem Gerät bleiben.
4. Auf einem gesicherten Android-Gerät unter **Lokale Bürgerzuordnung** die Geräte-PIN, das Muster oder das Passwort bestätigen. Eine neue Installation enthält null Zuordnungen. Das für den Import bestimmte Gerät zeigt nach der Bestätigung seinen öffentlichen Geräteschlüssel an. Geräteschlüssel physisch dem autorisierten Gerät zuordnen. Eine Biometrie-Freigabe ist für diese Version nicht erforderlich.
5. Auf dem autorisierten Offline-Rechner den geprüften lokalen `format_version: 1`-Roster und den öffentlichen Geräteschlüssel verwenden. Die drei Dateien gehören in einen geschützten Ordner außerhalb des Checkouts und aller Synchronisationsordner. Der bisherige Roster muss bereits verifiziert sein. Für jeden Eintrag übernimmt das Tool nur Vorname, Nachname und Bürgerkennung. Es gibt keine neue serverseitige Exportfunktion.

   ```sh
   python3 scripts/seal-android-roster.py /geschuetzt/geraet.pub /geschuetzt/citizens-private.json /geschuetzt/roster.sas
   ```

   Python benötigt `cryptography`. Die verschlüsselte Datei ausschließlich per USB in einen lokalen Ordner des Zielgeräts übertragen. Die Dateiauswahl zeigt nur lokale Anbieter an und die App akzeptiert nur den Android-Provider für lokalen Gerätespeicher. Der Import erfordert erneut die Geräte-PIN, das Muster oder das Passwort. Das Paket muss innerhalb von 24 Stunden importiert werden und ist an den im Android Keystore erzeugten Schlüssel gebunden. Ab Version 1.1 kann ein neuer gültiger Import die lokale Zuordnung nach erneuter Gerätebestätigung ersetzen. Die Dateiauswahl akzeptiert auch den systemeigenen Downloadordner. Nach erfolgreichem Import temporäre Transferkopien im Rahmen der schulischen Aufbewahrungsregeln entfernen.
6. Lokal 991 eindeutige Zuordnungen, die sachliche Richtigkeit gegen die verifizierte Quelle, Suche in beiden Kennungsformaten, Sonderzeichen, Neustart im Flugmodus, gescheiterte bzw. abgebrochene Gerätebestätigung und Ablehnung desselben Transfers auf einem zweiten Gerät prüfen. Nur Anzahl und Prüfergebnisse dokumentieren. Die Namenssuche nutzt ein eigenes Tastenfeld. Version 1.1 sucht auch nach der lokalen fünfstelligen Nummer und kann QR-Codes offline lesen. Ein bestehender Schulausweis mit zufälligem SAS-ID-Token erfordert den unabhängig verifizierten Token in card_code. Die Zugangszettel enthalten diesen Token nicht. Der bisherige Portal-QR-Ablauf bleibt bestehen.

## Serverseitige Abnahme und Rückweg

Die Produktionsfassung und ihre aktiven RPC-Definitionen vor Änderungen erneut abgleichen. Die Dokumentation in PR #72 enthält einen früheren Abgleich. Der Zugriff auf den Worker war aus dieser Umgebung durch die Netzwerkregel blockiert. Die statische Quellprüfung zeigt sechs Aufrufe der Entschlüsselung in der historischen Kartenmigration und eine Datenprüfung in der historischen Roster-Migration. Das ist keine vollständige Live-Abhängigkeitsanalyse.

- In der autorisierten Datenbankkonsole `staging/issue73-name-dependencies.sql` ausführen. Die Ausgabe enthält nur Metadaten und Zählungen. Auch Aufrufer über dynamisches SQL, Edge Functions, Worker, Wartungsjobs, Trigger und Views prüfen. Tatsächliche Namen in Auth-Metadaten, Profilen, Karten, Anträgen, Logs und Dateien getrennt prüfen. Pseudonyme und Namen von Gästen separat behandeln.
- In einer isolierten Datenbank mit fiktiven Konten alle aktiven Ausgabepfade auf Bürgerkennungen umstellen und verbleibende Schreibpfade für Schülernamen schließen. Ausweis, Druck, QR, Anwesenheit, Verwaltung und Rollen überprüfen. Die 71 J2-Konten dürfen dadurch keine Freigabe erhalten; Rollen, Zustimmungen, QR-Codes, Guthaben und Zahlungslogik bleiben als Regressionstests abzudecken. Vor dem Cutover ausschließlich Funktionsdefinitionen und ACLs für eine reversible Rückkehr sichern. Nach Freigabe auch den Worker per Read-back prüfen. Keine pauschale Änderung an Gastdaten oder anderen gemeinsam genutzten Objekten.
- Erst nach bestätigtem Geräteimport, erfolgreichem Cutover und separater ausdrücklicher Löschfreigabe den Entwurf `staging/issue73-purge-school-name-records.sql` gegen die verifizierte Live-Struktur prüfen. Er ist außerhalb des automatischen Migrationspfads, stoppt ohne beide Freigabemarker und erfasst ausschließlich die 991 abgeglichenen verschlüsselten Namensdatensätze. Abhängige Entschlüsselungsfunktionen und ausschließlich dafür genutzte Schlüssel erst nach eindeutig bestätigter Zuordnung separat zur Löschung freigeben. Historische Backups, Logs und Aufbewahrung benötigen einen eigenen schulisch autorisierten Ablauf.
- Vor der Löschung lassen sich umgestellte Definitionen und Worker-Dateien zur abgenommenen Vorgängerversion zurückführen. Nach der Löschung gibt es keinen automatischen Rückweg für Namen. Bei einem APK-Rollback die Installation erhalten und bei Bedarf einen mit demselben Schlüssel signierten Fix mit höherem Versionscode bereitstellen. Datenschutzhinweise erst nach tatsächlicher Umstellung und Prüfung aktualisieren. Pseudonymisierte Konten bleiben personenbezogen.

Für diesen Kandidaten liegen keine Bestätigung des echten Geräteimports, keine Geräteabnahme und keine Live-Datenbank- oder Löschfreigabe vor.


## Aktualisierung der lokalen Ausweis-QR-Zuordnung (07.12.2026)

Die 991 permanenten Ausweiscodes wurden serverseitig vorbereitet; bestehende Codes wurden nicht rotiert. Auf dem autorisierten Offline-Rechner muss der bereits verifizierte Roster mit einem aktuellen pseudonymen Export zusammengeführt werden. Keine Klartexte, Codes oder Geräte-Dateien in das Repository, in Chats oder Synchronisationsordner kopieren.

1. In der berechtigten Supabase-SQL-Konsole ausführen und ausschließlich auf den geschützten Rechner als CSV mit Spaltenüberschriften übertragen:

```sql
select r.login_id, r.sas_number, sc.short_code as card_code
from public.school_roster_members r
join public.profiles p on p.id=r.user_id
join public.student_card_codes sc on sc.user_id=r.user_id
where r.active and p.role<>'admin'
order by r.login_id;
```

2. Die bestehende verifizierte Namensdatei, die aktuelle CSV und den öffentlichen Geräteschlüssel außerhalb des Checkouts aufbewahren. Anschließend ausführen:

```sh
python3 scripts/seal-android-roster.py /geschuetzt/geraet.pub /geschuetzt/citizens-private.json /geschuetzt/roster-neu.sas --card-codes /geschuetzt/qr-mapping.csv
```

Das Werkzeug verlangt exakt dieselben 991 internen Bürgerkennungen, eindeutige QR-Codes und widerspruchsfreie lokale Nummern. Leere Servernummern überschreiben keine lokale Nummer. Es erzeugt ausschließlich eine für das Zielgerät verschlüsselte Importdatei. Über USB übertragen und innerhalb von 24 Stunden in der Admin-App über **Importdatei aktualisieren** einlesen. Anschließend die Zuordnung im Flugmodus mit mehreren bekannten Ausweisen prüfen und temporäre Exportkopien gemäß Aufbewahrungsregeln entfernen. Die 86 fehlenden Servernummern nicht schätzen; sie bedürfen eines getrennten Abgleichs mit der autorisierten lokalen Quelle.

Die Web-Anwesenheitskontrolle bietet ohne offene Liste einen reinen Kameratest; dabei wird keine Anwesenheit erfasst. Eine tatsächliche Erfassung erfordert weiterhin eine offene Liste und bei permanenten Ausweisen eine bestätigte persönliche Sichtprüfung. Die Geräteabnahme bleibt erforderlich.
