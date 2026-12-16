use super::*;
use soroban_sdk::{
    testutils::Address as _,
    token::{self, StellarAssetClient},
};

struct Fixture {
    env: Env,
    adapter: Address,
    token: Address,
    vault: Address,
    treasury: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let adapter = env.register(YieldVaultAdapter, (token.clone(),));
    let vault = Address::generate(&env);
    let treasury = Address::generate(&env);
    let sac = StellarAssetClient::new(&env, &token);
    sac.mint(&vault, &10_000);
    sac.mint(&treasury, &5_000);
    Fixture {
        env,
        adapter,
        token,
        vault,
        treasury,
    }
}

#[test]
fn deposit_withdraw_roundtrip() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    // Pull-based: deposit itself moves the tokens, exact amount, exact credit.
    client.deposit(&f.vault, &4_000);
    assert_eq!(token_client.balance(&f.vault), 6_000);
    assert_eq!(token_client.balance(&f.adapter), 4_000);
    assert_eq!(client.balance(&f.vault), 4_000);
    assert_eq!(client.redeemable_value(&f.vault), 4_000);
    assert_eq!(client.total_liabilities(), 4_000);

    client.withdraw(&f.vault, &1_500);
    assert_eq!(client.balance(&f.vault), 2_500);
    assert_eq!(client.redeemable_value(&f.vault), 2_500);
    assert_eq!(token_client.balance(&f.vault), 10_000 - 4_000 + 1_500);
}

#[test]
fn deposit_pulls_exact_amount_and_credits_exact_amount() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    // No pre-transfer needed or wanted; deposit pulls.
    client.deposit(&f.vault, &123);
    assert_eq!(token_client.balance(&f.vault), 10_000 - 123);
    assert_eq!(client.balance(&f.vault), 123);

    // Deposit above the depositor's token balance fails in the SAC pull and
    // credits nothing (atomic rollback).
    assert!(client.try_deposit(&f.vault, &1_000_000).is_err());
    assert_eq!(client.balance(&f.vault), 123);
    assert_eq!(client.total_liabilities(), 123);
    assert_eq!(token_client.balance(&f.adapter), 123);
}

#[test]
fn racing_claim_impossible_loose_tokens_unclaimable() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);
    let attacker = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&attacker, &50);

    // Loose tokens land on the adapter outside deposit (the v1 racing-claim
    // window: an in-flight / stray transfer sitting as unaccounted surplus).
    token_client.transfer(&f.vault, &f.adapter, &4_000);
    assert_eq!(token_client.balance(&f.adapter), 4_000);
    assert_eq!(client.total_liabilities(), 0);
    assert_eq!(client.redeemable_value(&f.vault), 0);
    assert_eq!(client.redeemable_value(&attacker), 0);

    // Attacker cannot claim the loose 4,000: deposit pulls from the attacker
    // themself. Depositing 4,000 fails (attacker only holds 50)...
    assert!(client.try_deposit(&attacker, &4_000).is_err());
    assert_eq!(client.balance(&attacker), 0);
    // ...and depositing their own 50 credits exactly 50, not 50 + loose.
    client.deposit(&attacker, &50);
    assert_eq!(client.balance(&attacker), 50);
    assert_eq!(client.redeemable_value(&attacker), 50);
    assert_eq!(client.total_liabilities(), 50);
    // Withdraw is capped at the credited 50; the loose 4,000 stays locked.
    assert_eq!(
        client.try_withdraw(&attacker, &51),
        Err(Ok(AdapterError::InsufficientBalance))
    );
    client.withdraw(&attacker, &50);
    assert_eq!(token_client.balance(&attacker), 50);
    assert_eq!(token_client.balance(&f.adapter), 4_000);
    assert_eq!(client.total_liabilities(), 0);

    // Even the original sender cannot retro-claim loose tokens: a deposit by
    // the vault pulls fresh tokens and credits only that fresh amount.
    client.deposit(&f.vault, &10);
    assert_eq!(client.balance(&f.vault), 10);
    assert_eq!(token_client.balance(&f.adapter), 4_010);
    client.withdraw(&f.vault, &10);
    assert_eq!(token_client.balance(&f.adapter), 4_000);
}

#[test]
fn deposit_requires_depositor_auth() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    f.env.set_auths(&[]);
    assert!(client.try_deposit(&f.vault, &100).is_err());
    assert_eq!(client.balance(&f.vault), 0);
    assert_eq!(client.total_liabilities(), 0);
}

#[test]
fn withdraw_cannot_exceed_balance() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    assert_eq!(
        client.try_withdraw(&f.vault, &1),
        Err(Ok(AdapterError::InsufficientBalance))
    );
    assert_eq!(
        client.try_withdraw(&f.vault, &0),
        Err(Ok(AdapterError::AmountNotPositive))
    );
    assert_eq!(
        client.try_deposit(&f.vault, &-5),
        Err(Ok(AdapterError::AmountNotPositive))
    );
    assert_eq!(
        client.try_deposit(&f.vault, &0),
        Err(Ok(AdapterError::AmountNotPositive))
    );
}

#[test]
fn accrue_yield_is_treasury_funded_simulated() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    client.accrue_yield(&f.treasury, &f.vault, &700);
    assert_eq!(client.balance(&f.vault), 700);
    assert_eq!(client.redeemable_value(&f.vault), 700);
    assert_eq!(client.total_yield_accrued(), 700);
    assert_eq!(token_client.balance(&f.treasury), 5_000 - 700);
    assert_eq!(token_client.balance(&f.adapter), 700);

    // Accrued (simulated) yield is withdrawable like principal.
    client.withdraw(&f.vault, &700);
    assert_eq!(token_client.balance(&f.vault), 10_700);
}

