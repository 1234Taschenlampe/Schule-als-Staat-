use roth_bank::{
    valid_payment_token, Actor, Bank, Error, PaymentStatus, ReceiptKind, Role,
    MAX_PAYMENT_TTL_SECONDS,
};
use std::sync::{Arc, Barrier};

const ADMIN: Actor = Actor {
    account: 1,
    role: Role::Admin,
};
const CASHIER: Actor = Actor {
    account: 2,
    role: Role::Cashier,
};
const STUDENT: Actor = Actor {
    account: 3,
    role: Role::Citizen,
};
const GUEST: Actor = Actor {
    account: 4,
    role: Role::Guest,
};
const MERCHANT: Actor = Actor {
    account: 5,
    role: Role::Merchant,
};
const OTHER_CASHIER: Actor = Actor {
    account: 6,
    role: Role::Cashier,
};
const QR: &str = "00000000-0000-4000-8000-000000000001";
const QR2: &str = "00000000-0000-4000-8000-000000000002";
const NOW: u64 = 10;
const EXPIRY: u64 = 70;

fn bank() -> Bank {
    Bank::new([(1, 0), (2, 0), (3, 100), (4, 90), (5, 0), (6, 0)]).expect("valid synthetic seed")
}

fn create(bank: &Bank, amount: i64, token: &str) {
    bank.create_payment(ADMIN, MERCHANT.account, amount, token, NOW, EXPIRY, token)
        .expect("cashier creates");
}

#[test]
fn qr_review_is_read_only_and_pay_records_exact_integer_debits_and_credits() {
    let bank = bank();
    create(&bank, 37, QR);
    let review = bank.inspect_payment(STUDENT, QR, NOW).unwrap();
    assert_eq!(review.recipient, MERCHANT.account);
    assert_eq!(review.amount, 37);
    assert_eq!(review.status, PaymentStatus::Pending);
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(100));
    assert_eq!(bank.balance(MERCHANT, MERCHANT.account), Ok(0));
    assert!(bank.audit(ADMIN).unwrap().is_empty());
    let receipt = bank.pay(STUDENT, QR, NOW, "first-pay").unwrap();
    assert_eq!(receipt.amount, 37);
    assert_eq!(receipt.payer, STUDENT.account);
    assert_eq!(receipt.recipient, MERCHANT.account);
    assert_eq!(receipt.kind, ReceiptKind::Payment);
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(63));
    assert_eq!(bank.balance(MERCHANT, MERCHANT.account), Ok(37));
    assert_eq!(
        bank.inspect_payment(STUDENT, QR, NOW).unwrap().status,
        PaymentStatus::Paid
    );
    assert_eq!(bank.audit(ADMIN).unwrap()[0].receipt, receipt);
}

#[test]
fn authorized_refund_is_a_separate_audit_entry_and_may_not_repeat() {
    let bank = bank();
    bank.create_payment(
        CASHIER,
        CASHIER.account,
        37,
        QR,
        NOW,
        EXPIRY,
        "sale-request",
    )
    .unwrap();
    let sale = bank.pay(STUDENT, QR, NOW, "sale").unwrap();
    assert_eq!(
        bank.refund(OTHER_CASHIER, sale.id, "foreign"),
        Err(Error::ReceiptNotFound)
    );
    assert_eq!(
        bank.refund(STUDENT, sale.id, "citizen"),
        Err(Error::Forbidden)
    );
    let refund = bank.refund(CASHIER, sale.id, "refund").unwrap();
    assert_ne!(sale.id, refund.id);
    assert_eq!(refund.payer, sale.recipient);
    assert_eq!(refund.recipient, sale.payer);
    assert_eq!(refund.amount, sale.amount);
    assert_eq!(refund.kind, ReceiptKind::Refund { original: sale.id });
    assert_eq!(bank.refund(CASHIER, sale.id, "refund"), Ok(refund));
    assert_eq!(
        bank.refund(ADMIN, sale.id, "refund-again"),
        Err(Error::AlreadyRefunded)
    );
    assert_eq!(
        bank.refund(ADMIN, refund.id, "refund-of-refund"),
        Err(Error::ReceiptNotFound)
    );
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(100));
    assert_eq!(bank.balance(CASHIER, CASHIER.account), Ok(0));
    assert_eq!(
        bank.inspect_payment(STUDENT, QR, NOW).unwrap().status,
        PaymentStatus::Refunded
    );
    let audit = bank.audit(ADMIN).unwrap();
    assert_eq!(audit.len(), 2);
    assert_eq!(audit[1].actor, CASHIER.account);
}

