# Roth Vegas: Produktdesign

Gültig für die Weboberfläche auf dem Release-Zweig. Ziel ist eine eigenständige, funktionale Plattform für die Projektwoche. Linear ist eine Referenz für Präzision und Informationsdichte; Apple für Typografie, direkte Rückmeldung und natürliche Bewegung. Keine Kopie fremder Oberflächen oder Marken. Das mobile Dock ist eine bewusst begrenzte Ausnahme vom Glassmorphism-Verzicht: schwebendes, halbtransparentes Glas mit deckendem Fallback, einer einzigen beweglichen Auswahlkapsel und ohne dekorative Glaseffekte im restlichen Portal. Die grün-weiße Projektflagge und das Staatsgrün bleiben erhalten.

## Visuelles System

Die vorhandenen semantischen Variablen werden in der letzten gemeinsamen Systemschicht in `mobile-ui.css` konsistent definiert. Diese Datei gilt trotz ihres historischen Namens auch auf Desktop. Bestehende Komponenten und Spezialmodule weiterverwenden; keine zweite Komponentenbibliothek einführen.

| Rolle | Token | Wert |
|---|---|---|
| Text | `--ink` | #202724 |
| Sekundärtext | `--muted` | #52615a |
| Oberfläche | `--surface` | #fff |
| Hintergrund | `--canvas` | #f8f9f8 |
| Trennlinie | `--border` | #dce3df |
| Primäraktion | `--accent` | #194d38 |
| Hover | `--accent-hover` | #123c2b |
| Auswahlfläche | `--roth-tint` | #e7efe9 |
| Tastaturfokus | `--rv-focus` | #196441 |
| Panel / Kontrolle | `--radius` / `--control-radius` | 12 / 8 px |

- Systemschrift (SF/Segoe UI/Roboto-Fallback), keine externen Fonts oder zusätzlichen Anfragen. Überschriften 26–34 px; normale UI-Texte 13–15 px. Eingabefelder 16 px oder größer, Geldwerte mit Tabellenziffern. Lange Inhalte umbrechen lassen.
- Abstände in 4/8/12/16/24/32 px. Flache Listen für Navigation und Verwaltung, insbesondere das Bereichsverzeichnis mit Trennlinien statt zusätzlicher Karten, Karte nur für eine eigenständige Einheit (Guthaben, Ausweis, Formular). Kategorie und Status nur zeigen, wenn sie Information tragen.
- Ein primärer Handlungsschritt je Kontext. Keine irreführenden Statusanzeigen, künstlichen Kennzahlen, überflüssigen Eyebrows, Icons, Marketingphrasen, generischen Verläufe, Glassmorphism oder Zieranimationen.
- Mobile zuerst: feste rollenabhängige Navigation, Safe-Area, mindestens 44 px für Hauptaktionen, kein horizontales Dokument-Scrolling bei 320 px. Tabellen dürfen innerhalb des vorgesehenen Containers scrollen. Desktop nutzt Seitenleiste, übersichtliche Arbeitsbereiche und klare Trennlinien.
- WCAG 2.2 AA als Ziel, nicht als behauptete Zertifizierung. Sichtbarer Fokus, verständliche Labels, Fehlermeldung mit Text, Status nie nur über Farbe. Textkontrast mindestens 4,5:1 bei normalem Text; Zustände und Grenzen individuell prüfen.

## Bewegung

| Anwendung | Zeit | Regel |
|---|---|---|
| Hover, Druck, Auswahl | 120 ms | Farbe/Border, Druck maximal 2 % Skalierung |
| Dialog und Toast | 180 ms | kleines Einblenden, maximal 5 px Verschiebung |
| Tatsächlicher Seitenwechsel | 240 ms | kurze Opazitätsänderung nur im Hauptinhalt |
| Mobile Tab-Auswahl | 340 ms | Auswahlkapsel gleitet zwischen den tatsächlichen Tabpositionen; bei Rollenwechsel oder gleichem Tab kein Gleiten |

Kurve `cubic-bezier(.22,1,.36,1)` für Bewegung; keine Animation des gesamten App-Shells, keine Verzögerung von Eingabe oder Daten. Nur explizite Navigation setzt `rv-page-enter`, nicht Hintergrund-Refresh, erneutes Rendern derselben Seite oder Polling. Animationen opt-in via `prefers-reduced-motion: no-preference`. Nicht animieren: Guthaben-/Zahlungsbetrag, QR-Code, Ergebnis eines Sicherheitschecks oder fortlaufende Flaggenbewegung. Kein Timer, der einen Erfolg simuliert. Bestehende funktionale 3D-Vorschau/Flaggenauswahl bleibt interaktiv.

## Sicherheit und Abnahme

UI-Änderungen dürfen Auth, MFA, fünfstellige Bürgerkennungen, RLS/RPCs, Rollenfilter, QR-/NFC-Bestätigung, Scanner-Stopp, Zahlung/Idempotenz, Rückgaben, Steuerbeträge, Sicherheitsheader oder Datenschutz nicht verändern. Keine neuen Abhängigkeiten, Tracking oder kostenpflichtigen Dienste.

- `node --test tests/premium-design.mjs tests/v6-functional-source-check.mjs`
- `sh scripts/build-static.sh && node scripts/build-worker.mjs && node --check dist/schule-als-staat-worker.js`
- `node scripts/smoke-worker-local.mjs`
- Vor Freigabe mit synthetischen Rollen in echtem Browser bei 320, 390, 768 und 1440 px prüfen: Login mit führenden Nullen, Bürger-Start, Ausweis, Wallet, QR-Zahlungsprüfung, Operator/Kasse, Admin/MFA, Suche, Einstellungen. Alle Zustände einschließlich Fehler, reduzierte Bewegung, Tastatur, Zoom, Scrollen, Dialoge und lange Texte prüfen. Screenshots auf Überläufe, Kontrast und verdeckte Aktionen kontrollieren.
- Performance-Ziel: keine zusätzlichen Netzwerk-/Font-Anfragen und kein Layout-Thrashing durch Animationen. Web-Vitals messen, nicht behaupten.
- Bestehenden Animationsentwurf #87 vor gemeinsamer Freigabe abgleichen, nicht blind parallel veröffentlichen. `docs/ROTH_VEGAS_RELEASE.md` ist für selektive Live-Auslieferung maßgeblich. Kein Komplettaustausch des Workers.

