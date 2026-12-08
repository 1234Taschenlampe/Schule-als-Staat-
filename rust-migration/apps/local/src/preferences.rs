//! Own-account visual customization for synthetic test IDs, mirroring legacy features.js.
use super::{App, actor, denied, fail, page, web};
use axum::{
    Form,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
};
use roth_bank::{Actor, Role};
use serde::Deserialize;
use std::fmt::Write as _;

const PRESETS: [(&str, &str, [u8; 3]); 4] = [
    ("classic", "Klassisch", [240, 247, 241]),
    ("blue", "Blau", [34, 76, 128]),
    ("forest", "Grün", [30, 94, 62]),
    ("mono", "Monochrom", [54, 59, 61]),
];

#[derive(Default, Clone, Copy)]
pub(super) enum CardDesign {
    #[default]
    Classic,
    Blue,
    Forest,
    Mono,
    Custom([u8; 3]),
}

impl CardDesign {
    fn parse(name: &str, color: Option<&str>) -> Option<Self> {
        Some(match name {
            "classic" => Self::Classic,
            "blue" => Self::Blue,
            "forest" => Self::Forest,
            "mono" => Self::Mono,
            "custom" => {
                let hex = color?.strip_prefix('#')?;
                if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                let s = |i| u8::from_str_radix(&hex[i..i + 2], 16).ok();
                Self::Custom([s(0)?, s(2)?, s(4)?])
            }
            _ => return None,
        })
    }

    fn details(self) -> (&'static str, [u8; 3]) {
        let i = match self {
            Self::Classic => 0,
            Self::Blue => 1,
            Self::Forest => 2,
            Self::Mono => 3,
            Self::Custom(rgb) => return ("custom", rgb),
        };
        (PRESETS[i].0, PRESETS[i].2)
    }
}

fn hex(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

fn foreground(rgb: [u8; 3]) -> &'static str {
    let c = rgb.map(|channel| {
        let value = f64::from(channel) / 255.0;
        if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    });
    let luminance = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if luminance > 0.179 {
        "#000000"
    } else {
        "#ffffff"
    }
}

fn render(user: Actor, design: CardDesign, csrf: &str) -> Response {
    let (active, rgb) = design.details();
    // Only canonical hex strings derived from typed RGB reach SVG presentation attributes.
    let mut body = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="88" viewBox="0 0 300 88" aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMid slice"><rect width="300" height="88" rx="8" fill="{}"/><text x="150" y="52" text-anchor="middle" fill="{}" font-size="21">ROTH VEGAS · TESTAUSWEIS</text></svg><dl class="details"><div><dt>SAS-Nummer</dt><dd>{:05}</dd></div><div><dt>Bürgerkennung</dt><dd>TEST-{:04}</dd></div></dl><p class="help">Kein amtlicher Ausweis. Eine Prüfung gedruckter QR-Ausweise ist hier noch nicht verfügbar.</p>"#,
        hex(rgb),
        foreground(rgb),
        50_000 + user.account,
        user.account
    );
    if user.role == Role::Citizen {
        let default_color = if active == "custom" {
            hex(rgb)
        } else {
            "#4c8c69".into()
        };
        write!(
            body,
            r#"<h2>Ausweisdesign</h2><p>Nur dein Design ändert sich. SAS-Nummer und Bürgerkennung bleiben unverändert. Die Auswahl gilt in dieser lokalen Vorschau bis zum Programmende.</p><form method="post" action="/id"><input type="hidden" name="csrf" value="{csrf}"><label for="card-design">Design</label><select name="design" id="card-design">"#
        )
        .expect("String writes cannot fail");
        for (code, label) in PRESETS
            .iter()
            .map(|&(code, label, _)| (code, label))
            .chain(std::iter::once(("custom", "Eigene Farbe")))
        {
            let selected = if active == code { " selected" } else { "" };
            write!(body, r#"<option value="{code}"{selected}>{label}</option>"#)
                .expect("String writes cannot fail");
        }
        write!(
            body,
            r#"</select><label for="card-color">Eigene Farbe (nur für „Eigene Farbe“)</label><input id="card-color" type="color" name="color" value="{default_color}"><button type="submit">Ausweisdesign speichern</button></form>"#
        )
        .expect("String writes cannot fail");
    }
    page(web::feature_page("Bürgerausweis", "/id", &body))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    csrf: String,
    design: String,
    color: Option<String>,
}

pub(super) async fn view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, session, user)) = actor(&app, &headers, None) else {
        return denied();
    };
    let design = app
        .memory
        .lock()
        .unwrap()
        .card_designs
        .get(&user.account)
        .copied()
        .unwrap_or_default();
    render(user, design, &session.csrf)
}

pub(super) async fn save(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<Input>,
) -> Response {
    let Some((_, _, user)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    if user.role != Role::Citizen {
        return denied();
    }
    let Some(design) = CardDesign::parse(&input.design, input.color.as_deref()) else {
        return fail(
            StatusCode::BAD_REQUEST,
            "Dieses Ausweisdesign ist nicht verfügbar.",
        );
    };
    app.memory
        .lock()
        .unwrap()
        .card_designs
        .insert(user.account, design);
    Redirect::to("/id").into_response()
}
