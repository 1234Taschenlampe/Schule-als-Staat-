use roth_local_store::{FixtureState, FixtureStore};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// No identity or free text. Capped to the synthetic roster population.
#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct FixtureTally {
    option_a: u16,
    option_b: u16,
}

impl FixtureState for FixtureTally {
    const KIND: &'static str = "fixture-vote-tally";
    const VERSION: u32 = 1;

    fn validate_fixture(&self) -> bool {
        u32::from(self.option_a) + u32::from(self.option_b) <= 991
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("Pass an existing dedicated absolute demo directory")?,
    );
    let store = FixtureStore::<FixtureTally>::new(&dir, 4096)?;
    if store.read()?.is_none() {
        store.replace(
            None,
            &FixtureTally {
                option_a: 1,
                option_b: 0,
            },
        )?;
    }
    drop(store);
    // Reopen without any process memory from the prior store instance.
    let restored = FixtureStore::<FixtureTally>::new(dir, 4096)?
        .read()?
        .ok_or("snapshot missing after reopen")?;
    println!(
        "Revision {}: {} / {} synthetic votes",
        restored.revision, restored.payload.option_a, restored.payload.option_b
    );
    Ok(())
}
