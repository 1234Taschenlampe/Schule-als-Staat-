use roth_bank::{Actor, Bank, Error, Role};

const STUDENT: Actor = Actor {
    account: 1,
    role: Role::Citizen,
};
const OTHER: Actor = Actor {
    account: 2,
    role: Role::Citizen,
};
const CASHIER: Actor = Actor {
    account: 3,
    role: Role::Cashier,
};
const ADMIN: Actor = Actor {
    account: 4,
    role: Role::Admin,
};

#[test]
fn own_entries_are_filtered_before_limit_and_cash_never_enters_history() {
    let bank = Bank::new([(1, 200), (2, 200), (3, 0), (4, 0)]).unwrap();
    let mut first = None;
    for id in 1..=68 {
        let token = format!("00000000-0000-4000-8000-{id:012x}");
        bank.create_payment(CASHIER, CASHIER.account, 1, &token, 0, 100, &token)
            .unwrap();
        let payer = if id < 8 { OTHER } else { STUDENT };
        let row = bank.pay(payer, &token, 1, &token).unwrap();
        first.get_or_insert(row);
    }
    bank.record_cash_sale(CASHIER, 775, "key-cash").unwrap();
    assert_eq!(
        bank.refund(ADMIN, first.unwrap().id, "reverse-other")
            .unwrap()
            .id,
        69
    );
    let list = bank.transaction_history(STUDENT).unwrap();
    assert_eq!(list.len(), 60);
    assert_eq!(list[0].receipt.id, 68);
    assert_eq!(list.last().unwrap().receipt.id, 9);
    assert!(list
        .iter()
        .all(|row| row.receipt.amount == 1 && row.receipt.payer == STUDENT.account));
    let other = bank.transaction_history(OTHER).unwrap();
    assert_eq!(other.len(), 8);
    assert_eq!(other[0].receipt.id, 69);
    assert!(other.last().unwrap().original_refunded);
    assert!(bank.transaction_history(ADMIN).unwrap().is_empty());
    assert_eq!(bank.recent_audit(STUDENT), Err(Error::Forbidden));
    let admin = bank.recent_audit(ADMIN).unwrap();
    assert_eq!(admin.len(), 60);
    assert_eq!(admin[0].receipt.id, 69);
    assert!(admin.iter().all(|row| row.receipt.amount == 1));
}
