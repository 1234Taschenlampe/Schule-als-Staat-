"""Browser E2E for a freshly started synthetic preview. No network except direct loopback.

Example from the migration root:
  python apps/web/tests/local_browser.py http://127.0.0.1:8080
Requires Playwright and a locally installed Chromium. Optional zxing-cpp and Pillow
decode the actual rendered QR image; absent decoder is reported, not called passed.
"""

import argparse
import io
import re
import shutil
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def login(page, base, user):
    page.goto(base)
    expect(page.get_by_role("heading", name="Anmeldung")).to_be_visible()
    page.keyboard.press("Tab")
    expect(page.get_by_role("link", name="Zum Inhalt")).to_be_focused()
    page.get_by_label("SAS-Login").fill(user)
    page.get_by_label("Passwort").fill("nur-lokal")
    page.get_by_role("button", name="Anmelden").click()
    expect(page.get_by_role("heading", name="Start")).to_be_visible()


def assert_layout(page):
    assert page.evaluate(
        "document.documentElement.scrollWidth <= window.innerWidth"
    ), "horizontal overflow"
    expect(page.locator("main")).to_have_count(1)
    expect(page.locator("h1")).to_have_count(1)
    expect(page.locator("script")).to_have_count(0)


def install_local_only(context, origin):
    def intercept(route):
        if route.request.url == origin or route.request.url.startswith(origin + "/"):
            route.continue_()
        else:
            route.abort()

    context.route("**/*", intercept)


def decode_qr(svg, token, purpose="payment"):
    try:
        from PIL import Image
        import zxingcpp
    except ImportError:
        print("QR image present; decoding skipped (optional zxing-cpp/Pillow unavailable).")
        return
    image = Image.open(io.BytesIO(svg.screenshot())).convert("RGB")
    decoded = zxingcpp.read_barcode(image)
    assert decoded is not None, "rendered QR not readable"
    assert decoded.text == token, "rendered QR did not carry the displayed token"
    print(f"QR rendered by Chromium decoded to the exact {purpose} token.")


def civic_browser(admin, operator, payer, base):
    login(operator, base, "test-operator")
    expect(operator.get_by_role("link", name="Zur Verwaltung")).to_have_count(0)
    operator.get_by_role("link", name="Anwesenheit").click()
    expect(operator.get_by_role("heading", name="Anwesenheit", exact=True)).to_be_visible()
    operator.get_by_label("Titel der Anwesenheitsliste").fill("Synthetische Anwesenheit")
    operator.get_by_role("button", name="Liste öffnen").click()
    session = operator.get_by_label("Listennummer").input_value()
    assert re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", session), "opened attendance session UUID was not shown"

    payer.goto(base + "/attendance")
    expect(payer.get_by_role("button", name="Liste öffnen")).to_have_count(0)
    payer.get_by_role("button", name="Anwesenheitscode erstellen").click()
    attendance_token = payer.locator("dt", has_text="Anwesenheitscode").locator(
        "xpath=following-sibling::dd"
    ).inner_text()
    assert attendance_token.startswith("SAS-ATTEND:")
    svg = payer.get_by_role("img", name="QR-Code mit dem Anwesenheitscode der Testumgebung")
    expect(svg).to_be_visible()
    decode_qr(svg, attendance_token, "attendance")
    assert_layout(payer)

    operator.get_by_label("Listennummer").fill(session)
    operator.get_by_label("Anwesenheitscode eingeben").fill(attendance_token)
    operator.get_by_role("button", name="Teilnahme erfassen").click()
    expect(operator.locator("dt", has_text="Erfasste Teilnahmen").locator(
        "xpath=following-sibling::dd"
    )).to_have_text("1")
    assert_layout(operator)
    operator.get_by_role("link", name="Einträge ansehen").click()
    expect(operator.get_by_role("heading", name="Teilnehmerliste")).to_be_visible()
    expect(operator.get_by_text("50001", exact=True)).to_be_visible()
    assert payer.goto(base + "/attendance/" + session).status == 403
    payer.goto(base + "/attendance")
    expect(payer.get_by_text("Synthetische Anwesenheit", exact=True)).to_be_visible()
    operator.get_by_role("link", name="Zurück zur Anwesenheit").click()
    operator.get_by_role("button", name="Liste schließen").click()
    expect(operator.get_by_role("status")).to_have_text("Anwesenheitsliste geschlossen.")

    admin.goto(base + "/votes")
    admin.get_by_label("Titel der Abstimmung").fill("Synthetischer Projekttag")
    admin.get_by_label("Erste Antwort").fill("Werken")
    admin.get_by_label("Zweite Antwort").fill("Lesen")
    admin.get_by_role("button", name="Abstimmung öffnen").click()
    expect(admin.get_by_role("heading", name="Synthetischer Projekttag")).to_be_visible()

    payer.goto(base + "/votes")
    expect(payer.get_by_role("button", name="Abstimmung schließen")).to_have_count(0)
    poll = payer.get_by_role("region", name="Synthetischer Projekttag")
    poll.get_by_role("radio", name="Werken").check()
    poll.get_by_role("button", name="Stimme abgeben").click()
    expect(poll.get_by_text("Zwischenergebnisse", exact=False)).to_be_visible()
    assert_layout(payer)

    admin.goto(base + "/votes")
    admin.get_by_role("region", name="Synthetischer Projekttag").get_by_role(
        "button", name="Abstimmung schließen"
    ).click()
    payer.goto(base + "/votes")
    expect(poll.get_by_text("Abstimmung geschlossen.")).to_be_visible()
    expect(poll.locator("dt", has_text="Werken").locator(
        "xpath=following-sibling::dd"
    )).to_have_text("1")
    expect(poll.locator("dt", has_text="Lesen").locator(
        "xpath=following-sibling::dd"
    )).to_have_text("0")
    print("Passing attendance and voting: Operator opens attendance and records one, mobile citizen issues pass and votes, Admin closes the poll, closed poll totals 1/0.")


