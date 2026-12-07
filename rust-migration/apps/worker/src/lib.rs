#![forbid(unsafe_code)]

// The edge build is deliberately not a replacement for the portal. It has no secrets,
// storage bindings, authorization adapter or write routes.
#[cfg(target_arch = "wasm32")]
mod edge {
    use worker::wasm_bindgen;
    use worker::wasm_bindgen::prelude::*;
    use worker::worker_sys::web_sys;
    use worker::{FromRequest, IntoResponse, Method, Request, Response};

    // The health-only service needs no async bindings. Expose a synchronous response
    // using the same generated Worker fetch entrypoint; no custom JS business logic.
    #[wasm_bindgen]
    pub fn fetch(raw: web_sys::Request) -> Result<web_sys::Response, JsValue> {
        let req = Request::from_raw(raw).map_err(|_| JsValue::from_str("invalid request"))?;
        let response = if req.method() == Method::Get && req.path() == "/healthz" {
            Response::ok("roth-edge: isolated build; no backend configured")
        } else {
            Response::error("Isolierter Build, kein Produktionsportal", 404)
        };
        response
            .map_err(|_| JsValue::from_str("response unavailable"))?
            .into_raw()
            .map_err(|_| JsValue::from_str("response unavailable"))
    }
}
