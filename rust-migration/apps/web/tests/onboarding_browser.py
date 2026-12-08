"""Loopback Chromium test for opt-in role-based onboarding."""

import argparse
from urllib.parse import urlsplit

from local_browser import assert_layout, install_local_only, login
from playwright.sync_api import expect, sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("--chromium", required=True)
    args = parser.parse_args()
    base = args.origin.rstrip("/")
    url = urlsplit(base)
    if (url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port
            or url.netloc != f"127.0.0.1:{url.port}" or url.path or url.query or url.fragment):
        parser.error("Use a local synthetic Roth Vegas instance, e.g. http://127.0.0.1:8080")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=args.chromium,
            args=["--disable-background-networking", "--no-proxy-server"],
        )
        for width, user, count, second in [
            (375, "test-0001", 6, "Dein Bürgerausweis"),
            (1440, "test-admin", 5, "Administration"),
        ]:
            context = browser.new_context(viewport={"width": width, "height": 740})
            install_local_only(context, base)
            page = context.new_page()
            login(page, base, user)
            page.get_by_role("link", name="Profil").click()
            page.get_by_role("link", name="Rundgang", exact=True).click()
            expect(page.get_by_text(f"Schritt 1 von {count}", exact=True).first).to_be_visible()
            assert_layout(page)
            page.get_by_role("button", name="Weiter").click()
            expect(page.get_by_role("heading", name=second, exact=True)).to_be_visible()
            page.get_by_role("link", name="Später").click()
            page.goto(base + "/guide")
            expect(page.get_by_role("heading", name=second, exact=True)).to_be_visible()
            for _ in range(2, count):
                page.get_by_role("button", name="Weiter").click()
            page.get_by_role("button", name="Abschließen").click()
            expect(page.get_by_role("heading", name="Rundgang abgeschlossen")).to_be_visible()
            page.goto(base + "/profile")
            page.get_by_role("button", name="Abmelden").click()
            login(page, base, user)
            page.goto(base + "/guide")
            expect(page.get_by_role("heading", name="Rundgang abgeschlossen")).to_be_visible()
            page.get_by_role("link", name="Rundgang erneut ansehen").click()
            expect(page.get_by_role("link", name="Weiter")).to_be_visible()
            page.goto(base + "/guide")
            expect(page.get_by_role("heading", name="Rundgang abgeschlossen")).to_be_visible()
            context.close()
        browser.close()
    print("Onboarding Chromium desktop/mobile: resume, completion after relogin and optional replay.")


if __name__ == "__main__":
    main()
