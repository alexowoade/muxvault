extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer as _};
use soroban_sdk::{
    auth::{Context, ContractContext, CreateContractHostFnContext},
    contract, contractimpl, contracttype,
    testutils::{Address as _, Ledger as _},
    token, vec, IntoVal,
};
use yield_vault_adapter::{YieldVaultAdapter, YieldVaultAdapterClient};

const ADMIN_SEED: [u8; 32] = [1; 32];
const OPERATOR_SEED: [u8; 32] = [2; 32];
const ATTACKER_SEED: [u8; 32] = [9; 32];
const GUARDIAN_SEED: [u8; 32] = [0x2a; 32];
const PAYLOAD: [u8; 32] = [7; 32];

struct Fixture {
    env: Env,
    vault: Address,
    adapter: Address,
    token: Address,
    recipient: Address,
    treasury: Address,
}

fn guardian_pk_bytes() -> [u8; 1952] {
    let (pk, _sk) = ml_dsa_65::KG::keygen_from_seed(&GUARDIAN_SEED);
    pk.into_bytes()
}

fn guardian_sign(msg: &[u8; 32]) -> [u8; 3309] {
    let (_pk, sk) = ml_dsa_65::KG::keygen_from_seed(&GUARDIAN_SEED);
    sk.try_sign_with_seed(&[0u8; 32], msg, GUARDIAN_CONTEXT)
        .unwrap()
}

fn ed_pk(env: &Env, seed: &[u8; 32]) -> BytesN<32> {
    BytesN::from_array(env, &SigningKey::from_bytes(seed).verifying_key().to_bytes())
}

fn ed_sig(env: &Env, seed: &[u8; 32], payload: &[u8; 32]) -> BytesN<64> {
    let key = SigningKey::from_bytes(seed);
    BytesN::from_array(env, &key.sign(payload).to_bytes())
}

fn setup() -> Fixture {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_700_000_000);
    env.mock_all_auths();

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token = sac.address();

    let adapter = env.register(YieldVaultAdapter, (token.clone(),));
    let policy = Policy {
        max_tx_amount: 1_000,
        daily_limit: 2_500,
        reserve_floor_bps: 2_000,
    };
    let vault = env.register(
        OmnibusVault,
        (
            ed_pk(&env, &ADMIN_SEED),
            ed_pk(&env, &OPERATOR_SEED),
            1_000_u32,
            BytesN::from_array(&env, &guardian_pk_bytes()),
            token.clone(),
            adapter.clone(),
            policy,
        ),
    );

    let sac_client = token::StellarAssetClient::new(&env, &token);
    sac_client.mint(&vault, &10_000);
    let treasury = Address::generate(&env);
    sac_client.mint(&treasury, &5_000);

    let recipient = Address::generate(&env);
    let client = OmnibusVaultClient::new(&env, &vault);
    client.set_recipient_allowlist(&recipient, &true);

    Fixture {
        env,
        vault,
        adapter,
        token,
        recipient,
        treasury,
    }
}

fn ctx(env: &Env, contract: &Address, fn_name: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(env, fn_name),
        args,
    })
}

fn check_auth(
    f: &Fixture,
    sig: VaultSignature,
    contexts: Vec<Context>,
) -> Result<(), Result<VaultError, soroban_sdk::InvokeError>> {
    f.env.try_invoke_contract_check_auth::<VaultError>(
        &f.vault,
        &BytesN::from_array(&f.env, &PAYLOAD),
        sig.into_val(&f.env),
        &contexts,
    )
}

// ---------- __check_auth happy paths ----------

#[test]
fn operator_auth_ok_for_payout() {
    let f = setup();
    let contexts = vec![
        &f.env,
        ctx(&f.env, &f.vault, "payout", vec![&f.env, 1_u64.into_val(&f.env)]),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
            contexts
        ),
        Ok(())
    );
}

#[test]
fn admin_auth_ok_for_governance() {
    let f = setup();
    let contexts = vec![
        &f.env,
        ctx(&f.env, &f.vault, "update_policy", vec![&f.env]),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::AdminEd25519(ed_sig(&f.env, &ADMIN_SEED, &PAYLOAD)),
            contexts
        ),
        Ok(())
    );
}

#[test]
fn guardian_auth_ok_for_freeze() {
    let f = setup();
    let sig = guardian_sign(&PAYLOAD);
    let contexts = vec![
        &f.env,
        ctx(
            &f.env,
            &f.vault,
            "set_frozen",
            vec![&f.env, true.into_val(&f.env)],
        ),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &sig)),
            contexts
        ),
        Ok(())
    );
}

// ---------- Adversarial cases 1-8, 11 ----------

#[test]
fn adv1_operator_cannot_do_governance() {
    let f = setup();
    for fn_name in ["update_policy", "set_recipient_allowlist", "set_operator", "set_frozen"] {
        let contexts = vec![&f.env, ctx(&f.env, &f.vault, fn_name, vec![&f.env])];
        assert_eq!(
            check_auth(
                &f,
                VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
                contexts
            ),
            Err(Ok(VaultError::UnauthorizedFunction)),
            "operator must not authorize {fn_name}"
        );
    }
}

#[test]
fn adv2_operator_cannot_drain_sac_directly() {
    let f = setup();
    // Context targets the SAC token contract, not the vault itself.
    let contexts = vec![
        &f.env,
        ctx(&f.env, &f.token, "transfer", vec![&f.env]),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
            contexts
        ),
        Err(Ok(VaultError::UnauthorizedContract))
    );
}

#[test]
fn adv3_batch_smuggling_rejected() {
    let f = setup();
    let contexts = vec![
        &f.env,
        ctx(&f.env, &f.vault, "payout", vec![&f.env]),
        ctx(&f.env, &f.vault, "update_policy", vec![&f.env]),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
            contexts
        ),
        Err(Ok(VaultError::UnauthorizedFunction))
    );
}

#[test]
fn adv4_expired_operator_rejected() {
    let f = setup();
    f.env.ledger().set_sequence_number(1_001); // expiry is 1000
    let contexts = vec![&f.env, ctx(&f.env, &f.vault, "payout", vec![&f.env])];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
            contexts
        ),
        Err(Ok(VaultError::SignerExpired))
    );
}

#[test]
fn adv5_guardian_cannot_move_funds() {
    let f = setup();
    let sig = guardian_sign(&PAYLOAD);
    for fn_name in ["payout", "sweep_to_yield", "recall_from_yield"] {
        let contexts = vec![&f.env, ctx(&f.env, &f.vault, fn_name, vec![&f.env])];
        assert_eq!(
            check_auth(
                &f,
                VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &sig)),
                contexts
            ),
            Err(Ok(VaultError::UnauthorizedFunction)),
            "guardian must not authorize {fn_name}"
        );
    }
}

#[test]
fn adv6_guardian_cannot_unfreeze() {
    let f = setup();
    let sig = guardian_sign(&PAYLOAD);
    let contexts = vec![
        &f.env,
        ctx(
            &f.env,
            &f.vault,
            "set_frozen",
            vec![&f.env, false.into_val(&f.env)],
        ),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &sig)),
            contexts
        ),
        Err(Ok(VaultError::UnauthorizedFunction))
    );
}

