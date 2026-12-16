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

    // Vault transfers first, then deposit credits against surplus.
    token_client.transfer(&f.vault, &f.adapter, &4_000);
    client.deposit(&f.vault, &4_000);
    assert_eq!(client.balance(&f.vault), 4_000);
    assert_eq!(client.total_liabilities(), 4_000);

    client.withdraw(&f.vault, &1_500);
    assert_eq!(client.balance(&f.vault), 2_500);
    assert_eq!(token_client.balance(&f.vault), 10_000 - 4_000 + 1_500);
}

#[test]
fn deposit_cannot_exceed_surplus() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    // No tokens transferred yet: credit must fail.
    assert_eq!(
        client.try_deposit(&f.vault, &100),
        Err(Ok(AdapterError::InsufficientSurplus))
    );
    let token_client = token::Client::new(&f.env, &f.token);
    token_client.transfer(&f.vault, &f.adapter, &100);
    assert_eq!(
        client.try_deposit(&f.vault, &101),
        Err(Ok(AdapterError::InsufficientSurplus))
    );
    client.deposit(&f.vault, &100);
    // Surplus consumed; second credit of same tokens fails.
    assert_eq!(
        client.try_deposit(&f.vault, &1),
        Err(Ok(AdapterError::InsufficientSurplus))
    );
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
}

#[test]
fn accrue_yield_is_treasury_funded_simulated() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    client.accrue_yield(&f.treasury, &f.vault, &700);
    assert_eq!(client.balance(&f.vault), 700);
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
    let token_client = token::Client::new(&f.env, &f.token);
    token_client.transfer(&f.vault, &f.adapter, &1_000);
    client.deposit(&f.vault, &1_000);

    // No authorization entries at all: a third party cannot pull the
    // vault's balance, even though funds would go to the vault itself.
    f.env.set_auths(&[]);
    assert!(client.try_withdraw(&f.vault, &1_000).is_err());
    assert_eq!(client.balance(&f.vault), 1_000);
    assert_eq!(client.total_liabilities(), 1_000);
}

#[test]
fn accrue_yield_never_appears_as_surplus() {
    let f = setup();
    let client = YieldVaultAdapterClient::new(&f.env, &f.adapter);

    // accrue_yield moves treasury tokens AND increments liabilities in the
    // same call, so the yield is never unclaimed surplus.
    client.accrue_yield(&f.treasury, &f.vault, &700);
    assert_eq!(client.total_liabilities(), 700);
    assert_eq!(
        client.try_deposit(&f.vault, &1),
        Err(Ok(AdapterError::InsufficientSurplus))
    );
    let stranger = Address::generate(&f.env);
    assert_eq!(
        client.try_deposit(&stranger, &700),
        Err(Ok(AdapterError::InsufficientSurplus))
    );
}
