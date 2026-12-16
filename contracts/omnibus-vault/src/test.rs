use super::*;
use ed25519_dalek::{Signer, SigningKey};
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer as _};
use soroban_sdk::{
    auth::{Context, ContractContext, CreateContractHostFnContext},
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