#[test]
fn adv7_bad_mldsa_signatures_fail() {
    let f = setup();
    let freeze_ctx = || {
        vec![
            &f.env,
            ctx(
                &f.env,
                &f.vault,
                "set_frozen",
                vec![&f.env, true.into_val(&f.env)],
            ),
        ]
    };

    // Bad length -> typed error, no host trap.
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &[1u8; 100])),
            freeze_ctx()
        ),
        Err(Ok(VaultError::InvalidSignatureLength))
    );

    // Wrong key: valid ML-DSA signature, but not the stored guardian key.
    let (_pk, other_sk) = ml_dsa_65::KG::keygen_from_seed(&[0x99; 32]);
    let wrong_key_sig = other_sk
        .try_sign_with_seed(&[0u8; 32], &PAYLOAD, GUARDIAN_CONTEXT)
        .unwrap();
    assert!(check_auth(
        &f,
        VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &wrong_key_sig)),
        freeze_ctx()
    )
    .is_err());

    // Mutated payload: signature over different bytes.
    let mutated_sig = guardian_sign(&[8; 32]);
    assert!(check_auth(
        &f,
        VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &mutated_sig)),
        freeze_ctx()
    )
    .is_err());

    // Corrupted signature bytes.
    let mut corrupt = guardian_sign(&PAYLOAD);
    corrupt[100] ^= 0xff;
    assert!(check_auth(
        &f,
        VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &corrupt)),
        freeze_ctx()
    )
    .is_err());
}

#[test]
fn adv8_empty_and_create_contract_contexts_rejected() {
    let f = setup();
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
            vec![&f.env]
        ),
        Err(Ok(VaultError::EmptyAuthContext))
    );

    let create_ctx = vec![
        &f.env,
        Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: soroban_sdk::ContractExecutable::Wasm(BytesN::from_array(
                &f.env,
                &[3; 32],
            )),
            salt: BytesN::from_array(&f.env, &[4; 32]),
        }),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::AdminEd25519(ed_sig(&f.env, &ADMIN_SEED, &PAYLOAD)),
            create_ctx
        ),
        Err(Ok(VaultError::UnauthorizedContext))
    );
}

#[test]
fn adv11_wrong_signer_rejected() {
    let f = setup();
    // Variants carry no public key; verification is against the stored role
    // key, so an attacker signature (valid under the attacker's own key)
    // fails host verification.
    let contexts = vec![&f.env, ctx(&f.env, &f.vault, "payout", vec![&f.env])];
    assert!(check_auth(
        &f,
        VaultSignature::OperatorEd25519(ed_sig(&f.env, &ATTACKER_SEED, &PAYLOAD)),
        contexts
    )
    .is_err());
    let contexts = vec![
        &f.env,
        ctx(&f.env, &f.vault, "update_policy", vec![&f.env]),
    ];
    assert!(check_auth(
        &f,
        VaultSignature::AdminEd25519(ed_sig(&f.env, &ATTACKER_SEED, &PAYLOAD)),
        contexts
    )
    .is_err());
    // Operator signature presented as Admin (and vice versa) also fails:
    // roles are bound to distinct stored keys.
    let contexts = vec![
        &f.env,
        ctx(&f.env, &f.vault, "update_policy", vec![&f.env]),
    ];
    assert!(check_auth(
        &f,
        VaultSignature::AdminEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
        contexts
    )
    .is_err());
}

#[test]
fn adv12_guardian_empty_context_signature_rejected() {
    let f = setup();
    // Valid guardian signature over the payload, but signed with EMPTY
    // FIPS 204 context instead of "muxvault-guardian-v1": domain
    // separation must reject it.
    let (_pk, sk) = ml_dsa_65::KG::keygen_from_seed(&GUARDIAN_SEED);
    let empty_ctx_sig = sk
        .try_sign_with_seed(&[0u8; 32], &PAYLOAD, b"")
        .unwrap();
    let contexts = vec![
        &f.env,
        ctx(
            &f.env,
            &f.vault,
            "set_frozen",
            vec![&f.env, true.into_val(&f.env)],
        ),
    ];
    assert!(check_auth(
        &f,
        VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &empty_ctx_sig)),
        contexts
    )
    .is_err());
}

// ---------- Entrypoint policy (adversarial 9, 10 + happy paths) ----------

#[test]
fn payout_happy_path_and_snapshot() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    client.payout(&42, &f.recipient, &500);
    let token_client = token::Client::new(&f.env, &f.token);
    assert_eq!(token_client.balance(&f.recipient), 500);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 9_500);
    assert_eq!(snap.yield_balance, 0);
    assert_eq!(snap.total, 9_500);
    assert_eq!(snap.daily_spent, 500);
    assert!(!snap.frozen);
}

#[test]
fn adv9_policy_bypasses_rejected() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);

    // Over max_tx_amount (1000).
    assert_eq!(
        client.try_payout(&1, &f.recipient, &1_001),
        Err(Ok(VaultError::ExceedsMaxTx))
    );
    // Unlisted recipient.
    let stranger = Address::generate(&f.env);
    assert_eq!(
        client.try_payout(&1, &stranger, &100),
        Err(Ok(VaultError::RecipientNotAllowlisted))
    );
    // Zero amount.
    assert_eq!(
        client.try_payout(&1, &f.recipient, &0),
        Err(Ok(VaultError::AmountNotPositive))
    );
    // Daily limit: 1000 + 1000 ok, next 501 exceeds 2500.
    client.payout(&1, &f.recipient, &1_000);
    client.payout(&1, &f.recipient, &1_000);
    assert_eq!(
        client.try_payout(&1, &f.recipient, &501),
        Err(Ok(VaultError::ExceedsDailyLimit))
    );
    // Next day resets the counter.
    f.env.ledger().set_timestamp(1_700_000_000 + 86_400);
    assert_eq!(client.daily_spent_today(), 0);
    client.payout(&1, &f.recipient, &501);
    assert_eq!(client.daily_spent_today(), 501);
}

#[test]
fn sweep_recall_and_reserve_floor() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    let adapter_client = YieldVaultAdapterClient::new(&f.env, &f.adapter);

    // Reserve floor 20% of total 10_000 => keep >= 2_000 liquid.
    assert_eq!(
        client.try_sweep_to_yield(&8_001),
        Err(Ok(VaultError::ReserveFloorBreach))
    );
    client.sweep_to_yield(&8_000);
    assert_eq!(adapter_client.balance(&f.vault), 8_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 2_000);
    assert_eq!(snap.yield_balance, 8_000);
    assert_eq!(snap.total, 10_000);

    // Simulated yield accrual from treasury (labelled simulated; not market).
    adapter_client.accrue_yield(&f.treasury, &f.vault, &400);
    assert_eq!(client.snapshot().yield_balance, 8_400);
    assert_eq!(client.snapshot().total, 10_400);

    client.recall_from_yield(&8_400);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 10_400);
    assert_eq!(snap.yield_balance, 0);
}

#[test]
fn adv10_freeze_precedence() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    client.set_frozen(&true);
    assert!(client.is_frozen());
    assert_eq!(
        client.try_payout(&1, &f.recipient, &100),
        Err(Ok(VaultError::VaultFrozen))
    );
    assert_eq!(
        client.try_sweep_to_yield(&100),
        Err(Ok(VaultError::VaultFrozen))
    );
    // Admin unfreezes; payout works again.
    client.set_frozen(&false);
    client.payout(&1, &f.recipient, &100);
}

