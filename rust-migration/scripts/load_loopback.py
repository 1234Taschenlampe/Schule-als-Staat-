"""Reproducible load check against the isolated loopback Rust adapter only."""
import argparse
import concurrent.futures
import html.parser
import http.client
import statistics
import time
import urllib.parse


class Hidden(html.parser.HTMLParser):
    def __init__(self, body):
        super().__init__()
        self.fields = {}
        self.feed(body)

    def handle_starttag(self, tag, attrs):
        obj = dict(attrs)
        if tag == 'input' and obj.get('type') == 'hidden':
            self.fields[obj['name']] = obj['value']


def request(conn, method, path, cookie=None, fields=None):
    headers = {'Connection': 'keep-alive'}
    if cookie:
        headers['Cookie'] = cookie
    payload = None
    if fields is not None:
        payload = urllib.parse.urlencode(fields)
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
    begun = time.perf_counter()
    conn.request(method, path, payload, headers)
    response = conn.getresponse()
    content = response.read().decode('utf-8')
    return response.status, response.getheader('Set-Cookie'), content, time.perf_counter() - begun


def load_user(args):
    port, i = args
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=15)
    try:
        s1, cookie1, page, t1 = request(conn, 'GET', '/')
        assert s1 == 200 and cookie1
        csrf = Hidden(page).fields['csrf']
        s2, cookie2, _, t2 = request(conn, 'POST', '/login', cookie1.split(';')[0],
                                      {'csrf': csrf, 'login': f'test-{i:04d}', 'password': 'nur-lokal'})
        assert s2 == 303 and cookie2 and cookie2 != cookie1
        s3, _, id_page, t3 = request(conn, 'GET', '/id', cookie2.split(';')[0])
        assert s3 == 200 and f'TEST-{i:04d}' in id_page
        return [t1, t2, t3]
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8080)
    parser.add_argument('--parallel', type=int, default=32, choices=range(1, 65))
    args = parser.parse_args()
    conn = http.client.HTTPConnection('127.0.0.1', args.port, timeout=15)
    samples = []
    start = time.perf_counter()
    for _ in range(27):
        status, _, text, sample = request(conn, 'GET', '/healthz')
        assert status == 200 and text == 'roth-local: synthetic loopback only'
        samples.append(sample)
    conn.close()
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.parallel) as workers:
        for measurements in workers.map(load_user, ((args.port, i) for i in range(1, 992))):
            samples.extend(measurements)
    elapsed = time.perf_counter() - start
    assert len(samples) == 3000
    p95 = sorted(samples)[int(0.95 * len(samples)) - 1]
    print(f'users=991 requests={len(samples)} errors=0 parallel={args.parallel} '
          f'wall={elapsed:.3f}s p50={statistics.median(samples)*1000:.2f}ms p95={p95*1000:.2f}ms')


if __name__ == '__main__':
    main()