#[test]
fn qr_expiry_at_boundary_and_out_of_contract_inputs_do_not_change_balances() {
    let bank = bank();
    for token in ["", "00000000-0000-4000-8000-00000000000G", "x", "?pay=hi"] {
        assert!(!valid_payment_token(token));
    }
    assert!(valid_payment_token(QR));
    assert_eq!(
        bank.create_payment(ADMIN, MERCHANT.account, 100, QR, NOW, NOW, "expiry"),
        Err(Error::InvalidExpiry)
    );
    assert_eq!(
        bank.create_payment(
            ADMIN,
            MERCHANT.account,
            100,
            QR,
            NOW,
            NOW + MAX_PAYMENT_TTL_SECONDS + 1,
            "expiry"
        ),
        Err(Error::InvalidExpiry)
    );
    for amount in [0, -1, i64::MIN, 1_000_001] {
        assert_eq!(
            bank.create_payment(ADMIN, MERCHANT.account, amount, QR, NOW, EXPIRY, "amount"),
            Err(Error::InvalidAmount)
        );
    }
    assert_eq!(
        bank.create_payment(
            ADMIN,
            MERCHANT.account,
            100,
            QR,
            NOW,
            EXPIRY,
            "invalid quote'"
        ),
        Err(Error::InvalidIdempotencyKey)
    );
    create(&bank, 100, QR);
    assert_eq!(
        bank.inspect_payment(STUDENT, QR, EXPIRY).unwrap().status,
        PaymentStatus::Expired
    );
    assert_eq!(
        bank.pay(STUDENT, QR, EXPIRY, "late"),
        Err(Error::PaymentExpired)
    );
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(100));
    assert!(bank.audit(ADMIN).unwrap().is_empty());
}

#[test]
fn idempotency_retries_require_same_business_intent_and_preserve_original_token() {
    let bank = bank();
    let original = bank
        .create_payment(ADMIN, MERCHANT.account, 38, QR, NOW, EXPIRY, "create")
        .unwrap();
    assert_eq!(
        bank.create_payment(
            ADMIN,
            MERCHANT.account,
            38,
            QR2,
            NOW + 1,
            EXPIRY + 1,
            "create"
        ),
        Ok(original)
    );
    assert_eq!(
        bank.create_payment(ADMIN, MERCHANT.account, 39, QR2, NOW, EXPIRY, "create"),
        Err(Error::IdempotencyConflict)
    );
    assert_eq!(
        bank.create_payment(
            ADMIN,
            MERCHANT.account,
            38,
            QR,
            NOW,
            EXPIRY,
            "attempt-new-create"
        ),
        Err(Error::TokenAlreadyExists)
    );
    create(&bank, 38, QR2);
    let settled = bank.pay(STUDENT, QR, NOW, "retry").unwrap();
    assert_eq!(bank.pay(STUDENT, QR, EXPIRY, "retry"), Ok(settled));
    assert_eq!(
        bank.pay(STUDENT, QR2, NOW, "retry"),
        Err(Error::IdempotencyConflict)
    );
    assert_eq!(
        bank.pay(GUEST, QR, NOW, "retry"),
        Err(Error::PaymentAlreadyPaid)
    );
    assert_eq!(bank.audit(ADMIN).unwrap().len(), 1);
}