#[test]
fn admin_governance_updates() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    let new_policy = Policy {
        max_tx_amount: 2_000,
        daily_limit: 5_000,
        reserve_floor_bps: 1_000,
    };
    client.update_policy(&new_policy);
    assert_eq!(client.policy(), new_policy);
    // Invalid policy rejected.
    let bad = Policy {
        max_tx_amount: 0,
        daily_limit: 5_000,
        reserve_floor_bps: 1_000,
    };
    assert_eq!(
        client.try_update_policy(&bad),
        Err(Ok(VaultError::InvalidPolicy))
    );
    // Rotate operator; expiry getter reflects it.
    client.set_operator(&ed_pk(&f.env, &ATTACKER_SEED), &2_000);
    assert_eq!(client.operator_expiry(), 2_000);
    // Allowlist removal blocks payout.
    client.set_recipient_allowlist(&f.recipient, &false);
    assert!(!client.is_allowlisted(&f.recipient));
    assert_eq!(
        client.try_payout(&1, &f.recipient, &100),
        Err(Ok(VaultError::RecipientNotAllowlisted))
    );
}

#[test]
fn frozen_recall_succeeds_for_operator_and_admin() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);

    // Park funds in the adapter first.
    client.sweep_to_yield(&4_000);
    assert_eq!(client.snapshot().liquid, 6_000);
    assert_eq!(client.snapshot().yield_balance, 4_000);

    // Guardian ML-DSA-65 authorizes set_frozen(true) (auth layer), then the
    // entrypoint freezes. Entrypoint calls run under mock_all_auths; the
    // guardian signature path itself is proven by check_auth here and in
    // guardian_auth_ok_for_freeze / adv12.
    let sig = guardian_sign(&PAYLOAD);
    let freeze_ctx = vec![
        &f.env,
        ctx(
            &f.env,
            &f.vault,
            "set_frozen",
            vec![&f.env, true.into_val(&f.env)],
        ),
    ];
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::GuardianMlDsa65(Bytes::from_slice(&f.env, &sig)),
            freeze_ctx
        ),
        Ok(())
    );
    client.set_frozen(&true);
    assert!(client.is_frozen());

    // Payout and sweep are blocked while frozen.
    assert_eq!(
        client.try_payout(&1, &f.recipient, &100),
        Err(Ok(VaultError::VaultFrozen))
    );
    assert_eq!(
        client.try_sweep_to_yield(&100),
        Err(Ok(VaultError::VaultFrozen))
    );

    // Operator recall succeeds while frozen and raises liquid balance.
    let recall_ctx = || {
        vec![
            &f.env,
            ctx(&f.env, &f.vault, "recall_from_yield", vec![&f.env]),
        ]
    };
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::OperatorEd25519(ed_sig(&f.env, &OPERATOR_SEED, &PAYLOAD)),
            recall_ctx()
        ),
        Ok(())
    );
    client.recall_from_yield(&1_500);
    assert_eq!(client.snapshot().liquid, 7_500);
    assert_eq!(client.snapshot().yield_balance, 2_500);

    // Admin-signed recall also succeeds while frozen (recovery if the
    // operator key leaked or expired; no unfreeze or rotation needed).
    assert_eq!(
        check_auth(
            &f,
            VaultSignature::AdminEd25519(ed_sig(&f.env, &ADMIN_SEED, &PAYLOAD)),
            recall_ctx()
        ),
        Ok(())
    );
    client.recall_from_yield(&2_500);
    assert_eq!(client.snapshot().liquid, 10_000);
    assert_eq!(client.snapshot().yield_balance, 0);
    assert!(client.is_frozen());
}

// ---------- v2 exact-argument one-shot auth: malicious adapter ----------

#[contract]
pub struct MaliciousAdapter;

#[contracttype]
pub enum MaliciousKey {
    Token,
    Mode,
}

#[contractimpl]
impl MaliciousAdapter {
    pub fn __constructor(env: Env, token: Address, mode: u32) {
        env.storage().instance().set(&MaliciousKey::Token, &token);
        env.storage().instance().set(&MaliciousKey::Mode, &mode);
    }

    pub fn deposit(env: Env, depositor: Address, amount: i128) {
        depositor.require_auth();
        let token_addr: Address = env.storage().instance().get(&MaliciousKey::Token).unwrap();
        let mode: u32 = env.storage().instance().get(&MaliciousKey::Mode).unwrap();
        let token_client = token::Client::new(&env, &token_addr);
        let self_addr = env.current_contract_address();
        match mode {
            // Over-pull: amount + 1 in a single transfer.
            0 => token_client.transfer(&depositor, &self_addr, &(amount + 1)),
            // Exact pull, then a second pull of 1 (one-shot must be spent).
            1 => {
                token_client.transfer(&depositor, &self_addr, &amount);
                token_client.transfer(&depositor, &self_addr, &1);
            }
            // Redirect: exact amount, wrong recipient.
            _ => token_client.transfer(&depositor, &token_addr, &amount),
        }
    }

    pub fn withdraw(_env: Env, _account: Address, _amount: i128) {}

    pub fn redeemable_value(_env: Env, _account: Address) -> i128 {
        0
    }

    pub fn max_withdrawable(_env: Env, _account: Address) -> i128 {
        0
    }
}

fn setup_malicious(mode: u32) -> Fixture {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_700_000_000);
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(token_admin).address();
    let adapter = env.register(MaliciousAdapter, (token.clone(), mode));
    let policy = Policy {
        max_tx_amount: 1_000,
        daily_limit: 2_500,
        reserve_floor_bps: 2_000,
    };
    let vault = env.register(
        OmnibusVault,
        (
            ed_pk(&env, &ADMIN_SEED),
            ed_pk(&env, &OPERATOR_SEED),
            1_000_u32,
            BytesN::from_array(&env, &guardian_pk_bytes()),
            token.clone(),
            adapter.clone(),
            policy,
        ),
    );
    token::StellarAssetClient::new(&env, &token).mint(&vault, &10_000);
    let recipient = Address::generate(&env);
    let treasury = Address::generate(&env);
    Fixture {
        env,
        vault,
        adapter,
        token,
        recipient,
        treasury,
    }
}

#[test]
fn exact_arg_auth_malicious_adapter_cannot_over_pull() {
    for mode in [0_u32, 1, 2] {
        let f = setup_malicious(mode);
        let client = OmnibusVaultClient::new(&f.env, &f.vault);
        let token_client = token::Client::new(&f.env, &f.token);
        // Sweep of 4,000 authorizes exactly transfer(vault, adapter, 4_000)
        // once. Over-pull / second pull / redirect must all trap, leaving
        // the vault balance untouched. Enforcing auth with a real operator
        // signature: recording auth would bypass invoker-entry matching.
        f.env.set_auths(&[signed_vault_auth(
            &f.env,
            &f.vault,
            "sweep_to_yield",
            4_000,
            &OPERATOR_SEED,
            "OperatorEd25519",
            21,
        )]);
        assert!(
            client.try_sweep_to_yield(&4_000).is_err(),
            "malicious mode {mode} must fail"
        );
        assert_eq!(token_client.balance(&f.vault), 10_000, "mode {mode}");
        assert_eq!(token_client.balance(&f.adapter), 0, "mode {mode}");
    }
}