def cash_book_browser(cashier, admin, payer, base):
    cashier.goto(base)
    cashier.get_by_role("link", name="Zur Kasse").click()
    cashier.get_by_role("link", name="Zum separaten Bargeldbuch").click()
    expect(cashier.get_by_role("heading", name="Bargeldbuch")).to_be_visible()
    cashier.get_by_label("Barbetrag in Cent").fill("175")
    cashier.get_by_role("button", name="Test-Barverkauf erfassen").click()
    expect(cashier.get_by_role("status")).to_have_text("Test-Barverkauf erfasst. Beleg 1.")
    expect(cashier.get_by_text("Beleg 1: 1,75 · bar", exact=True)).to_have_count(1)
    assert_layout(cashier)
    admin.goto(base + "/cash-sales")
    expect(admin.get_by_text("Beleg 1: 1,75 · bar", exact=True)).to_be_visible()
    assert payer.goto(base + "/cash-sales").status == 403
    payer.goto(base)
    expect(payer.get_by_text("10,00", exact=True)).to_be_visible()
    print("Passing separate cash ledger: cashier creates, admin sees, citizen denied; digital balance unchanged.")


def run(base, chromium, civic=False, cash_book=False):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=chromium,
            headless=True,
            args=["--disable-background-networking", "--no-proxy-server"],
        )
        desktop = browser.new_context(viewport={"width": 1280, "height": 800})
        mobile_options = dict(pw.devices["Pixel 7"])
        mobile_options["viewport"] = {"width": 375, "height": 740}
        mobile = browser.new_context(**mobile_options)
        administration = browser.new_context(viewport={"width": 1280, "height": 800})
        for context in (desktop, mobile, administration):
            install_local_only(context, base)
        cashier = desktop.new_page()
        payer = mobile.new_page()
        admin = administration.new_page()
        try:
            login(cashier, base, "test-kasse")
            assert_layout(cashier)
            cashier.get_by_role("link", name="Zur Kasse").click()
            expect(cashier.get_by_role("heading", name="Zahlungscode erstellen")).to_be_visible()
            cashier.get_by_label("Betrag in kleinster Währungseinheit").fill("225")
            cashier.get_by_role("button", name="Zahlungscode erstellen").click()
            expect(cashier.get_by_role("heading", name="Zahlungscode", exact=True)).to_be_visible()
            token = cashier.locator("dt", has_text="Zahlungscode").locator("xpath=following-sibling::dd").inner_text()
            assert re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", token)
            svg = cashier.get_by_role("img", name="QR-Code mit dem Zahlungscode der Testumgebung")
            expect(svg).to_be_visible()
            decode_qr(svg, token)
            assert_layout(cashier)

            login(payer, base, "test-0001")
            expect(payer.get_by_role("link", name="Zur Kasse")).to_have_count(0)
            payer.get_by_role("link", name="Ausweis", exact=True).click()
            expect(payer.get_by_role("heading", name="Bürgerausweis")).to_be_visible()
            expect(payer.get_by_text("SAS-Nummer", exact=True)).to_be_visible()
            assert_layout(payer)

            payer.get_by_role("link", name="Bezahlen").click()
            payer.get_by_label("Zahlungscode").fill(token)
            payer.get_by_role("button", name="Zahlung prüfen").click()
            expect(payer.get_by_role("heading", name="Zahlung bestätigen")).to_be_visible()
            expect(payer.get_by_text("2,25", exact=True)).to_be_visible()
            expect(payer.get_by_text("Empfänger", exact=True)).to_be_visible()
            assert_layout(payer)
            payer.get_by_role("button", name="Zahlung bestätigen").click()
            expect(payer.get_by_role("heading", name="Zahlung abgeschlossen")).to_be_visible()
            expect(payer.get_by_text("Belegnummer", exact=True)).to_be_visible()
            receipt = payer.locator("dt", has_text="Belegnummer").locator("xpath=following-sibling::dd").inner_text()
            assert receipt.isdigit()
            assert_layout(payer)
            payer.get_by_role("link", name="Zum Start", exact=True).click()
            expect(payer.get_by_text("7,75", exact=True)).to_be_visible()

            payer.get_by_role("link", name="Profil").click()
            payer.get_by_role("link", name="Fehler melden").click()
            payer.get_by_label("Titel").fill("Synthetische Browser-Abnahme")
            payer.get_by_label("Beschreibung").fill("Lokaler Playwright-Test mit synthetischem Konto.")
            payer.get_by_role("button", name="Fehler melden").click()
            expect(payer.get_by_role("status")).to_be_visible()
            assert_layout(payer)

            login(admin, base, "test-admin")
            admin.get_by_role("link", name="Zur Verwaltung").click()
            expect(admin.get_by_role("heading", name="Verwaltung")).to_be_visible()
            expect(admin.get_by_text("Synthetische Browser-Abnahme", exact=True)).to_be_visible()
            admin.get_by_label("Status für Meldung 1").select_option("resolved")
            admin.get_by_role("button", name="Status speichern").click()
            expect(admin.get_by_role("status")).to_have_text("Test-Meldungsstatus gespeichert.")
            admin.reload()
            expect(admin.get_by_label("Status für Meldung 1")).to_have_value("resolved")
            admin.get_by_label("Ursprüngliche Belegnummer").fill(receipt)
            admin.get_by_role("button", name="Zahlung zurückbuchen").click()
            expect(admin.get_by_role("heading", name="Rückbuchung abgeschlossen")).to_be_visible()
            assert_layout(admin)
            payer.get_by_role("link", name="Start", exact=True).click()
            expect(payer.get_by_text("10,00", exact=True)).to_be_visible()
            payer.get_by_role("link", name="Profil").click()
            payer.get_by_role("link", name="Eigene Kontobewegungen").click()
            expect(payer.get_by_text("Zahlung · zurückgebucht", exact=False)).to_be_visible()
            expect(payer.get_by_text("Rückbuchung zu Beleg " + receipt, exact=False)).to_be_visible()
            assert payer.goto(base + "/admin/transactions").status == 403
            assert payer.goto(base + "/admin/guest-visa").status == 403

            admin.goto(base + "/admin")
            admin.get_by_role("link", name="Digitale Testbelege").click()
            expect(admin.get_by_role("heading", name="Digitales Buchungsjournal")).to_be_visible()
            expect(admin.get_by_text("Rückbuchung zu Beleg " + receipt, exact=False)).to_be_visible()
            admin.goto(base + "/admin")
            admin.get_by_role("link", name="Gast-ViSA-Testanträge").click()
            expect(admin.get_by_role("button", name="Im Test genehmigen")).to_have_count(1)
            admin.get_by_role("button", name="Im Test genehmigen").click()
            expect(admin.get_by_text("Status: Im Test genehmigt")).to_be_visible()
            admin.get_by_role("link", name="Offene Testanträge").click()
            expect(admin.get_by_text("Status: Im Test genehmigt")).to_have_count(0)
            if civic:
                operator_context = browser.new_context(viewport={"width": 1280, "height": 800})
                try:
                    install_local_only(operator_context, base)
                    civic_browser(admin, operator_context.new_page(), payer, base)
                finally:
                    operator_context.close()

            if cash_book:
                cash_book_browser(cashier, admin, payer, base)

            payer.get_by_role("link", name="Profil").click()
            payer.get_by_role("button", name="Abmelden").click()
            expect(payer.get_by_role("heading", name="Anmeldung")).to_be_visible()
            # Distinct cookie jar: payer logout did not disturb cashier session.
            cashier.goto(base)
            expect(cashier.get_by_role("heading", name="Start")).to_be_visible()
            print("Passed: separate desktop cashier, 375px mobile citizen and desktop admin; login, cashier, payment review/receipt, ID, report/triage, refund with restored balance, logout, keyboard skip-link and overflow checks.")
        finally:
            administration.close()
            mobile.close()
            desktop.close()
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", help="loopback preview origin such as http://127.0.0.1:8080")
    parser.add_argument("--chromium", default=shutil.which("chromium"))
    parser.add_argument("--civic", action="store_true", help="also exercise attendance and voting")
    parser.add_argument("--cash-book", action="store_true", help="also exercise the separate cash ledger")
    args = parser.parse_args()
    base = args.base.rstrip("/")
    url = urlsplit(base)
    if (
        url.scheme != "http"
        or url.hostname != "127.0.0.1"
        or not url.port
        or url.path
        or url.query
        or url.fragment
        or url.username
        or url.password
    ):
        parser.error("this test only accepts an explicit HTTP 127.0.0.1 origin with port")
    run(base, args.chromium, args.civic, args.cash_book)


if __name__ == "__main__":
    main()
