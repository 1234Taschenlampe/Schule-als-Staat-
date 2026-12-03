# Abnahme PR #66: Roth Vegas

Vergleich vom 3. Dezember 2026: Entwurf #66, Commit `b2a1814`, gegenüber dem live geprüften Stand und Entwurf #65.

- Die direkte Auswahl nur von `design` für den digitalen Schülerausweis ist auf dem Worker bereits enthalten. Der Test für den digitalen Ausweis sowie der QR-Kassentest aus #66 liefen mit synthetischen Konten im Chromium-Browser erfolgreich.
- GitHub meldete für #66 zwei rote Workflows: „V4 source checks“ (alte Namensprüfung) und „School directory privacy checks“ (unvereinbare Lesewege für Schulidentität). Das sind keine Nachweise für einen aktiven Datenabfluss.
- #66 ersetzt Teile der getrennten Verwaltungsansicht und stellt im 3D-Druckpfad Aufrufe wieder her, die Namen und Klasse verarbeiten. Das wird nicht übernommen. Die produktive Druckansicht bleibt bei der Bürgerkennung.
- Der Kassenclient aus #66 ruft neue idempotente RPCs auf. Am Prüftag waren diese noch nicht im produktiven Schema. Ein isolierter Web-Upload würde die bisherige Kasse für diese Vorgänge nicht ersetzen können. ViSA-Terminals, Steuerkonto und Rückbuchungen haben keine vollständige Abnahme.
- Getrennt davon: Der digitale Ausweis behandelt jetzt einen Fehler beim Lesen des Designs getrennt vom QR-Code. Ein Fehler lädt das Standarddesign, stoppt das Speichern bis zur erfolgreichen Wiederholung und lässt den bestehenden serverseitig kontrollierten Ausweis-QR unabhängig laden. Die Datenbankrechte wurden dafür nicht geändert.
- Für den getrennten Fix bestanden vier Chromium-Abläufe (Bürgerausweis einschließlich Designfehler, Verwaltung, Flagge, Kassen-QR), 27 zusätzliche Quell-/Freigabeprüfungen und 3.000 lokale GET-/HEAD-Abrufe ohne Fehler. Keine produktiven Testkonten oder Zahlungen.
