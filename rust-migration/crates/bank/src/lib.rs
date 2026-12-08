//! Synthetic, in-memory banking engine. Not a replacement for the production PostgreSQL RPCs.
//!
//! The API takes trusted actors and clocks from the server. Never infer roles or timestamps
//! from client-controlled fields. The caller provides cryptographically random QR tokens in
//! deployment adapters; this engine validates their shape, not their entropy.

use std::{
    collections::{BTreeMap, HashMap},
    fmt,
    sync::{Arc, Mutex, MutexGuard},
};

pub type AccountId = u64;
pub type TransactionId = u64;
pub type CashSaleId = u64;
/// Signed storage type, allowing checked addition. Transfers accept only positive amounts.
pub type Money = i64;
pub const MAX_PAYMENT_TTL_SECONDS: u64 = 600;
pub const MAX_PAYMENT_AMOUNT: Money = 1_000_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Role {
    Citizen,
    Cashier,
    Admin,
    Merchant,
    Guest,
    Operator,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Actor {
    pub account: AccountId,
    pub role: Role,
}

impl Actor {
    fn can_create_or_refund(self) -> bool {
        matches!(self.role, Role::Cashier | Role::Admin)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaymentStatus {
    Pending,
    Paid,
    Expired,
    Refunded,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub token: String,
    pub recipient: AccountId,
    pub amount: Money,
    pub expires_at: u64,
    pub status: PaymentStatus,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReceiptKind {
    Payment,
    Refund { original: TransactionId },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub id: TransactionId,
    /// Debited account.
    pub payer: AccountId,
    /// Credited account.
    pub recipient: AccountId,
    pub amount: Money,
    pub kind: ReceiptKind,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AuditEntry {
    /// Authenticated account that initiated the entry.
    pub actor: AccountId,
    pub receipt: Receipt,
}

/// A payment or separate reversal projected for a participating wallet.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HistoryEntry {
    pub receipt: Receipt,
    pub original_refunded: bool,
}

/// A separately recorded physical sale. It does not debit or credit digital wallets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CashSale {
    pub id: CashSaleId,
    pub cashier: AccountId,
    pub amount: Money,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Forbidden,
    UnknownAccount,
    InvalidSeed,
    InvalidAmount,
    InvalidToken,
    InvalidExpiry,
    InvalidIdempotencyKey,
    TokenAlreadyExists,
    PaymentNotFound,
    PaymentExpired,
    PaymentAlreadyPaid,
    ReceiptNotFound,
    AlreadyRefunded,
    SelfPayment,
    InsufficientFunds,
    Overflow,
    IdempotencyConflict,
    StorageUnavailable,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Forbidden => "action not permitted",
            Self::UnknownAccount => "account unavailable",
            Self::InvalidSeed => "invalid or duplicate seed account",
            Self::InvalidAmount => "amount must be between 1 and 1000000 minor units",
            Self::InvalidToken => "invalid payment token",
            Self::InvalidExpiry => "invalid payment expiry",
            Self::InvalidIdempotencyKey => "invalid idempotency key",
            Self::TokenAlreadyExists => "payment token already exists",
            Self::PaymentNotFound => "payment unavailable",
            Self::PaymentExpired => "payment expired",
            Self::PaymentAlreadyPaid => "payment unavailable for settlement",
            Self::ReceiptNotFound => "receipt unavailable",
            Self::AlreadyRefunded => "payment already refunded",
            Self::SelfPayment => "self payment not permitted",
            Self::InsufficientFunds => "insufficient funds",
            Self::Overflow => "bank limits exceeded",
            Self::IdempotencyConflict => "key already used for a different action",
            Self::StorageUnavailable => "bank storage unavailable",
        })
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Debug, Eq, PartialEq)]
enum Operation {
    Create { recipient: AccountId, amount: Money },
    Pay { token: String },
    Refund { original: TransactionId },
    CashSale { amount: Money },
}

#[derive(Clone)]
enum Outcome {
    Payment(Payment),
    Receipt(Receipt),
    CashSale(CashSale),
}

struct StoredPayment {
    creator: AccountId,
    payment: Payment,
}

struct SettledPayment {
    token: String,
    receipt: Receipt,
    refunded: bool,
}

