"""Browser E2E for local, synthetic room reservations (Chromium required).

  python apps/web/tests/rooms_browser.py http://127.0.0.1:8080 --chromium /tmp/chromium
"""

import argparse
from urllib.parse import urlsplit

from local_browser import assert_layout, install_local_only, login
from playwright.sync_api import expect, sync_playwright


def smoke(browser, origin):
    desktop = browser.new_context(viewport={"width": 1200, "height": 900})
    mobile = browser.new_context(
        viewport={"width": 375, "height": 760}, is_mobile=True, has_touch=True
    )
    other_mobile = browser.new_context(
        viewport={"width": 375, "height": 760}, is_mobile=True, has_touch=True
    )
    for context in (desktop, mobile, other_mobile):
        install_local_only(context, origin)
    admin = desktop.new_page()
    citizen = mobile.new_page()
    other = other_mobile.new_page()
    login(admin, origin, "test-admin")
    login(citizen, origin, "test-0001")
    login(other, origin, "test-0002")
    citizen.goto(origin + "/areas")
    citizen.get_by_role("link", name="Raumreservierungen").click()
    expect(citizen.get_by_role("heading", name="Raumreservierungen")).to_be_visible()

    def book(page, purpose, start, end):
        page.get_by_label("Raum", exact=True).select_option("A003")
        page.get_by_label("Beginn (deutsche Ortszeit)").fill(start)
        page.get_by_label("Ende (deutsche Ortszeit)").fill(end)
        page.get_by_label("Zweck").fill(purpose)
        page.get_by_role("button", name="Reservierung beantragen").click()

    purpose = "Testbuchung Browser eins"
    book(citizen, purpose, "2099-12-01T10:00", "2099-12-01T12:00")
    first = citizen.get_by_role("article").filter(has_text=purpose)
    expect(first.get_by_text("Angefragt", exact=True)).to_be_visible()
    other.goto(origin + "/rooms")
    expect(other.get_by_text(purpose)).to_have_count(0)
    book(other, "Testbuchung Browser zwei", "2099-12-01T11:00", "2099-12-01T12:00")
    admin.goto(origin + "/rooms")
    admin_first = admin.get_by_role("article").filter(has_text=purpose)
    admin_first.get_by_role("button", name="Genehmigen").click()
    citizen.reload()
    expect(first.get_by_text("Genehmigt", exact=True)).to_be_visible()
    expect(first.get_by_role("button", name="Antrag zurückziehen")).to_have_count(0)
    other.reload()
    expect(other.get_by_text(purpose)).to_be_visible()
    second = admin.get_by_role("article").filter(has_text="Testbuchung Browser zwei")
    second.get_by_role("button", name="Genehmigen").click()
    expect(admin.get_by_text("Der Raum ist in diesem Zeitraum bereits belegt.")).to_be_visible()
    admin.goto(origin + "/rooms")
    second.get_by_role("button", name="Ablehnen").click()
    other.reload()
    expect(other.get_by_text("Abgelehnt", exact=True)).to_be_visible()
    citizen.reload()
    expect(citizen.get_by_text("Testbuchung Browser zwei")).to_have_count(0)
    book(citizen, "Zurückzuziehende Testbuchung", "2099-12-01T14:00", "2099-12-01T15:00")
    withdraw = citizen.get_by_role("article").filter(has_text="Zurückzuziehende Testbuchung")
    withdraw.get_by_role("button", name="Antrag zurückziehen").click()
    expect(withdraw).to_have_count(0)
    assert_layout(admin)
    assert_layout(citizen)
    assert_layout(other)
    print("Chromium desktop/mobile: Antrag, private Sichtbarkeit, Genehmigung, Konflikt, Ablehnung, Rückzug bestätigt.")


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
