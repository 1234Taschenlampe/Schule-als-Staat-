import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const css = read('mobile-ui.css').split('/* Roth Vegas premium interface')[1];
const app = read('app.js');
const html = read('index.html');

test('premium tokens, source syntax and cache revision are present', () => {
  assert.ok(css);
  for (const token of ['--rv-fast','--rv-normal','--rv-enter','--rv-ease','--rv-focus']) assert.ok(css.includes(token));
  assert.match(html, /mobile-ui\.css\?v=20261219-premium/);
  assert.match(html, /app\.js\?v=20261219-premium/);
  new vm.Script(app);
  assert.match(read('scripts/build-static.sh'), /mobile-ui\.css/);
  assert.match(read('scripts/build-worker.mjs'), /"mobile-ui\.css"/);
  assert.match(read('scripts/deploy-worker-safe.mjs'), /"mobile-ui\.css"/);
});

test('navigation motion is restricted to changed pages, after render and authorization', () => {
  const navigate = app.slice(app.indexOf('async function navigate(id)'), app.indexOf('function tutorialOptions()'));
  assert.ok(navigate.indexOf('if(!allowed(id))return') < navigate.indexOf('var pageChanged=state.page!==id'));
  assert.ok(navigate.indexOf('await stopScanner()') < navigate.indexOf('render();'));
  assert.match(navigate, /if\(pageChanged\)main\.classList\.add\("rv-page-enter"\);main\.focus/);
  assert.equal(app.match(/classList\.add\("rv-page-enter"\)/g)?.length, 1);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*\.rv-page-enter \{ animation:/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:none/);
  assert.match(css, /\.sas-flag-fabric \{ animation:none; will-change:auto; \}/);
});

function luminance(hex) {
  const values = hex.replace('#','').match(/../g).map(v => parseInt(v,16)/255)
    .map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
  return values[0]*.2126 + values[1]*.7152 + values[2]*.0722;
}
function contrast(a,b){const x=luminance(a), y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
test('core text and primary-action palette meet 4.5:1', () => {
  for(const [a,b] of [['#202724','#ffffff'],['#52615a','#ffffff'],['#52615a','#f8f9f8'],['#ffffff','#194d38'],['#194d38','#e7efe9'],['#196441','#ffffff']]){
    assert.ok(contrast(a,b)>=4.5, a+' on '+b);
  }
});

test('guidelines bind product design to existing safety and release checks', () => {
  assert.match(read('AGENTS.md'), /DESIGN\.md/);
  assert.match(read('DESIGN.md'), /RLS\/RPCs/);
  assert.match(read('DESIGN.md'), /ROTH_VEGAS_RELEASE\.md/);
});
