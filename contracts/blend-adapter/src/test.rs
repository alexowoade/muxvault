use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::Address as _,
    token::{self, StellarAssetClient},
    Map,
};

// ---- Mock Blend pool: verified interface, Blend conversion semantics ----
// Supply mints floor(amount * SCALAR_12 / b_rate) b_tokens and pulls
// `amount` from spender; Withdraw burns ceil(amount * SCALAR_12 / b_rate),
// clipping to the position (tokens_out = floor(b * b_rate / SCALAR_12))
// exactly like blend-contracts-v2 apply_withdraw, including its
// require_utilization_below_100 panic when post-burn supply underlying is
// not strictly above liabilities underlying ceil(d_supply*d_rate/SCALAR_12).
// get_reserve reports real b_supply/d_supply totals so max_withdrawable
// is exercised against the same inputs as the live pool. `set_b_rate`
// simulates interest accrual, `set_d_supply` simulates borrowing
// (liabilities; borrowed cash leaving the pool is modelled by tests
// transferring tokens out where it matters), `set_evil` makes Supply try
// to pull amount + 1.
#[contract]
pub struct MockBlendPool;

#[contracttype]
pub enum MockKey {
    Asset,
    BRate,
    Supply(Address),
    Evil,
    TotalSupply,
    DSupply,
}

#[contractimpl]
impl MockBlendPool {
    pub fn __constructor(env: Env, asset: Address) {
        env.storage().instance().set(&MockKey::Asset, &asset);
        env.storage().instance().set(&MockKey::BRate, &SCALAR_12);
        env.storage().instance().set(&MockKey::Evil, &false);
        env.storage().instance().set(&MockKey::TotalSupply, &0_i128);
        env.storage().instance().set(&MockKey::DSupply, &0_i128);
    }

    pub fn set_d_supply(env: Env, d_supply: i128) {
        env.storage().instance().set(&MockKey::DSupply, &d_supply);
    }

    pub fn set_b_rate(env: Env, b_rate: i128) {
        env.storage().instance().set(&MockKey::BRate, &b_rate);
    }

    pub fn set_evil(env: Env, evil: bool) {
        env.storage().instance().set(&MockKey::Evil, &evil);
    }

