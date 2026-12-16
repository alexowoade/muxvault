//! Standalone CAP-87 ML-DSA-65 guardian verifier for MuxVault.
//!
//! The omnibus vault verifies guardian signatures natively inside its own
//! `__check_auth`. This contract exists so guardian verification is
//! independently deployable and testable: store the guardian public key,
//! then `verify(payload, signature)` checks an ML-DSA-65 signature over the
//! 32-byte payload with the fixed FIPS 204 context "muxvault-guardian-v1"
//! (domain separation; signer must use the same context).
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Bytes, BytesN, Env,
};

pub const GUARDIAN_CONTEXT: &[u8] = b"muxvault-guardian-v1";
pub const ML_DSA_65_PK_LEN: u32 = 1952;
pub const ML_DSA_65_SIG_LEN: u32 = 3309;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardianError {
    InvalidSignatureLength = 1,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianPkRotated {}

#[contracttype]
pub enum DataKey {
    Admin,
    GuardianPk,
}

#[contract]
pub struct PqGuardianVerifier;

#[contractimpl]
impl PqGuardianVerifier {
    pub fn __constructor(env: Env, admin: Address, guardian_pk: BytesN<1952>) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::GuardianPk, &guardian_pk);
    }

    /// Rotate the guardian key. Admin only.
    pub fn set_guardian_pk(env: Env, guardian_pk: BytesN<1952>) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::GuardianPk, &guardian_pk);
        GuardianPkRotated {}.publish(&env);
    }

    /// Verify an ML-DSA-65 signature over `payload` under the fixed context.
    /// Returns Ok(true) on success. A malformed-length signature returns a
    /// typed error; a well-formed but invalid signature traps inside the
    /// host function (same behaviour as ed25519_verify), so it can never
    /// return Ok(false) for a bad signature.
    pub fn verify(
        env: Env,
        payload: BytesN<32>,
        signature: Bytes,
    ) -> Result<bool, GuardianError> {
        if signature.len() != ML_DSA_65_SIG_LEN {
            return Err(GuardianError::InvalidSignatureLength);
        }
        let sig = BytesN::<3309>::try_from(signature)
            .map_err(|_| GuardianError::InvalidSignatureLength)?;
        let pk: BytesN<1952> = env.storage().instance().get(&DataKey::GuardianPk).unwrap();
        let message = Bytes::from_slice(&env, &payload.to_array());
        let context = Bytes::from_slice(&env, GUARDIAN_CONTEXT);
        env.crypto().ml_dsa_65_verify(&pk, &message, &sig, &context);
        Ok(true)
    }

    pub fn guardian_pk(env: Env) -> BytesN<1952> {
        env.storage().instance().get(&DataKey::GuardianPk).unwrap()
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }
}

#[cfg(test)]
mod test;
