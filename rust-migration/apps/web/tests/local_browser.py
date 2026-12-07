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


def decode_qr(svg, token):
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
    print("QR rendered by Chromium decoded to the exact payment token.")


def run(base, chromium):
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
            admin.get_by_label("Ursprüngliche Belegnummer").fill(receipt)
            admin.get_by_role("button", name="Zahlung zurückbuchen").click()
            expect(admin.get_by_role("heading", name="Rückbuchung abgeschlossen")).to_be_visible()
            assert_layout(admin)
            payer.get_by_role("link", name="Start", exact=True).click()
            expect(payer.get_by_text("10,00", exact=True)).to_be_visible()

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
    run(base, args.chromium)


if __name__ == "__main__":
    main()
