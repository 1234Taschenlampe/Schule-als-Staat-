# NFC im Schulstaat Roth Vegas

## Was diese NFC-Vorschau tut

Sie transportiert genau denselben befristeten HTTPS-Zahlungslink wie der QR-Code. Ein Käufer kann den Link von einem passenden NDEF-Tag lesen und die vorhandene Prüfansicht öffnen. Erst die bewusst ausgelöste Bestätigung nach Anmeldung und Prüfung von Betrag und Empfänger darf die bestehende serverseitige Buchung ausführen. Beim Lesen oder Schreiben von NFC findet weder eine Buchung noch eine automatische Browser-Weiterleitung statt. QR-Code und kopierbarer Link bleiben immer verfügbar.

- Für Leser: **Bezahlen → NFC-Tag lesen** (nur wenn der Browser Web NFC anbietet). Ein NFC-Tag ist kein Ausweis und kein Zahlungsnachweis.
- Für Kassenpersonal: Erst eine normale, offene Zahlungsanforderung erstellen. Nur bei serverseitig bestätigtem Status und gültigem Ablaufdatum darf ihr Link auf einen leeren, beschreibbaren NDEF-Tag geschrieben werden. Keine Schülertags oder Karten überschreiben. Nicht als Hauptkassenweg für laufende Verkäufe gedacht.
- Auf dem Tag steht nur der Zahlungslink. Keine Bürgerkennung, Namen, Codes, Kontodaten oder Berechtigungen ablegen. Ein unbekannter, abgelaufener oder bereits bezahlter Antrag darf wie beim QR-Code nicht zum Kauf führen. Gültigkeit und Berechtigung bleiben Sache des Servers.

## Einbau und Geräte

`nfc-payment.js` stellt `window.SAS_NFC` bereit. `supported()` ist eine Funktionsprüfung, kein Beweis für vorhandene oder aktivierte NFC-Hardware. `readPaymentLink({signal})` muss bei direktem Klick starten und liefert einen kanonischen HTTPS-Link derselben Website und desselben Pfads. Nur einen einzelnen NDEF-URL-Eintrag mit `?pay=<UUID>` akzeptieren. Das Ergebnis an die bestehende Prüfung, nicht an die Bestätigung übergeben. `writePaymentLink(url,{expiresAt,signal})` benötigt ein bekanntes künftiges Ablaufdatum und verwendet `overwrite:false`. Beide Methoden brechen nach spätestens 20 Sekunden, beim Hintergrundwechsel oder mit `cancel()` ab. Beim Wechsel der Portalansicht oder beim Abmelden `cancel()` aufrufen. Ablehnung, Abbruch und fehlende Hardware dürfen QR und Link nicht blockieren.

- **Chrome unter Android** dokumentiert Web NFC für NDEF-Tags, in einer sichtbaren HTTPS-Seite auf oberster Ebene und mit Nutzeraktion. Reine Hardwareunterstützung, Desktop-Browser, iPhone-Webseiten und die bestehende Android-WebView-APK sind keine vorausgesetzten Web-NFC-Ziele. Am Desktop, iPhone und in der APK bleiben daher QR und Link die normalen Wege. [Chrome for Developers](https://developer.chrome.com/docs/capabilities/nfc) · [Web-NFC-Spezifikation](https://w3c.github.io/web-nfc/)
- **iPhone:** Kompatible iPhones können URL-Tags auf Systemebene erkennen, aber das ist nicht dasselbe wie ein Web-NFC-Scanner und wird hier nicht zugesichert. Eine eigene iOS-App kann mit Core NFC kompatible Tags lesen/schreiben und muss separat entwickelt, gebaut, signiert und auf Gerät getestet werden. [Apple Core NFC](https://developer.apple.com/documentation/corenfc/) · [Apple zu Hintergrund-Tags](https://developer.apple.com/documentation/CoreNFC/adding-support-for-background-tag-reading)
- **Android-App bzw. Handy an Handy:** Ein nativer Android-Leser kann kompatible Tags per Android-NFC-API lesen. Host Card Emulation ist eine separate native Technik; diese Vorschau macht weder das WebView noch ein Telefon selbst zu einem NFC-Tag oder Zahlungsterminal. [Android NFC](https://developer.android.com/develop/connectivity/nfc) · [Android HCE](https://developer.android.com/develop/connectivity/nfc/hce)

## Physischer Schülerausweis und Echtgeld

- **Ausweis:** Nichts auf bestehende Ausweise schreiben und keine Tag-UID als Identitäts- oder Zahlungsbeweis verwenden. Eine genehmigte, eigene Schulkartenlösung benötigt separat passende Chip-Hardware, eine datensparsame Kennung, eine serverseitige Prüfung mit Rollen, Widerruf und je nach Verwendungszweck einen Nachweis, den nicht ein beliebiger statischer Datenträger liefert. QR bleibt der bestehende Ausweisweg; Zahlungs-NFC und Ausweis strikt getrennt halten.
- **Apple Tap to Pay** für echte kontaktlose Karten und Wallets setzt eine unterstützte native Händler-App, einen kompatiblen Zahlungsdienstleister und entsprechende Apple-Berechtigung voraus; Web NFC ist dafür kein Ersatz. [Apple Tap to Pay](https://developer.apple.com/tap-to-pay/)
- **Alipay** ist getrennt von Schulwährung und Web NFC. Laut Antom muss der Zahlungsweg beim Händlerkonto aktiviert werden; etwa ein separat vom Server angelegter gehosteter Checkout kommt erst nach Genehmigung, Händler-Onboarding und geklärten Konditionen infrage. Rückleitung allein ist kein Zahlungsnachweis: Status serverseitig verifizieren, Ereignisse prüfen und deduplizieren. Keine Schlüssel im Browser, keine echten Zahlungen und keine kostenpflichtige Aktivierung für diese Vorschau. [Alipay bei Antom](https://docs.antom.com/ac/antomop/alipay_cn) · [Antom Hosted Checkout](https://docs.antom.com/ac/cashierpay/HOSTEDCKP)

## Verifikation vor Freigabe

`node --test tests/nfc-payment.mjs` prüft die Weblogik mit simulierten Tags und ohne Backend. Vor Freigabe zusätzlich auf Android-Chrome mit freigegebenen Testkonten und einem leeren kompatiblen Tag prüfen: Berechtigung erlaubt/verweigert, Laden derselben Prüfansicht wie per Link, Abbruch beim Ansichtswechsel, nicht beschreibbarer Tag, abgelaufene Anfrage und weiterhin funktionierender QR-/Link-Ersatz. Keine Echtgeldzahlung oder produktive Buchung dafür durchführen.

## Wallet-Ausweise: nicht freigegeben

- **Apple Wallet:** Ein normaler Pass braucht Pass-Type-ID und signierendes Zertifikat; NFC auf dem Pass braucht eine besondere Apple-Berechtigung. Siehe [Pass-IDs und Zertifikate](https://developer.apple.com/help/account/capabilities/create-wallet-identifiers-and-certificates) und [NFC-Berechtigung](https://developer.apple.com/documentation/walletpasses/pass/nfc-data.dictionary). Für Roth Vegas sind diese Voraussetzungen nicht verifiziert.
- **Google Wallet:** Einen Schulpass nicht mit einer Bezahlkarte verwechseln. Für NFC-Einlösung verlangt [Google Smart Tap](https://developers.google.com/wallet/retail/loyalty-cards/resources/smart-tap) passende NFC-Terminals und eingerichtete Partner-/Ausstellerbeziehungen. Ein kopierbarer Barcode darf nicht allein die Identität eines Schülers beweisen.
