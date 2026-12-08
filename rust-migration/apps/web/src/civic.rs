use std::fmt::Write as _;

use super::{details, encoded_qr, escaped, form, hidden, message, page};

pub struct AttendanceList<'a> {
    pub id: String,
    pub title: &'a str,
    pub open: bool,
    pub scans: usize,
}

#[derive(Default)]
pub struct AttendanceView<'a> {
    pub csrf: &'a str,
    pub session: Option<&'a str>,
    pub can_open: bool,
    pub can_issue_pass: bool,
    pub can_scan: bool,
    pub pass: Option<&'a str>,
    pub count: Option<usize>,
    pub lists: &'a [AttendanceList<'a>],
    pub history: &'a [String],
    pub status: Option<&'a str>,
    pub error: Option<&'a str>,
}

pub fn attendance(view: AttendanceView<'_>) -> String {
    let mut body = message(view.status, false);
    body.push_str(&message(view.error, true));
    let session = view.session.unwrap_or_default();
    if view.can_scan || view.can_open {
        if let Some(count) = view.count {
            body.push_str(&details(&[("Erfasste Teilnahmen", &count.to_string())]));
        }
    }
    if view.can_open {
        body.push_str("<h2>Anwesenheitsliste öffnen</h2>");
        let fields = format!(
            r#"{}<label for="attendance-title">Titel der Anwesenheitsliste</label>
<input id="attendance-title" name="title" minlength="3" maxlength="100" type="text" required>
<label for="attendance-minutes">Wie lange bleibt die Liste offen?</label><select id="attendance-minutes" name="minutes"><option value="30">30 Minuten</option><option value="60" selected>60 Minuten</option><option value="120">120 Minuten</option><option value="240">4 Stunden</option></select>
<button type="submit">Liste öffnen</button>"#,
            hidden("action", "open")
        );
        body.push_str(&form("/attendance", view.csrf, &fields));
    }
    if view.can_issue_pass {
        body.push_str(r#"<h2>Meine Teilnahme nachweisen</h2><p>Erstelle für die Erfassung einen kurz gültigen Testcode. Zeige ihn nur der Person, die deine Teilnahme erfasst.</p>"#);
        if let Some(pass) = view.pass {
            body.push_str(&details(&[("Anwesenheitscode", pass)]));
            if let Some(qr) = encoded_qr(pass, "QR-Code mit dem Anwesenheitscode der Testumgebung")
            {
                body.push_str(&qr);
            }
            body.push_str("<p>Der Code kann auch manuell eingegeben werden. Er ist kein gedruckter Bürgerausweis.</p>");
        }
        let fields = format!(
            r#"{}<button type="submit">Anwesenheitscode erstellen</button>"#,
            hidden("action", "pass")
        );
        body.push_str(&form("/attendance", view.csrf, &fields));
    }
    if view.can_scan {
        body.push_str("<h2>Teilnahme erfassen</h2>");
        let fields = format!(
            r#"{}<label for="attendance-session">Listennummer</label>
<input id="attendance-session" name="session" type="text" autocomplete="off" spellcheck="false" maxlength="36" pattern="[0-9a-fA-F]{{8}}-([0-9a-fA-F]{{4}}-){{3}}[0-9a-fA-F]{{12}}" value="{}" required>
<label for="attendance-token">Anwesenheitscode eingeben</label>
<input id="attendance-token" name="token" type="text" maxlength="128" autocomplete="off" spellcheck="false" required aria-describedby="scan-help">
<p class="help" id="scan-help">Gib den aktuellen Testcode ein. Die Vorschau startet keine Kamera.</p>
<button type="submit">Teilnahme erfassen</button>"#,
            hidden("action", "scan"),
            escaped(session)
        );
        body.push_str(&form("/attendance", view.csrf, &fields));
    }
    if view.can_open {
        body.push_str("<h2>Meine verfügbaren Listen</h2>");
        if view.lists.is_empty() {
            body.push_str("<p>Noch keine Anwesenheitslisten vorhanden.</p>");
        }
        for item in view.lists {
            let id = escaped(&item.id);
            let name = escaped(item.title);
            let state = if item.open { "Offen" } else { "Geschlossen" };
            write!(body, r#"<article class="poll"><h3>{name}</h3><p>{state} · {} Teilnahmen</p><p><a href="/attendance/{id}">Einträge ansehen</a></p>"#, item.scans).unwrap();
            if item.open {
                write!(
                    body,
                    r#"<p><a href="/attendance?list={id}">Als aktive Liste auswählen</a></p>"#
                )
                .unwrap();
                let fields = format!(
                    r#"{}{}<button type="submit" class="secondary">Liste schließen</button>"#,
                    hidden("action", "close"),
                    hidden("session", &item.id)
                );
                body.push_str(&form("/attendance", view.csrf, &fields));
            }
            body.push_str("</article>");
        }
    }
    if view.can_issue_pass {
        body.push_str("<h2>Meine Teilnahmen</h2>");
        if view.history.is_empty() {
            body.push_str("<p>Noch keine Testteilnahmen erfasst.</p>");
        } else {
            body.push_str("<ul>");
            for title in view.history {
                write!(body, "<li>{}</li>", escaped(title)).unwrap();
            }
            body.push_str("</ul>");
        }
    }
    if !view.can_open && !view.can_issue_pass && !view.can_scan {
        body.push_str(
            "<p>Mit dieser Rolle steht hier keine Anwesenheitsfunktion zur Verfügung.</p>",
        );
    }
    page("Anwesenheit", "/attendance", &body, true)
}

pub fn attendance_roster(records: &[Option<String>]) -> String {
    let mut body = String::from(
        r#"<p><a href="/attendance">Zurück zur Anwesenheit</a></p><h2>Erfasste SAS-Nummern</h2>"#,
    );
    if records.is_empty() {
        body.push_str("<p>Keine Teilnahmen erfasst.</p>");
    } else {
        body.push_str("<ul>");
        for sas in records {
            write!(
                body,
                "<li>{}</li>",
                escaped(sas.as_deref().unwrap_or("Keine SAS-Nummer"))
            )
            .unwrap();
        }
        body.push_str("</ul>");
    }
    page("Teilnehmerliste", "/attendance", &body, true)
}

pub struct VoteOption<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub votes: Option<u64>,
}

pub struct PollView<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub open: bool,
    pub options: &'a [VoteOption<'a>],
}

