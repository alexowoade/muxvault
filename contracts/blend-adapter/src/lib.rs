//! Blend-backed yield adapter for MuxVault (v2).
//!
//! Same interface as `yield-vault-adapter`
//! (`deposit` / `withdraw` / `redeemable_value` / `max_withdrawable`), so
//! the omnibus vault can be constructed with this adapter instead of the
//! simulated one. Unlike the simulated adapter, value here is real Blend
//! pool supply: deposits are supplied to a Blend v2 pool and
//! `redeemable_value` marks the position to market at the reserve `b_rate`.
//! Nothing in this contract is simulated; equally, nothing here has been
//! deployed or exercised against a live Blend pool — tests use a mock pool
//! implementing the verified interface below.
//!
//! Blend interface verified 2026-12-16, two independent ways:
//! (a) Source: blend-capital/blend-contracts-v2 @
//!     0bf9b74d22affa230554c0422d29936011c61e75 (pool/src/contract.rs,
//!     pool/src/pool/actions.rs, pool/src/pool/pool.rs,
//!     pool/src/pool/reserve.rs, pool/src/storage.rs,
//!     pool/src/constants.rs).
//! (b) Live ABI: `stellar contract bindings rust` (stellar-cli 30.0.1) on
//!     the WASM fetched read-only from the live testnet pool
//!     CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF at testnet
//!     ledger 6,276,026 (instance liveUntil 8,179,486). Fetched WASM is
//!     57,328 bytes, sha256
//!     a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e,
//!     matching the published lendingPoolV2 hash. Field-by-field diff of
//!     the generated bindings against the client structs below: NO field
//!     name or type mismatch in Request / Positions / Reserve /
//!     ReserveConfig / ReserveData, and `submit` / `get_positions` /
//!     `get_reserve` signatures match exactly. The only difference was
//!     declaration order (bindings are alphabetical; Soroban struct wire
//!     format is a name-keyed map, so order is not ABI). The structs below
//!     are now declared in the bindings' alphabetical order so the diff is
//!     literally empty. Read-only simulations at ledger 6,276,032 also
//!     confirmed the live shapes: get_reserve_list has 4 reserves (XLM
//!     index 0, BlendUSDC index 3), get_config status 0, get_positions of
//!     an unused address returns three empty maps.
//! - `submit(from, spender, to, requests: Vec<Request>) -> Positions`;
//!   `spender.require_auth()`, plus `from.require_auth()` if from != spender.
//!   Supply pulls `amount` from `spender` via SAC transfer(spender, pool);
//!   Withdraw sends tokens pool -> `to`, clipping to the position value if
//!   the request exceeds it (this adapter pre-checks and post-checks so a
//!   clip can never silently short-pay).
//! - `Request { address: Address, amount: i128, request_type: u32 }`.
//!   RequestType codes (actions.rs, confirmed at the commit above; the
//!   u32 code itself is not in the ABI): Supply = 0, Withdraw = 1,
//!   SupplyCollateral = 2, WithdrawCollateral = 3, Borrow = 4, Repay = 5.
//!   This adapter uses Supply (0) / Withdraw (1) ONLY — plain,
//!   non-collateral supply. The vault never borrows, so collateral status
//!   (2/3) would add liquidation/seizure exposure and health-factor checks
//!   for zero benefit; supply-only is the deliberate choice. Withdraw (1)
//!   is also the most permissive exit: pool status and reserve `enabled`
//!   block supply/borrow, never withdraw (pool.rs
//!   `require_action_allowed`, reserve.rs `require_action_allowed`).
//! - `get_positions(address) -> Positions { collateral, liabilities,
//!   supply }` maps of reserve index -> b/d token balance.
//! - `get_reserve(asset) -> Reserve { asset, config, data, scalar }`,
//!   accrued to the current ledger; `config.index` is the reserve index,
//!   `data.b_rate` converts b_tokens to underlying with 12 decimals
//!   (SCALAR_12 = 1_000_000_000_000):
//!   underlying = floor(b_tokens * b_rate / SCALAR_12), matching Blend's
//!   `Reserve::to_asset_from_b_token` (fixed_mul_floor).
//!   Supply mints floor(amount / b_rate) b_tokens; withdraw burns
//!   ceil(amount / b_rate).
//! - Liquidity bound (`max_withdrawable`): Blend's `apply_withdraw` burns
//!   ceil(amount / b_rate), then `require_utilization_below_100` panics
//!   (InvalidUtilRate) unless post-burn total supply underlying is
//!   STRICTLY greater than total liabilities underlying
//!   (ceil(d_supply * d_rate / SCALAR_12)); with zero liabilities the
//!   check always passes. Pool cash is NOT the bound: it also holds
//!   `backstop_credit`, which is reserved for the backstop (live
//!   BlendUSDC at ledger 6,276,032: supply underlying 1,740,832,859,784,
//!   liabilities 1,507,073,493,511, pool cash 239,006,561,440,
//!   backstop_credit 5,247,139,511 — cash exceeds supply-minus-liabilities
//!   by roughly the backstop credit). `max_withdrawable` therefore solves
//!   the utilization inequality exactly (see its doc comment) and also
//!   caps at pool cash as a defensive bound.
//!
//! Accounting: this adapter is the single Blend pool user. Per-account
//! b_token attribution is tracked here: a deposit credits the depositor
//! with the exact b_token delta the pool minted; a withdraw debits the
//! exact b_token delta the pool burned. `redeemable_value(account)` =
//! floor(account_b_tokens * b_rate / SCALAR_12). Loose tokens sent to this
//! contract outside `deposit` are never supplied and never credited
//! (zero surplus-credit, same as the simulated adapter).
//!
//! Auth: `deposit` pulls from the authenticated depositor first (the
//! omnibus vault authorizes that nested SAC transfer with an
//! exact-argument one-shot `authorize_as_current_contract` entry), then
//! authorizes exactly one nested SAC `transfer(adapter, pool, amount)`
//! for the pool's Supply pull, then calls `pool.submit`. A malicious or
//! buggy pool therefore cannot pull more than `amount` from this adapter.
//! `withdraw` needs no such entry: the pool sends pool -> adapter (pool is
//! direct SAC caller) and this adapter sends adapter -> account (direct
//! caller), each invoker-authorized.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, token, vec, Address, Env, IntoVal, Map, Symbol, Vec,
};