#[derive(Default)]
struct State {
    balances: BTreeMap<AccountId, Money>,
    payments: HashMap<String, StoredPayment>,
    settled: HashMap<TransactionId, SettledPayment>,
    idempotency: HashMap<(AccountId, String), (Operation, Outcome)>,
    audit: Vec<AuditEntry>,
    transactions: TransactionId,
    cash_sales: Vec<CashSale>,
    last_cash_id: CashSaleId,
}

impl State {
    fn authorize(&self, actor: Actor) -> Result<(), Error> {
        self.balances
            .contains_key(&actor.account)
            .then_some(())
            .ok_or(Error::UnknownAccount)
    }

    fn replay(
        &self,
        id: &(AccountId, String),
        operation: &Operation,
    ) -> Result<Option<Outcome>, Error> {
        match self.idempotency.get(id) {
            Some((prior, outcome)) if prior == operation => Ok(Some(outcome.clone())),
            Some(_) => Err(Error::IdempotencyConflict),
            None => Ok(None),
        }
    }

    // All checks happen before the first balance write, under the same lock as the caller's
    // state check and subsequent receipt and idempotency writes.
    fn transfer(
        &mut self,
        actor: Actor,
        payer: AccountId,
        recipient: AccountId,
        amount: Money,
        kind: ReceiptKind,
    ) -> Result<Receipt, Error> {
        if payer == recipient {
            return Err(Error::SelfPayment);
        }
        let balance = self.balances.get(&payer).ok_or(Error::UnknownAccount)?;
        let destination = self.balances.get(&recipient).ok_or(Error::UnknownAccount)?;
        if *balance < amount {
            return Err(Error::InsufficientFunds);
        }
        let debited = balance.checked_sub(amount).ok_or(Error::Overflow)?;
        let credited = destination.checked_add(amount).ok_or(Error::Overflow)?;
        let id = self.transactions.checked_add(1).ok_or(Error::Overflow)?;
        let receipt = Receipt {
            id,
            payer,
            recipient,
            amount,
            kind,
        };
        self.balances.insert(payer, debited);
        self.balances.insert(recipient, credited);
        self.transactions = id;
        self.audit.push(AuditEntry {
            actor: actor.account,
            receipt,
        });
        Ok(receipt)
    }
}

/// Clones share a single isolated ledger. Dropping every clone discards all state, including
/// idempotency data: this type is for synthetic runs, not a durable runtime repository.
#[derive(Clone)]
pub struct Bank(Arc<Mutex<State>>);

impl Bank {
    pub fn new(seed: impl IntoIterator<Item = (AccountId, Money)>) -> Result<Self, Error> {
        let mut state = State::default();
        for (account, amount) in seed {
            if account == 0 || amount < 0 || state.balances.insert(account, amount).is_some() {
                return Err(Error::InvalidSeed);
            }
        }
        Ok(Self(Arc::new(Mutex::new(state))))
    }

