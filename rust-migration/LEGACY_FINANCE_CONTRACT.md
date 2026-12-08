# Finanzabnahme mit isolierter Referenz
`cargo test --locked --offline -p roth-local --test legacy_finance_contract`

Der Rust-Test vergleicht nach jedem der elf Schritte die HTTP-Ausgabe des
lokalen Routers mit einem unabhängigen, kleinen Cent-Rechenmodell. Er kennt
fünf synthetische Sitzungen und verwendet keine Live-Verbindung. Das Modell
ruft weder die Bank-Implementierung noch RPCs auf.

| Beleg aus dem Altprojekt | Im Test |
|---|---|
| `supabase/schema.sql`: Wallet-Abfrage nur eigene Zeile; Ledger-Policy `ledger_participant` nur für Zahler oder Empfänger; Zahlung aktualisiert beide Wallets und erzeugt genau einen Ledger-Beleg | Guthaben und vollständige sichtbare, neueste Belegfolge je Konto nach QR-Erstellung, Vorschau, Bestätigung und Wiederholung; unbeteiligte Konten bleiben unverändert. |
| `app.js` `fetchData()`, `historyPage()`: digitale Bewegungen und Bargeld getrennt; Limit 60 für digitale Bewegungen. `schema.sql` `record_cash_sale` und `cash_self`: nur berechtigte Kasse, eigene Barverkäufe | Eigene physische Belege getrennt nach Verkäufer; kein Wallet- oder Digitalbeleg durch Bargeld. Separater bestehender Banktest deckt die 60-Beleg-Grenze ab. |
| Vorschau-Erweiterungen, nicht Alt-Parität | Wiederholung einer HTTP-Bestätigung kann 403 liefern (Alt-RPC kann `already_paid` zurückgeben); Geschäftseffekt bleibt einmalig. Rust-Rückbuchung fügt einen Gegenbeleg hinzu. Lokaler Admin liest alle Barbelege; Basis-RLS filtert je Kasse. Testbelege nach numerischer ID statt Datenbankzeit sortiert. |

`supabase/v16_shop_inventory_tax_jobs.sql` autorisiert Betreiber,
Admin oder Operator **für einen bestimmten aktiven Shop**. Dort gehört jede
itemisierte Zahlung zu `shop_sales.shop_id`; nur so lassen sich Verkäufe,
Bestände und enthaltene Steuer einem Shop zuordnen. Die generischen QR- und
Barbelege dieser Rust-Vorschau tragen keine Shop-ID. Deshalb gibt es keine
Operator-/Händler-Abrechnung aus diesen allgemeinen Bewegungen, keine
Steuerberechnung, keine Auszahlung und keine Behauptung vollständiger
Legacy-, RPC- oder SQL/RLS-Parität.
