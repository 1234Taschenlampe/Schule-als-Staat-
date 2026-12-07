// Launches only a local workerd emulator; no binding, credential or remote call.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Miniflare } = require(process.env.MINIFLARE_DIR || 'miniflare');
const dir = path.join(__dirname, 'build');
const config = fs.readFileSync(path.join(__dirname, 'wrangler.toml'), 'utf8');
const compatibilityDate = config.match(/^compatibility_date = "([^"]+)"$/m)[1];

(async () => {
    const m = new Miniflare({
        modules: true, modulesRoot: dir, scriptPath: path.join(dir,'index.js'),
        modulesRules: [{ type: 'CompiledWasm', include: ['**/*.wasm'] }],
        compatibilityDate, host: '127.0.0.1',
    });
    try {
        const ok = await m.dispatchFetch('http://127.0.0.1/healthz');
        assert.equal(ok.status, 200);
        assert.equal(await ok.text(), 'roth-edge: isolated build; no backend configured');
        assert.equal((await m.dispatchFetch('http://127.0.0.1/')).status, 404);
        assert.equal((await m.dispatchFetch('http://127.0.0.1/healthz', { method: 'POST' })).status, 404);
        console.log('Bundled Worker in local workerd: GET /healthz 200; GET / and POST /healthz 404.');
    } finally { await m.dispose(); }
})().catch(err => { console.error(err.message); process.exitCode = 1; });
