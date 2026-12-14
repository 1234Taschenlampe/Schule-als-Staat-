(function () {
  "use strict";
  const operations = { cash: "record_cash_sale_idempotent", shop: "shop_checkout_idempotent" };
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const pending = new Set();
  const prefix = "sas:pending-sale:v2:";
  const unavailable = () => Error("Diese Ansicht kann Buchungen nicht sicher zwischenspeichern. Es wird nichts gesendet.");
  const mismatch = () => Error("Eine Buchung ist noch ungeklärt. Wiederhole sie mit den ursprünglichen Angaben.");
  function key(actor, lane) {
    if (!uuid.test(actor) || !Object.hasOwn(operations, lane)) throw unavailable();
    return prefix + actor + ":" + lane;
  }
  function save(k, data) {
    try {
      sessionStorage.setItem(k, JSON.stringify(data));
    } catch (_) { throw unavailable(); }
  }
  function read(k) {
    try {
      const raw = sessionStorage.getItem(k);
      if (raw === null) return null;
      const data = JSON.parse(raw);
      if (!data || !uuid.test(data.id) || !/^[a-f0-9]{64}$/.test(data.hash)) throw Error();
      if (data.shop) shopArgs(data.shop);
      return data;
    } catch (_) { throw unavailable(); }
  }
  function shopArgs(a) {
    if (!uuid.test(a?.p_shop_id) || !["qr", "cash"].includes(a.p_method) ||
      !Array.isArray(a.p_items) || !a.p_items.length || a.p_items.length > 60) throw Error("Ungültiger Warenkorb.");
    const ids = new Set();
    const items = a.p_items.map(item => {
      if (!uuid.test(item?.product_id) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000) throw Error("Ungültiger Artikel.");
      const id = item.product_id.toLowerCase();
      if (ids.has(id)) throw Error("Doppelter Artikel im Warenkorb.");
      ids.add(id);
      return { product_id: id, quantity: item.quantity };
    }).sort((a, b) => a.product_id < b.product_id ? -1 : a.product_id > b.product_id ? 1 : 0);
    const base={p_shop_id:a.p_shop_id.toLowerCase(),p_items:items,p_method:a.p_method};
    if(a.p_expected_gross_cents===undefined&&a.p_expected_rate_basis_points===undefined)return base;
    if(!Number.isInteger(a.p_expected_gross_cents)||a.p_expected_gross_cents<1||a.p_expected_gross_cents>1000000||!Number.isInteger(a.p_expected_rate_basis_points)||a.p_expected_rate_basis_points<0||a.p_expected_rate_basis_points>10000)throw Error("Ungültiger Endpreis.");
    return {...base,p_expected_gross_cents:a.p_expected_gross_cents,p_expected_rate_basis_points:a.p_expected_rate_basis_points};
  }
  function cashArgs(a) {
    if (!Number.isInteger(a?.p_amount_cents) || a.p_amount_cents < 1 || a.p_amount_cents > 1000000) throw Error("Ungültiger Betrag.");
    return { p_amount_cents: a.p_amount_cents, p_note: String(a.p_note ?? "").slice(0, 140) };
  }
  function clear(k) {
    try { sessionStorage.removeItem(k); } catch (_) { /* Retaining a key is safer than re-booking. */ }
  }
  function receiptOk(lane, args, receipt) {
    if (lane === "cash") return typeof receipt === "string" && uuid.test(receipt);
    return !!receipt && uuid.test(receipt.sale_id) && (args.p_expected_gross_cents===undefined||(receipt.amount_cents===args.p_expected_gross_cents&&receipt.tax_rate_basis_points===args.p_expected_rate_basis_points)) && (args.p_method === "qr" ?
      receipt.status === "pending" && uuid.test(receipt.payment_request_id) :
      receipt.status === "paid" && receipt.payment_request_id == null);
  }
  async function submit(rpc, actor, lane, args) {
    const k = key(actor, lane);
    if (pending.has(k)) throw Error("Diese Buchung wird gerade geprüft.");
    pending.add(k);
    try {
      args = lane === "shop" ? shopArgs(args) : cashArgs(args);
      const previous = read(k);
      const id = previous?.id ?? crypto.randomUUID();
      // Including the random ID prevents a reusable hash of a cash amount or note.
      const bytes = new TextEncoder().encode(JSON.stringify([id, args]));
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      if (previous && previous.hash !== hash) throw mismatch();
      if (!previous) save(k, { id, hash, ...(lane === "shop" ? {shop: args} : {}) });
      let receipt;
      try {
        const operation=lane==="shop"&&Number.isInteger(args.p_expected_gross_cents)?"shop_checkout_tax_idempotent":operations[lane];
        receipt = await rpc(operation, { ...args, p_request_id: id });
      } catch (error) {
        // Known transactional errors on the first attempt prove that attempt rolled back.
        // A first response already lost cannot be disproved by a later failure.
        if (!previous && ["P0001", "42501"].includes(error?.code)) {
          clear(k);
          throw Error(String(error.message || "Die Buchung wurde abgelehnt."));
        }
        throw Error("Die Buchung ist nicht bestätigt. Wähle „Erneut versuchen“, statt neu zu buchen.");
      }
      if (!receiptOk(lane, args, receipt)) throw Error("Der Beleg fehlt. Wähle „Erneut versuchen“, statt neu zu buchen.");
      clear(k);
      return receipt;
    } finally { pending.delete(k); }
  }
  window.SAS_SALE_RETRY = Object.freeze({
    submit,
    has: (actor, lane) => !!read(key(actor, lane)),
    shop: actor => read(key(actor, "shop"))?.shop ?? null,
  });
})();
