"""Smoke-test predefined social snapshots against three launches of a local binary."""

import os, re, socket, subprocess, sys, tempfile, time
from pathlib import Path
from http.cookiejar import CookieJar
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPCookieProcessor

if len(sys.argv) != 2:
    raise SystemExit("usage: python3 check_social_restart.py /path/to/roth-local")
binary = Path(sys.argv[1]).resolve(strict=True)
with tempfile.TemporaryDirectory() as dir:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    env = dict(os.environ, ROTH_LOCAL_PORT=str(port), ROTH_SOCIAL_SNAPSHOT_DIR=dir)
    cookies = CookieJar()
    session = build_opener(HTTPCookieProcessor(cookies))
    def request(path, **form):
        return session.open(url + path, data=urlencode(form).encode() if form else None, timeout=1).read().decode()
    def csrf(html):
        return re.search(r'name="csrf" value="([^"]+)', html).group(1)
    def login(role):
        request("/login", csrf=csrf(request("/")), login=role, password="nur-lokal")
    marker = "<h3>Testbeitrag: Projekttagebuch</h3>"
    def start():
        process = subprocess.Popen([str(binary)], env=env, stdout=subprocess.DEVNULL)
        for _ in range(50):
            try:
                request("/healthz")
                return process
            except URLError:
                time.sleep(.05)
        process.terminate()
        process.wait(timeout=5)
        raise RuntimeError("local server not reachable")
    process = start()
    try:
        login("test-admin")
        draft = request("/blog", csrf=csrf(request("/blog")), action="create", kind="draft", fixture="example")
        assert marker in draft
        assert marker in request("/blog")
        cookie_tokens = [c.value for c in cookies]
        assert cookie_tokens
        data = (Path(dir) / "roth-vegas-demo.json").read_text()
        assert "nur-lokal" not in data and "test-admin" not in data
        assert all(t not in data for t in cookie_tokens)
    finally:
        process.terminate()
        process.wait(timeout=5)
    process = start()
    try:
        try:
            request("/blog")
        except HTTPError as error:
            assert error.code == 403
        else:
            raise RuntimeError("session survived process restart")
        login("test-0001")
        assert marker not in request("/blog")
        session = build_opener(HTTPCookieProcessor(CookieJar()))
        login("test-admin")
        assert marker in request("/blog")
        request("/blog", csrf=csrf(request("/blog")), action="publish", id=4)
    finally:
        process.terminate()
        process.wait(timeout=5)
    process = start()
    try:
        session = build_opener(HTTPCookieProcessor(CookieJar()))
        login("test-0001")
        assert marker in request("/blog")
    finally:
        process.terminate()
        process.wait(timeout=5)
print("Local executable: draft + publish survive two real restarts; role scope and non-persisted session verified.")
