//! Test catalog for school places, events and private, per-account RSVPs.
use super::*;

const CAPACITY: usize = 180;

#[derive(Deserialize)]
pub(crate) struct Change {
    csrf: String,
    action: String,
    id: Option<u64>,
    title: Option<String>,
    meta: Option<String>,
    detail: Option<String>,
    start: Option<String>,
    end: Option<String>,
}

fn leap(year: u64) -> bool {
    year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400))
}

fn days(year: u64, month: usize, day: u64) -> u64 {
    let month_days = [
        31,
        28 + u64::from(leap(year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    (1970..year).map(|y| 365 + u64::from(leap(y))).sum::<u64>()
        + month_days[..month - 1].iter().sum::<u64>()
        + day
        - 1
}

// Local school time in Germany. Ambiguous/invalid clock-change minutes are rejected.
pub(crate) fn parse_utc(input: &str) -> Option<u64> {
    let bytes = input.as_bytes();
    if bytes.len() != 16
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes
            .iter()
            .enumerate()
            .any(|(i, b)| !matches!(i, 4 | 7 | 10 | 13) && !b.is_ascii_digit())
    {
        return None;
    }
    let year = input[..4].parse::<u64>().ok()?;
    let month = input[5..7].parse::<usize>().ok()?;
    let day = input[8..10].parse::<u64>().ok()?;
    let hour = input[11..13].parse::<u64>().ok()?;
    let minute = input[14..].parse::<u64>().ok()?;
    if !(2025..=2099).contains(&year) || !(1..=12).contains(&month) || hour >= 24 || minute >= 60 {
        return None;
    }
    let last = [
        31,
        28 + u64::from(leap(year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ][month - 1];
    if day == 0 || day > last {
        return None;
    }
    let last_sunday = || last - ((days(year, month, last) + 4) % 7);
    if matches!(month, 3 | 10) && day == last_sunday() && hour == 2 {
        return None;
    }
    let dst = match month {
        4..=9 => true,
        3 => day > last_sunday() || (day == last_sunday() && hour >= 3),
        10 => day < last_sunday() || (day == last_sunday() && hour < 2),
        _ => false,
    };
    Some(
        days(year, month, day) * 86_400 + hour * 3600 + minute * 60
            - (if dst { 7200 } else { 3600 }),
    )
}

pub(crate) fn german_date(input: &str) -> String {
    format!(
        "{}.{}.{} · {} Uhr",
        &input[8..10],
        &input[5..7],
        &input[..4],
        &input[11..]
    )
}

fn checked_text(value: Option<&str>, min: usize, max: usize, multiline: bool) -> Option<String> {
    let value = value.unwrap_or_default().trim();
    let count = value.chars().count();
    if (min..=max).contains(&count)
        && !value
            .chars()
            .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')))
    {
        Some(value.to_owned())
    } else {
        None
    }
}

fn form_open(body: &mut String, kind: CatalogKind, action: &str, csrf: &str, id: Option<u64>) {
    write!(body, r#"<form method="post" action="{}"><input type="hidden" name="csrf" value="{}"><input type="hidden" name="action" value="{action}">"#, kind.path(), escape(csrf)).unwrap();
    if let Some(id) = id {
        write!(body, r#"<input type="hidden" name="id" value="{id}">"#).unwrap();
    }
}

fn button(body: &mut String, entry: &Listing, action: &str, csrf: &str, label: &str) {
    form_open(body, entry.kind, action, csrf, Some(entry.id));
    write!(body, r#"<button type="submit">{label}</button></form>"#).unwrap();
}

fn entry_form(body: &mut String, kind: CatalogKind, csrf: &str, entry: Option<&Listing>) {
    let id = entry.map(|e| e.id);
    let id_suffix = id.map_or_else(|| "new".into(), |id| id.to_string());
    form_open(
        body,
        kind,
        if id.is_some() { "edit" } else { "create" },
        csrf,
        id,
    );
    let field = |body: &mut String, name: &str, label: &str, value: &str, opts: &str| {
        write!(body, r#"<label for="catalog-{name}-{id_suffix}">{label}</label><input id="catalog-{name}-{id_suffix}" name="{name}" value="{}" {opts}>"#, escape(value)).unwrap();
    };
    field(
        body,
        "title",
        "Titel",
        entry.map_or("", |e| &e.title),
        r#"minlength="3" maxlength="150" required"#,
    );
    let kind_place = if kind == CatalogKind::Shop {
        "Standort"
    } else {
        "Veranstaltungsort (optional)"
    };
    let place_opts = if kind == CatalogKind::Shop {
        r#"maxlength="100" required"#
    } else {
        r#"maxlength="100""#
    };
    field(
        body,
        "meta",
        kind_place,
        entry.map_or("", |e| &e.meta),
        place_opts,
    );
    if kind == CatalogKind::Event {
        field(
            body,
            "start",
            "Beginn (deutsche Ortszeit)",
            entry.map_or("", |e| &e.start),
            r#"type="datetime-local" required"#,
        );
        field(
            body,
            "end",
            "Ende (deutsche Ortszeit)",
            entry.map_or("", |e| &e.end),
            r#"type="datetime-local" required"#,
        );
    }
    write!(body, r#"<label for="catalog-detail-{id_suffix}">Beschreibung</label><textarea id="catalog-detail-{id_suffix}" name="detail" maxlength="3000">{}</textarea><button type="submit">{}</button></form>"#,
        escape(entry.map_or("", |e| &e.detail)), if id.is_some() {"Änderungen speichern"} else {"Eintrag veröffentlichen"}).unwrap();
}

fn view(app: &App, headers: &HeaderMap, filters: Filters, kind: CatalogKind) -> Response {
    let Some((_, session, user)) = actor(app, headers, None) else {
        return denied();
    };
    let Ok(store) = app.catalog.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Katalog nicht verfügbar.",
        );
    };
    let query = filters.query();
    let q = query.to_lowercase();
    let mut body = search(kind.path(), &query, u8::MAX);
    body.push_str(r#"<p class="help">Ausschließlich erfundene Beispiele, keine Live-Daten.</p>"#);
    if user.role == Role::Admin {
        body.push_str("<details><summary>Neuen Eintrag anlegen</summary>");
        entry_form(&mut body, kind, &session.csrf, None);
        body.push_str("</details>");
    }
    let label = if kind == CatalogKind::Shop {
        "Geschäfte und Kassen"
    } else {
        "Veranstaltungen und Termine"
    };
    write!(
        body,
        r#"<section aria-labelledby="entry-heading"><h2 id="entry-heading">{label}</h2>"#
    )
    .unwrap();
    let mut entries: Vec<_> = store
        .entries
        .iter()
        .filter(|e| {
            e.kind == kind
                && (!e.archived || user.role == Role::Admin)
                && matches(&q, &[&e.title, &e.meta, &e.detail, &e.start, &e.end])
        })
        .collect();
    entries.sort_by_key(|e| (e.archived, e.starts_at, e.id));
    let current = now();
    if entries.is_empty() {
        body.push_str(r#"<p role="status">Keine passenden Testeinträge.</p>"#);
    }
    for entry in entries {
        write!(
            body,
            r#"<article class="poll" id="catalog-item-{}"><h3>{}</h3>"#,
            entry.id,
            escape(&entry.title)
        )
        .unwrap();
        if kind == CatalogKind::Event {
            write!(
                body,
                "<p><strong>{} bis {}</strong></p>",
                german_date(&entry.start),
                german_date(&entry.end)
            )
            .unwrap();
        }
        if !entry.meta.is_empty() {
            write!(body, "<p>{}</p>", escape(&entry.meta)).unwrap();
        }
        if !entry.detail.is_empty() {
            write!(body, "<p>{}</p>", escape(&entry.detail)).unwrap();
        }
        if entry.archived {
            body.push_str("<p>Archiviert · nur für Admins</p>");
        } else if kind == CatalogKind::Event {
            if entry.attendees.contains(&user.account) {
                body.push_str("<p>Du nimmst teil.</p>");
                button(
                    &mut body,
                    entry,
                    "leave",
                    &session.csrf,
                    "Teilnahme zurücknehmen",
                );
            } else if entry.starts_at > current {
                button(&mut body, entry, "join", &session.csrf, "Teilnehmen");
            } else {
                body.push_str("<p>Bereits begonnen.</p>");
            }
        }
        if user.role == Role::Admin {
            if entry.archived {
                button(
                    &mut body,
                    entry,
                    "restore",
                    &session.csrf,
                    "Wieder veröffentlichen",
                );
            } else {
                if kind == CatalogKind::Event {
                    write!(body, "<p>Test-Anmeldungen: {}</p>", entry.attendees.len()).unwrap();
                }
                body.push_str("<details><summary>Eintrag bearbeiten</summary>");
                entry_form(&mut body, kind, &session.csrf, Some(entry));
                body.push_str("</details>");
                button(&mut body, entry, "archive", &session.csrf, "Archivieren");
            }
        }
        body.push_str("</article>");
    }
    body.push_str("</section>");
    page(render(kind.title(), &body))
}

fn input_fields(
    form: &Change,
    kind: CatalogKind,
    current: u64,
    existing: Option<&Listing>,
) -> Option<Listing> {
    let title = checked_text(form.title.as_deref(), 3, 150, false)?;
    let meta = checked_text(
        form.meta.as_deref(),
        usize::from(kind == CatalogKind::Shop),
        100,
        false,
    )?;
    let detail = checked_text(form.detail.as_deref(), 0, 3000, true)?;
    let (start, end, starts_at) = if kind == CatalogKind::Event {
        let start = form.start.as_deref()?;
        let end = form.end.as_deref()?;
        let starts_at = parse_utc(start)?;
        let ends_at = parse_utc(end)?;
        if ends_at <= starts_at
            || (starts_at <= current
                && existing.is_none_or(|e| e.starts_at != starts_at || e.end != end))
        {
            return None;
        }
        (start.into(), end.into(), starts_at)
    } else {
        (String::new(), String::new(), 0)
    };
    Some(Listing {
        id: existing.map_or(0, |e| e.id),
        kind,
        title,
        meta,
        detail,
        start,
        end,
        starts_at,
        archived: false,
        attendees: BTreeSet::new(),
    })
}

fn change(app: &App, headers: &HeaderMap, kind: CatalogKind, form: Change) -> Response {
    let Some((_, _, user)) = actor(app, headers, Some(&form.csrf)) else {
        return denied();
    };
    let action = form.action.as_str();
    if matches!(action, "create" | "edit" | "archive" | "restore") && user.role != Role::Admin {
        return denied();
    }
    if !matches!(
        action,
        "create" | "edit" | "archive" | "restore" | "join" | "leave"
    ) || kind == CatalogKind::Shop && matches!(action, "join" | "leave")
    {
        return fail(StatusCode::BAD_REQUEST, "Unbekannte Aktion.");
    }
    let Ok(mut store) = app.catalog.lock() else {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Test-Katalog nicht verfügbar.",
        );
    };
    let now = now();
    let field_error = || {
        fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Bitte Titel und Pflichtfelder prüfen. Termine benötigen ein gültiges Datum, einen zukünftigen Beginn und ein späteres Ende; Uhrzeiten während der Zeitumstellung werden nicht angenommen.",
        )
    };
    if action == "create" {
        if store.entries.len() >= CAPACITY {
            return fail(StatusCode::CONFLICT, "Der lokale Test-Katalog ist voll.");
        }
        let Some(mut entry) = input_fields(&form, kind, now, None) else {
            return field_error();
        };
        entry.id = store.next_id;
        store.next_id += 1;
        store.entries.push(entry);
    } else {
        let Some(e) = store.entries.iter_mut().find(|e| {
            Some(e.id) == form.id && e.kind == kind && (!e.archived || user.role == Role::Admin)
        }) else {
            return fail(
                StatusCode::NOT_FOUND,
                "Der Testeintrag wurde nicht gefunden.",
            );
        };
        match action {
            "archive" => e.archived = true,
            "restore" => e.archived = false,
            "edit" if !e.archived => {
                let Some(mut replacement) = input_fields(&form, kind, now, Some(e)) else {
                    return field_error();
                };
                replacement.attendees = std::mem::take(&mut e.attendees);
                *e = replacement;
            }
            "join" if !e.archived && e.starts_at > now => {
                e.attendees.insert(user.account);
            }
            "leave" if !e.archived => {
                e.attendees.remove(&user.account);
            }
            _ => {
                return fail(
                    StatusCode::CONFLICT,
                    "Diese Aktion ist für den Eintrag nicht mehr verfügbar.",
                );
            }
        }
    }
    Redirect::to(kind.path()).into_response()
}

pub(crate) async fn events(
    State(app): State<App>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Response {
    view(&app, &headers, filters, CatalogKind::Event)
}

pub(crate) async fn shops(
    State(app): State<App>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Response {
    view(&app, &headers, filters, CatalogKind::Shop)
}

pub(crate) async fn event_action(
    State(app): State<App>,
    headers: HeaderMap,
    Form(form): Form<Change>,
) -> Response {
    change(&app, &headers, CatalogKind::Event, form)
}

pub(crate) async fn shop_action(
    State(app): State<App>,
    headers: HeaderMap,
    Form(form): Form<Change>,
) -> Response {
    change(&app, &headers, CatalogKind::Shop, form)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_bad_and_ambiguous_instants() {
        for v in [
            "2027-02-29T10:00",
            "2027-03-28T02:25",
            "2027-10-31T02:25",
            "2027-01-31T25:00",
            "2028-04-31T10:00",
            "2099-12-30T16:60",
            "2027-99-31T13:00",
            "2027-00-31T00:00",
            "2027-01-00T10:00",
            "2027-03-28T03:0é",
        ] {
            assert_eq!(parse_utc(v), None, "{v}");
        }
        assert!(parse_utc("2028-02-29T10:00").is_some());
        assert_eq!(
            parse_utc("2027-03-28T03:00").unwrap() - parse_utc("2027-03-28T01:59").unwrap(),
            60
        );
        assert_eq!(
            parse_utc("2027-10-31T03:00").unwrap() - parse_utc("2027-10-31T01:59").unwrap(),
            7260
        );
        assert_eq!(parse_utc("2027-01-01T01:00"), Some(1_798_761_600));
    }
}