#[test]
fn withdraw_requires_owner_auth() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    client.deposit(&f.vault, &1_000);

    // No authorization entries at all: a third party cannot pull the
    // vault's balance, even though funds would go to the vault itself.
    f.env.set_auths(&[]);
    assert!(client.try_withdraw(&f.vault, &1_000).is_err());
    assert_eq!(client.balance(&f.vault), 1_000);
    assert_eq!(client.total_liabilities(), 1_000);
}

#[test]
fn accrue_yield_never_appears_as_claimable_surplus() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    // accrue_yield moves treasury tokens AND increments liabilities in the
    // same call; there is no surplus for anyone else to claim afterwards.
    client.accrue_yield(&f.treasury, &f.vault, &700);
    assert_eq!(client.total_liabilities(), 700);
    let stranger = Address::generate(&f.env);
    assert_eq!(client.redeemable_value(&stranger), 0);
    assert!(client.try_deposit(&stranger, &700).is_err()); // pulls from stranger: no funds
    assert_eq!(client.balance(&stranger), 0);
    assert_eq!(token_client.balance(&f.adapter), 700);
}

/// Deterministic stateful sequence (fixed-seed LCG; no proptest dependency —
/// see BUILD-REPORT v2 note). Invariants after every op:
/// liabilities == sum of credited balances; adapter token balance ==
/// liabilities + loose; no account can withdraw more than credited.
#[test]
fn stateful_sequence_invariants_hold() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);
    let accounts = [
        f.vault.clone(),
        f.treasury.clone(),
        Address::generate(&f.env),
    ];
    StellarAssetClient::new(&f.env, &f.token).mint(&accounts[2], &3_000);

    let mut credited = [0_i128; 3];
    let mut loose = 0_i128;
    let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = move || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 33) as u32
    };

    for _ in 0..200 {
        let idx = (next() % 3) as usize;
        let amount = (next() % 400 + 1) as i128;
        match next() % 4 {
            0 => {
                // deposit: succeeds iff the account holds enough tokens
                let held = token_client.balance(&accounts[idx]);
                let res = client.try_deposit(&accounts[idx], &amount);
                if held >= amount {
                    assert!(res.is_ok());
                    credited[idx] += amount;
                } else {
                    assert!(res.is_err());
                }
            }
            1 => {
                let res = client.try_withdraw(&accounts[idx], &amount);
                if credited[idx] >= amount {
                    assert!(res.is_ok());
                    credited[idx] -= amount;
                } else {
                    assert_eq!(res, Err(Ok(AdapterError::InsufficientBalance)));
                }
            }
            2 => {
                // loose transfer straight to the adapter: never credited
                let held = token_client.balance(&accounts[idx]);
                if held >= amount {
                    token_client.transfer(&accounts[idx], &f.adapter, &amount);
                    loose += amount;
                }
            }
            _ => {
                // simulated yield from treasury to the chosen account
                let held = token_client.balance(&f.treasury);
                let res = client.try_accrue_yield(&f.treasury, &accounts[idx], &amount);
                if held >= amount {
                    assert!(res.is_ok());
                    credited[idx] += amount;
                } else {
                    assert!(res.is_err());
                }
            }
        }
        let total: i128 = credited.iter().sum();
        assert_eq!(client.total_liabilities(), total);
        assert_eq!(token_client.balance(&f.adapter), total + loose);
        for (i, account) in accounts.iter().enumerate() {
            assert_eq!(client.balance(account), credited[i]);
            assert_eq!(client.redeemable_value(account), credited[i]);
        }
    }
}

#[test]
fn max_withdrawable_equals_credited_balance_not_loose_tokens() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    assert_eq!(client.max_withdrawable(&f.vault), 0);
    client.deposit(&f.vault, &4_000);
    assert_eq!(client.max_withdrawable(&f.vault), 4_000);
    assert_eq!(client.max_withdrawable(&f.vault), client.redeemable_value(&f.vault));

    // Loose tokens raise held cash but are never claimable, so they do
    // not raise max_withdrawable for anyone.
    token_client.transfer(&f.treasury, &f.adapter, &3_000);
    assert_eq!(token_client.balance(&f.adapter), 7_000);
    assert_eq!(client.max_withdrawable(&f.vault), 4_000);
    assert_eq!(client.max_withdrawable(&f.treasury), 0);

    // Simulated (treasury-funded) yield is credited, so it is withdrawable.
    client.accrue_yield(&f.treasury, &f.vault, &500);
    assert_eq!(client.max_withdrawable(&f.vault), 4_500);
    client.withdraw(&f.vault, &4_500);
    assert_eq!(client.max_withdrawable(&f.vault), 0);
    assert_eq!(token_client.balance(&f.adapter), 3_000); // loose stays locked
}

#[test]
fn ttl_extended_on_deposit_accrue_and_withdraw() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    client.deposit(&f.vault, &1_000);
    client.accrue_yield(&f.treasury, &f.vault, &100);
    f.env.as_contract(&f.adapter, || {
        let persistent_ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Balance(f.vault.clone()));
        assert!(
            persistent_ttl >= TTL_EXTEND_TO - 1,
            "persistent balance ttl {persistent_ttl}"
        );
        let instance_ttl = f.env.storage().instance().get_ttl();
        assert!(
            instance_ttl >= TTL_EXTEND_TO - 1,
            "instance ttl {instance_ttl}"
        );
    });
    client.withdraw(&f.vault, &1_100);
    assert_eq!(client.balance(&f.vault), 0);
    f.env.as_contract(&f.adapter, || {
        let persistent_ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Balance(f.vault.clone()));
        assert!(persistent_ttl >= TTL_EXTEND_TO - 1);
    });
}