    pub fn submit(
        env: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions {
        spender.require_auth();
        if from != spender {
            from.require_auth();
        }
        let asset: Address = env.storage().instance().get(&MockKey::Asset).unwrap();
        let b_rate: i128 = env.storage().instance().get(&MockKey::BRate).unwrap();
        let evil: bool = env.storage().instance().get(&MockKey::Evil).unwrap();
        let token_client = token::Client::new(&env, &asset);
        for request in requests.iter() {
            assert_eq!(request.address, asset);
            let supply: i128 = env
                .storage()
                .persistent()
                .get(&MockKey::Supply(from.clone()))
                .unwrap_or(0);
            match request.request_type {
                REQUEST_SUPPLY => {
                    let pull = if evil { request.amount + 1 } else { request.amount };
                    token_client.transfer(&spender, &env.current_contract_address(), &pull);
                    let minted = request.amount * SCALAR_12 / b_rate;
                    env.storage()
                        .persistent()
                        .set(&MockKey::Supply(from.clone()), &(supply + minted));
                    let total: i128 =
                        env.storage().instance().get(&MockKey::TotalSupply).unwrap();
                    env.storage()
                        .instance()
                        .set(&MockKey::TotalSupply, &(total + minted));
                }
                REQUEST_WITHDRAW => {
                    let mut to_burn = (request.amount * SCALAR_12 + b_rate - 1) / b_rate;
                    let mut tokens_out = request.amount;
                    if to_burn > supply {
                        to_burn = supply;
                        tokens_out = supply * b_rate / SCALAR_12;
                    }
                    // Blend require_utilization_below_100: post-burn
                    // supply underlying must stay strictly above
                    // liabilities underlying (d_rate = SCALAR_12 here).
                    let total: i128 =
                        env.storage().instance().get(&MockKey::TotalSupply).unwrap();
                    let d_supply: i128 =
                        env.storage().instance().get(&MockKey::DSupply).unwrap();
                    let liabilities = d_supply; // ceil(d_supply * 1.0)
                    if liabilities > 0
                        && (total - to_burn) * b_rate / SCALAR_12 <= liabilities
                    {
                        panic!("InvalidUtilRate: utilization >= 100%");
                    }
                    env.storage()
                        .persistent()
                        .set(&MockKey::Supply(from.clone()), &(supply - to_burn));
                    env.storage()
                        .instance()
                        .set(&MockKey::TotalSupply, &(total - to_burn));
                    token_client.transfer(&env.current_contract_address(), &to, &tokens_out);
                }
                _ => panic!("unsupported request type"),
            }
        }
        Self::get_positions(env, from)
    }

    pub fn get_positions(env: Env, address: Address) -> Positions {
        let supply: i128 = env
            .storage()
            .persistent()
            .get(&MockKey::Supply(address))
            .unwrap_or(0);
        let mut supply_map = Map::new(&env);
        if supply != 0 {
            supply_map.set(0_u32, supply);
        }
        Positions {
            liabilities: Map::new(&env),
            collateral: Map::new(&env),
            supply: supply_map,
        }
    }

    pub fn get_reserve(env: Env, asset: Address) -> Reserve {
        let b_rate: i128 = env.storage().instance().get(&MockKey::BRate).unwrap();
        Reserve {
            asset,
            config: ReserveConfig {
                index: 0,
                decimals: 7,
                c_factor: 0,
                l_factor: 0,
                util: 0,
                max_util: 0,
                r_base: 0,
                r_one: 0,
                r_two: 0,
                r_three: 0,
                reactivity: 0,
                supply_cap: i128::MAX,
                enabled: true,
            },
            data: ReserveData {
                d_rate: SCALAR_12,
                b_rate,
                ir_mod: 0,
                b_supply: env.storage().instance().get(&MockKey::TotalSupply).unwrap(),
                d_supply: env.storage().instance().get(&MockKey::DSupply).unwrap(),
                backstop_credit: 0,
                last_time: 0,
            },
            scalar: 10_000_000,
        }
    }
}

struct Fixture {
    env: Env,
    adapter: Address,
    pool: Address,
    token: Address,
    vault: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let pool = env.register(MockBlendPool, (token.clone(),));
    let adapter = env.register(BlendAdapter, (pool.clone(), token.clone()));
    let vault = Address::generate(&env);
    StellarAssetClient::new(&env, &token).mint(&vault, &10_000);
    Fixture {
        env,
        adapter,
        pool,
        token,
        vault,
    }
}

#[test]
fn supply_withdraw_roundtrip_at_par() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);

    client.deposit(&f.vault, &4_000);
    // Pulled from vault, supplied to pool; adapter holds nothing loose.
    assert_eq!(token_client.balance(&f.vault), 6_000);
    assert_eq!(token_client.balance(&f.adapter), 0);
    assert_eq!(token_client.balance(&f.pool), 4_000);
    assert_eq!(client.b_token_balance(&f.vault), 4_000);
    assert_eq!(client.redeemable_value(&f.vault), 4_000);
    assert_eq!(client.total_redeemable_value(), 4_000);

    client.withdraw(&f.vault, &1_500);
    assert_eq!(token_client.balance(&f.vault), 7_500);
    assert_eq!(client.b_token_balance(&f.vault), 2_500);
    assert_eq!(client.redeemable_value(&f.vault), 2_500);

    client.withdraw(&f.vault, &2_500);
    assert_eq!(token_client.balance(&f.vault), 10_000);
    assert_eq!(client.redeemable_value(&f.vault), 0);
    assert_eq!(client.total_b_tokens(), 0);
}

#[test]
fn b_rate_growth_marks_redeemable_value_up() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let pool_client = MockBlendPoolClient::new(&f.env, &f.pool);
    let token_client = token::Client::new(&f.env, &f.token);
    // Pool needs underlying to pay grown value (interest paid by borrowers
    // in a real pool); fund it like borrower repayments would.
    StellarAssetClient::new(&f.env, &f.token).mint(&f.pool, &1_000);

    client.deposit(&f.vault, &4_000);
    assert_eq!(client.redeemable_value(&f.vault), 4_000);

    // b_rate 1.0 -> 1.1: position worth 4,400.
    pool_client.set_b_rate(&(SCALAR_12 * 11 / 10));
    assert_eq!(client.redeemable_value(&f.vault), 4_400);
    assert_eq!(client.total_redeemable_value(), 4_400);

    // New deposit at grown rate mints floor(1_100 / 1.1) = 1,000 b_tokens.
    let other = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&other, &1_100);
    client.deposit(&other, &1_100);
    assert_eq!(client.b_token_balance(&other), 1_000);
    assert_eq!(client.redeemable_value(&other), 1_100);
    assert_eq!(client.redeemable_value(&f.vault), 4_400);

    // Withdraw the full grown value; burns all 4,000 b_tokens.
    client.withdraw(&f.vault, &4_400);
    assert_eq!(token_client.balance(&f.vault), 6_000 + 4_400);
    assert_eq!(client.b_token_balance(&f.vault), 0);
    assert_eq!(client.redeemable_value(&other), 1_100);
}

