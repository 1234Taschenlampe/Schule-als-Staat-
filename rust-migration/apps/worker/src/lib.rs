#![forbid(unsafe_code)]

// The edge build is deliberately not a replacement for the portal. It has no secrets,
// storage bindings, authorization adapter or write routes.
#[cfg(target_arch = "wasm32")]
mod edge {
    use worker::*;

    #[event(fetch)]
    async fn main(req: Request, _env: Env, _ctx: Context) -> Result<Response> {
        if req.method() == Method::Get && req.path() == "/healthz" {
            return Response::ok("roth-edge: isolated build; no backend configured");
        }
        Response::error("Isolierter Build, kein Produktionsportal", 404)
    }
}