#[derive(Default)]
pub struct VotingView<'a> {
    pub csrf: &'a str,
    pub polls: &'a [PollView<'a>],
    pub can_open: bool,
    pub can_close: bool,
    pub can_vote: bool,
    pub status: Option<&'a str>,
    pub error: Option<&'a str>,
}

pub fn voting(view: VotingView<'_>) -> String {
    let mut body = message(view.status, false);
    body.push_str(&message(view.error, true));
    if view.polls.is_empty() {
        body.push_str("<p>Noch keine Abstimmungen vorhanden.</p>");
    }
    for (pos, poll) in view.polls.iter().enumerate() {
        let title = escaped(poll.title);
        write!(
            body,
            r#"<section class="poll" aria-labelledby="poll-{pos}"><h2 id="poll-{pos}">{title}</h2>"#
        )
        .expect("String writing");
        if poll.open {
            body.push_str("<p>Abstimmung offen. Zwischenergebnisse werden nicht angezeigt.</p>");
            if view.can_vote {
                let mut fields = hidden("action", "cast");
                fields.push_str(&hidden("poll", poll.id));
                fields.push_str(r#"<fieldset><legend>Eine Antwort auswählen</legend>"#);
                for (idx, option) in poll.options.iter().enumerate() {
                    let label = escaped(option.label);
                    let value = escaped(option.id);
                    write!(fields, r#"<label class="choice" for="choice-{pos}-{idx}"><input type="radio" id="choice-{pos}-{idx}" name="option" value="{value}" required> {label}</label>"#).expect("String writing");
                }
                fields.push_str(r#"</fieldset><button type="submit">Stimme abgeben</button>"#);
                body.push_str(&form("/votes", view.csrf, &fields));
            } else {
                body.push_str("<ul>");
                for option in poll.options {
                    write!(body, "<li>{}</li>", escaped(option.label)).expect("String writing");
                }
                body.push_str("</ul>");
            }
            if view.can_close {
                let fields = format!(
                    r#"{}{}<button type="submit" class="secondary">Abstimmung schließen</button>"#,
                    hidden("action", "close"),
                    hidden("poll", poll.id)
                );
                body.push_str(&form("/votes", view.csrf, &fields));
            }
        } else {
            body.push_str("<p>Abstimmung geschlossen.</p>");
            let values = poll
                .options
                .iter()
                .map(|option| {
                    option
                        .votes
                        .map_or_else(|| "Nicht freigegeben".to_owned(), |n| n.to_string())
                })
                .collect::<Vec<_>>();
            let rows = poll
                .options
                .iter()
                .zip(&values)
                .map(|(option, value)| (option.label, value.as_str()))
                .collect::<Vec<_>>();
            body.push_str(&details(&rows));
        }
        body.push_str("</section>");
    }
    if view.can_open {
        body.push_str("<h2>Neue Abstimmung öffnen</h2>");
        let fields = format!(
            r#"{}<label for="vote-title">Titel der Abstimmung</label>
<input id="vote-title" name="title" maxlength="120" type="text" required>
<label for="option-one">Erste Antwort</label><input id="option-one" name="option_one" maxlength="80" type="text" required>
<label for="option-two">Zweite Antwort</label><input id="option-two" name="option_two" maxlength="80" type="text" required>
<button type="submit">Abstimmung öffnen</button>"#,
            hidden("action", "open")
        );
        body.push_str(&form("/votes", view.csrf, &fields));
    }
    page("Abstimmungen", "/votes", &body, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attendance_permissions_control_rendering_and_encode_fields() {
        let pass = "SYNTHETIC_123";
        let citizen = attendance(AttendanceView {
            csrf: "synthetic-csrf",
            can_issue_pass: true,
            pass: Some(pass),
            count: Some(57),
            ..AttendanceView::default()
        });
        assert!(citizen.contains(r#"method="post" action="/attendance""#));
        assert!(citizen.contains(r#"name="action" value="pass""#));
        assert!(citizen.contains(pass));
        assert!(citizen.contains("<svg"));
        assert!(!citizen.contains("Erfasste Teilnahmen"));
        assert!(!citizen.contains(r#"value="scan""#));
        let operator = attendance(AttendanceView {
            csrf: "synthetic-csrf",
            can_open: true,
            can_scan: true,
            session: Some("<&>"),
            count: Some(2),
            ..AttendanceView::default()
        });
        assert!(operator.contains(r#"name="action" value="open""#));
        assert!(operator.contains(r#"name="action" value="scan""#));
        assert!(operator.contains(r#"value="&lt;&amp;&gt;""#));
        assert!(operator.contains("Erfasste Teilnahmen"));
    }

    #[test]
    fn no_interim_vote_totals_and_exact_role_controls() {
        let options = [
            VoteOption {
                id: "0",
                label: "A & B",
                votes: Some(711),
            },
            VoteOption {
                id: "1",
                label: "C",
                votes: Some(0),
            },
        ];
        let polls = [
            PollView {
                id: "1",
                title: "<&>",
                open: true,
                options: &options,
            },
            PollView {
                id: "2",
                title: "Geschlossen",
                open: false,
                options: &options[..0],
            },
        ];
        let citizen = voting(VotingView {
            csrf: "synthetic-csrf",
            polls: &polls,
            can_vote: true,
            ..VotingView::default()
        });
        assert!(citizen.contains("A &amp; B"));
        assert!(citizen.contains("&lt;&amp;&gt;"));
        assert!(!citizen.contains("711"));
        assert!(citizen.contains(r#"name="option" value="0""#));
        assert!(!citizen.contains(r#"name="action" value="close""#));
        let closed_polls = [PollView {
            id: "1",
            title: "A",
            open: false,
            options: &options,
        }];
        let administrator = voting(VotingView {
            csrf: "synthetic-csrf",
            polls: &closed_polls,
            can_open: true,
            can_close: true,
            ..VotingView::default()
        });
        assert!(administrator.contains("711"));
        assert!(administrator.contains(r#"name="option_one""#));
        assert!(!administrator.contains(r#"name="action" value="cast""#));
    }
}