#[test]
fn insufficient_funds_and_credits_overflow_cannot_partially_commit() {
    let bank = Bank::new([(1, 0), (2, 0), (3, 100), (4, 90), (5, i64::MAX)]).unwrap();
    create(&bank, 100, QR);
    assert_eq!(
        bank.pay(GUEST, QR, NOW, "failed"),
        Err(Error::InsufficientFunds)
    );
    assert_eq!(bank.pay(STUDENT, QR, NOW, "failed"), Err(Error::Overflow));
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(100));
    assert_eq!(bank.balance(GUEST, GUEST.account), Ok(90));
    assert_eq!(bank.balance(MERCHANT, MERCHANT.account), Ok(i64::MAX));
    assert_eq!(
        bank.inspect_payment(STUDENT, QR, NOW).unwrap().status,
        PaymentStatus::Pending
    );
    assert!(bank.audit(ADMIN).unwrap().is_empty());
}

#[test]
fn refund_with_insufficient_recipient_funds_leaves_original_payment_unchanged() {
    let bank = bank();
    create(&bank, 100, QR);
    let payment = bank.pay(STUDENT, QR, NOW, "paid").unwrap();
    bank.create_payment(ADMIN, GUEST.account, 100, QR2, NOW, EXPIRY, "second")
        .unwrap();
    bank.pay(MERCHANT, QR2, NOW, "spend").unwrap();
    assert_eq!(
        bank.refund(ADMIN, payment.id, "without-balance"),
        Err(Error::InsufficientFunds)
    );
    assert_eq!(
        bank.inspect_payment(STUDENT, QR, NOW).unwrap().status,
        PaymentStatus::Paid
    );
    assert_eq!(bank.audit(ADMIN).unwrap().len(), 2);
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(0));
    assert_eq!(bank.balance(MERCHANT, MERCHANT.account), Ok(0));
    assert_eq!(bank.balance(GUEST, GUEST.account), Ok(190));
}

#[test]
fn expired_or_unknown_actors_and_roles_do_not_gain_authorized_scope() {
    let bank = bank();
    let unknown = Actor {
        account: 999,
        role: Role::Admin,
    };
    assert_eq!(
        bank.balance(unknown, STUDENT.account),
        Err(Error::UnknownAccount)
    );
    assert_eq!(bank.balance(STUDENT, GUEST.account), Err(Error::Forbidden));
    assert_eq!(bank.audit(CASHIER), Err(Error::Forbidden));
    assert_eq!(
        bank.create_payment(
            CASHIER,
            MERCHANT.account,
            100,
            QR,
            NOW,
            EXPIRY,
            "third-party-wallet"
        ),
        Err(Error::Forbidden)
    );
    assert_eq!(
        bank.create_payment(GUEST, MERCHANT.account, 100, QR, NOW, EXPIRY, "not-cashier"),
        Err(Error::Forbidden)
    );
    bank.create_payment(
        ADMIN,
        STUDENT.account,
        100,
        QR,
        NOW,
        EXPIRY,
        "only-guest-or-other",
    )
    .unwrap();
    assert_eq!(bank.pay(STUDENT, QR, NOW, "self"), Err(Error::SelfPayment));
    assert_eq!(
        bank.inspect_payment(unknown, QR, NOW),
        Err(Error::UnknownAccount)
    );
    assert!(bank.audit(ADMIN).unwrap().is_empty());
}

#[test]
fn different_payers_cannot_settle_one_token_twice_in_parallel() {
    let bank = bank();
    create(&bank, 40, QR);
    let barrier = Arc::new(Barrier::new(2));
    let tasks = [STUDENT, GUEST].map(|actor| {
        let bank = bank.clone();
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            barrier.wait();
            bank.pay(actor, QR, NOW, "concurrent")
        })
    });
    let results = tasks.map(|t| t.join().unwrap());
    assert_eq!(results.iter().filter(|res| res.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|res| **res == Err(Error::PaymentAlreadyPaid))
            .count(),
        1
    );
    assert_eq!(bank.balance(MERCHANT, MERCHANT.account), Ok(40));
    let remaining = bank.balance(STUDENT, STUDENT.account).unwrap()
        + bank.balance(GUEST, GUEST.account).unwrap();
    assert_eq!(remaining, 150);
    assert_eq!(bank.audit(ADMIN).unwrap().len(), 1);
}