/// Build a real ADDRESS_V2 authorization entry for `vault.fn_name(amount)`
/// signed by the given role seed, for enforcing-auth tests. Recording auth
/// (`mock_all_auths`) bypasses invoker-entry matching, so exact-argument
/// one-shot auth can only be proven with `set_auths` + a real signature
/// through the vault's own `__check_auth`.
fn signed_vault_auth(
    env: &Env,
    vault: &Address,
    fn_name: &str,
    amount: i128,
    seed: &[u8; 32],
    variant: &str,
    nonce: i64,
) -> soroban_sdk::xdr::SorobanAuthorizationEntry {
    use sha2::{Digest, Sha256};
    use soroban_sdk::xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorizationWithAddress, Int128Parts,
        InvokeContractArgs, Limits, ScAddress, ScBytes, ScSymbol, ScVal, SorobanAddressCredentials,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, StringM, VecM, WriteXdr,
    };
    let vault_addr: ScAddress = vault.clone().try_into().unwrap();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: vault_addr.clone(),
            function_name: StringM::try_from(fn_name).unwrap().into(),
            args: std::vec![ScVal::I128(Int128Parts {
                hi: (amount >> 64) as i64,
                lo: amount as u64,
            })]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let expiration = 1_000_u32;
    let preimage = HashIdPreimage::SorobanAuthorizationWithAddress(
        HashIdPreimageSorobanAuthorizationWithAddress {
            network_id: Hash(env.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration,
            address: vault_addr.clone(),
            invocation: invocation.clone(),
        },
    );
    let payload: [u8; 32] = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap()).into();
    let sig = SigningKey::from_bytes(seed).sign(&payload).to_bytes();
    let signature = ScVal::Vec(Some(
        std::vec![
            ScVal::Symbol(ScSymbol(StringM::try_from(variant).unwrap())),
            ScVal::Bytes(ScBytes(sig.to_vec().try_into().unwrap())),
        ]
        .try_into()
        .unwrap(),
    ));
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
            address: vault_addr,
            nonce,
            signature_expiration_ledger: expiration,
            signature,
        }),
        root_invocation: invocation,
    }
}

#[test]
fn enforcing_auth_honest_sweep_and_recall() {
    // Real operator signature, enforcing auth (no recording mock): sweep
    // pull and recall both work end to end through __check_auth.
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    f.env.set_auths(&[signed_vault_auth(
        &f.env,
        &f.vault,
        "sweep_to_yield",
        4_000,
        &OPERATOR_SEED,
        "OperatorEd25519",
        11,
    )]);
    client.sweep_to_yield(&4_000);
    assert_eq!(client.snapshot().liquid, 6_000);
    assert_eq!(client.snapshot().yield_balance, 4_000);

    f.env.set_auths(&[signed_vault_auth(
        &f.env,
        &f.vault,
        "recall_from_yield",
        1_500,
        &OPERATOR_SEED,
        "OperatorEd25519",
        12,
    )]);
    client.recall_from_yield(&1_500);
    assert_eq!(client.snapshot().liquid, 7_500);
    assert_eq!(client.snapshot().yield_balance, 2_500);
}

// ---------- v2 Blend adapter as drop-in yield_adapter ----------

#[contract]
pub struct MockBlendPool;

#[contracttype]
pub enum MockPoolKey {
    Asset,
    BRate,
    Supply(Address),
    TotalSupply,
    DSupply,
}

#[contractimpl]
impl MockBlendPool {
    pub fn __constructor(env: Env, asset: Address) {
        env.storage().instance().set(&MockPoolKey::Asset, &asset);
        env.storage()
            .instance()
            .set(&MockPoolKey::BRate, &blend_adapter::SCALAR_12);
        env.storage()
            .instance()
            .set(&MockPoolKey::TotalSupply, &0_i128);
        env.storage().instance().set(&MockPoolKey::DSupply, &0_i128);
    }

    pub fn set_b_rate(env: Env, b_rate: i128) {
        env.storage().instance().set(&MockPoolKey::BRate, &b_rate);
    }

    pub fn set_d_supply(env: Env, d_supply: i128) {
        env.storage().instance().set(&MockPoolKey::DSupply, &d_supply);
    }

    pub fn submit(
        env: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<blend_adapter::Request>,
    ) -> blend_adapter::Positions {
        spender.require_auth();
        if from != spender {
            from.require_auth();
        }
        let asset: Address = env.storage().instance().get(&MockPoolKey::Asset).unwrap();
        let b_rate: i128 = env.storage().instance().get(&MockPoolKey::BRate).unwrap();
        let token_client = token::Client::new(&env, &asset);
        for request in requests.iter() {
            let supply: i128 = env
                .storage()
                .persistent()
                .get(&MockPoolKey::Supply(from.clone()))
                .unwrap_or(0);
            match request.request_type {
                blend_adapter::REQUEST_SUPPLY => {
                    token_client.transfer(&spender, &env.current_contract_address(), &request.amount);
                    let minted = request.amount * blend_adapter::SCALAR_12 / b_rate;
                    env.storage()
                        .persistent()
                        .set(&MockPoolKey::Supply(from.clone()), &(supply + minted));
                    let total: i128 = env
                        .storage()
                        .instance()
                        .get(&MockPoolKey::TotalSupply)
                        .unwrap();
                    env.storage()
                        .instance()
                        .set(&MockPoolKey::TotalSupply, &(total + minted));
                }
                blend_adapter::REQUEST_WITHDRAW => {
                    let mut to_burn = (request.amount * blend_adapter::SCALAR_12 + b_rate - 1) / b_rate;
                    let mut tokens_out = request.amount;
                    if to_burn > supply {
                        to_burn = supply;
                        tokens_out = supply * b_rate / blend_adapter::SCALAR_12;
                    }
                    // Blend require_utilization_below_100 (d_rate = par).
                    let total: i128 = env
                        .storage()
                        .instance()
                        .get(&MockPoolKey::TotalSupply)
                        .unwrap();
                    let liabilities: i128 = env
                        .storage()
                        .instance()
                        .get(&MockPoolKey::DSupply)
                        .unwrap();
                    if liabilities > 0
                        && (total - to_burn) * b_rate / blend_adapter::SCALAR_12
                            <= liabilities
                    {
                        panic!("InvalidUtilRate: utilization >= 100%");
                    }
                    env.storage()
                        .persistent()
                        .set(&MockPoolKey::Supply(from.clone()), &(supply - to_burn));
                    env.storage()
                        .instance()
                        .set(&MockPoolKey::TotalSupply, &(total - to_burn));
                    token_client.transfer(&env.current_contract_address(), &to, &tokens_out);
                }
                _ => panic!("unsupported request type"),
            }
        }
        Self::get_positions(env, from)
    }

    pub fn get_positions(env: Env, address: Address) -> blend_adapter::Positions {
        let supply: i128 = env
            .storage()
            .persistent()
            .get(&MockPoolKey::Supply(address))
            .unwrap_or(0);
        let mut supply_map = soroban_sdk::Map::new(&env);
        if supply != 0 {
            supply_map.set(0_u32, supply);
        }
        blend_adapter::Positions {
            liabilities: soroban_sdk::Map::new(&env),
            collateral: soroban_sdk::Map::new(&env),
            supply: supply_map,
        }
    }

