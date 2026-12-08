"""Browser E2E for the local synthetic shop and event catalog.

  python apps/web/tests/directory_browser.py http://127.0.0.1:8080 --chromium /tmp/chromium
"""

import argparse
from urllib.parse import urlsplit

from local_browser import assert_layout, install_local_only, login
from playwright.sync_api import expect, sync_playwright


def smoke(chromium, origin):
    browser = chromium
    desktop = browser.new_context(viewport={"width": 1200, "height": 900})
    mobile = browser.new_context(viewport={"width": 375, "height": 760}, is_mobile=True, has_touch=True)
    for context in (desktop, mobile):
        install_local_only(context, origin)
    admin = desktop.new_page()
    citizen = mobile.new_page()
    login(admin, origin, "test-admin")
    login(citizen, origin, "test-0001")
    admin.goto(origin + "/events")
    admin.get_by_text("Neuen Eintrag anlegen", exact=True).click()
    form = admin.get_by_role("button", name="Eintrag veröffentlichen", exact=True).locator("..")
    form.get_by_label("Titel").fill("Browserprobe Veranstaltung")
    form.get_by_label("Veranstaltungsort (optional)").fill("A003")
    form.get_by_label("Beginn (deutsche Ortszeit)").fill("2099-12-01T10:00")
    form.get_by_label("Ende (deutsche Ortszeit)").fill("2099-12-01T11:00")
    form.get_by_label("Beschreibung").fill("Veranstaltung mit Testdaten")
    form.get_by_role("button", name="Eintrag veröffentlichen").click()
    citizen.goto(origin + "/events")
    entry = citizen.get_by_role("article").filter(has_text="Browserprobe Veranstaltung")
    expect(entry.get_by_text("01.12.2099 · 10:00 Uhr bis 01.12.2099 · 11:00 Uhr")).to_be_visible()
    expect(citizen.get_by_text("Neuen Eintrag anlegen")).to_have_count(0)
    entry.get_by_role("button", name="Teilnehmen", exact=True).click()
    expect(entry.get_by_text("Du nimmst teil.")).to_be_visible()
    admin.reload()
    record = admin.get_by_role("article").filter(has_text="Browserprobe Veranstaltung")
    expect(record.get_by_text("Test-Anmeldungen: 1")).to_be_visible()
    expect(entry.get_by_text("Test-Anmeldungen: 1")).to_have_count(0)
    assert_layout(citizen)
    entry.get_by_role("button", name="Teilnahme zurücknehmen").click()
    expect(entry.get_by_role("button", name="Teilnehmen", exact=True)).to_be_visible()
    admin.reload()
    expect(record.get_by_text("Test-Anmeldungen: 0")).to_be_visible()
    record.get_by_text("Eintrag bearbeiten", exact=True).click()
    record.get_by_label("Titel").fill("Browserprobe Veranstaltung geändert")
    record.get_by_role("button", name="Änderungen speichern").click()
    citizen.reload()
    expect(entry.get_by_role("heading", name="Browserprobe Veranstaltung geändert")).to_be_visible()
    record.get_by_role("button", name="Archivieren", exact=True).click()
    citizen.reload()
    expect(entry).to_have_count(0)
    record.get_by_role("button", name="Wieder veröffentlichen").click()
    citizen.reload()
    expect(entry).to_have_count(1)
    admin.goto(origin + "/shops")
    admin.get_by_text("Neuen Eintrag anlegen", exact=True).click()
    form = admin.get_by_role("button", name="Eintrag veröffentlichen", exact=True).locator("..")
    form.get_by_label("Titel").fill("Browserprobe Geschäft")
    form.get_by_label("Standort").fill("A003")
    form.get_by_role("button", name="Eintrag veröffentlichen").click()
    citizen.goto(origin + "/shops?q=Browserprobe")
    expect(citizen.get_by_role("heading", name="Browserprobe Geschäft")).to_be_visible()
    assert_layout(citizen)
    assert_layout(admin)
    print("Chromium desktop/mobile: Event-Verwaltung, private Teilnahme, Archiv und Geschäft bestätigt.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("--chromium")
    args = parser.parse_args()
    args.origin = args.origin.rstrip("/")
    origin = urlsplit(args.origin)
    if (origin.scheme != "http" or origin.hostname != "127.0.0.1" or not origin.port
            or origin.netloc != f"127.0.0.1:{origin.port}" or origin.path or origin.query or origin.fragment):
        parser.error("Use a local synthetic Roth Vegas instance, e.g. http://127.0.0.1:8080")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, args=["--no-sandbox"])
        smoke(browser, args.origin)
        browser.close()
