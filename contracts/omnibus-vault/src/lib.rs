//! MuxVault omnibus vault: one Soroban contract account holding pooled
//! customer funds, addressed per-customer off-chain via CAP-84 `W...`
//! muxed contract addresses (attribution happens in the indexer from SAC
//! `to_muxed_id` event fields; this contract is the pooled treasury).
//!
//! Authorization is hand-rolled `__check_auth` (CustomAccountInterface) on
//! soroban-sdk 30. No OpenZeppelin stellar-accounts: 0.8.0 pins
//! soroban-sdk ^28. Split of duties:
//! - `__check_auth`: authentication + role/function scoping only.
//!   Read-only storage, fail-closed, every context checked.
//! - Entrypoints: stateful financial policy (caps, allowlist, daily limit,
//!   reserve floor, freeze), atomic with state updates.
//!
//! Roles:
//! - Admin (Ed25519): update_policy, set_recipient_allowlist,
//!   set_operator, set_frozen(true/false), recall_from_yield (recovery
//!   path if the operator key leaked or expired while frozen).
//! - Operator (Ed25519 + expiry ledger): payout, sweep_to_yield,
//!   recall_from_yield.
//! - Guardian (ML-DSA-65, CAP-87): set_frozen(true) only. Freeze-only
//!   circuit breaker; cannot unfreeze, move funds, or rotate keys.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    token, Address, Bytes, BytesN, Env, Symbol, TryFromVal, Val, Vec,
};

pub const GUARDIAN_CONTEXT: &[u8] = b"muxvault-guardian-v1";
pub const ML_DSA_65_SIG_LEN: u32 = 3309;
const SECONDS_PER_DAY: u64 = 86_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    UnauthorizedFunction = 1,
    UnauthorizedContract = 2,
    UnauthorizedContext = 3,
    EmptyAuthContext = 4,
    SignerExpired = 5,
    InvalidSignatureLength = 6,
    VaultFrozen = 7,
    AmountNotPositive = 8,
    RecipientNotAllowlisted = 9,
    ExceedsMaxTx = 10,
    ExceedsDailyLimit = 11,
    ReserveFloorBreach = 12,
    InsufficientLiquid = 13,
    InvalidPolicy = 14,
    Overflow = 15,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub max_tx_amount: i128,
    pub daily_limit: i128,
    pub reserve_floor_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub liquid: i128,
    pub yield_balance: i128,
    pub total: i128,
    pub frozen: bool,
    pub policy: Policy,
    pub daily_spent: i128,
    pub day: u64,
}

/// Tagged signature: the variant selects the role. Variants carry NO
/// caller-supplied public key; `__check_auth` always verifies against the
/// stored role key loaded from storage, so a self-signed attacker key can
/// never authenticate.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum VaultSignature {
    AdminEd25519(BytesN<64>),
    OperatorEd25519(BytesN<64>),
    GuardianMlDsa65(Bytes),
}


