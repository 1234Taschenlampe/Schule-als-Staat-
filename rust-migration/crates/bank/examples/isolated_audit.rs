//! No arguments, data files, network traffic, or production integrations.
//! Prints an aggregate report after a fresh synthetic sale, refund, and cash record.

use roth_bank::{Actor, Bank, PaymentStatus, Role};

const EXAMPLE_TOKEN: &str = "00000000-0000-4000-8000-000000000001";

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let admin = Actor {
        account: 1,
        role: Role::Admin,
    };
    let cashier = Actor {
        account: 2,
        role: Role::Cashier,
    };
    let guest = Actor {
        account: 3,
        role: Role::Guest,
    };
    let bank = Bank::new([(1, 0), (2, 0), (3, 500)])?;
    let request = bank.create_payment(
        cashier,
        cashier.account,
        125,
        EXAMPLE_TOKEN,
        1,
        601,
        "request",
    )?;
    let reviewed = bank.inspect_payment(guest, &request.token, 2)?;
    assert_eq!(reviewed.status, PaymentStatus::Pending);
    assert_eq!(bank.balance(guest, guest.account)?, 500);
    let purchase = bank.pay(guest, &request.token, 3, "payment")?;
    assert_eq!(bank.pay(guest, &request.token, 4, "payment")?, purchase);
    let refund = bank.refund(cashier, purchase.id, "refund")?;
    assert_eq!(bank.refund(cashier, purchase.id, "refund")?, refund);
    let cash = bank.record_cash_sale(cashier, 75, "physical-sale")?;
    assert_eq!(bank.record_cash_sale(cashier, 75, "physical-sale")?, cash);
    let digital_entries = bank.audit(admin)?.len();
    let cash_sales = bank.cash_sales(admin)?.len();
    let final_guest_balance = bank.balance(guest, guest.account)?;
    assert_eq!(
        (digital_entries, cash_sales, final_guest_balance),
        (2, 1, 500)
    );
    assert_eq!(bank.balance(cashier, cashier.account)?, 0);
    println!(
        "{{\"isolated_synthetic\":true,\"digital_entries\":{digital_entries},\"cash_sales\":{cash_sales},\"balance_restored\":true}}"
    );
    Ok(())
}
