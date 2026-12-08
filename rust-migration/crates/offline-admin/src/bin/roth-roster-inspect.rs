//! Safe local header inspection; deliberately does not invoke cryptography or network.
use roth_offline_admin::{inspect_envelope, read_bounded_transfer};
use std::{env, fs::File, process::ExitCode};

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let Some(path) = args.next() else {
        eprintln!("Usage: roth-roster-inspect <sealed-file>");
        return ExitCode::from(2);
    };
    if args.next().is_some() {
        eprintln!("Usage: roth-roster-inspect <sealed-file>");
        return ExitCode::from(2);
    }
    let file = match File::open(path) {
        Ok(file) => file,
        Err(_) => {
            eprintln!("Cannot open the local transfer.");
            return ExitCode::FAILURE;
        }
    };
    let bytes = match read_bounded_transfer(file) {
        Ok(bytes) => bytes,
        Err(_) => {
            eprintln!("The local transfer is unreadable or oversized.");
            return ExitCode::FAILURE;
        }
    };
    match inspect_envelope(&bytes) {
        Ok(count) => {
            println!("SASROSTER1: {count} bytes. Framing only; not decrypted or authenticated.");
            ExitCode::SUCCESS
        }
        Err(_) => {
            eprintln!("Invalid SASROSTER1 framing.");
            ExitCode::FAILURE
        }
    }
}
