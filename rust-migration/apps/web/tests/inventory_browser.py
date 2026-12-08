"""Loopback Chromium smoke test for isolated shop stock."""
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
        contexts = [browser.new_context(viewport={"width": w, "height": 740}) for w in [375, 1440]]
        for ctx in contexts:
            install_local_only(ctx, base)
        cash, admin = [ctx.new_page() for ctx in contexts]
        login(cash, base, "test-kasse")
        login(admin, base, "test-admin")
        cash.goto(base + "/shop-stock")
        admin.goto(base + "/shop-stock")
        item = cash.get_by_role("article", name="Test-Brezel")
        expect(item.get_by_text("Bestand: 24 Stück")).to_be_visible()
        expect(cash.get_by_role("heading", name="Test-Holzbausatz")).to_have_count(0)
        expect(admin.get_by_role("heading", name="Test-Holzbausatz")).to_be_visible()
        item.get_by_label("Neuer Bestand für Test-Brezel").fill("28")
        item.get_by_role("button", name="Bestand speichern").click()
        expect(item.get_by_text("Bestand: 28 Stück")).to_be_visible()
        assert_layout(cash)
        admin.reload()
        expect(admin.get_by_text("Test-Brezel: 24 → 28 Stück")).to_be_visible()
        assert_layout(admin)
        browser.close()
    print("Stock Chromium: assigned fixture cashier, admin cross-shop, and audited integer count.")


if __name__ == "__main__":
    main()
