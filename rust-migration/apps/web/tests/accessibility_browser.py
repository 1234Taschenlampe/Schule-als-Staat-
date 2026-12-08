"""Loopback accessibility smoke test, requiring a local pinned axe-core script."""

import argparse
from pathlib import Path
from urllib.parse import urlsplit

from local_browser import install_local_only, login
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("--chromium", required=True)
    parser.add_argument("--axe", required=True, type=Path)
    args = parser.parse_args()
    base = args.origin.rstrip("/")
    url = urlsplit(base)
    if (url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port
            or url.netloc != f"127.0.0.1:{url.port}" or url.path or url.query or url.fragment):
        parser.error("Use a local synthetic Roth Vegas instance, e.g. http://127.0.0.1:8080")
    axe_source = args.axe.read_text(encoding="utf-8")
    cases = [
        (375, "test-0001", ["/", "/areas", "/id", "/hours", "/rooms", "/profile", "/guide"]),
        (1280, "test-admin", ["/", "/admin", "/admin/accounts", "/admin/guest-visa", "/events", "/attendance", "/shop-stock"]),
        (375, "test-kasse", ["/cash", "/cash-sales", "/shop-stock"]),
    ]
    tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]
    failures = []
    total = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=args.chromium,
            args=["--disable-background-networking", "--no-proxy-server"],
        )
        for width, user, paths in cases:
            context = browser.new_context(viewport={"width": width, "height": 800})
            install_local_only(context, base)
            page = context.new_page()
            for index, path in enumerate(["/"] + paths):
                if index == 1:
                    login(page, base, user)
                assert page.goto(base + path).status == 200
                page.evaluate(axe_source)
                result = page.evaluate(
                    "async tags => await axe.run({runOnly: {type: 'tag', values: tags}})", tags
                )
                total += 1
                for item in result["violations"]:
                    failures.append({
                        "page": (width, "anonym" if index == 0 else user, path),
                        "rule": item["id"],
                        "targets": [node["target"] for node in item["nodes"]],
                    })
            context.close()
        browser.close()
    for failure in failures:
        print(failure)
    print(f"axe-core browser checks: {total} page/role/width combinations, {len(failures)} violations.")
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
