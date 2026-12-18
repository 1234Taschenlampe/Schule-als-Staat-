import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/create-test-accounts.mjs', import.meta.url));
// Never execute a legacy or changed provisioning script, even with synthetic credentials.
assert.equal(createHash('sha256').update(readFileSync(script)).digest('hex'),
  '87804a1521d879aabe6c09485d3e345a1c2b3bdc26392bbb449196070aeb3d1a');

const fakeNet = [
  "const deny = () => { process.stderr.write('UNEXPECTED_NETWORK'); process.exit(91); };",
  "global.fetch = deny;",
  "for (const name of ['http','https']) { const m = require('node:'+name); m.request=deny; m.get=deny; }",
  "require('node:net').Socket.prototype.connect = deny;",
  "require('node:tls').connect = deny;",
  "require('node:module').syncBuiltinESMExports();"
].join('\n');

for (const [label, args, env] of [
  ['no configuration', [], {}],
  ['legacy confirmation', ['--confirm-create'], {SUPABASE_SECRET_KEY:'dummy-test-only'}],
  ['configured synthetic URL', ['--confirm-create'], {SUPABASE_URL:'https://synthetic.invalid',SUPABASE_SECRET_KEY:'dummy-test-only'}],
  ['legacy help', ['--help'], {}],
  ['unexpected options', ['--help','--confirm-create','--force','; exit 0'], {SUPABASE_URL:'not-a-url'}]
]) {
  test(label, () => {
    const dir = mkdtempSync(join(tmpdir(), 'roth-offline-'));
    try {
      const preload = join(dir, 'offline.cjs');
      writeFileSync(preload, fakeNet, {flag:'wx', mode:0o600});
      const run = spawnSync(process.execPath, ['--require', preload, script, ...args], {
        cwd:dir, shell:false, env, timeout:5000, encoding:'utf8'
      });
      assert.ifError(run.error);
      assert.equal(run.status, 1);
      assert.equal(run.signal, null);
      assert.equal(run.stdout, '');
      assert.equal(run.stderr.trim(), 'Stillgelegt: Keine Testkonten angelegt. Nur die isolierte Testumgebung mit synthetischen Konten verwenden. Keine Produktivzugänge angeben.');
      assert.deepEqual(readdirSync(dir), ['offline.cjs']);
      assert.equal(readFileSync(preload,'utf8'),fakeNet);
    } finally { rmSync(dir, {recursive:true, force:true}); }
  });
}