    pub fn get_reserve(env: Env, asset: Address) -> blend_adapter::Reserve {
        let b_rate: i128 = env.storage().instance().get(&MockPoolKey::BRate).unwrap();
        blend_adapter::Reserve {
            asset,
            config: blend_adapter::ReserveConfig {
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
            data: blend_adapter::ReserveData {
                d_rate: blend_adapter::SCALAR_12,
                b_rate,
                ir_mod: 0,
                b_supply: env
                    .storage()
                    .instance()
                    .get(&MockPoolKey::TotalSupply)
                    .unwrap(),
                d_supply: env
                    .storage()
                    .instance()
                    .get(&MockPoolKey::DSupply)
                    .unwrap(),
                backstop_credit: 0,
                last_time: 0,
            },
            scalar: 10_000_000,
        }
    }
}

#[test]
fn blend_adapter_drop_in_sweep_recall_frozen_and_reserve_floor() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_700_000_000);
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(token_admin).address();
    let pool = env.register(MockBlendPool, (token.clone(),));
    let adapter = env.register(blend_adapter::BlendAdapter, (pool.clone(), token.clone()));
    let policy = Policy {
        max_tx_amount: 1_000,
        daily_limit: 2_500,
        reserve_floor_bps: 2_000,
    };
    let vault = env.register(
        OmnibusVault,
        (
            ed_pk(&env, &ADMIN_SEED),
            ed_pk(&env, &OPERATOR_SEED),
            1_000_u32,
            BytesN::from_array(&env, &guardian_pk_bytes()),
            token.clone(),
            adapter.clone(),
            policy,
        ),
    );
    let sac = token::StellarAssetClient::new(&env, &token);
    sac.mint(&vault, &10_000);
    sac.mint(&pool, &1_000); // borrower-funded interest headroom for b_rate growth
    let client = OmnibusVaultClient::new(&env, &vault);

    // Reserve floor still enforced against redeemable_value.
    assert_eq!(
        client.try_sweep_to_yield(&8_001),
        Err(Ok(VaultError::ReserveFloorBreach))
    );
    client.sweep_to_yield(&4_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 6_000);
    assert_eq!(snap.yield_balance, 4_000);

    // b_rate growth marks snapshot yield up (mark-to-market).
    MockBlendPoolClient::new(&env, &pool).set_b_rate(&(blend_adapter::SCALAR_12 * 11 / 10));
    assert_eq!(client.snapshot().yield_balance, 4_400);
    assert_eq!(client.snapshot().total, 10_400);

    // Frozen: payout/sweep blocked, recall of grown value allowed.
    client.set_frozen(&true);
    let recipient = Address::generate(&env);
    client.set_recipient_allowlist(&recipient, &true);
    assert_eq!(
        client.try_payout(&1, &recipient, &100),
        Err(Ok(VaultError::VaultFrozen))
    );
    assert_eq!(
        client.try_sweep_to_yield(&100),
        Err(Ok(VaultError::VaultFrozen))
    );
    client.recall_from_yield(&4_400);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 10_400);
    assert_eq!(snap.yield_balance, 0);
    assert!(snap.frozen);
}

// ---------- v2 payout auto-recall / yield liquidity ----------

#[test]
fn payout_liquid_only_does_not_recall() {
    // Error numbering: appended, existing codes unchanged.
    assert_eq!(VaultError::VaultFrozen as u32, 7);
    assert_eq!(VaultError::Overflow as u32, 15);
    assert_eq!(VaultError::YieldLiquidityUnavailable as u32, 16);

    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    let token_client = token::Client::new(&f.env, &f.token);
    client.sweep_to_yield(&4_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 6_000);
    assert_eq!(snap.yield_balance, 4_000);
    assert_eq!(snap.max_withdrawable, 4_000);

    // Fully covered by liquid: adapter position untouched, no recall.
    client.payout(&1, &f.recipient, &1_000);
    assert_eq!(token_client.balance(&f.recipient), 1_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 5_000);
    assert_eq!(snap.yield_balance, 4_000);
    assert_eq!(snap.max_withdrawable, 4_000);
    assert_eq!(snap.daily_spent, 1_000);
}

#[test]
fn payout_auto_recalls_shortfall() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    let token_client = token::Client::new(&f.env, &f.token);
    client.update_policy(&Policy {
        max_tx_amount: 5_000,
        daily_limit: 10_000,
        reserve_floor_bps: 0,
    });
    client.sweep_to_yield(&9_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 1_000);
    assert_eq!(snap.yield_balance, 9_000);
    assert_eq!(snap.max_withdrawable, 9_000);

    // 1,000 liquid + 2,000 auto-recalled shortfall.
    client.payout(&1, &f.recipient, &3_000);
    assert_eq!(token_client.balance(&f.recipient), 3_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 0);
    assert_eq!(snap.yield_balance, 7_000);
    assert_eq!(snap.max_withdrawable, 7_000);
    assert_eq!(snap.total, 7_000);
    assert_eq!(snap.daily_spent, 3_000);
}

fn setup_blend_vault() -> (Env, Address, Address, Address, Address, Address) {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_700_000_000);
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(token_admin).address();
    let pool = env.register(MockBlendPool, (token.clone(),));
    let adapter = env.register(blend_adapter::BlendAdapter, (pool.clone(), token.clone()));
    let policy = Policy {
        max_tx_amount: 5_000,
        daily_limit: 10_000,
        reserve_floor_bps: 0,
    };
    let vault = env.register(
        OmnibusVault,
        (
            ed_pk(&env, &ADMIN_SEED),
            ed_pk(&env, &OPERATOR_SEED),
            1_000_u32,
            BytesN::from_array(&env, &guardian_pk_bytes()),
            token.clone(),
            adapter.clone(),
            policy,
        ),
    );
    token::StellarAssetClient::new(&env, &token).mint(&vault, &10_000);
    let recipient = Address::generate(&env);
    OmnibusVaultClient::new(&env, &vault).set_recipient_allowlist(&recipient, &true);
    (env, vault, adapter, pool, token, recipient)
}

#[test]
fn payout_insufficient_blend_liquidity_typed_error() {
    let (env, vault, _adapter, pool, token, recipient) = setup_blend_vault();
    let client = OmnibusVaultClient::new(&env, &vault);
    let token_client = token::Client::new(&env, &token);
    client.sweep_to_yield(&9_000);
    // Borrowers take 8,000 of 9,000 supplied: redeemable is still 9,000
    // but only 999 can actually leave (utilization must stay below 100%).
    MockBlendPoolClient::new(&env, &pool).set_d_supply(&8_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 1_000);
    assert_eq!(snap.yield_balance, 9_000);
    assert_eq!(snap.max_withdrawable, 999);

    // Shortfall 2,000 > max_withdrawable 999, even though redeemable
    // covers it: typed error, no state change at all.
    assert_eq!(
        client.try_payout(&1, &recipient, &3_000),
        Err(Ok(VaultError::YieldLiquidityUnavailable))
    );
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 1_000);
    assert_eq!(snap.yield_balance, 9_000);
    assert_eq!(snap.daily_spent, 0);
    assert_eq!(token_client.balance(&recipient), 0);

    // Explicit recall above the bound is the same typed error, not a trap.
    assert_eq!(
        client.try_recall_from_yield(&1_000),
        Err(Ok(VaultError::YieldLiquidityUnavailable))
    );

    // Exactly liquid + max_withdrawable succeeds via auto-recall.
    client.payout(&1, &recipient, &1_999);
    assert_eq!(token_client.balance(&recipient), 1_999);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 0);
    assert_eq!(snap.yield_balance, 8_001);
    assert_eq!(snap.max_withdrawable, 0);

    // Now nothing more can leave the pool until borrowers repay.
    assert_eq!(
        client.try_payout(&1, &recipient, &1),
        Err(Ok(VaultError::YieldLiquidityUnavailable))
    );
}

#[test]
fn frozen_payout_never_auto_recalls() {
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    let token_client = token::Client::new(&f.env, &f.token);
    client.update_policy(&Policy {
        max_tx_amount: 5_000,
        daily_limit: 10_000,
        reserve_floor_bps: 0,
    });
    client.sweep_to_yield(&9_000);
    client.set_frozen(&true);

    // Would need a 2,000 auto-recall: freeze check precedes it.
    assert_eq!(
        client.try_payout(&1, &f.recipient, &3_000),
        Err(Ok(VaultError::VaultFrozen))
    );
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 1_000);
    assert_eq!(snap.yield_balance, 9_000);
    assert_eq!(snap.max_withdrawable, 9_000);
    assert_eq!(snap.daily_spent, 0);
    assert_eq!(token_client.balance(&f.recipient), 0);
    assert!(snap.frozen);

    // Explicit recall while frozen still works (de-risking), payout
    // remains blocked even when fully liquid-covered.
    client.recall_from_yield(&2_000);
    assert_eq!(client.snapshot().liquid, 3_000);
    assert_eq!(
        client.try_payout(&1, &f.recipient, &100),
        Err(Ok(VaultError::VaultFrozen))
    );
}