/// Blend b_rate fixed-point scalar (12 decimals), blend-contracts-v2
/// pool/src/constants.rs `SCALAR_12`.
pub const SCALAR_12: i128 = 1_000_000_000_000;
/// Blend RequestType codes (pool/src/pool/actions.rs at the commit in the
/// module docs). Only Supply/Withdraw are ever sent by this adapter:
/// plain non-collateral supply, because the vault never borrows and
/// collateral would only add liquidation/seizure risk. The collateral
/// codes are recorded here so the choice is auditable, and are never used.
pub const REQUEST_SUPPLY: u32 = 0;
pub const REQUEST_WITHDRAW: u32 = 1;
pub const REQUEST_SUPPLY_COLLATERAL: u32 = 2;
pub const REQUEST_WITHDRAW_COLLATERAL: u32 = 3;

/// TTL maintenance for this adapter's persistent per-account b_token
/// entries and its instance (which also extends the contract code):
/// when remaining TTL drops below ~29 days (500,000 ledgers at ~5s),
/// extend to 3,000,000 ledgers (~173 days), below the network
/// max_entry_ttl of 3,110,400. Applied in the mutating entrypoints
/// (constructor / deposit / withdraw, via credit/debit); read-only
/// entrypoints never extend, so simulations of them stay read-only.
pub const TTL_THRESHOLD: u32 = 500_000;
pub const TTL_EXTEND_TO: u32 = 3_000_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum BlendAdapterError {
    AmountNotPositive = 1,
    InsufficientBalance = 2,
    Overflow = 4,
    /// Pool minted zero b_tokens for a deposit (amount below one b_token
    /// at the current b_rate); failing rolls the whole deposit back rather
    /// than donating the pulled tokens to the pool.
    ZeroBTokensMinted = 5,
    /// Pool returned fewer tokens than the withdraw amount (e.g. clipped
    /// to position value); failing rolls back rather than short-paying.
    PoolShortfall = 6,
    /// Amount is within redeemable value but above `max_withdrawable`:
    /// the reserve is too utilized (or pool cash too low) for the pool to
    /// pay it out right now. Appended; existing codes unchanged.
    LiquidityUnavailable = 7,
}

