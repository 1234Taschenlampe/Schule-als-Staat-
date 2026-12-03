import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = new URL('../../', import.meta.url);

export function testBundle() {
  const tmp = mkdtempSync(join(tmpdir(), 'sas-sale-client-'));
  try {
    mkdirSync(join(tmp,'scripts'));
    for (const path of ['app.js','index.html','shop-management.js','scripts/build-static.sh','scripts/build-worker.mjs']) {
      cpSync(new URL(path,root), join(tmp,path));
    }
    const patch = new URL('staging/issue-59/client/portal.patch',root).pathname;
    execFileSync('git',['apply','--check',patch],{cwd:tmp});
    execFileSync('git',['apply',patch],{cwd:tmp});
    return tmp;
  } catch (error) {
    rmSync(tmp,{recursive:true,force:true});
    throw error;
  }
}
