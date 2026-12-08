"""Loopback browser acceptance for legacy synthetic card design choices."""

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
    if (
        url.scheme != "http"
        or url.hostname != "127.0.0.1"
        or not url.port
        or url.netloc != f"127.0.0.1:{url.port}"
        or url.path
        or url.query
        or url.fragment
    ):
        parser.error("Use a local synthetic Roth Vegas instance, e.g. http://127.0.0.1:8080")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=args.chromium,
            args=["--disable-background-networking", "--no-proxy-server"],
        )
        for width, user, choice, color in [
            (375, "test-0001", "custom", "#aabb50"),
            (1440, "test-0002", "blue", "#224c80"),
        ]:
            context = browser.new_context(viewport={"width": width, "height": 740})
            install_local_only(context, base)
            page = context.new_page()
            login(page, base, user)
            page.goto(base + "/id")
            select = page.get_by_label("Design", exact=True)
            expect(select).to_have_value("classic")
            select.select_option(choice)
            if choice == "custom":
                page.get_by_label("Eigene Farbe (nur für „Eigene Farbe“)", exact=True).fill(color)
            page.get_by_role("button", name="Ausweisdesign speichern").click()
            expect(select).to_have_value(choice)
            expect(page.locator("main svg rect")).to_have_attribute("fill", color)
            expect(page.get_by_text("SAS-Nummer", exact=True)).to_be_visible()
            assert_layout(page)
            context.close()
        browser.close()
    print("Card design Chromium desktop/mobile: own account applies preset and custom color.")


if __name__ == "__main__":
    main()