#[test]
fn retries_across_sixteen_threads_produce_the_same_receipt() {
    let bank = bank();
    create(&bank, 40, QR);
    let barrier = Arc::new(Barrier::new(16));
    let tasks = (0..16)
        .map(|_| {
            let bank = bank.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                bank.pay(STUDENT, QR, NOW, "same-key").unwrap()
            })
        })
        .collect::<Vec<_>>();
    let receipts = tasks
        .into_iter()
        .map(|t| t.join().unwrap())
        .collect::<Vec<_>>();
    assert!(receipts.iter().all(|r| *r == receipts[0]));
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(60));
    assert_eq!(bank.audit(ADMIN).unwrap().len(), 1);
}

#[test]
fn parallel_distinct_requests_cannot_overdraw_one_wallet() {
    let bank = bank();
    create(&bank, 60, QR);
    create(&bank, 60, QR2);
    let barrier = Arc::new(Barrier::new(2));
    let tasks = [QR, QR2].map(|token| {
        let bank = bank.clone();
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            barrier.wait();
            bank.pay(STUDENT, token, NOW, token)
        })
    });
    let results = tasks.map(|t| t.join().unwrap());
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| **r == Err(Error::InsufficientFunds))
            .count(),
        1
    );
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(40));
    assert_eq!(bank.balance(MERCHANT, MERCHANT.account), Ok(60));
}

#[test]
fn parallel_refunds_allow_one_reversal_only() {
    let bank = bank();
    bank.create_payment(
        CASHIER,
        CASHIER.account,
        40,
        QR,
        NOW,
        EXPIRY,
        "sale-request",
    )
    .unwrap();
    let sale = bank.pay(STUDENT, QR, NOW, "paid").unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let tasks = [ADMIN, CASHIER].map(|actor| {
        let bank = bank.clone();
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            barrier.wait();
            bank.refund(actor, sale.id, "refund")
        })
    });
    let results = tasks.map(|t| t.join().unwrap());
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| **r == Err(Error::AlreadyRefunded))
            .count(),
        1
    );
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(100));
    assert_eq!(bank.balance(CASHIER, CASHIER.account), Ok(0));
    assert_eq!(bank.audit(ADMIN).unwrap().len(), 2);
}

#[test]
fn invalid_seeds_fail_closed() {
    for data in [[(3, 1), (3, 2)], [(4, -1), (5, 0)], [(0, 100), (5, 0)]] {
        assert!(matches!(Bank::new(data), Err(Error::InvalidSeed)));
    }
}

#[test]
fn cash_sale_is_separate_from_digital_balances_and_read_scoped() {
    let bank = bank();
    assert_eq!(
        bank.record_cash_sale(STUDENT, 27, "sale"),
        Err(Error::Forbidden)
    );
    assert_eq!(
        bank.record_cash_sale(CASHIER, 0, "invalid"),
        Err(Error::InvalidAmount)
    );
    let sale = bank.record_cash_sale(CASHIER, 27, "sale").unwrap();
    let other = bank.record_cash_sale(OTHER_CASHIER, 27, "sale").unwrap();
    assert_eq!(sale.amount, 27);
    assert_eq!(sale.cashier, CASHIER.account);
    assert_ne!(sale.id, other.id);
    assert_eq!(bank.record_cash_sale(CASHIER, 27, "sale"), Ok(sale));
    assert_eq!(
        bank.record_cash_sale(CASHIER, 30, "sale"),
        Err(Error::IdempotencyConflict)
    );
    assert_eq!(bank.cash_sales(STUDENT), Err(Error::Forbidden));
    assert_eq!(bank.cash_sales(CASHIER), Ok(vec![sale]));
    assert_eq!(bank.cash_sales(OTHER_CASHIER), Ok(vec![other]));
    assert_eq!(bank.cash_sales(ADMIN), Ok(vec![sale, other]));
    assert_eq!(bank.balance(CASHIER, CASHIER.account), Ok(0));
    assert_eq!(bank.balance(STUDENT, STUDENT.account), Ok(100));
    assert!(bank.audit(ADMIN).unwrap().is_empty());
}
