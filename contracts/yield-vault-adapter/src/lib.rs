//! Deterministic testnet yield vault adapter for MuxVault (v2).
//!
//! HONEST LABELLING: this contract does NOT earn real market yield. There is
//! no lending market and no external return source here; yield is
//! treasury-funded simulated yield only, kept for CI / testnet accounting
//! exercises. Every accrued stroop is a real token transferred from the
//! treasury; none of it is market return. Do not present this as yield
//! generation. (The Blend-backed adapter is a separate contract,
//! `blend-adapter`, behind the same deposit/withdraw/redeemable_value
//! interface: deposit / withdraw / redeemable_value / max_withdrawable.)
//!
//! Deposit model (v2, pull-based): `deposit(depositor, amount)` requires
//! `depositor.require_auth()`, pulls exactly `amount` from the depositor via
//! SAC `transfer(depositor, adapter, amount)`, and only then credits exactly
//! `amount`. There is NO surplus-credit: tokens sent to this contract outside
//! `deposit`/`accrue_yield` ("loose" tokens) are credited to nobody and are
//! unclaimable through this interface, so a racing claim on an in-flight
//! deposit is impossible — credit is created only by the pull in the same
//! call, in the exact pulled amount, to the authenticated depositor.
//!
//! When the omnibus vault sweeps, it first calls
//! `env.authorize_as_current_contract` with a single exact-argument,
//! one-shot entry for the nested SAC `transfer(vault, adapter, amount)`;
//! the vault's `__check_auth` stays 100% self-only (it never authorizes a
//! non-self context). A malicious adapter therefore cannot pull more than
//! the swept amount, nor pull twice.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
};

/// TTL maintenance for this adapter's persistent per-account balance
/// entries and its instance (which also extends the contract code):
/// when remaining TTL drops below ~29 days (500,000 ledgers at ~5s),
/// extend to 3,000,000 ledgers (~173 days), below the network
/// max_entry_ttl of 3,110,400. Applied in the mutating entrypoints
/// (constructor / deposit / withdraw / accrue_yield); read-only
/// entrypoints never extend, so simulations of them stay read-only.
/// Same constants as the Blend adapter.
pub const TTL_THRESHOLD: u32 = 500_000;
pub const TTL_EXTEND_TO: u32 = 3_000_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AdapterError {
    AmountNotPositive = 1,
    InsufficientBalance = 2,
    // v1 code 3 was InsufficientSurplus (surplus-credit); removed in v2 with
    // the surplus logic. Overflow keeps its v1 code 4 for ABI stability.
    Overflow = 4,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdraw {
    #[topic]
    pub account: Address,
    pub amount: i128,
}

/// Simulated (treasury-funded) yield accrual. Topic name carries the
/// honest label on-chain: this is not market yield.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SimYield {
    #[topic]
    pub account: Address,
    pub from: Address,
    pub amount: i128,
}

#[contracttype]
pub enum DataKey {
    Token,
    Balance(Address),
    TotalLiabilities,
    TotalYieldAccrued,
}

#[contract]
pub struct YieldVaultAdapter;