    fn state(&self) -> Result<MutexGuard<'_, State>, Error> {
        self.0.lock().map_err(|_| Error::StorageUnavailable)
    }

    pub fn balance(&self, actor: Actor, account: AccountId) -> Result<Money, Error> {
        let state = self.state()?;
        state.authorize(actor)?;
        if actor.account != account && actor.role != Role::Admin {
            return Err(Error::Forbidden);
        }
        state
            .balances
            .get(&account)
            .copied()
            .ok_or(Error::UnknownAccount)
    }

    /// Cashier/admin only. Creating a request does not move money.
    ///
    /// Cashier requests can target only the issuer's verified wallet, as in the
    /// classic legacy RPC. Administrator-directed recipient is a synthetic-only
    /// feature; a legacy-compatible adapter should pass the authenticated account.
    ///
    /// The caller sets both timestamps in epoch seconds. A retry of the same key with the
    /// same amount and recipient returns the original payment even if a fresh candidate
    /// token or new expiry is supplied. Inspect the active token for its current state.
    #[allow(clippy::too_many_arguments)]
    pub fn create_payment(
        &self,
        actor: Actor,
        recipient: AccountId,
        amount: Money,
        token: &str,
        now: u64,
        expires_at: u64,
        key: &str,
    ) -> Result<Payment, Error> {
        if !actor.can_create_or_refund()
            || (actor.role == Role::Cashier && actor.account != recipient)
        {
            return Err(Error::Forbidden);
        }
        let id = idempotency_id(actor, key)?;
        let operation = Operation::Create { recipient, amount };
        let mut state = self.state()?;
        state.authorize(actor)?;
        if let Some(Outcome::Payment(payment)) = state.replay(&id, &operation)? {
            return Ok(payment);
        }
        if !(1..=MAX_PAYMENT_AMOUNT).contains(&amount) {
            return Err(Error::InvalidAmount);
        }
        if !valid_payment_token(token) {
            return Err(Error::InvalidToken);
        }
        if !matches!(
            expires_at.checked_sub(now),
            Some(1..=MAX_PAYMENT_TTL_SECONDS)
        ) {
            return Err(Error::InvalidExpiry);
        }
        if !state.balances.contains_key(&recipient) {
            return Err(Error::UnknownAccount);
        }
        if state.payments.contains_key(token) {
            return Err(Error::TokenAlreadyExists);
        }
        let payment = Payment {
            token: token.to_owned(),
            amount,
            recipient,
            expires_at,
            status: PaymentStatus::Pending,
        };
        state.payments.insert(
            token.to_owned(),
            StoredPayment {
                creator: actor.account,
                payment: payment.clone(),
            },
        );
        state
            .idempotency
            .insert(id, (operation, Outcome::Payment(payment.clone())));
        Ok(payment)
    }

    pub fn inspect_payment(&self, actor: Actor, token: &str, now: u64) -> Result<Payment, Error> {
        if !valid_payment_token(token) {
            return Err(Error::InvalidToken);
        }
        let state = self.state()?;
        state.authorize(actor)?;
        state
            .payments
            .get(token)
            .map(|stored| {
                let mut payment = stored.payment.clone();
                if payment.status == PaymentStatus::Pending && now >= payment.expires_at {
                    payment.status = PaymentStatus::Expired;
                }
                payment
            })
            .ok_or(Error::PaymentNotFound)
    }

    /// Authenticated payer confirms a token. The amount and recipient come only from the
    /// stored QR payment. The same key returns the original success receipt without charging.
    pub fn pay(&self, actor: Actor, token: &str, now: u64, key: &str) -> Result<Receipt, Error> {
        if !valid_payment_token(token) {
            return Err(Error::InvalidToken);
        }
        let id = idempotency_id(actor, key)?;
        let operation = Operation::Pay {
            token: token.to_owned(),
        };
        let mut state = self.state()?;
        state.authorize(actor)?;
        if let Some(Outcome::Receipt(receipt)) = state.replay(&id, &operation)? {
            return Ok(receipt);
        }
        let pending = state.payments.get(token).ok_or(Error::PaymentNotFound)?;
        if pending.payment.status != PaymentStatus::Pending {
            return Err(Error::PaymentAlreadyPaid);
        }
        if now >= pending.payment.expires_at {
            return Err(Error::PaymentExpired);
        }
        let recipient = pending.payment.recipient;
        let amount = pending.payment.amount;
        let receipt = state.transfer(
            actor,
            actor.account,
            recipient,
            amount,
            ReceiptKind::Payment,
        )?;

        // The payment remains present: the lock has not been released since lookup.
        state
            .payments
            .get_mut(token)
            .expect("locked payment record")
            .payment
            .status = PaymentStatus::Paid;
        state.settled.insert(
            receipt.id,
            SettledPayment {
                token: token.to_owned(),
                receipt,
                refunded: false,
            },
        );
        state
            .idempotency
            .insert(id, (operation, Outcome::Receipt(receipt)));
        Ok(receipt)
    }

    /// Full reversal, limited to an administrator or the cashier that issued the QR request.
    /// No overdraft is created if the destination wallet no longer has the original amount.
    pub fn refund(
        &self,
        actor: Actor,
        original: TransactionId,
        key: &str,
    ) -> Result<Receipt, Error> {
        if !actor.can_create_or_refund() {
            return Err(Error::Forbidden);
        }
        let id = idempotency_id(actor, key)?;
        let operation = Operation::Refund { original };
        let mut state = self.state()?;
        state.authorize(actor)?;
        if let Some(Outcome::Receipt(receipt)) = state.replay(&id, &operation)? {
            return Ok(receipt);
        }
        let settled = state.settled.get(&original).ok_or(Error::ReceiptNotFound)?;
        let token = settled.token.clone();
        let payment = state.payments.get(&token).ok_or(Error::ReceiptNotFound)?;
        if actor.role != Role::Admin && payment.creator != actor.account {
            return Err(Error::ReceiptNotFound);
        }
        if settled.refunded {
            return Err(Error::AlreadyRefunded);
        }
        let prior = settled.receipt;
        let receipt = state.transfer(
            actor,
            prior.recipient,
            prior.payer,
            prior.amount,
            ReceiptKind::Refund { original },
        )?;
        state
            .settled
            .get_mut(&original)
            .expect("locked settled record")
            .refunded = true;
        state
            .payments
            .get_mut(&token)
            .expect("locked payment record")
            .payment
            .status = PaymentStatus::Refunded;
        state
            .idempotency
            .insert(id, (operation, Outcome::Receipt(receipt)));
        Ok(receipt)
    }

    /// Record an already concluded cash sale separately from the digital wallet.
    /// No receipt is created for the digital ledger, no actual money moves, and
    /// the customer identity is not stored. Only cashier/admin may record.
    pub fn record_cash_sale(
        &self,
        actor: Actor,
        amount: Money,
        key: &str,
    ) -> Result<CashSale, Error> {
        if !actor.can_create_or_refund() {
            return Err(Error::Forbidden);
        }
        let id = idempotency_id(actor, key)?;
        let operation = Operation::CashSale { amount };
        let mut state = self.state()?;
        state.authorize(actor)?;
        if let Some(Outcome::CashSale(sale)) = state.replay(&id, &operation)? {
            return Ok(sale);
        }
        if !(1..=MAX_PAYMENT_AMOUNT).contains(&amount) {
            return Err(Error::InvalidAmount);
        }
        let sale = CashSale {
            id: state.last_cash_id.checked_add(1).ok_or(Error::Overflow)?,
            cashier: actor.account,
            amount,
        };
        state.last_cash_id = sale.id;
        state.cash_sales.push(sale);
        state
            .idempotency
            .insert(id, (operation, Outcome::CashSale(sale)));
        Ok(sale)
    }

    /// Cashiers read their own sales; the synthetic administrator sees all.
    pub fn cash_sales(&self, actor: Actor) -> Result<Vec<CashSale>, Error> {
        let state = self.state()?;
        state.authorize(actor)?;
        if !actor.can_create_or_refund() {
            return Err(Error::Forbidden);
        }
        Ok(state
            .cash_sales
            .iter()
            .copied()
            .filter(|sale| actor.role == Role::Admin || actor.account == sale.cashier)
            .collect())
    }

    /// Newest 60 digital transactions, always scoped to the authenticated
    /// wallet, including when called by an administrator. Cash stays separate.
    pub fn transaction_history(&self, actor: Actor) -> Result<Vec<HistoryEntry>, Error> {
        let state = self.state()?;
        state.authorize(actor)?;
        Ok(state
            .audit
            .iter()
            .rev()
            .map(|entry| entry.receipt)
            .filter(|receipt| receipt.payer == actor.account || receipt.recipient == actor.account)
            .take(60)
            .map(|receipt| HistoryEntry {
                original_refunded: state
                    .settled
                    .get(&receipt.id)
                    .is_some_and(|payment| payment.refunded),
                receipt,
            })
            .collect())
    }

    /// The latest 60 entries in the administrative digital audit, avoiding a
    /// full ledger clone for the preview web page.
    pub fn recent_audit(&self, actor: Actor) -> Result<Vec<AuditEntry>, Error> {
        let state = self.state()?;
        state.authorize(actor)?;
        if actor.role != Role::Admin {
            return Err(Error::Forbidden);
        }
        Ok(state.audit.iter().rev().take(60).copied().collect())
    }

    /// Isolated append-only receipts. Only an authenticated administrator may view the list.
    pub fn audit(&self, actor: Actor) -> Result<Vec<AuditEntry>, Error> {
        let state = self.state()?;
        state.authorize(actor)?;
        if actor.role != Role::Admin {
            return Err(Error::Forbidden);
        }
        Ok(state.audit.clone())
    }
}

/// Accepted own-service payment link token: canonical lowercase 128-bit UUID shape.
/// This method does not parse URLs, recognize student-card tokens, or verify authenticity.
pub fn valid_payment_token(token: &str) -> bool {
    token.len() == 36
        && token.as_bytes().iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(b),
        })
}

fn idempotency_id(actor: Actor, key: &str) -> Result<(AccountId, String), Error> {
    if key.is_empty()
        || key.len() > 128
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
    {
        return Err(Error::InvalidIdempotencyKey);
    }
    Ok((actor.account, key.to_owned()))
}