// ---- Blend pool interface (verified shapes; see module docs) ----

// Structs below match the live-pool Rust bindings field-for-field
// (names and types; see module docs for method and exact diff), declared
// in the bindings' alphabetical field order.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Request {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Positions {
    pub collateral: Map<u32, i128>,
    pub liabilities: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReserveConfig {
    pub c_factor: u32,
    pub decimals: u32,
    pub enabled: bool,
    pub index: u32,
    pub l_factor: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_three: u32,
    pub r_two: u32,
    pub reactivity: u32,
    pub supply_cap: i128,
    pub util: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReserveData {
    pub b_rate: i128,
    pub b_supply: i128,
    pub backstop_credit: i128,
    pub d_rate: i128,
    pub d_supply: i128,
    pub ir_mod: i128,
    pub last_time: u64,
}

#[contractclient(name = "BlendPoolClient")]
pub trait BlendPoolInterface {
    fn submit(env: Env, from: Address, spender: Address, to: Address, requests: Vec<Request>) -> Positions;
    fn get_positions(env: Env, address: Address) -> Positions;
    fn get_reserve(env: Env, asset: Address) -> Reserve;
}

// ---- Adapter ----

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub b_tokens: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdraw {
    #[topic]
    pub account: Address,
    pub amount: i128,
    pub b_tokens: i128,
}

#[contracttype]
pub enum DataKey {
    Pool,
    Asset,
    BTokenBalance(Address),
    TotalBTokens,
}

#[contract]
pub struct BlendAdapter;

#[contractimpl]
impl BlendAdapter {
    /// `pool` is the Blend v2 pool contract; `asset` is the reserve asset
    /// (the SAC token) supplied to it. Both immutable: no setters, so a
    /// compromised caller cannot redirect supply to another pool/asset.
    /// No vault restriction is needed: deposit is pull-based from the
    /// authenticated depositor and b_tokens are attributed per account.
    pub fn __constructor(env: Env, pool: Address, asset: Address) {
        env.storage().instance().set(&DataKey::Pool, &pool);
        env.storage().instance().set(&DataKey::Asset, &asset);
        env.storage()
            .instance()
            .set(&DataKey::TotalBTokens, &0_i128);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Pull exactly `amount` from the authenticated `depositor`, supply it
    /// to the Blend pool, and credit the depositor with the exact b_tokens
    /// minted. Loose tokens already held are never supplied or credited.
    pub fn deposit(env: Env, depositor: Address, amount: i128) -> Result<(), BlendAdapterError> {
        depositor.require_auth();
        if amount <= 0 {
            return Err(BlendAdapterError::AmountNotPositive);
        }
        let asset = Self::asset(env.clone());
        let pool_addr = Self::pool(env.clone());
        let self_addr = env.current_contract_address();

        // 1. Pull from the depositor (vault authorizes this exact nested
        //    transfer one-shot when sweeping).
        token::Client::new(&env, &asset).transfer(&depositor, &self_addr, &amount);

        // 2. Supply to Blend. Authorize exactly one nested SAC
        //    transfer(adapter, pool, amount) for the pool's pull: exact
        //    contract/function/arguments, one-shot. The pool cannot
        //    over-pull or pull twice.
        let pool = BlendPoolClient::new(&env, &pool_addr);
        let b_before = Self::pool_b_tokens(&env, &pool);
        authorize_exact_sac_transfer(&env, &asset, &self_addr, &pool_addr, amount);
        pool.submit(
            &self_addr,
            &self_addr,
            &self_addr,
            &vec![
                &env,
                Request {
                    request_type: REQUEST_SUPPLY,
                    address: asset.clone(),
                    amount,
                },
            ],
        );
        let b_after = Self::pool_b_tokens(&env, &pool);
        let minted = b_after
            .checked_sub(b_before)
            .ok_or(BlendAdapterError::Overflow)?;
        if minted <= 0 {
            // Roll everything back (including the depositor pull) rather
            // than lose dust to the pool with no position to show for it.
            return Err(BlendAdapterError::ZeroBTokensMinted);
        }
        Self::credit_b_tokens(&env, &depositor, minted)?;
        Deposit {
            from: depositor,
            amount,
            b_tokens: minted,
        }
        .publish(&env);
        Ok(())
    }

    /// Withdraw exactly `amount` of underlying to `account` itself,
    /// debiting the exact b_tokens the pool burns. Fails (rolling back)
    /// if the account's redeemable value is below `amount` or the pool
    /// returns less than `amount`.
    pub fn withdraw(env: Env, account: Address, amount: i128) -> Result<(), BlendAdapterError> {
        account.require_auth();
        if amount <= 0 {
            return Err(BlendAdapterError::AmountNotPositive);
        }
        if Self::redeemable_value(env.clone(), account.clone()) < amount {
            return Err(BlendAdapterError::InsufficientBalance);
        }
        // Utilization/cash bound: above this the pool itself would panic
        // (InvalidUtilRate) or fail the cash transfer. Fail typed here
        // instead, before touching the pool.
        if Self::max_withdrawable(env.clone(), account.clone()) < amount {
            return Err(BlendAdapterError::LiquidityUnavailable);
        }
        let asset = Self::asset(env.clone());
        let pool_addr = Self::pool(env.clone());
        let self_addr = env.current_contract_address();
        let pool = BlendPoolClient::new(&env, &pool_addr);
        let token_client = token::Client::new(&env, &asset);

        let b_before = Self::pool_b_tokens(&env, &pool);
        let held_before = token_client.balance(&self_addr);
        pool.submit(
            &self_addr,
            &self_addr,
            &self_addr,
            &vec![
                &env,
                Request {
                    request_type: REQUEST_WITHDRAW,
                    address: asset.clone(),
                    amount,
                },
            ],
        );
        let b_after = Self::pool_b_tokens(&env, &pool);
        let burned = b_before
            .checked_sub(b_after)
            .ok_or(BlendAdapterError::Overflow)?;
        let received = token_client
            .balance(&self_addr)
            .checked_sub(held_before)
            .ok_or(BlendAdapterError::Overflow)?;
        if received < amount {
            return Err(BlendAdapterError::PoolShortfall);
        }
        Self::debit_b_tokens(&env, &account, burned)?;
        token_client.transfer(&self_addr, &account, &amount);
        Withdraw {
            account,
            amount,
            b_tokens: burned,
        }
        .publish(&env);
        Ok(())
    }

    /// Mark-to-market value `account` can withdraw:
    /// floor(account_b_tokens * reserve b_rate / SCALAR_12), the same
    /// conversion as Blend's `Reserve::to_asset_from_b_token`.
    pub fn redeemable_value(env: Env, account: Address) -> i128 {
        let b_tokens = Self::b_token_balance(env.clone(), account);
        if b_tokens == 0 {
            return 0;
        }
        let pool = BlendPoolClient::new(&env, &Self::pool(env.clone()));
        let reserve = pool.get_reserve(&Self::asset(env.clone()));
        b_tokens_to_asset(&env, b_tokens, reserve.data.b_rate)
    }

    /// Largest amount `account` can withdraw right now: redeemable value
    /// capped by what the pool can actually pay under Blend's withdraw
    /// rules at this ledger.
    ///
    /// Blend `apply_withdraw` burns `ceil(amount * SCALAR_12 / b_rate)`
    /// b_tokens, then `require_utilization_below_100` requires post-burn
    /// total supply underlying `floor((b_supply - burn) * b_rate /
    /// SCALAR_12)` to be STRICTLY greater than total liabilities
    /// underlying `ceil(d_supply * d_rate / SCALAR_12)` (zero liabilities
    /// always passes). Solving exactly: the largest burn that keeps
    /// supply above liabilities is
    /// `burn_max = b_supply - ceil((liabilities + 1) * SCALAR_12 / b_rate)`,
    /// and the largest amount burning at most `burn_max` is
    /// `floor(burn_max * b_rate / SCALAR_12)`. Pool cash (which includes
    /// backstop-reserved `backstop_credit`, so it is NOT itself the
    /// bound) is applied as an additional defensive cap, since the pool
    /// pays by SAC transfer. Point-in-time: other suppliers withdrawing
    /// first, or new borrows, can lower it before a later call.
    pub fn max_withdrawable(env: Env, account: Address) -> i128 {
        let redeemable = Self::redeemable_value(env.clone(), account);
        if redeemable == 0 {
            return 0;
        }
        let pool_addr = Self::pool(env.clone());
        let pool = BlendPoolClient::new(&env, &pool_addr);
        let reserve = pool.get_reserve(&Self::asset(env.clone()));
        let data = &reserve.data;
        // Total liabilities underlying, ceil like Blend's
        // to_asset_from_d_token (fixed_mul_ceil).
        let liabilities = ceil_div(
            &env,
            checked_product(&env, data.d_supply, data.d_rate),
            SCALAR_12,
        );
        let mut cap = redeemable;
        if liabilities > 0 {
            if data.b_rate <= 0 {
                return 0;
            }
            // Smallest remaining b_supply whose underlying value is at
            // least liabilities + 1 (strictly above liabilities):
            // ceil((liabilities + 1) * SCALAR_12 / b_rate).
            let min_remaining_b = ceil_div(
                &env,
                checked_product(&env, liabilities + 1, SCALAR_12),
                data.b_rate,
            );
            let burn_max = data.b_supply - min_remaining_b;
            if burn_max <= 0 {
                return 0;
            }
            let util_cap = b_tokens_to_asset(&env, burn_max, data.b_rate);
            if util_cap < cap {
                cap = util_cap;
            }
        }
        // Defensive cash cap: the pool pays by SAC transfer.
        let pool_cash = token::Client::new(&env, &Self::asset(env.clone())).balance(&pool_addr);
        if pool_cash < cap {
            cap = pool_cash;
        }
        if cap < 0 {
            0
        } else {
            cap
        }
    }

    /// Total redeemable value of this adapter's whole pool position, read
    /// directly from pool positions: floor(pool b_tokens * b_rate /
    /// SCALAR_12). Equals the sum of per-account redeemable values up to
    /// per-account floor dust.
    pub fn total_redeemable_value(env: Env) -> i128 {
        let pool = BlendPoolClient::new(&env, &Self::pool(env.clone()));
        let b_tokens = Self::pool_b_tokens(&env, &pool);
        if b_tokens == 0 {
            return 0;
        }
        let reserve = pool.get_reserve(&Self::asset(env.clone()));
        b_tokens_to_asset(&env, b_tokens, reserve.data.b_rate)
    }

    pub fn b_token_balance(env: Env, account: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::BTokenBalance(account))
            .unwrap_or(0)
    }

    pub fn total_b_tokens(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalBTokens)
            .unwrap_or(0)
    }

    pub fn pool(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Pool).unwrap()
    }

    pub fn asset(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Asset).unwrap()
    }
}

