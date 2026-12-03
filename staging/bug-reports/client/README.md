# Fehlermeldungen: UI-Integration

Die Datei ist absichtlich noch nicht im produktiven Bundle. Erst in einer isolierten Umgebung laden. Für die spätere Integration das Modul zusammen mit der passenden Datenbankversion veröffentlichen und die Aktivierung getrennt freigeben. Keine Freischaltung, solange die Supabase-RPCs, Datenschutz und Erhaltungs-/Löschfristen nicht abgenommen sind.

```js
const stop = window.SAS_BUG_REPORTS.mount({
  host, api: supabaseClient,
  isAdmin: profile?.role === "admin",
  page: currentInternalPage, // Zustand des Portals, nie location.hash
  locationPath: location.pathname, // nur bekannte statische Pfade passieren die Allowlist
  appVersion: releaseId, // unveränderliche Build-ID oder Commit, aus der Bereitstellung
  errorId: safeCorrelationId   // optional: UUID für denselben Fehler, ohne sonstige Fehlerdetails
});
```

Der Aufrufer rendert den Host nur nach erfolgreichem Login, außerhalb anderer Formulare. `stop()` entfernt UI und verhindert, dass ausstehende Antworten nach Logout oder Navigation wieder sichtbar werden. Ein erneuter Mount auf demselben Host räumt automatisch auf. Die Verwaltungsoberfläche ruft erst beim Öffnen die Admin-RPC auf. Der clientseitige Rollencheck verbirgt UI; der tatsächliche Zugriff bleibt in der Datenbank geprüft. Fehlermeldungstexte sind Klartext, Links sind nicht klickbar; nur eine bestätigte numerische Issue-Referenz desselben Repos erzeugt einen Link. Die Bestätigung einer Meldung wird erst nach Rückgabe einer gültigen UUID angezeigt. Kein Browser-Speicher, keine URL-Parameter, keine Cookies oder Header als Diagnose. Preise, Zahlungen und Konten bleiben unberührt.

Es ist kein Upload vorhanden. Das Formular weist darauf hin. Ein möglicher späterer Upload braucht einen getrennten privaten Zugriffspfad, serverseitig dekodierte und neu kodierte Rasterbilder, eine Größen-/Pixelgrenze sowie Löschfristen und Datenschutzfreigabe. Rohdaten, Screenshots oder URLs aus Berichten nicht automatisiert an GitHub oder andere Dienste übertragen.
