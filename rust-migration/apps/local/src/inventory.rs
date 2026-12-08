//! Isolated stock counts for fixed test articles; no sales or real shop data.
use super::{App, actor, denied, fail, page};
use axum::{
    Form, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use roth_bank::{Actor, Role};
use serde::Deserialize;
use std::fmt::Write as _;

const MAX_QUANTITY: u32 = 1_000_000;
const MAX_MOVEMENTS: usize = 1_000;

struct Product {
    id: u32,
    shop: u32,
    name: &'static str,
    quantity: u32,
    revision: u32,
}

struct Movement {
    product: u32,
    from: u32,
    to: u32,
}

pub(super) struct Inventory {
    products: [Product; 3],
    movements: Vec<Movement>,
}

impl Default for Inventory {
    fn default() -> Self {
        Self {
            products: [
                Product {
                    id: 1,
                    shop: 1,
                    name: "Test-Brezel",
                    quantity: 24,
                    revision: 0,
                },
                Product {
                    id: 2,
                    shop: 1,
                    name: "Test-Brötchen",
                    quantity: 12,
                    revision: 0,
                },
                Product {
                    id: 3,
                    shop: 2,
                    name: "Test-Holzbausatz",
                    quantity: 6,
                    revision: 0,
                },
            ],
            movements: Vec::new(),
        }
    }
}

fn may_manage(user: Actor, shop: u32) -> bool {
    user.role == Role::Admin || (user.role == Role::Cashier && user.account == 992 && shop == 1)
}

#[derive(Deserialize)]
struct Change {
    csrf: String,
    id: u32,
    quantity: String,
    revision: u32,
}

pub(super) fn routes() -> Router<App> {
    Router::new().route("/shop-stock", get(view).post(adjust))
}

async fn view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, session, user)) =
        actor(&app, &headers, None).filter(|(_, _, a)| may_manage(*a, 1))
    else {
        return denied();
    };
    let Ok(inventory) = app.inventory.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Testbestand nicht verfügbar.",
        );
    };
    let mut body = String::from(
        r#"<p>Nur fest vorgegebene Testartikel. Änderungen korrigieren Stückzahlen, lösen aber weder Verkäufe noch Buchungen aus.</p><p><a href="/shops">Zum Test-Geschäftsverzeichnis</a></p>"#,
    );
    for (shop, name) in [(1, "Test-Bäckerei"), (2, "Demo-Werkstatt")] {
        if !may_manage(user, shop) {
            continue;
        }
        write!(body, "<section><h2>{name}</h2>").expect("write string");
        for product in inventory.products.iter().filter(|p| p.shop == shop) {
            let Product {
                id,
                name,
                quantity,
                revision,
                ..
            } = product;
            write!(body, r#"<article aria-labelledby="stock-item-{id}"><h3 id="stock-item-{id}">{name}</h3><p>Bestand: {quantity} Stück</p><form method="post" action="/shop-stock"><input type="hidden" name="csrf" value="{}"><input type="hidden" name="id" value="{id}"><input type="hidden" name="revision" value="{revision}"><label for="stock-qty-{id}">Neuer Bestand für {name}</label><input id="stock-qty-{id}" name="quantity" type="number" min="0" max="{MAX_QUANTITY}" step="1" value="{quantity}" required><button type="submit">Bestand speichern</button></form></article>"#, session.csrf).expect("write string");
        }
        body.push_str("</section>");
    }
    body.push_str("<h2>Letzte Bestandsänderungen</h2><ul>");
    let mut count = 0;
    for movement in inventory.movements.iter().rev() {
        let p = inventory
            .products
            .iter()
            .find(|p| p.id == movement.product)
            .expect("known fixture");
        if !may_manage(user, p.shop) {
            continue;
        }
        write!(
            body,
            "<li>{}: {} → {} Stück</li>",
            p.name, movement.from, movement.to
        )
        .expect("write string");
        count += 1;
        if count == 50 {
            break;
        }
    }
    if count == 0 {
        body.push_str("<li>Keine Änderungen vorhanden.</li>");
    }
    body.push_str("</ul>");
    page(roth_vegas_web::feature_page(
        "Test-Lagerbestand",
        "/areas",
        &body,
    ))
}

async fn adjust(State(app): State<App>, headers: HeaderMap, Form(input): Form<Change>) -> Response {
    let Some((_, _, user)) =
        actor(&app, &headers, Some(&input.csrf)).filter(|(_, _, a)| may_manage(*a, 1))
    else {
        return denied();
    };
    let Ok(mut inventory) = app.inventory.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Testbestand nicht verfügbar.",
        );
    };
    let Some(index) = inventory
        .products
        .iter()
        .position(|p| p.id == input.id && may_manage(user, p.shop))
    else {
        return fail(StatusCode::NOT_FOUND, "Testartikel nicht verfügbar.");
    };
    let quantity = input.quantity.as_str();
    if quantity.is_empty() || quantity.len() > 7 || !quantity.bytes().all(|b| b.is_ascii_digit()) {
        return fail(
            StatusCode::BAD_REQUEST,
            "Bitte eine ganze Stückzahl eingeben.",
        );
    }
    let Ok(quantity) = quantity.parse::<u32>() else {
        return fail(StatusCode::BAD_REQUEST, "Ungültige Stückzahl.");
    };
    if quantity > MAX_QUANTITY {
        return fail(
            StatusCode::BAD_REQUEST,
            "Stückzahl außerhalb des Testbereichs.",
        );
    }
    let product = &inventory.products[index];
    if input.revision != product.revision {
        return fail(
            StatusCode::CONFLICT,
            "Der Bestand wurde zwischenzeitlich geändert. Bitte öffne die Liste erneut.",
        );
    }
    let from = product.quantity;
    if from == quantity {
        return Redirect::to("/shop-stock").into_response();
    }
    if inventory.movements.len() >= MAX_MOVEMENTS {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Der Speicher für Teständerungen ist voll.",
        );
    }
    let product = &mut inventory.products[index];
    product.quantity = quantity;
    product.revision += 1;
    inventory.movements.push(Movement {
        product: input.id,
        from,
        to: quantity,
    });
    Redirect::to("/shop-stock").into_response()
}
