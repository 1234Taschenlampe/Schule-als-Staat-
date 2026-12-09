import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../sale-retry.js', import.meta.url), 'utf8');
const actor = '00000000-0000-4000-8000-000000000001';
const actor2 = '00000000-0000-4000-8000-000000000002';
const receiptId = '00000000-0000-4000-8000-000000000003';
const shopId = '00000000-0000-4000-8000-000000000005';
const productId = '00000000-0000-4000-8000-000000000006';
const cash = { p_amount_cents: 125, p_note: 'synthetische Beschreibung' };
function client(store = new Map(), writable = true) {
  const sessionStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k,v) => { if (!writable) throw Error(); store.set(k,v); },
    removeItem: k => store.delete(k),
  };
  const window = {};
  runInNewContext(src, { window, sessionStorage, crypto, TextEncoder });
  return { state: store, ...window.SAS_SALE_RETRY };
}
test('cash retry after a lost response reuses the same key even after a reload', async () => {
  const app = client(), calls = [];
  let bookings = 0;
  const remote = async (name, args) => {
    assert.equal(name, 'record_cash_sale_idempotent');
    calls.push(args.p_request_id);
    if (calls.length === 1) { bookings++; throw Error('Response lost'); }
    return receiptId;
  };
  await assert.rejects(app.submit(remote, actor, 'cash', cash), /nicht bestätigt/);
  assert.ok(app.has(actor, 'cash'));
  assert.ok(!app.has(actor2, 'cash'));
  assert.deepEqual(Object.keys(JSON.parse([...app.state.values()][0])).sort(), ['hash', 'id']);
  const reload = client(app.state);
  await assert.rejects(reload.submit(remote, actor, 'cash', {...cash, p_amount_cents: 150}), /ursprünglichen Angaben/);
  assert.equal(await reload.submit(remote, actor, 'cash', cash), receiptId);
  assert.deepEqual(calls, [calls[0], calls[0]]);
  assert.equal(bookings, 1);
  assert.equal(reload.has(actor, 'cash'), false);
});
test('a malformed success and later server denial cannot discard a pending booking', async () => {
  const app = client(), keys = [];
  await assert.rejects(app.submit(async (_,args) => {keys.push(args.p_request_id); return null;}, actor, 'cash', cash), /Beleg fehlt/);
  await assert.rejects(app.submit(async (_,args) => {keys.push(args.p_request_id); throw {code:'42501'};}, actor, 'cash', cash), /nicht bestätigt/);
  assert.ok(app.has(actor, 'cash'));
  assert.deepEqual(keys, [keys[0], keys[0]]);
});
test('does not write when storage is blocked and does not fall back when RPC is unavailable', async () => {
  const names = [], remote = async name => { names.push(name); throw { code:'PGRST202' }; };
  await assert.rejects(client(new Map(), false).submit(remote,actor,'cash',cash), /nichts gesendet/);
  await assert.rejects(client().submit(remote,actor,'cash',cash), /nicht bestätigt/);
  assert.deepEqual(names, ['record_cash_sale_idempotent']);
});
test('does not issue two concurrent calls; a confirmed new sale gets a new key', async () => {
  const app = client(), ids = [];
  const remote = async (_,args) => { ids.push(args.p_request_id); return receiptId; };
  const first = app.submit(remote,actor,'cash',cash);
  await assert.rejects(app.submit(remote,actor,'cash',cash), /gerade geprüft/);
  assert.equal(await first, receiptId);
  await app.submit(remote,actor,'cash',cash);
  assert.notEqual(ids[0], ids[1]);
});
test('shop QR retry preserves the original cart and payment method', async () => {
  const app = client();
  const input = {p_shop_id:shopId,p_items:[{product_id:productId,quantity:1}],p_method:'qr'};
  let attempted;
  await assert.rejects(app.submit(async (name,args) => {
    assert.equal(name,'shop_checkout_idempotent'); attempted=args.p_request_id; throw Error('timeout');
  },actor,'shop',input), /nicht bestätigt/);
  const reload = client(app.state);
  assert.deepEqual(JSON.parse(JSON.stringify(reload.shop(actor))),input);
  await assert.rejects(reload.submit(async () => assert.fail('not sent'),actor,'shop',{...input,p_method:'cash'}), /ursprünglichen Angaben/);
  const receipt = {sale_id:receiptId,payment_request_id:productId,status:'pending'};
  assert.deepEqual(await reload.submit(async (_,args) => {
    assert.equal(args.p_request_id,attempted); return receipt;
  },actor,'shop',reload.shop(actor)),receipt);
});


test('live portal loads the retry helper before payment handlers and does not fall back to legacy writes', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const shop = readFileSync(new URL('../shop-management.js', import.meta.url), 'utf8');
  assert.ok(html.indexOf('sale-retry.js') >= 0 && html.indexOf('sale-retry.js') < html.indexOf('shop-management.js'));
  assert.ok(html.indexOf('sale-retry.js') < html.indexOf('app.js'));
  assert.ok(app.includes('SAS_SALE_RETRY.submit(rpc,state.user.id,"cash"'));
  assert.ok(shop.includes('SAS_SALE_RETRY.submit(rpc,actor,"shop"'));
  assert.ok(shop.includes('checkout(unresolved.p_method,unresolved)'));
  assert.doesNotMatch(app, /rpc\("record_cash_sale"/);
  assert.doesNotMatch(shop, /rpc\("shop_checkout"/);
});
