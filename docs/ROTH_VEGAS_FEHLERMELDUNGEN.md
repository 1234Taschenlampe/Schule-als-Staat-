# Fehler melden: isolierter Entwurf

Als angemeldetes Konto „Fehler melden“ im Portal öffnen. Der Entwurf erfasst Titel, Beschreibung, Funktion und optional Reproduktionsschritte. Er übermittelt zusätzlich einen fest erlaubten Bereichspfad (keine Query, kein beliebiger Hash), die bereitgestellte Versions-ID und, wenn vorhanden, eine zufällige Referenz zur letzten Fehlermeldung im selben Bereich. Es werden keine Cookies, Zugangsdaten, Schülerdetails, Browseridentifikatoren oder Stacktraces automatisch angehängt. Eine Meldung gilt erst als angekommen, wenn der Server eine Referenz zurückgibt. Nach unbestätigter Antwort bleibt der Text im offenen Formular, nicht im Browserspeicher.

Admins sehen die Liste erst beim ausdrücklichen Öffnen. Die Datenbank beschränkt Aufrufe auf die Authentifizierung und beim Lesen/Bearbeiten auf tatsächliche Admin-Konten. Status sind Neu, In Prüfung, Bestätigt, In Bearbeitung, Behoben und Abgelehnt. Die Bearbeitung wird intern protokolliert. Ein bestätigter Fehler kann durch seine numerische Issue-ID im bestehenden Repository verknüpft werden; es gibt keine Weiterleitung von Meldungstext, Screenshots oder URLs. Bürger sehen keine Meldungsliste. Andere unterstützte Rollen bekommen keine zusätzlichen Verwaltungsrechte.

## Schutz und Grenzen

- Berichte sind Klartext, nicht HTML und keine Anweisungen. Freitext-URLs werden nicht automatisch geöffnet. Fehleranalysen erfolgen nur mit einem redigierten, von einer berechtigten Person überprüften Kurztext; kein automatischer Agent liest Anhänge oder beginnt anhand von Meldungen externe Aktionen.
- Drei Meldungen je Konto in 15 Minuten, zwölf in 24 Stunden; höchstens 2.500 gespeicherte Meldungen. Größenprüfung serverseitig. Privates Schema ohne direkte Browser-Grants, keine Liste für service_role oder nicht angemeldete Konten. Bei bestätigter Kontolöschung werden Referenzen auf das Profil getrennt. Freitexte können dennoch personenbezogene Daten enthalten und gehören vor Produktivbetrieb in das Datenschutz- und Löschkonzept.
- Screenshot-Upload ist nicht aktiv. Vor Einführung: privaten Speicher, erlaubte Rasterformate, Größen-/Pixelgrenzen, Metadatenentfernung, verschlüsselte Übertragung, kurze Löschfrist sowie die zuständige Datenschutzfreigabe nachweisen. Bilder nicht an GitHub und nicht zur automatisierten Triage weitergeben.
- Für die laufende Betriebsprüfung reichen anonymisierte Statuszahlen. Vor Produktivfreigabe klären, wie die berechtigte Überwachung ausschließlich diese Aggregate abruft, wie Mitarbeitende einen Bericht vertraulich prüfen und ab wann sie einen bereinigten öffentlichen Fehlerbericht anlegen dürfen.
- Die Quota begrenzt gespeicherte Meldungen, ersetzt aber keinen übergreifenden Dienstschutz. Keine wertabhängigen oder destruktiven Tests auf Produktion.

## Isoliert starten, prüfen und zurücknehmen

Im Wegwerf-Checkout `staging/bug-reports/client/portal.patch` mit `git apply --check` prüfen und anwenden. Modul `bug-reports.js` neben `app.js` legen. Standardmäßig ist der Pilot aus. Nur in einer isolierten Testkopie und mit Test-Konfiguration in `index.html` aktivieren. Den SQL-Kandidaten ausschließlich in einem Wegwerf-Schema mit synthetischen Konten anwenden, nicht über die normale Produktionsmigration.

Tests: `tests/bug-reports-db.mjs`, `tests/bug-reports-ui.mjs`, `tests/bug-reports-portal.mjs`; Aufruf und Abhängigkeiten siehe den Workflow `bug-report-preview.yml`. Der normale Worker-Build enthält das Formular nicht. Vor einem späteren genehmigten Rollout bestehende Worker-Version sowie Supabase-Schema und Rollenmetadaten sichern und Wiederherstellung isoliert proben. Bei Störungen zuerst den Pilot deaktivieren und die neuen Funktionen nicht mehr anbieten. Keine produktiven Meldungen löschen, um einen technischen Rollback zu erzwingen.

## Verifizierter Stand, 3. Dezember

Drei lokale Prüfgruppen bestanden: PostgreSQL-Regeln mit synthetischen Konten, Chromium-Formular und Portal-Overlay gegen die isolierte SQL-Implementierung. 14 zusätzliche Quelltests prüften Rollen-Navigation, Ausweis-Datenschutz und sichere Auslieferung. 3.000 normale lokale Worker-Abrufe ohne Fehler (24 parallele Clients, p95 78,6 ms). Der Lauf verwendete weder Produktionsdaten noch ein Live-Backend und belegt keine Lastaufnahme von 1.000 angemeldeten Nutzern. Zu den nächsten getrennten Abnahmen gehören Screenshot-Aufbewahrung, echte PostgREST-Autorisierung und eine dokumentierte Aufbewahrungs-/Löschregel.
