# Roth Vegas: ViSA und Stripe-Testmodus

## Was getrennt bleibt
Die isolierten Entwürfe liegen unter `staging/visa-stripe/functions/`; produktive Edge-Quellen bleiben unberührt.

| Vorgang | Technik | Stand |
| --- | --- | --- |
| Schulwährung | bestehendes internes Guthaben, QR und serverseitige Buchungen | Stripe ist nicht beteiligt |
| Interne NFC-Zahlung | NFC kann eine Zahlungsanforderung öffnen; Buchung bleibt intern und zustimmungspflichtig | separate Funktion; kein EMV-Terminal |
| ViSA online in Euro | Stripe Hosted Checkout außerhalb des Schulportals | isolierter Testmodus als vorbereiteter Code; öffentliches ViSA bleibt pausiert |
| Kontaktlos in Euro | Stripe Terminal mit kompatiblem Gerät, separatem Terminal-SDK und -Prozess | nicht implementiert oder freigeschaltet |

## Sicherheitsgrenzen

Beide Edge Functions lehnen Anfragen ab, solange `VISA_STRIPE_SANDBOX_ENABLED` nicht ausdrücklich auf `true` gesetzt ist. Ein echter Stripe-Schlüssel, die Produktionsdatenbank oder die öffentliche Portaladresse werden auch dann abgelehnt. Im Testbetrieb muss `VISA_STRIPE_SANDBOX_SUPABASE_URL` der tatsächlichen isolierten Supabase-URL des Deployments entsprechen; `VISA_STRIPE_SANDBOX_PORTAL_URL` muss eine isolierte HTTPS-Testoberfläche sein. Keine produktiven Daten kopieren. Schlüssel bleiben ausschließlich in den Test-Edge-Secrets.

- Der Preis und die Währung kommen ausschließlich aus der Datenbank. Die Sitzung wird mit einem antragsbezogenen Stripe-Idempotenzschlüssel angelegt. Eine Rückkehr zur Website bucht nichts.
- Der Webhook prüft Signatur und Zeitfenster und sendet nur bezahlte Test-Sitzungen zur vorhandenen SQL-Bestätigung. Diese prüft Sitzungs-ID und Betrag und sperrt die Datenzeile bei der Zustandsänderung.
- Unbezahlte Abschlussereignisse bewirken keine Zustandsänderung; ein späterer signierter Erfolg kann die Zahlung bestätigen. Für `checkout.session.async_payment_failed`, `checkout.session.expired` und Erstattungsereignisse fehlt noch eine vollständige fachliche Zustandsmaschine. Der vorhandene Abbruchlink kehrt nur zurück; er setzt keine abgelaufene Sitzung zurück. Erstattungen werden nicht automatisch angestoßen oder als abgeschlossen behauptet.
- Vor der ersten externen Testfreigabe fehlen eine getrennte Supabase- und Stripe-Sandbox, Test-Zugangsdaten, festgelegte Rückkehr-/Abbruchansichten, ein E2E-Test des erneuten Öffnens vorhandener Sitzungen, das Prüfen paralleler Webhook-Zustellungen in einer isolierten Datenbank und die Erstattungsabstimmung. Diese Freigabe ist keine Freigabe für Echtgeld.
- Keine produktiven Einstellungen, Dienste, Integrationen, Schlüssel oder Daten wurden geändert. Dieser Sandbox-Patch ist nicht für ein Edge-Deployment in Produktion vorgesehen.

## Zahlungsmethoden

- **Karten:** die einzige standardmäßig angeforderte Methode. `VISA_STRIPE_SANDBOX_METHODS=card,alipay` ergänzt Alipay ausdrücklich im isolierten Test. Die Verfügbarkeit bleibt vom Stripe-Testkonto, dessen Einstellungen und der Zahlungswährung abhängig.
- **Apple Pay / Google Pay:** mögliche Karten-Wallets im von Stripe gehosteten Checkout auf geeigneten Geräten und mit passenden Konten/Einstellungen. Keine Garantie, dass Stripe sie für jeden Aufruf anzeigt; hier nicht auf Hardware bestätigt.
- **Alipay:** Stripe dokumentiert Hosted Checkout und verlangt die passende Kontofreigabe. Die Testkonfiguration fordert es an, ist aber keine Aktivierung oder erfolgreiche Testzahlung. Vor einer Freigabe müssen insbesondere die tatsächlich verfügbaren Test-Wallets und asynchrone Erstattungen geprüft werden.
- **Terminal / Tap to Pay:** kein Browser-Feature und keine Web-NFC-Erweiterung. Stripe dokumentiert native SDKs und Geräte-/Ländervoraussetzungen. iPhone und Android sind separat zu qualifizieren. Eine gebührenpflichtige produktive Integration widerspricht dem derzeitigen Budget.

## Prüfung und Quellen

`node --test tests/visa-stripe-sandbox.mjs`: zwei Offline-Tests ohne Netz mit rein synthetischen Stripe-/Datenbankantworten. Getestet wurden Konfigurationsgrenzen, Checkout-Anfrageparameter, Signaturprüfung und die Weitergabe eines bezahlten Testereignisses. Nicht geprüft: echte Stripe-Konten, isolierter Datenbankbetrieb, Stripe CLI/Webhook-Netz, Rückerstattungen, Terminal und Hardware-Wallets.

Offizielle Dokumentation: [Hosted Checkout und Fulfillment](https://docs.stripe.com/checkout/fulfillment), [Alipay](https://docs.stripe.com/payments/alipay), [Wallets](https://docs.stripe.com/payments/wallets), [Terminal Tap to Pay](https://docs.stripe.com/terminal/payments/setup-reader/tap-to-pay), [Stripe-Preise Deutschland](https://stripe.com/de/pricing).