impl BlendAdapter {
    /// This adapter's non-collateral supply b_tokens for the asset reserve,
    /// from the pool's own positions record.
    fn pool_b_tokens(env: &Env, pool: &BlendPoolClient) -> i128 {
        let reserve = pool.get_reserve(&Self::asset(env.clone()));
        let positions = pool.get_positions(&env.current_contract_address());
        positions.supply.get(reserve.config.index).unwrap_or(0)
    }

    fn credit_b_tokens(env: &Env, account: &Address, amount: i128) -> Result<(), BlendAdapterError> {
        let bal = Self::b_token_balance(env.clone(), account.clone());
        env.storage().persistent().set(
            &DataKey::BTokenBalance(account.clone()),
            &bal.checked_add(amount).ok_or(BlendAdapterError::Overflow)?,
        );
        let total = Self::total_b_tokens(env.clone());
        env.storage().instance().set(
            &DataKey::TotalBTokens,
            &total.checked_add(amount).ok_or(BlendAdapterError::Overflow)?,
        );
        Self::extend_ttls(env, account);
        Ok(())
    }

    fn debit_b_tokens(env: &Env, account: &Address, amount: i128) -> Result<(), BlendAdapterError> {
        let bal = Self::b_token_balance(env.clone(), account.clone());
        let new_bal = bal
            .checked_sub(amount)
            .filter(|v| *v >= 0)
            .ok_or(BlendAdapterError::InsufficientBalance)?;
        env.storage()
            .persistent()
            .set(&DataKey::BTokenBalance(account.clone()), &new_bal);
        let total = Self::total_b_tokens(env.clone());
        env.storage().instance().set(
            &DataKey::TotalBTokens,
            &total.checked_sub(amount).ok_or(BlendAdapterError::Overflow)?,
        );
        Self::extend_ttls(env, account);
        Ok(())
    }

