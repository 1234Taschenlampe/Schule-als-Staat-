use super::*;
use std::fmt::Write as _;

const DAY: u32 = 24 * 60;
const MINIMUM: u32 = 5 * 60;
const FIRST_MINUTE: u32 = 8 * 60;
const DAYS: [&str; 5] = [
    "Mo., 12.07.2027",
    "Di., 13.07.2027",
    "Mi., 14.07.2027",
    "Do., 15.07.2027",
    "Fr., 16.07.2027",
];

#[derive(Default)]
struct Shifts {
    saved: [u32; DAYS.len()],
    open: Option<u32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Scan {
    Started,
    Ended,
    TooSoon,
    PreviousDay,
    UnknownCard,
    OutsideWeek,
}

pub(super) struct Hours {
    // All values are synthetic and reset with the process. This clock cannot
    // use or affect system time, attendance, or transactions.
    minute: u32,
    codes: HashMap<u64, String>,
    accounts_by_code: HashMap<String, u64>,
    shifts: HashMap<u64, Shifts>,
}

impl Hours {
    pub(super) fn seeded() -> Self {
        Self {
            minute: FIRST_MINUTE,
            codes: HashMap::new(),
            accounts_by_code: HashMap::new(),
            shifts: HashMap::new(),
        }
    }

    fn code(&mut self, account: u64) -> &str {
        self.codes.entry(account).or_insert_with(|| {
            let code = format!("SAS-TEST-WORK:{}", fresh());
            self.accounts_by_code.insert(code.clone(), account);
            code
        })
    }

    fn scan(&mut self, code: &str) -> Scan {
        let day = (self.minute / DAY) as usize;
        if day >= DAYS.len() {
            return Scan::OutsideWeek;
        }
        let Some(&account) = self.accounts_by_code.get(code.trim()) else {
            return Scan::UnknownCard;
        };
        let shifts = self.shifts.entry(account).or_default();
        if let Some(start) = shifts.open {
            if start / DAY != self.minute / DAY {
                return Scan::PreviousDay;
            }
            if self.minute <= start {
                return Scan::TooSoon;
            }
            shifts.saved[day] += self.minute - start;
            shifts.open = None;
            Scan::Ended
        } else {
            shifts.open = Some(self.minute);
            Scan::Started
        }
    }

    fn totals(&self, account: u64) -> [(u32, bool); DAYS.len()] {
        std::array::from_fn(|day| {
            let Some(shifts) = self.shifts.get(&account) else {
                return (0, false);
            };
            let open = shifts.open.filter(|m| (*m / DAY) as usize == day);
            let extra = open.map_or(0, |m| self.minute.min((day as u32 + 1) * DAY) - m);
            (shifts.saved[day] + extra, open.is_some())
        })
    }

