/* NFC carries the existing payment link, never a payment or identity credential. */
(function () {
  "use strict";
  const WAIT_MS = 20_000;
  const MAX_URL_BYTES = 512;
  const paymentQuery = /^\?pay=([a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i;
  const fallback = "Nutze stattdessen den QR-Code oder Zahlungslink.";
  let pending = null;

  function supported() {
    return window.isSecureContext === true && window.location.protocol === "https:" &&
      window.top === window && typeof window.NDEFReader === "function";
  }

  function invalidTag() {
    return new DOMException("Der NFC-Tag enthält keinen Zahlungslink von Roth Vegas. " + fallback, "DataError");
  }

  function canonicalLink(value) {
    if (typeof value !== "string" || value.length > MAX_URL_BYTES ||
        !value.startsWith("https://") || /[\s\u0000-\u001f\u007f#]/.test(value)) throw invalidTag();
    let link;
    try {
      link = new URL(value);
    } catch {
      throw invalidTag();
    }
    const match = paymentQuery.exec(link.search);
    if (!match || link.protocol !== "https:" || link.origin !== window.location.origin ||
        link.pathname !== window.location.pathname || link.username || link.password ||
        !link.search.startsWith("?pay=")) throw invalidTag();
    return link.origin + link.pathname + "?pay=" + match[1].toLowerCase();
  }

  function nativeFailure(error, writing) {
    if (error?.name === "AbortError") {
      return new DOMException("NFC-Vorgang abgebrochen.", "AbortError");
    }
    if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
      return new DOMException("NFC-Zugriff nicht erlaubt. " + fallback, "NotAllowedError");
    }
    if (error?.name === "NotSupportedError") {
      return new DOMException("NFC ist auf diesem Gerät nicht verfügbar. " + fallback, "NotSupportedError");
    }
    return new DOMException(writing
      ? "Der NFC-Tag konnte nicht beschrieben werden. Nutze einen leeren, beschreibbaren NDEF-Tag oder teile den Link."
      : "Der NFC-Tag konnte nicht gelesen werden. " + fallback, "NotReadableError");
  }

  function cancel() {
    pending?.abort(new DOMException("NFC-Vorgang abgebrochen.", "AbortError"));
  }

  async function run(operation, options, maxWait = WAIT_MS) {
    if (!supported()) {
      throw new DOMException("Dieser Browser unterstützt NFC hier nicht. " + fallback, "NotSupportedError");
    }
    if (document.visibilityState !== "visible" || !navigator.userActivation?.isActive) {
      throw new DOMException("Tippe auf die NFC-Schaltfläche, um den Vorgang zu starten.", "NotAllowedError");
    }
    if (options.signal?.aborted) throw new DOMException("NFC-Vorgang abgebrochen.", "AbortError");
    if (pending) throw new DOMException("Ein NFC-Vorgang läuft bereits.", "InvalidStateError");
    let reader;
    try {
      reader = new window.NDEFReader();
    } catch (error) {
      throw nativeFailure(error, false);
    }
    const controller = new AbortController();
    const signal = controller.signal;
    pending = controller;
    const abort = () => controller.abort(new DOMException("NFC-Vorgang abgebrochen.", "AbortError"));
    const onVisibility = () => {
      if (document.visibilityState !== "visible") abort();
    };
    const stop = new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const timer = setTimeout(() => controller.abort(new DOMException(
      "Kein NFC-Tag erkannt oder Zeit abgelaufen. " + fallback, "TimeoutError")), maxWait);
    options.signal?.addEventListener("abort", abort, { once: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", abort);
    try {
      // Invoke the browser API before the first await to preserve the user gesture.
      return await Promise.race([operation(reader, signal), stop]);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", abort);
      controller.abort();
      if (pending === controller) pending = null;
    }
  }

  function readPaymentLink(options = {}) {
    return run((reader, signal) => new Promise((resolve, reject) => {
      reader.addEventListener("reading", event => {
        try {
          const records = event.message?.records;
          if (!records || records.length !== 1 || records[0].recordType !== "url") throw invalidTag();
          const data = records[0].data;
          if (!data || !data.byteLength || data.byteLength > MAX_URL_BYTES) throw invalidTag();
          const value = new TextDecoder("utf-8", { fatal: true }).decode(data);
          resolve(canonicalLink(value));
        } catch {
          reject(invalidTag());
        }
      }, { once: true, signal });
      reader.addEventListener("readingerror", () => reject(nativeFailure(null, false)), { once: true, signal });
      try {
        reader.scan({ signal }).catch(error => reject(nativeFailure(error, false)));
      } catch (error) {
        reject(nativeFailure(error, false));
      }
    }), options);
  }

  async function writePaymentLink(url, options = {}) {
    const link = canonicalLink(url);
    const remaining = Date.parse(options.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      throw new DOMException("Die Gültigkeit für diesen Zahlungslink ist nicht bestätigt oder schon abgelaufen.", "InvalidStateError");
    }
    return run(async (reader, signal) => {
      try {
        await reader.write({ records: [{ recordType: "url", data: link }] }, { signal, overwrite: false });
      } catch (error) {
        throw nativeFailure(error, true);
      }
    }, options, Math.min(remaining, WAIT_MS));
  }

  window.SAS_NFC = Object.freeze({ supported, readPaymentLink, writePaymentLink, cancel });
})();