/// Real ADDRESS_V2 auth entry for `payout(customer_id, to, amount)`,
/// operator-signed, for the enforcing-auth auto-recall test.
fn signed_payout_auth(
    env: &Env,
    vault: &Address,
    customer_id: u64,
    to: &Address,
    amount: i128,
    nonce: i64,
) -> soroban_sdk::xdr::SorobanAuthorizationEntry {
    use sha2::{Digest, Sha256};
    use soroban_sdk::xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorizationWithAddress, Int128Parts,
        InvokeContractArgs, Limits, ScAddress, ScBytes, ScSymbol, ScVal, SorobanAddressCredentials,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, StringM, VecM, WriteXdr,
    };
    let vault_addr: ScAddress = vault.clone().try_into().unwrap();
    let to_addr: ScAddress = to.clone().try_into().unwrap();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: vault_addr.clone(),
            function_name: StringM::try_from("payout").unwrap().into(),
            args: std::vec![
                ScVal::U64(customer_id),
                ScVal::Address(to_addr),
                ScVal::I128(Int128Parts {
                    hi: (amount >> 64) as i64,
                    lo: amount as u64,
                }),
            ]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let expiration = 1_000_u32;
    let preimage = HashIdPreimage::SorobanAuthorizationWithAddress(
        HashIdPreimageSorobanAuthorizationWithAddress {
            network_id: Hash(env.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration,
            address: vault_addr.clone(),
            invocation: invocation.clone(),
        },
    );
    let payload: [u8; 32] = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap()).into();
    let sig = SigningKey::from_bytes(&OPERATOR_SEED).sign(&payload).to_bytes();
    let signature = ScVal::Vec(Some(
        std::vec![
            ScVal::Symbol(ScSymbol(StringM::try_from("OperatorEd25519").unwrap())),
            ScVal::Bytes(ScBytes(sig.to_vec().try_into().unwrap())),
        ]
        .try_into()
        .unwrap(),
    ));
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
            address: vault_addr,
            nonce,
            signature_expiration_ledger: expiration,
            signature,
        }),
        root_invocation: invocation,
    }
}

#[test]
fn enforcing_auth_payout_auto_recall() {
    // Real operator signature, enforcing auth: payout that needs an
    // auto-recall works end to end through the self-only __check_auth.
    // The nested adapter withdraw + SAC transfers are invoker-authorized
    // and need no auth entries of their own.
    let f = setup();
    let client = OmnibusVaultClient::new(&f.env, &f.vault);
    client.update_policy(&Policy {
        max_tx_amount: 5_000,
        daily_limit: 10_000,
        reserve_floor_bps: 0,
    });
    client.sweep_to_yield(&9_000);
    assert_eq!(client.snapshot().liquid, 1_000);

    f.env
        .set_auths(&[signed_payout_auth(&f.env, &f.vault, 7, &f.recipient, 3_000, 31)]);
    client.payout(&7, &f.recipient, &3_000);
    let token_client = token::Client::new(&f.env, &f.token);
    assert_eq!(token_client.balance(&f.recipient), 3_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 0);
    assert_eq!(snap.yield_balance, 7_000);
    assert_eq!(snap.max_withdrawable, 7_000);
}

// ---------- v2 enforcing-auth Blend sweep/recall/auto-recall ----------

#[test]
fn enforcing_auth_blend_sweep_recall_and_payout_auto_recall() {
    // Non-mocked integration: real SAC token, real BlendAdapter, real
    // operator ADDRESS_V2 signatures through the vault's self-only
    // __check_auth (set_auths enforcing auth, no recording mock). The
    // sweep exercises BOTH exact-argument one-shot
    // authorize_as_current_contract entries: vault -> adapter (granted
    // by sweep_to_yield) and adapter -> pool (granted by the adapter's
    // deposit for the pool's Supply pull). MockBlendPool stands in for
    // the live pool only; everything else is the production code path.
    let (env, vault, adapter, pool, token, recipient) = setup_blend_vault();
    let client = OmnibusVaultClient::new(&env, &vault);
    let adapter_client = blend_adapter::BlendAdapterClient::new(&env, &adapter);
    let token_client = token::Client::new(&env, &token);

    env.set_auths(&[signed_vault_auth(
        &env,
        &vault,
        "sweep_to_yield",
        4_000,
        &OPERATOR_SEED,
        "OperatorEd25519",
        41,
    )]);
    client.sweep_to_yield(&4_000);
    assert_eq!(token_client.balance(&vault), 6_000);
    assert_eq!(token_client.balance(&adapter), 0);
    assert_eq!(token_client.balance(&pool), 4_000);
    assert_eq!(adapter_client.b_token_balance(&vault), 4_000);
    assert_eq!(client.snapshot().yield_balance, 4_000);

    env.set_auths(&[signed_vault_auth(
        &env,
        &vault,
        "recall_from_yield",
        1_500,
        &OPERATOR_SEED,
        "OperatorEd25519",
        42,
    )]);
    client.recall_from_yield(&1_500);
    assert_eq!(client.snapshot().liquid, 7_500);
    assert_eq!(client.snapshot().yield_balance, 2_500);

    // Sweep most of the liquid back, then a payout that only succeeds
    // by auto-recalling the shortfall from Blend under enforcing auth.
    env.set_auths(&[signed_vault_auth(
        &env,
        &vault,
        "sweep_to_yield",
        7_000,
        &OPERATOR_SEED,
        "OperatorEd25519",
        43,
    )]);
    client.sweep_to_yield(&7_000);
    assert_eq!(client.snapshot().liquid, 500);
    assert_eq!(client.snapshot().yield_balance, 9_500);

    env.set_auths(&[signed_payout_auth(&env, &vault, 7, &recipient, 3_000, 44)]);
    client.payout(&7, &recipient, &3_000);
    assert_eq!(token_client.balance(&recipient), 3_000);
    let snap = client.snapshot();
    assert_eq!(snap.liquid, 0);
    assert_eq!(snap.yield_balance, 7_000);
    assert_eq!(snap.max_withdrawable, 7_000);
    assert_eq!(snap.daily_spent, 3_000);
}

// ---------- v2 proptest stateful invariants ----------
//
// Accounting/policy state machines driven by generated operation
// sequences against an exact off-chain model. Auth is mocked here on
// purpose (mock_all_auths): these tests prove money movement and
// policy, while authentication stays proven unmocked by the
// try_invoke_contract_check_auth adversarial tests above and by the
// enforcing-auth signed tests. The guardian key is a dummy (no ML-DSA
// keygen per case); freeze is toggled through the entrypoint.

use proptest::prelude::*;

fn proptest_cases() -> u32 {
    std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or(64)
}

fn prop_config() -> ProptestConfig {
    ProptestConfig {
        cases: proptest_cases(),
        max_shrink_iters: 128,
        failure_persistence: Some(std::boxed::Box::new(
            proptest::test_runner::FileFailurePersistence::Off,
        )),
        ..ProptestConfig::default()
    }
}