    /// Extend TTL of the account's persistent b_token entry and of the
    /// instance/code, if below threshold. Called from the mutating
    /// entrypoints (deposit via credit, withdraw via debit) after the
    /// entry is written, so the key always exists.
    fn extend_ttls(env: &Env, account: &Address) {
        env.storage().persistent().extend_ttl(
            &DataKey::BTokenBalance(account.clone()),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

fn b_tokens_to_asset(env: &Env, b_tokens: i128, b_rate: i128) -> i128 {
    // floor(b_tokens * b_rate / SCALAR_12); both operands non-negative in
    // any sane pool state. Overflow traps rather than wrapping.
    match b_tokens.checked_mul(b_rate) {
        Some(product) => product / SCALAR_12,
        None => panic_with_error!(env, BlendAdapterError::Overflow),
    }
}

fn checked_product(env: &Env, a: i128, b: i128) -> i128 {
    match a.checked_mul(b) {
        Some(product) => product,
        None => panic_with_error!(env, BlendAdapterError::Overflow),
    }
}

/// Ceil(num / den) for num >= 0, den > 0. Overflow traps.
fn ceil_div(env: &Env, num: i128, den: i128) -> i128 {
    if num <= 0 {
        return 0;
    }
    match num.checked_add(den - 1) {
        Some(n) => n / den,
        None => panic_with_error!(env, BlendAdapterError::Overflow),
    }
}

/// Authorize exactly one nested SAC `transfer(from, to, amount)` made by
/// the next contract invoked (the pool's Supply pull). Exact-argument,
/// one-shot; see omnibus-vault `sweep_to_yield` for the same pattern.
fn authorize_exact_sac_transfer(env: &Env, token: &Address, from: &Address, to: &Address, amount: i128) {
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: token.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: vec![
                    env,
                    from.clone().into_val(env),
                    to.clone().into_val(env),
                    amount.into_val(env),
                ],
            },
            sub_invocations: vec![env],
        }),
    ]);
}

#[cfg(test)]
mod test;
