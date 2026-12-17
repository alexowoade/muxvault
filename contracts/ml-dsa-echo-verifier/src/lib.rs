//! Stateless CAP-87 ML-DSA-65 echo verifier for MuxVault sandbox.
//! Caller-supplied key: verification only, NEVER authorization.
#![no_std]
use soroban_sdk::{contract, contractimpl, Bytes, BytesN, Env};
#[contract]
pub struct MlDsaEchoVerifier;
#[contractimpl]
impl MlDsaEchoVerifier {
    pub fn verify(env: Env, public_key: BytesN<1952>, message: Bytes, signature: BytesN<3309>, context: Bytes) -> bool {
        env.crypto().ml_dsa_65_verify(&public_key, &message, &signature, &context);
        true
    }
}
#[cfg(test)]
mod test;