    fn advance(&mut self, delta: u32) {
        self.minute = (self.minute + delta).min(DAY * DAYS.len() as u32);
    }
}

#[derive(Deserialize)]
pub(super) struct HoursInput {
    csrf: String,
    action: String,
    code: Option<String>,
}

fn checker(role: Role) -> bool {
    matches!(role, Role::Admin | Role::Operator)
}

fn render(
    hours: &mut Hours,
    session: &Session,
    viewer: Actor,
    result: Option<(StatusCode, &'static str)>,
) -> Response {
    let csrf = &session.csrf; // Server-generated ASCII UUID.
    let mut body = String::new();
    if let Some((status, label)) = result {
        let (class, role) = if status.is_success() {
            ("message", "status")
        } else {
            ("message error", "alert")
        };
        write!(body, r#"<p class="{class}" role="{role}">{label}</p>"#).unwrap();
    }
    let day = (hours.minute / DAY) as usize;
    if let Some(date) = DAYS.get(day) {
        write!(
            body,
            r#"<p>Lokale Testzeit: <strong>{date}, {:02}:{:02}</strong></p>"#,
            hours.minute % DAY / 60,
            hours.minute % 60
        )
        .unwrap();
    } else {
        body.push_str("<p>Test-Projektwoche beendet.</p>");
    }
    if viewer.role == Role::Citizen {
        body.push_str("<p>Fünf Stunden an jedem Projekttag. Mehrarbeit an einem Tag ersetzt keine fehlende Zeit an einem anderen.</p><h2>Meine Arbeitszeiten</h2><dl class=\"details\">");
        let totals = hours.totals(viewer.account);
        let mut complete = 0;
        for (date, (time, open)) in DAYS.iter().zip(totals) {
            let state = if open {
                "Schicht läuft"
            } else if time >= MINIMUM {
                complete += 1;
                "Erfüllt"
            } else {
                "Noch nicht erfüllt"
            };
            write!(
                body,
                "<div><dt>{date}</dt><dd>{} Std. {} Min. / 5 Std. · {state}</dd></div>",
                time / 60,
                time % 60
            )
            .unwrap();
        }
        write!(body, "</dl><p>Erfüllte Tage: {complete} von 5</p>").unwrap();
        let code = hours.code(viewer.account);
        body.push_str("<h2>Test-Arbeitsausweis</h2><p>Nur für diese Vorschau. Gedruckte Ausweise funktionieren hier nicht.</p>");
        if let Some(svg) = web::work_qr(code) {
            write!(body, r#"<p><code id="work-code">{code}</code></p>{svg}"#).unwrap();
        }
    }
    if checker(viewer.role) {
        write!(body, r#"<h2>Arbeitsbeginn oder Arbeitsende erfassen</h2>
<p>Der erste Scan startet eine Schicht, der nächste beendet sie. Gib hier den QR-Inhalt des Test-Arbeitsausweises ein.</p>
<form method="post" action="/hours">
<input type="hidden" name="csrf" value="{csrf}">
<label for="work-scan">QR-Inhalt des Test-Arbeitsausweises</label>
<input id="work-scan" name="code" maxlength="64" autocomplete="off" required>
<button name="action" value="scan">Scan bestätigen</button>
</form>"#).unwrap();
    }
    if viewer.role == Role::Admin {
        write!(body, r#"<h2>Testuhr</h2><p>Gilt für alle Test-Arbeitszeiten in dieser laufenden Vorschau. Keine echte Zeiterfassung.</p>
<form method="post" action="/hours"><input type="hidden" name="csrf" value="{csrf}">
<button name="action" value="minute">1 Minute weiter</button>
<button name="action" value="hours">5 Stunden weiter</button>
<button name="action" value="day">1 Tag weiter</button>
</form>"#).unwrap();
    }
    let status = result.map_or(StatusCode::OK, |(status, _)| status);
    (
        status,
        Html(web::feature_page("Arbeitszeit", "/areas", &body)),
    )
        .into_response()
}

pub(super) async fn view(State(app): State<App>, headers: HeaderMap) -> Response {
    let Some((_, session, viewer)) = actor(&app, &headers, None) else {
        return denied();
    };
    if viewer.role != Role::Citizen && !checker(viewer.role) {
        return denied();
    }
    render(&mut app.hours.lock().unwrap(), &session, viewer, None)
}

pub(super) async fn action(
    State(app): State<App>,
    headers: HeaderMap,
    Form(input): Form<HoursInput>,
) -> Response {
    let Some((_, session, viewer)) = actor(&app, &headers, Some(&input.csrf)) else {
        return denied();
    };
    let mut hours = app.hours.lock().unwrap();
    let result = match input.action.as_str() {
        "scan" if checker(viewer.role) => match hours.scan(input.code.as_deref().unwrap_or("")) {
            Scan::Started => (StatusCode::OK, "Test-Arbeitsbeginn gespeichert."),
            Scan::Ended => (StatusCode::OK, "Test-Arbeitsende gespeichert."),
            Scan::TooSoon => (StatusCode::CONFLICT, "Erneuter Scan zu früh."),
            Scan::PreviousDay => (StatusCode::CONFLICT, "Offene Schicht vom Vortag."),
            Scan::UnknownCard => (StatusCode::BAD_REQUEST, "Unbekannter Test-Arbeitsausweis."),
            Scan::OutsideWeek => (StatusCode::CONFLICT, "Außerhalb der Test-Projektwoche."),
        },
        action @ ("minute" | "hours" | "day") if viewer.role == Role::Admin => {
            hours.advance(match action {
                "minute" => 1,
                "hours" => MINIMUM,
                _ => DAY,
            });
            (StatusCode::OK, "Testuhr weitergestellt.")
        }
        _ => return denied(),
    };
    render(&mut hours, &session, viewer, Some(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_card_start_stop_and_pause_only_affect_the_same_account_and_day() {
        let mut hours = Hours::seeded();
        let first = hours.code(1).to_owned();
        assert_eq!(hours.code(1), first);
        assert_ne!(hours.code(2), first);
        assert_eq!(hours.scan(&first), Scan::Started);
        assert_eq!(hours.scan(&first), Scan::TooSoon);
        hours.advance(180);
        assert_eq!(hours.scan(&first), Scan::Ended);
        hours.advance(60);
        assert_eq!(hours.scan(&first), Scan::Started);
        hours.advance(120);
        assert_eq!(hours.scan(&first), Scan::Ended);
        assert_eq!(
            hours.totals(1),
            [(300, false), (0, false), (0, false), (0, false), (0, false)]
        );
        assert_eq!(hours.totals(2), [(0, false); 5]);
    }

    #[test]
    fn unknown_cards_and_previous_day_are_rejected_without_writing() {
        let mut hours = Hours::seeded();
        let first = hours.code(1).to_owned();
        assert_eq!(hours.scan("SAS-ID:legacy"), Scan::UnknownCard);
        assert_eq!(hours.scan(&first), Scan::Started);
        hours.advance(DAY);
        assert_eq!(hours.scan(&first), Scan::PreviousDay);
        assert_eq!(hours.totals(1)[1], (0, false));
        hours.advance(DAY * 4);
        assert_eq!(hours.scan(&first), Scan::OutsideWeek);
    }
}