#[test]
fn withdraw_cannot_exceed_redeemable_value() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    client.deposit(&f.vault, &1_000);
    assert_eq!(
        client.try_withdraw(&f.vault, &1_001),
        Err(Ok(BlendAdapterError::InsufficientBalance))
    );
    assert_eq!(
        client.try_withdraw(&f.vault, &0),
        Err(Ok(BlendAdapterError::AmountNotPositive))
    );
    assert_eq!(
        client.try_deposit(&f.vault, &-1),
        Err(Ok(BlendAdapterError::AmountNotPositive))
    );
    assert_eq!(client.redeemable_value(&f.vault), 1_000);
}

#[test]
fn loose_tokens_never_supplied_or_claimable() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let token_client = token::Client::new(&f.env, &f.token);
    let attacker = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&attacker, &50);

    token_client.transfer(&f.vault, &f.adapter, &3_000);
    assert_eq!(client.redeemable_value(&f.vault), 0);
    assert_eq!(client.total_redeemable_value(), 0);
    // Attacker deposit pulls only their own 50 and supplies only that.
    client.deposit(&attacker, &50);
    assert_eq!(client.redeemable_value(&attacker), 50);
    assert_eq!(token_client.balance(&f.pool), 50);
    assert_eq!(token_client.balance(&f.adapter), 3_000);
    assert_eq!(
        client.try_withdraw(&attacker, &51),
        Err(Ok(BlendAdapterError::InsufficientBalance))
    );
    client.withdraw(&attacker, &50);
    assert_eq!(token_client.balance(&f.adapter), 3_000);
}

#[test]
fn deposit_requires_depositor_auth_and_withdraw_requires_owner_auth() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    client.deposit(&f.vault, &1_000);
    f.env.set_auths(&[]);
    assert!(client.try_deposit(&f.vault, &100).is_err());
    assert!(client.try_withdraw(&f.vault, &1_000).is_err());
    assert_eq!(client.redeemable_value(&f.vault), 1_000);
}

#[test]
fn dust_deposit_minting_zero_b_tokens_rolls_back() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let pool_client = MockBlendPoolClient::new(&f.env, &f.pool);
    let token_client = token::Client::new(&f.env, &f.token);
    // b_rate = 2.0: depositing 1 stroop mints floor(1/2) = 0 b_tokens.
    pool_client.set_b_rate(&(SCALAR_12 * 2));
    assert_eq!(
        client.try_deposit(&f.vault, &1),
        Err(Ok(BlendAdapterError::ZeroBTokensMinted))
    );
    // Rolled back: vault kept its stroop, pool got nothing.
    assert_eq!(token_client.balance(&f.vault), 10_000);
    assert_eq!(token_client.balance(&f.pool), 0);
    assert_eq!(client.b_token_balance(&f.vault), 0);
}

// ---- Enforcing-auth exact-pull test (evil pool over-pull) ----

/// Depositor harness: authorizes exactly one nested
/// transfer(harness, adapter, amount) like the omnibus vault does on sweep,
/// then calls adapter.deposit. Root call needs no auth, so the whole flow
/// can run under `set_auths(&[])` enforcing auth (recording auth would
/// bypass invoker-entry matching and hide an over-pull).
#[contract]
pub struct DepositorHarness;

#[contractimpl]
impl DepositorHarness {
    pub fn deposit_via(env: Env, adapter: Address, token: Address, amount: i128) {
        let self_addr = env.current_contract_address();
        super::authorize_exact_sac_transfer(&env, &token, &self_addr, &adapter, amount);
        BlendAdapterClient::new(&env, &adapter).deposit(&self_addr, &amount);
    }
}

#[test]
fn evil_pool_cannot_over_pull_from_adapter() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let pool_client = MockBlendPoolClient::new(&f.env, &f.pool);
    let token_client = token::Client::new(&f.env, &f.token);
    let harness = f.env.register(DepositorHarness, ());
    StellarAssetClient::new(&f.env, &f.token).mint(&harness, &10_000);
    let harness_client = DepositorHarnessClient::new(&f.env, &harness);

    // Honest pool under enforcing auth: exact entries on both pulls work.
    f.env.set_auths(&[]);
    harness_client.deposit_via(&f.adapter, &f.token, &4_000);
    assert_eq!(client.redeemable_value(&harness), 4_000);
    assert_eq!(token_client.balance(&f.pool), 4_000);

    // Evil pool tries to pull amount + 1 from the adapter on Supply: the
    // adapter's exact-argument one-shot entry must reject it and roll back
    // the depositor pull too.
    f.env.mock_all_auths();
    pool_client.set_evil(&true);
    f.env.set_auths(&[]);
    assert!(harness_client
        .try_deposit_via(&f.adapter, &f.token, &1_000)
        .is_err());
    assert_eq!(token_client.balance(&harness), 6_000);
    assert_eq!(token_client.balance(&f.adapter), 0);
    assert_eq!(token_client.balance(&f.pool), 4_000);
    assert_eq!(client.redeemable_value(&harness), 4_000);
}

