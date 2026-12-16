//! Deterministic testnet yield vault adapter for MuxVault.
//!
//! HONEST LABELLING: this contract does NOT earn real market yield. There is
//! no lending market and no external return source in Stage 1; yield is
//! treasury-funded simulated yield only. "Yield" here is simulated: a treasury account funds
//! `accrue_yield` out of its own balance so the omnibus vault's sweep /
//! recall / snapshot accounting can be exercised end to end on testnet with
//! real token movements. Every accrued stroop is a real token transferred
//! from the treasury; none of it is market return. Do not present this as
//! yield generation.
//!
//! Deposit model: the omnibus vault authorizes only its own entrypoints in
//! `__check_auth` (non-self auth contexts are rejected), so it cannot sign a
//! SAC `transfer_from` for this adapter. Instead the vault first transfers
//! tokens to this contract (invoker-authorized), then calls `deposit`, which
//! credits the account only up to the unaccounted surplus actually held:
//! `token.balance(adapter) - total_liabilities >= amount`. Credit can never
//! exceed tokens really received. Known limitation: an uncredited surplus
//! could be claimed by a different `from` account racing the depositor;
//! acceptable for a testnet demo, documented in README scope notes.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AdapterError {
    AmountNotPositive = 1,
    InsufficientBalance = 2,
    InsufficientSurplus = 3,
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
    }

    /// Credit `from` for tokens already transferred to this contract.
    /// Bounded by the unaccounted surplus actually held (see module docs).
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<(), AdapterError> {
        if amount <= 0 {
            return Err(AdapterError::AmountNotPositive);
        }
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        let held = token_client.balance(&env.current_contract_address());
        let liabilities = Self::total_liabilities(env.clone());
        let surplus = held
            .checked_sub(liabilities)
            .ok_or(AdapterError::Overflow)?;
        if surplus < amount {
            return Err(AdapterError::InsufficientSurplus);
        }
        Self::credit(&env, &from, amount)?;
        Deposit { from, amount }.publish(&env);
        Ok(())
    }

    /// Debit `account` and send the tokens back to `account` itself.
    /// Owner-authorized: `account.require_auth()` blocks any third party
    /// from pulling another account's balance. When the omnibus vault calls
    /// this directly (1 hop), Soroban authorizes the vault via
    /// direct-caller auth without invoking the vault's `__check_auth`.
    pub fn withdraw(env: Env, account: Address, amount: i128) -> Result<(), AdapterError> {
        account.require_auth();
        if amount <= 0 {
            return Err(AdapterError::AmountNotPositive);
        }
        let bal = Self::balance(env.clone(), account.clone());
        if bal < amount {
            return Err(AdapterError::InsufficientBalance);
        }
        env.storage()
            .persistent()
            .set(&DataKey::Balance(account.clone()), &(bal - amount));
        let liabilities = Self::total_liabilities(env.clone());
        env.storage()
            .instance()
            .set(&DataKey::TotalLiabilities, &(liabilities - amount));
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        token_client.transfer(&env.current_contract_address(), &account, &amount);
        Withdraw { account, amount }.publish(&env);
        Ok(())
    }

    /// SIMULATED yield: `from` (treasury) funds `amount` of its own tokens,
    /// credited to `account`. This is not market yield; see module docs.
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
        Ok(())
    }
}

#[cfg(test)]
mod test;
