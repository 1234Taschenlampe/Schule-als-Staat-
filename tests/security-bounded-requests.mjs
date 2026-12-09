import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {boundedText} from '../staging/acceptance-20261209/functions/_shared/body.js';

function request(parts, headers={}) {
  const stream=new ReadableStream({start(controller){
    for(const part of parts) controller.enqueue(typeof part==='string'?new TextEncoder().encode(part):part);
    controller.close();
  }});
  return new Request('https://example.invalid',{method:'POST',headers,body:stream,duplex:'half'});
}
test('byte cap includes multibyte and streamed input without content-length',async()=>{
  assert.equal(await boundedText(request(['ü','ab']),4),'üab');
  assert.equal(await boundedText(request(['ü','ab']),3),null);
  assert.equal(await boundedText(request(['1234','5']),4),null);
  assert.equal(await boundedText(request(['1234']),4),'1234');
});
test('rejects excessive declared length and invalid UTF-8',async()=>{
  assert.equal(await boundedText(request(['x'],{'content-length':'100'}),4),null);
  await assert.rejects(boundedText(request([new Uint8Array([0xff])]),4));
});
test('all staged handlers use the shared byte cap rather than unbounded request parsing',()=>{
  for (const slug of ['visa-request','visa-create-checkout','visa-mail-bridge','visa-gmail-dispatch','visa-stripe-webhook']){
    const source=readFileSync(new URL('../staging/acceptance-20261209/functions/'+slug+'/index.ts',import.meta.url),'utf8');
    assert.match(source,/boundedText\((?:request|req),\s*\d+\)/,slug);
    assert.doesNotMatch(source,/\b(?:request|req)\.(?:json|text|arrayBuffer|formData)\(/,slug);
  }
});