#[test]
fn max_withdrawable_utilization_bound_is_exact() {
    // Supply-only request codes, collateral codes recorded but unused.
    assert_eq!(REQUEST_SUPPLY, 0);
    assert_eq!(REQUEST_WITHDRAW, 1);
    assert_eq!(REQUEST_SUPPLY_COLLATERAL, 2);
    assert_eq!(REQUEST_WITHDRAW_COLLATERAL, 3);

    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let pool_client = MockBlendPoolClient::new(&f.env, &f.pool);
    let token_client = token::Client::new(&f.env, &f.token);

    client.deposit(&f.vault, &4_000);
    // No borrows: everything redeemable is withdrawable.
    assert_eq!(client.max_withdrawable(&f.vault), 4_000);

    // Borrowers take 3,000 of the 4,000 supplied (liabilities at par).
    // Blend withdraw must keep post-burn supply strictly above 3,000, so
    // max is 999, not the naive 4,000 - 3,000 = 1,000 and not pool cash.
    pool_client.set_d_supply(&3_000);
    assert_eq!(client.redeemable_value(&f.vault), 4_000);
    assert_eq!(client.max_withdrawable(&f.vault), 999);

    // One stroop above the bound fails typed, with no state change,
    // instead of trapping inside the pool (InvalidUtilRate).
    assert_eq!(
        client.try_withdraw(&f.vault, &1_000),
        Err(Ok(BlendAdapterError::LiquidityUnavailable))
    );
    assert_eq!(client.redeemable_value(&f.vault), 4_000);
    assert_eq!(token_client.balance(&f.vault), 6_000);

    // Exactly at the bound succeeds; afterwards supply = 3,001 against
    // liabilities 3,000, so nothing more can leave.
    client.withdraw(&f.vault, &999);
    assert_eq!(token_client.balance(&f.vault), 6_999);
    assert_eq!(client.redeemable_value(&f.vault), 3_001);
    assert_eq!(client.max_withdrawable(&f.vault), 0);
    assert_eq!(
        client.try_withdraw(&f.vault, &1),
        Err(Ok(BlendAdapterError::LiquidityUnavailable))
    );
}

#[test]
fn max_withdrawable_b_rate_rounding_bound() {
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    let pool_client = MockBlendPoolClient::new(&f.env, &f.pool);

    // b_rate 2.0: deposit 4,000 mints 2,000 b_tokens, redeemable 4,000.
    pool_client.set_b_rate(&(SCALAR_12 * 2));
    client.deposit(&f.vault, &4_000);
    assert_eq!(client.b_token_balance(&f.vault), 2_000);
    assert_eq!(client.max_withdrawable(&f.vault), 4_000);

    // Liabilities 3,000 (d_rate par). Largest burn keeping supply above
    // liabilities: 2,000 - ceil(3,001 / 2) = 499 b_tokens, worth
    // floor(499 * 2) = 998. Withdrawing 999 would burn ceil(999/2) = 500
    // and leave supply exactly 3,000 = liabilities (utilization 100%).
    pool_client.set_d_supply(&3_000);
    assert_eq!(client.max_withdrawable(&f.vault), 998);
    assert_eq!(
        client.try_withdraw(&f.vault, &999),
        Err(Ok(BlendAdapterError::LiquidityUnavailable))
    );
    client.withdraw(&f.vault, &998);
    assert_eq!(client.b_token_balance(&f.vault), 1_501);
    assert_eq!(client.redeemable_value(&f.vault), 3_002);
}

#[test]
fn ttl_extended_on_deposit_and_withdraw() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let f = setup();
    let client = BlendAdapterClient::new(&f.env, &f.adapter);
    client.deposit(&f.vault, &1_000);
    f.env.as_contract(&f.adapter, || {
        let persistent_ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::BTokenBalance(f.vault.clone()));
        assert!(
            persistent_ttl >= TTL_EXTEND_TO - 1,
            "persistent b_token ttl {persistent_ttl}"
        );
        let instance_ttl = f.env.storage().instance().get_ttl();
        assert!(
            instance_ttl >= TTL_EXTEND_TO - 1,
            "instance ttl {instance_ttl}"
        );
    });
    // Withdraw (debit path) also extends; entry survives at zero balance.
    client.withdraw(&f.vault, &1_000);
    assert_eq!(client.b_token_balance(&f.vault), 0);
    f.env.as_contract(&f.adapter, || {
        let persistent_ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::BTokenBalance(f.vault.clone()));
        assert!(persistent_ttl >= TTL_EXTEND_TO - 1);
    });
}