#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payout {
    #[topic]
    pub customer_id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sweep {
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recall {
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    pub policy: Policy,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowlistUpdated {
    #[topic]
    pub to: Address,
    pub allowed: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OperatorUpdated {
    pub operator_expiry: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrozenChanged {
    pub frozen: bool,
}

#[contracttype]
pub enum DataKey {
    AdminKey,
    OperatorKey,
    OperatorExpiry,
    GuardianPk,
    Token,
    YieldAdapter,
    Policy,
    Frozen,
    Allowlist(Address),
    DailyOutflow(u64),
}

/// Interface of the yield-vault-adapter as called by this vault.
/// Errors inside the adapter propagate as invocation traps.
#[contractclient(name = "YieldAdapterClient")]
pub trait YieldAdapterInterface {
    fn deposit(env: Env, from: Address, amount: i128);
    fn withdraw(env: Env, account: Address, amount: i128);
    fn balance(env: Env, account: Address) -> i128;
}

#[contract]
pub struct OmnibusVault;

#[contractimpl]
impl OmnibusVault {
    pub fn __constructor(
        env: Env,
        admin_key: BytesN<32>,
        operator_key: BytesN<32>,
        operator_expiry: u32,
        guardian_pk: BytesN<1952>,
        token: Address,
        yield_adapter: Address,
        policy: Policy,
    ) {
        validate_policy(&policy).unwrap();
        let s = env.storage().instance();
        s.set(&DataKey::AdminKey, &admin_key);
        s.set(&DataKey::OperatorKey, &operator_key);
        s.set(&DataKey::OperatorExpiry, &operator_expiry);
        s.set(&DataKey::GuardianPk, &guardian_pk);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::YieldAdapter, &yield_adapter);
        s.set(&DataKey::Policy, &policy);
        s.set(&DataKey::Frozen, &false);
    }

    // ---- Operator entrypoints (policy enforced here) ----

    pub fn payout(
        env: Env,
        customer_id: u64,
        to: Address,
        amount: i128,
    ) -> Result<(), VaultError> {
        env.current_contract_address().require_auth();
        if Self::is_frozen(env.clone()) {
            return Err(VaultError::VaultFrozen);
        }
        if amount <= 0 {
            return Err(VaultError::AmountNotPositive);
        }
        if !Self::is_allowlisted(env.clone(), to.clone()) {
            return Err(VaultError::RecipientNotAllowlisted);
        }
        let policy = Self::policy(env.clone());
        if amount > policy.max_tx_amount {
            return Err(VaultError::ExceedsMaxTx);
        }
        let day = current_day(&env);
        let spent = daily_outflow(&env, day);
        let new_spent = spent.checked_add(amount).ok_or(VaultError::Overflow)?;
        if new_spent > policy.daily_limit {
            return Err(VaultError::ExceedsDailyLimit);
        }
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        if token_client.balance(&env.current_contract_address()) < amount {
            return Err(VaultError::InsufficientLiquid);
        }
        env.storage()
            .persistent()
            .set(&DataKey::DailyOutflow(day), &new_spent);
        token_client.transfer(&env.current_contract_address(), &to, &amount);
        Payout {
            customer_id,
            to,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    pub fn sweep_to_yield(env: Env, amount: i128) -> Result<(), VaultError> {
        env.current_contract_address().require_auth();
        if Self::is_frozen(env.clone()) {
            return Err(VaultError::VaultFrozen);
        }
        if amount <= 0 {
            return Err(VaultError::AmountNotPositive);
        }
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        let liquid = token_client.balance(&env.current_contract_address());
        if amount > liquid {
            return Err(VaultError::InsufficientLiquid);
        }
        let adapter = YieldAdapterClient::new(&env, &Self::yield_adapter(env.clone()));
        let yield_balance = adapter.balance(&env.current_contract_address());
        let total = liquid
            .checked_add(yield_balance)
            .ok_or(VaultError::Overflow)?;
        // (liquid - amount) * 10_000 >= total * reserve_floor_bps
        let policy = Self::policy(env.clone());
        let lhs = (liquid - amount)
            .checked_mul(10_000)
            .ok_or(VaultError::Overflow)?;
        let rhs = total
            .checked_mul(policy.reserve_floor_bps as i128)
            .ok_or(VaultError::Overflow)?;
        if lhs < rhs {
            return Err(VaultError::ReserveFloorBreach);
        }
        // Transfer first (invoker-authorized), then credit in the adapter,
        // which bounds credit by surplus actually received.
        token_client.transfer(
            &env.current_contract_address(),
            &Self::yield_adapter(env.clone()),
            &amount,
        );
        adapter.deposit(&env.current_contract_address(), &amount);
        Sweep { amount }.publish(&env);
        Ok(())
    }

    /// Recall is de-risking (yield -> liquid, funds stay in the vault), so
    /// it remains available while frozen. Payout and sweep do not.
    pub fn recall_from_yield(env: Env, amount: i128) -> Result<(), VaultError> {
        env.current_contract_address().require_auth();
        if amount <= 0 {
            return Err(VaultError::AmountNotPositive);
        }
        let adapter = YieldAdapterClient::new(&env, &Self::yield_adapter(env.clone()));
        if adapter.balance(&env.current_contract_address()) < amount {
            return Err(VaultError::InsufficientLiquid);
        }
        adapter.withdraw(&env.current_contract_address(), &amount);
        Recall { amount }.publish(&env);
        Ok(())
    }

    // ---- Admin / guardian entrypoints ----

    pub fn update_policy(env: Env, policy: Policy) -> Result<(), VaultError> {
        env.current_contract_address().require_auth();
        validate_policy(&policy)?;
        env.storage().instance().set(&DataKey::Policy, &policy);
        PolicyUpdated { policy }.publish(&env);
        Ok(())
    }

    pub fn set_recipient_allowlist(env: Env, to: Address, allowed: bool) {
        env.current_contract_address().require_auth();
        env.storage()
            .persistent()
            .set(&DataKey::Allowlist(to.clone()), &allowed);
        AllowlistUpdated { to, allowed }.publish(&env);
    }

    pub fn set_operator(env: Env, operator_key: BytesN<32>, operator_expiry: u32) {
        env.current_contract_address().require_auth();
        env.storage()
            .instance()
            .set(&DataKey::OperatorKey, &operator_key);
        env.storage()
            .instance()
            .set(&DataKey::OperatorExpiry, &operator_expiry);
        OperatorUpdated { operator_expiry }.publish(&env);
    }

    pub fn set_frozen(env: Env, frozen: bool) {
        env.current_contract_address().require_auth();
        env.storage().instance().set(&DataKey::Frozen, &frozen);
        FrozenChanged { frozen }.publish(&env);
    }

    // ---- Read-only ----

    pub fn snapshot(env: Env) -> Snapshot {
        let token_client = token::Client::new(&env, &Self::token(env.clone()));
        let liquid = token_client.balance(&env.current_contract_address());
        let adapter = YieldAdapterClient::new(&env, &Self::yield_adapter(env.clone()));
        let yield_balance = adapter.balance(&env.current_contract_address());
        let day = current_day(&env);
        Snapshot {
            liquid,
            yield_balance,
            total: liquid + yield_balance,
            frozen: Self::is_frozen(env.clone()),
            policy: Self::policy(env.clone()),
            daily_spent: daily_outflow(&env, day),
            day,
        }
    }

    pub fn policy(env: Env) -> Policy {
        env.storage().instance().get(&DataKey::Policy).unwrap()
    }

    pub fn is_frozen(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Frozen)
            .unwrap_or(false)
    }

    pub fn is_allowlisted(env: Env, to: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Allowlist(to))
            .unwrap_or(false)
    }

    pub fn daily_spent_today(env: Env) -> i128 {
        daily_outflow(&env, current_day(&env))
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn yield_adapter(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::YieldAdapter)
            .unwrap()
    }

    pub fn operator_expiry(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::OperatorExpiry)
            .unwrap()
    }
}

#[contractimpl]
impl CustomAccountInterface for OmnibusVault {
    type Signature = VaultSignature;
    type Error = VaultError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: VaultSignature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), VaultError> {
        if auth_contexts.is_empty() {
            return Err(VaultError::EmptyAuthContext);
        }
        let self_addr = env.current_contract_address();
        let message: Bytes = signature_payload.into();

        match signature {
            VaultSignature::AdminEd25519(signature) => {
                check_contexts(&env, &auth_contexts, &self_addr, ADMIN_FNS, false)?;
                let stored: BytesN<32> =
                    env.storage().instance().get(&DataKey::AdminKey).unwrap();
                env.crypto()
                    .ed25519_verify(&stored, &message, &signature);
                Ok(())
            }
            VaultSignature::OperatorEd25519(signature) => {
                check_contexts(&env, &auth_contexts, &self_addr, OPERATOR_FNS, false)?;
                let stored: BytesN<32> =
                    env.storage().instance().get(&DataKey::OperatorKey).unwrap();
                let expiry: u32 = env
                    .storage()
                    .instance()
                    .get(&DataKey::OperatorExpiry)
                    .unwrap();
                if env.ledger().sequence() > expiry {
                    return Err(VaultError::SignerExpired);
                }
                env.crypto()
                    .ed25519_verify(&stored, &message, &signature);
                Ok(())
            }
            VaultSignature::GuardianMlDsa65(sig_bytes) => {
                check_contexts(&env, &auth_contexts, &self_addr, GUARDIAN_FNS, true)?;
                if sig_bytes.len() != ML_DSA_65_SIG_LEN {
                    return Err(VaultError::InvalidSignatureLength);
                }
                let sig = BytesN::<3309>::try_from(sig_bytes)
                    .map_err(|_| VaultError::InvalidSignatureLength)?;
                let pk: BytesN<1952> = env
                    .storage()
                    .instance()
                    .get(&DataKey::GuardianPk)
                    .unwrap();
                let context = Bytes::from_slice(&env, GUARDIAN_CONTEXT);
                env.crypto()
                    .ml_dsa_65_verify(&pk, &message, &sig, &context);
                Ok(())
            }
        }
    }
}

const ADMIN_FNS: &[&str] = &[
    "update_policy",
    "set_recipient_allowlist",
    "set_operator",
    "set_frozen",
    // De-risking only (yield -> liquid, funds stay in the vault). Admin
    // needs this if the guardian froze because the operator key leaked or
    // expired: pull funds back without unfreezing or rotating operator.
    "recall_from_yield",
];
const OPERATOR_FNS: &[&str] = &["payout", "sweep_to_yield", "recall_from_yield"];
const GUARDIAN_FNS: &[&str] = &["set_frozen"];

/// Every context must be a contract call to this contract itself, to a
/// function in the role's allowlist. For the guardian, additionally the
/// single `set_frozen` argument must be `true` (freeze-only).
fn check_contexts(
    env: &Env,
    auth_contexts: &Vec<Context>,
    self_addr: &Address,
    allowed_fns: &[&str],
    guardian_freeze_only: bool,
) -> Result<(), VaultError> {
    for context in auth_contexts.iter() {
        match context {
            Context::Contract(ctx) => {
                if ctx.contract != *self_addr {
                    return Err(VaultError::UnauthorizedContract);
                }
                let mut allowed = false;
                for name in allowed_fns {
                    if ctx.fn_name == Symbol::new(env, name) {
                        allowed = true;
                        break;
                    }
                }
                if !allowed {
                    return Err(VaultError::UnauthorizedFunction);
                }
                if guardian_freeze_only {
                    // set_frozen(frozen: bool): exactly one arg, must be true.
                    // (ctx.contract == self and fn_name == "set_frozen" via
                    // Symbol::new are already enforced above.)
                    if ctx.args.len() != 1 {
                        return Err(VaultError::UnauthorizedFunction);
                    }
                    let arg: Val = ctx
                        .args
                        .get(0)
                        .ok_or(VaultError::UnauthorizedFunction)?;
                    let frozen = bool::try_from_val(env, &arg)
                        .map_err(|_| VaultError::UnauthorizedFunction)?;
                    if !frozen {
                        return Err(VaultError::UnauthorizedFunction);
                    }
                }
            }
            Context::CreateContractHostFn(_) | Context::CreateContractWithCtorHostFn(_) => {
                return Err(VaultError::UnauthorizedContext);
            }
        }
    }
    Ok(())
}

fn validate_policy(policy: &Policy) -> Result<(), VaultError> {
    if policy.max_tx_amount <= 0
        || policy.daily_limit <= 0
        || policy.reserve_floor_bps > 10_000
    {
        return Err(VaultError::InvalidPolicy);
    }
    Ok(())
}

fn current_day(env: &Env) -> u64 {
    env.ledger().timestamp() / SECONDS_PER_DAY
}

fn daily_outflow(env: &Env, day: u64) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::DailyOutflow(day))
        .unwrap_or(0)
}


#[cfg(test)]
mod test;