/// Assert a try_* vault call succeeded, or failed with exactly this
/// typed VaultError (never a trap, never a different code).
fn expect_vault(
    res: Result<
        Result<(), soroban_sdk::ConversionError>,
        Result<VaultError, soroban_sdk::InvokeError>,
    >,
    expected: Option<VaultError>,
) -> Result<(), TestCaseError> {
    match expected {
        None => prop_assert_eq!(res, Ok(Ok(()))),
        Some(e) => prop_assert_eq!(res, Err(Ok(e))),
    }
    Ok(())
}

fn setup_prop_sim(reserve_floor_bps: u32) -> Fixture {
    // No ledger snapshot per generated case: contents are random per
    // run and would churn test_snapshots/ with meaningless files.
    let env = Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_700_000_000);
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(token_admin).address();
    let adapter = env.register(YieldVaultAdapter, (token.clone(),));
    let policy = Policy {
        max_tx_amount: 4_000,
        daily_limit: 1_000_000,
        reserve_floor_bps,
    };
    let vault = env.register(
        OmnibusVault,
        (
            ed_pk(&env, &ADMIN_SEED),
            ed_pk(&env, &OPERATOR_SEED),
            1_000_u32,
            BytesN::from_array(&env, &[0u8; 1952]),
            token.clone(),
            adapter.clone(),
            policy,
        ),
    );
    let sac = token::StellarAssetClient::new(&env, &token);
    sac.mint(&vault, &10_000);
    let treasury = Address::generate(&env);
    sac.mint(&treasury, &1_000_000);
    let recipient = Address::generate(&env);
    OmnibusVaultClient::new(&env, &vault).set_recipient_allowlist(&recipient, &true);
    Fixture {
        env,
        vault,
        adapter,
        token,
        recipient,
        treasury,
    }
}

proptest! {
    #![proptest_config(prop_config())]

    /// Simulated adapter: liquid + yield == deposits - payouts +
    /// simulated yield after every generated operation, with exact
    /// success/typed-error prediction for sweep reserve floor, frozen
    /// payout/sweep, recall, and payout auto-recall of exactly the
    /// shortfall (or YieldLiquidityUnavailable above liquid +
    /// max_withdrawable, with no state change).
    #[test]
    fn prop_stateful_sim_adapter_invariants(
        reserve_floor_bps in prop_oneof![Just(0u32), Just(1_000), Just(2_000), Just(5_000)],
        ops in prop::collection::vec((0u8..6, -5i128..=3_000), 1..=20),
    ) {
        let f = setup_prop_sim(reserve_floor_bps);
        let client = OmnibusVaultClient::new(&f.env, &f.vault);
        let adapter_client = YieldVaultAdapterClient::new(&f.env, &f.adapter);
        let token_client = token::Client::new(&f.env, &f.token);
        let sac = token::StellarAssetClient::new(&f.env, &f.token);

        // Exact model.
        let (mut liquid, mut yield_bal) = (10_000i128, 0i128);
        let (mut deposits, mut payouts, mut sim_yield) = (10_000i128, 0i128, 0i128);
        let mut frozen = false;

        for (kind, amount) in ops {
            let positive = amount.abs() % 3_000 + 1;
            match kind {
                0 => {
                    // Customer deposit: mint straight to the vault.
                    sac.mint(&f.vault, &positive);
                    liquid += positive;
                    deposits += positive;
                }
                1 => {
                    let expected = if frozen {
                        Some(VaultError::VaultFrozen)
                    } else if amount <= 0 {
                        Some(VaultError::AmountNotPositive)
                    } else if amount > liquid {
                        Some(VaultError::InsufficientLiquid)
                    } else if (liquid - amount) * 10_000
                        < (liquid + yield_bal) * reserve_floor_bps as i128
                    {
                        Some(VaultError::ReserveFloorBreach)
                    } else {
                        None
                    };
                    expect_vault(client.try_sweep_to_yield(&amount), expected)?;
                    if expected.is_none() {
                        liquid -= amount;
                        yield_bal += amount;
                    }
                }
                2 => {
                    // Recall stays available while frozen.
                    let expected = if amount <= 0 {
                        Some(VaultError::AmountNotPositive)
                    } else if amount > yield_bal {
                        Some(VaultError::InsufficientLiquid)
                    } else {
                        None
                    };
                    expect_vault(client.try_recall_from_yield(&amount), expected)?;
                    if expected.is_none() {
                        liquid += amount;
                        yield_bal -= amount;
                    }
                }
                3 => {
                    let shortfall = if amount > liquid { amount - liquid } else { 0 };
                    let expected = if frozen {
                        Some(VaultError::VaultFrozen)
                    } else if amount <= 0 {
                        Some(VaultError::AmountNotPositive)
                    } else if shortfall > yield_bal {
                        // max_withdrawable == yield_bal for the sim adapter.
                        Some(VaultError::YieldLiquidityUnavailable)
                    } else {
                        None
                    };
                    expect_vault(client.try_payout(&1, &f.recipient, &amount), expected)?;
                    if expected.is_none() {
                        // Auto-recall of exactly the shortfall, no more.
                        yield_bal -= shortfall;
                        liquid += shortfall - amount;
                        payouts += amount;
                    }
                }
                4 => {
                    // Treasury-funded simulated yield (labelled sim).
                    adapter_client.accrue_yield(&f.treasury, &f.vault, &positive);
                    yield_bal += positive;
                    sim_yield += positive;
                }
                _ => {
                    frozen = !frozen;
                    client.set_frozen(&frozen);
                }
            }

            // Invariants after every operation, success or failure.
            let snap = client.snapshot();
            prop_assert_eq!(snap.liquid, liquid);
            prop_assert_eq!(snap.yield_balance, yield_bal);
            prop_assert_eq!(snap.max_withdrawable, yield_bal);
            prop_assert_eq!(snap.total, liquid + yield_bal);
            prop_assert_eq!(snap.frozen, frozen);
            prop_assert_eq!(snap.daily_spent, payouts);
            prop_assert_eq!(liquid + yield_bal, deposits - payouts + sim_yield);
            prop_assert_eq!(token_client.balance(&f.vault), liquid);
            prop_assert_eq!(token_client.balance(&f.adapter), yield_bal);
            prop_assert_eq!(adapter_client.balance(&f.vault), yield_bal);
            prop_assert_eq!(token_client.balance(&f.recipient), payouts);
            prop_assert!(liquid >= 0 && yield_bal >= 0);
        }
    }
}

fn setup_prop_blend(reserve_floor_bps: u32) -> (Env, Address, Address, Address, Address, Address) {
    let env = Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_700_000_000);
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(token_admin).address();
    let pool = env.register(MockBlendPool, (token.clone(),));
    let adapter = env.register(blend_adapter::BlendAdapter, (pool.clone(), token.clone()));
    let policy = Policy {
        max_tx_amount: 4_000,
        daily_limit: 1_000_000,
        reserve_floor_bps,
    };
    let vault = env.register(
        OmnibusVault,
        (
            ed_pk(&env, &ADMIN_SEED),
            ed_pk(&env, &OPERATOR_SEED),
            1_000_u32,
            BytesN::from_array(&env, &[0u8; 1952]),
            token.clone(),
            adapter.clone(),
            policy,
        ),
    );
    let sac = token::StellarAssetClient::new(&env, &token);
    sac.mint(&vault, &10_000);
    // Borrower-interest headroom so grown positions can be paid; small
    // enough that the pool-cash cap on max_withdrawable also binds.
    sac.mint(&pool, &2_000);
    let recipient = Address::generate(&env);
    OmnibusVaultClient::new(&env, &vault).set_recipient_allowlist(&recipient, &true);
    (env, vault, adapter, pool, token, recipient)
}