#[contractimpl]
impl YieldVaultAdapter {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::TotalLiabilities, &0_i128);
        env.storage()
            .instance()
            .set(&DataKey::TotalYieldAccrued, &0_i128);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Pull exactly `amount` from the authenticated `depositor` and credit
    /// exactly `amount` to the depositor. Loose tokens already held by this
    /// contract play no part: they cannot be claimed by this or any other
    /// call (zero surplus-credit).
    pub fn deposit(env: Env, depositor: Address, amount: i128) -> Result<(), AdapterError> {
        depositor.require_auth();
        if amount <= 0 {
            return Err(AdapterError::AmountNotPositive);
        }
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        // The pull. If the depositor is the omnibus vault, this nested SAC
        // transfer is authorized by the vault's exact-argument one-shot
        // `authorize_as_current_contract` entry; any other amount, recipient
        // or second pull fails authorization and traps the whole call.
        token_client.transfer(&depositor, &env.current_contract_address(), &amount);
        Self::credit(&env, &depositor, amount)?;
        Deposit {
            from: depositor,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Debit `account` and send the tokens back to `account` itself.
    /// Owner-authorized: `account.require_auth()` blocks any third party
    /// from pulling another account's balance. When the omnibus vault calls
    /// this directly (1 hop), Soroban authorizes the vault via
    /// direct-caller (invoker) auth without invoking the vault's
    /// `__check_auth`; the nested SAC transfer is from this adapter itself
    /// (direct caller of the SAC), so no `authorize_as_current_contract`
    /// entry is needed on the recall path.
    pub fn withdraw(env: Env, account: Address, amount: i128) -> Result<(), AdapterError> {
        account.require_auth();
        if amount <= 0 {
            return Err(AdapterError::AmountNotPositive);
        }
        let bal = Self::balance(env.clone(), account.clone());
        if bal < amount {
            return Err(AdapterError::InsufficientBalance);
        }
        // Cash bound (same interface semantics as the Blend adapter's
        // utilization bound): never pay out more than tokens actually
        // held. Under the adapter invariant held >= liabilities this
        // never binds before the balance check; it is defence in depth.
        if Self::max_withdrawable(env.clone(), account.clone()) < amount {
            return Err(AdapterError::InsufficientBalance);
        }
        env.storage()
            .persistent()
            .set(&DataKey::Balance(account.clone()), &(bal - amount));
        let liabilities = Self::total_liabilities(env.clone());
        env.storage()
            .instance()
            .set(&DataKey::TotalLiabilities, &(liabilities - amount));
        Self::extend_ttls(&env, &account);
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        token_client.transfer(&env.current_contract_address(), &account, &amount);
        Withdraw { account, amount }.publish(&env);
        Ok(())
    }

    /// SIMULATED yield: `from` (treasury) funds `amount` of its own tokens,
    /// credited to `account`. This is not market yield; see module docs.
    /// Kept, labelled, for CI.
    pub fn accrue_yield(
        env: Env,
        from: Address,
        account: Address,
        amount: i128,
    ) -> Result<(), AdapterError> {
        from.require_auth();
        if amount <= 0 {
            return Err(AdapterError::AmountNotPositive);
        }
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        token_client.transfer(&from, &env.current_contract_address(), &amount);
        Self::credit(&env, &account, amount)?;
        let accrued = Self::total_yield_accrued(env.clone())
            .checked_add(amount)
            .ok_or(AdapterError::Overflow)?;
        env.storage()
            .instance()
            .set(&DataKey::TotalYieldAccrued, &accrued);
        SimYield {
            account,
            from,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Value `account` can withdraw right now. For this 1:1 liability
    /// ledger that is exactly its credited balance; loose (uncredited)
    /// tokens held by the contract are never included.
    pub fn redeemable_value(env: Env, account: Address) -> i128 {
        Self::balance(env, account)
    }

    /// Largest amount `account` can withdraw right now: its credited
    /// balance capped by tokens actually held by this contract. Loose
    /// (uncredited) tokens raise the held cap but are never themselves
    /// claimable, so this never exceeds the credited balance. There is
    /// no utilization here — this adapter lends nothing out — so under
    /// the held >= liabilities invariant this equals redeemable_value;
    /// the cap only binds if that invariant were ever broken.
    pub fn max_withdrawable(env: Env, account: Address) -> i128 {
        let bal = Self::balance(env.clone(), account);
        let held = token::Client::new(&env, &Self::token(env.clone()))
            .balance(&env.current_contract_address());
        if bal < held {
            bal
        } else {
            held
        }
    }

    pub fn balance(env: Env, account: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(account))
            .unwrap_or(0)
    }

    pub fn total_liabilities(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalLiabilities)
            .unwrap_or(0)
    }

    /// Total SIMULATED yield ever accrued (treasury-funded, not market return).
    pub fn total_yield_accrued(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalYieldAccrued)
            .unwrap_or(0)
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }
}

impl YieldVaultAdapter {
    fn credit(env: &Env, account: &Address, amount: i128) -> Result<(), AdapterError> {
        let bal = Self::balance(env.clone(), account.clone());
        let new_bal = bal.checked_add(amount).ok_or(AdapterError::Overflow)?;
        env.storage()
            .persistent()
            .set(&DataKey::Balance(account.clone()), &new_bal);
        let liabilities = Self::total_liabilities(env.clone());
        let new_liabilities = liabilities
            .checked_add(amount)
            .ok_or(AdapterError::Overflow)?;
        env.storage()
            .instance()
            .set(&DataKey::TotalLiabilities, &new_liabilities);
        Self::extend_ttls(env, account);
        Ok(())
    }

    /// Extend TTL of the account's persistent balance entry and of the
    /// instance/code, if below threshold. Called from the mutating
    /// entrypoints (deposit/accrue_yield via credit, withdraw directly)
    /// after the entry is written, so the key always exists.
    fn extend_ttls(env: &Env, account: &Address) {
        env.storage().persistent().extend_ttl(
            &DataKey::Balance(account.clone()),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

#[cfg(test)]
mod test;
