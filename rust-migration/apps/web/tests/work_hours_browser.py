"""Fresh loopback-native test of the separate synthetic work hours module."""

import argparse
from urllib.parse import urlsplit

from local_browser import assert_layout, decode_qr, install_local_only, login
from playwright.sync_api import expect, sync_playwright


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("base")
    parser.add_argument("--chromium", required=True)
    args = parser.parse_args()
    base = args.base.rstrip("/")
    url = urlsplit(base)
    if (url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port
            or url.netloc != f"127.0.0.1:{url.port}" or url.path or url.query or url.fragment):
        parser.error("Use a local synthetic Roth Vegas instance, e.g. http://127.0.0.1:8080")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=args.chromium,
            args=["--disable-background-networking", "--no-proxy-server"],
        )
        pages = []
        for width, user in [
            (375, "test-0001"),
            (375, "test-0002"),
            (1280, "test-operator"),
            (1280, "test-admin"),
            (1280, "test-kasse"),
        ]:
            context = browser.new_context(viewport={"width": width, "height": 740})
            install_local_only(context, base)
            page = context.new_page()
            login(page, base, user)
            pages.append(page)
        citizen, peer, operator, admin, cashier = pages
        for page in [citizen, peer, operator, admin]:
            page.goto(base + "/hours")
            assert_layout(page)
        assert cashier.goto(base + "/hours").status == 403
        assert citizen.get_by_role("button", name="Scan bestätigen").count() == 0
        assert operator.get_by_role("button", name="5 Stunden weiter").count() == 0
        code = citizen.locator("#work-code").inner_text()
        assert code.startswith("SAS-TEST-WORK:")
        assert code != peer.locator("#work-code").inner_text()
        svg = citizen.get_by_role("img", name="QR-Code des Test-Arbeitsausweises")
        decode_qr(svg, code, "work-hours")
        scan = operator.get_by_label("QR-Inhalt des Test-Arbeitsausweises")
        for message in ["Test-Arbeitsbeginn gespeichert.", "Erneuter Scan zu früh."]:
            scan.fill(code)
            operator.get_by_role("button", name="Scan bestätigen").click()
            expect(operator.get_by_text(message, exact=True)).to_be_visible()
        admin.get_by_role("button", name="5 Stunden weiter").click()
        scan.fill(code)
        operator.get_by_role("button", name="Scan bestätigen").click()
        expect(operator.get_by_role("status")).to_have_text("Test-Arbeitsende gespeichert.")
        citizen.reload()
        expect(citizen.locator("#work-code")).to_have_text(code)
        expect(citizen.get_by_text("Erfüllte Tage: 1 von 5")).to_be_visible()
        expect(citizen.get_by_text("5 Std. 0 Min. / 5 Std. · Erfüllt", exact=True)).to_have_count(1)
        peer.reload()
        expect(peer.get_by_text("Erfüllte Tage: 0 von 5")).to_be_visible()
        print("Work hours E2E: separate accounts, stable QR, start/stop, cooldown, daily minimum, role scoping.")
        browser.close()


if __name__ == "__main__":
    main()
