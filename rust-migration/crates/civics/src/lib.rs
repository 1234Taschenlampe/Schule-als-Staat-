//! Isolated civic polls. The authenticated account ID and current time come from the server,
//! never from the browser. Seed accounts are synthetic and the store is process-local.

use std::{
    collections::{BTreeMap, HashSet},
    fmt,
    sync::{Arc, Mutex, MutexGuard},
};

pub type AccountId = u64;
pub type PollId = u64;
pub type OptionId = u64;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VoterScope {
    Admin,
    ActiveRosterMember,
    InactiveRosterMember,
    Other,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Eligibility {
    pub scope: VoterScope,
    pub approved: bool,
    pub school_assignment: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SessionNotice {
    Eligible,
    NotEligible,
    PreviewWindowClosed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResultsPolicy {
    /// Classic V4 poll: live and closed aggregate is visible only to admin.
    AdminLive,
    /// Strict no-live-results poll: any authenticated session may see counts after closure.
    AfterClose,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PollStatus {
    Open,
    Closed,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PollOption {
    pub id: OptionId,
    pub label: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PollView {
    pub id: PollId,
    pub title: String,
    pub description: String,
    pub status: PollStatus,
    pub created_at: u64,
    pub closed_at: Option<u64>,
    pub options: Vec<PollOption>,
    /// Indicates only whether the authenticated account cast a ballot, never their option.
    pub has_voted: bool,
    pub results_policy: ResultsPolicy,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OptionTally {
    pub id: OptionId,
    pub label: String,
    pub count: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Results {
    pub id: PollId,
    pub title: String,
    pub status: PollStatus,
    pub total: u64,
    pub options: Vec<OptionTally>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    InvalidSeed,
    UnknownActor,
    UnknownTarget,
    Forbidden,
    NotEligible,
    PreviewWindowClosed,
    NotFound,
    PollClosed,
    InvalidOption,
    AlreadyVoted,
    ResultsWithheld,
    InvalidTitle,
    InvalidOptionCount,
    InvalidOptionLabel,
    DuplicateOption,
    InvalidTime,
    LimitReached,
    Unavailable,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidSeed => "invalid or duplicate seed account",
            Self::UnknownActor => "authenticated account unavailable",
            Self::UnknownTarget => "target account unavailable",
            Self::Forbidden => "action not permitted",
            Self::NotEligible => "account not approved for voting",
            Self::PreviewWindowClosed => "preview voting window closed",
            Self::NotFound => "poll unavailable",
            Self::PollClosed => "poll closed",
            Self::InvalidOption => "option is not part of this poll",
            Self::AlreadyVoted => "account has already voted",
            Self::ResultsWithheld => "results are not yet visible",
            Self::InvalidTitle => "title must contain 5 to 160 characters",
            Self::InvalidOptionCount => "poll must contain 2 to 10 options",
            Self::InvalidOptionLabel => "option must contain 1 to 100 characters",
            Self::DuplicateOption => "poll options must be distinct",
            Self::InvalidTime => "poll timestamps are inconsistent",
            Self::LimitReached => "poll store limit reached",
            Self::Unavailable => "poll store unavailable",
        })
    }
}

impl std::error::Error for Error {}

struct StoredPoll {
    id: PollId,
    title: String,
    description: String,
    created_at: u64,
    closed_at: Option<u64>,
    options: Vec<OptionTally>,
    // Participation is never associated with a selected option, even in this store.
    voted: HashSet<AccountId>,
    results_policy: ResultsPolicy,
}

impl StoredPoll {
    fn status(&self) -> PollStatus {
        if self.closed_at.is_some() {
            PollStatus::Closed
        } else {
            PollStatus::Open
        }
    }

    fn view_for(&self, actor: AccountId) -> PollView {
        PollView {
            id: self.id,
            title: self.title.clone(),
            description: self.description.clone(),
            status: self.status(),
            created_at: self.created_at,
            closed_at: self.closed_at,
            options: self
                .options
                .iter()
                .map(|option| PollOption {
                    id: option.id,
                    label: option.label.clone(),
                })
                .collect(),
            has_voted: self.voted.contains(&actor),
            results_policy: self.results_policy,
        }
    }
}

#[derive(Default)]
struct State {
    accounts: BTreeMap<AccountId, Eligibility>,
    polls: BTreeMap<PollId, StoredPoll>,
    last_poll: PollId,
    last_option: OptionId,
}

impl State {
    fn account(&self, actor: AccountId) -> Result<&Eligibility, Error> {
        self.accounts.get(&actor).ok_or(Error::UnknownActor)
    }

    fn require_admin(&self, actor: AccountId) -> Result<(), Error> {
        (self.account(actor)?.scope == VoterScope::Admin)
            .then_some(())
            .ok_or(Error::Forbidden)
    }
}

/// Clones share a synthetic store and its lock; restarting discards all state.
#[derive(Clone)]
pub struct Civics {
    state: Arc<Mutex<State>>,
    preview_cutoff: Option<u64>,
}

impl Civics {
    pub fn new(
        accounts: impl IntoIterator<Item = (AccountId, Eligibility)>,
    ) -> Result<Self, Error> {
        Self::with_preview_cutoff(accounts, None)
    }

    /// The caller sets the optional UTC cutoff to reproduce the dated legacy preview rule.
    pub fn with_preview_cutoff(
        accounts: impl IntoIterator<Item = (AccountId, Eligibility)>,
        preview_cutoff: Option<u64>,
    ) -> Result<Self, Error> {
        let mut state = State::default();
        for (account, eligibility) in accounts {
            if account == 0 || state.accounts.insert(account, eligibility).is_some() {
                return Err(Error::InvalidSeed);
            }
        }
        Ok(Self {
            state: Arc::new(Mutex::new(state)),
            preview_cutoff,
        })
    }

    fn state(&self) -> Result<MutexGuard<'_, State>, Error> {
        self.state.lock().map_err(|_| Error::Unavailable)
    }

    fn notice(&self, account: &Eligibility, now: u64) -> SessionNotice {
        match (account.scope, account.approved) {
            (VoterScope::Admin, true) => SessionNotice::Eligible,
            (VoterScope::ActiveRosterMember, true)
                if !account.school_assignment
                    && self.preview_cutoff.is_some_and(|cutoff| now >= cutoff) =>
            {
                SessionNotice::PreviewWindowClosed
            }
            (VoterScope::ActiveRosterMember, true) => SessionNotice::Eligible,
            _ => SessionNotice::NotEligible,
        }
    }

    pub fn session_notice(&self, actor: AccountId, now: u64) -> Result<SessionNotice, Error> {
        Ok(self.notice(self.state()?.account(actor)?, now))
    }

    /// Poll catalog mirrors legacy latest-50 behavior and never contains counts or ballots.
    pub fn catalog(&self, actor: AccountId) -> Result<Vec<PollView>, Error> {
        let state = self.state()?;
        state.account(actor)?;
        let mut items: Vec<_> = state.polls.values().collect();
        items.sort_unstable_by_key(|poll| std::cmp::Reverse((poll.created_at, poll.id)));
        Ok(items
            .into_iter()
            .take(50)
            .map(|poll| poll.view_for(actor))
            .collect())
    }

    pub fn create_poll(
        &self,
        actor: AccountId,
        title: &str,
        description: &str,
        options: &[&str],
        results_policy: ResultsPolicy,
        now: u64,
    ) -> Result<PollId, Error> {
        let mut state = self.state()?;
        state.require_admin(actor)?;
        let title = title.trim();
        if !(5..=160).contains(&title.chars().count()) {
            return Err(Error::InvalidTitle);
        }
        if !(2..=10).contains(&options.len()) {
            return Err(Error::InvalidOptionCount);
        }
        let mut labels = HashSet::new();
        for label in options {
            let label = label.trim();
            if !(1..=100).contains(&label.chars().count()) {
                return Err(Error::InvalidOptionLabel);
            }
            if !labels.insert(label.to_lowercase()) {
                return Err(Error::DuplicateOption);
            }
        }
        let id = state.last_poll.checked_add(1).ok_or(Error::LimitReached)?;
        let last_option = state
            .last_option
            .checked_add(options.len() as u64)
            .ok_or(Error::LimitReached)?;
        let options: Vec<_> = options
            .iter()
            .enumerate()
            .map(|(index, label)| OptionTally {
                id: state.last_option + index as u64 + 1,
                label: label.trim().to_owned(),
                count: 0,
            })
            .collect();
        state.polls.insert(
            id,
            StoredPoll {
                id,
                title: title.to_owned(),
                description: description.chars().take(500).collect(),
                created_at: now,
                closed_at: None,
                options,
                voted: HashSet::new(),
                results_policy,
            },
        );
        state.last_poll = id;
        state.last_option = last_option;
        Ok(id)
    }

    /// Atomic with vote: a vote will either precede closure or fail.
    pub fn close_poll(&self, actor: AccountId, poll: PollId, now: u64) -> Result<(), Error> {
        let mut state = self.state()?;
        state.require_admin(actor)?;
        let poll = state.polls.get_mut(&poll).ok_or(Error::NotFound)?;
        if poll.status() != PollStatus::Open {
            return Err(Error::PollClosed);
        }
        if now < poll.created_at {
            return Err(Error::InvalidTime);
        }
        poll.closed_at = Some(now);
        Ok(())
    }

    /// The flag alone does not grant vote rights; fixed account scope still applies.
    pub fn set_eligibility(
        &self,
        actor: AccountId,
        target: AccountId,
        approved: bool,
    ) -> Result<(), Error> {
        let mut state = self.state()?;
        state.require_admin(actor)?;
        let account = state
            .accounts
            .get_mut(&target)
            .ok_or(Error::UnknownTarget)?;
        account.approved = approved;
        Ok(())
    }

    pub fn vote(
        &self,
        actor: AccountId,
        poll: PollId,
        option: OptionId,
        now: u64,
    ) -> Result<(), Error> {
        let mut state = self.state()?;
        match self.notice(state.account(actor)?, now) {
            SessionNotice::Eligible => {}
            SessionNotice::NotEligible => return Err(Error::NotEligible),
            SessionNotice::PreviewWindowClosed => return Err(Error::PreviewWindowClosed),
        }
        let poll = state.polls.get_mut(&poll).ok_or(Error::NotFound)?;
        if poll.status() != PollStatus::Open {
            return Err(Error::PollClosed);
        }
        if now < poll.created_at {
            return Err(Error::InvalidTime);
        }
        let option = poll
            .options
            .iter_mut()
            .find(|candidate| candidate.id == option)
            .ok_or(Error::InvalidOption)?;
        if poll.voted.contains(&actor) {
            return Err(Error::AlreadyVoted);
        }
        let next_count = option.count.checked_add(1).ok_or(Error::LimitReached)?;
        poll.voted.insert(actor);
        option.count = next_count;
        Ok(())
    }

    pub fn results(&self, actor: AccountId, poll: PollId) -> Result<Results, Error> {
        let state = self.state()?;
        let actor = state.account(actor)?;
        let poll = state.polls.get(&poll).ok_or(Error::NotFound)?;
        match poll.results_policy {
            ResultsPolicy::AdminLive if actor.scope != VoterScope::Admin => {
                return Err(Error::Forbidden);
            }
            ResultsPolicy::AfterClose if poll.status() == PollStatus::Open => {
                return Err(Error::ResultsWithheld);
            }
            _ => {}
        }
        let total = poll
            .options
            .iter()
            .try_fold(0_u64, |sum, option| sum.checked_add(option.count))
            .ok_or(Error::LimitReached)?;
        Ok(Results {
            id: poll.id,
            title: poll.title.clone(),
            status: poll.status(),
            total,
            options: poll.options.clone(),
        })
    }
}