proptest! {
    #![proptest_config(prop_config())]

    /// Blend adapter (MockBlendPool with Blend conversion/utilization
    /// semantics): mark-to-market solvency against an exact model --
    /// redeemable == floor(b_tokens * b_rate / SCALAR_12),
    /// max_withdrawable == the exact utilization/cash bound (never
    /// above redeemable or pool cash), sweep reserve floor against
    /// redeemable value, no payout/sweep while frozen, recall allowed
    /// while frozen, payout auto-recalls exactly the shortfall up to
    /// max_withdrawable and fails YieldLiquidityUnavailable above it
    /// with no state change.
    #[test]
    fn prop_stateful_blend_mtm_solvency_and_liquidity_bound(
        reserve_floor_bps in prop_oneof![Just(0u32), Just(1_000), Just(2_000), Just(5_000)],
        ops in prop::collection::vec((0u8..7, -5i128..=3_000), 1..=20),
    ) {
        const S: i128 = blend_adapter::SCALAR_12;
        let (env, vault, adapter, pool, token, recipient) = setup_prop_blend(reserve_floor_bps);
        let client = OmnibusVaultClient::new(&env, &vault);
        let adapter_client = blend_adapter::BlendAdapterClient::new(&env, &adapter);
        let pool_client = MockBlendPoolClient::new(&env, &pool);
        let token_client = token::Client::new(&env, &token);
        let sac = token::StellarAssetClient::new(&env, &token);

        // Exact model. The adapter is the pool's only supplier, so
        // total b_supply == the vault's attributed b_tokens.
        let (mut liquid, mut b_tokens, mut rate) = (10_000i128, 0i128, S);
        let (mut pool_cash, mut d_supply) = (2_000i128, 0i128);
        let (mut deposits, mut payouts) = (10_000i128, 0i128);
        let mut frozen = false;
        let redeemable = |b: i128, r: i128| b * r / S;
        let max_withdrawable = |b: i128, r: i128, d: i128, cash: i128| {
            let y = redeemable(b, r);
            let mut cap = y;
            if d > 0 {
                // Largest burn keeping post-burn supply strictly above
                // liabilities d (d_rate at par in the mock).
                let min_remaining_b = ((d + 1) * S + r - 1) / r;
                let burn_max = b - min_remaining_b;
                let util_cap = if burn_max <= 0 { 0 } else { burn_max * r / S };
                if util_cap < cap {
                    cap = util_cap;
                }
            }
            if cash < cap {
                cap = cash;
            }
            if cap < 0 { 0 } else { cap }
        };

        for (kind, amount) in ops {
            let positive = amount.abs() % 3_000 + 1;
            let y = redeemable(b_tokens, rate);
            let maxw = max_withdrawable(b_tokens, rate, d_supply, pool_cash);
            match kind {
                0 => {
                    sac.mint(&vault, &positive);
                    liquid += positive;
                    deposits += positive;
                }
                1 => {
                    let minted = if amount > 0 { amount * S / rate } else { 0 };
                    let expected = if frozen {
                        Some(VaultError::VaultFrozen)
                    } else if amount <= 0 {
                        Some(VaultError::AmountNotPositive)
                    } else if amount > liquid {
                        Some(VaultError::InsufficientLiquid)
                    } else if (liquid - amount) * 10_000
                        < (liquid + y) * reserve_floor_bps as i128
                    {
                        Some(VaultError::ReserveFloorBreach)
                    } else {
                        None
                    };
                    if expected.is_none() && minted == 0 {
                        // Dust sweep minting zero b_tokens: adapter
                        // ZeroBTokensMinted traps the sweep, rolling
                        // everything back.
                        prop_assert!(client.try_sweep_to_yield(&amount).is_err());
                    } else {
                        expect_vault(client.try_sweep_to_yield(&amount), expected)?;
                        if expected.is_none() {
                            liquid -= amount;
                            b_tokens += minted;
                            pool_cash += amount;
                        }
                    }
                }
                2 => {
                    let expected = if amount <= 0 {
                        Some(VaultError::AmountNotPositive)
                    } else if amount > y {
                        Some(VaultError::InsufficientLiquid)
                    } else if amount > maxw {
                        Some(VaultError::YieldLiquidityUnavailable)
                    } else {
                        None
                    };
                    expect_vault(client.try_recall_from_yield(&amount), expected)?;
                    if expected.is_none() {
                        b_tokens -= (amount * S + rate - 1) / rate;
                        liquid += amount;
                        pool_cash -= amount;
                    }
                }
                3 => {
                    let shortfall = if amount > liquid { amount - liquid } else { 0 };
                    let expected = if frozen {
                        Some(VaultError::VaultFrozen)
                    } else if amount <= 0 {
                        Some(VaultError::AmountNotPositive)
                    } else if shortfall > maxw {
                        Some(VaultError::YieldLiquidityUnavailable)
                    } else {
                        None
                    };
                    expect_vault(client.try_payout(&1, &recipient, &amount), expected)?;
                    if expected.is_none() {
                        if shortfall > 0 {
                            b_tokens -= (shortfall * S + rate - 1) / rate;
                            pool_cash -= shortfall;
                        }
                        liquid += shortfall - amount;
                        payouts += amount;
                    }
                }
                4 => {
                    // Interest accrual: b_rate grows up to 5% per op,
                    // capped at 3.0 so conversions stay in model range.
                    let bps = positive % 501;
                    let new_rate = rate * (10_000 + bps) / 10_000;
                    if new_rate <= 3 * S {
                        rate = new_rate;
                        pool_client.set_b_rate(&rate);
                    }
                }
                5 => {
                    // Borrowing: liabilities as a percentage of current
                    // supply underlying (cash leaving is modelled by
                    // the utilization bound, as in the mock).
                    let pct = positive % 101;
                    d_supply = y * pct / 100;
                    pool_client.set_d_supply(&d_supply);
                }
                _ => {
                    frozen = !frozen;
                    client.set_frozen(&frozen);
                }
            }

            // Invariants after every operation, success or failure.
            let y = redeemable(b_tokens, rate);
            let maxw = max_withdrawable(b_tokens, rate, d_supply, pool_cash);
            let snap = client.snapshot();
            prop_assert_eq!(snap.liquid, liquid);
            prop_assert_eq!(snap.yield_balance, y);
            prop_assert_eq!(snap.max_withdrawable, maxw);
            prop_assert_eq!(snap.total, liquid + y);
            prop_assert_eq!(snap.frozen, frozen);
            prop_assert_eq!(snap.daily_spent, payouts);
            prop_assert_eq!(adapter_client.b_token_balance(&vault), b_tokens);
            prop_assert_eq!(adapter_client.total_b_tokens(), b_tokens);
            prop_assert_eq!(token_client.balance(&vault), liquid);
            prop_assert_eq!(token_client.balance(&adapter), 0);
            prop_assert_eq!(token_client.balance(&pool), pool_cash);
            prop_assert_eq!(token_client.balance(&recipient), payouts);
            // Liquidity bound sanity: never promise more than the
            // position is worth or the pool can pay in cash.
            prop_assert!(maxw >= 0 && maxw <= y && maxw <= pool_cash);
            prop_assert!(liquid >= 0 && b_tokens >= 0);
            // Mark-to-market total never drops below net deposits by
            // more than conversion dust (floor mint / ceil burn, each
            // < rate/SCALAR_12 <= 3 stroops, bounded per operation).
            prop_assert!(liquid + y >= deposits - payouts - 3 * 20);
        }
    }
}
