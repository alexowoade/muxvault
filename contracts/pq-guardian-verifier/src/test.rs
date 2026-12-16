use super::*;
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer as _};
use soroban_sdk::testutils::Address as _;

const GUARDIAN_SEED: [u8; 32] = [0x2a; 32];
const PAYLOAD: [u8; 32] = [7; 32];

fn guardian_pk(env: &Env) -> BytesN<1952> {
    let (pk, _sk) = ml_dsa_65::KG::keygen_from_seed(&GUARDIAN_SEED);
    BytesN::from_array(env, &pk.into_bytes())
}

fn sign(msg: &[u8; 32], context: &[u8]) -> [u8; 3309] {
    let (_pk, sk) = ml_dsa_65::KG::keygen_from_seed(&GUARDIAN_SEED);
    sk.try_sign_with_seed(&[0u8; 32], msg, context).unwrap()
}

fn setup() -> (Env, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let addr = env.register(PqGuardianVerifier, (admin, guardian_pk(&env)));
    (env, addr)
}

#[test]
fn verify_valid_signature() {
    let (env, addr) = setup();
    let client = PqGuardianVerifierClient::new(&env, &addr);
    let sig = sign(&PAYLOAD, GUARDIAN_CONTEXT);
    assert!(client.verify(
        &BytesN::from_array(&env, &PAYLOAD),
        &Bytes::from_slice(&env, &sig)
    ));
}

#[test]
fn verify_rejects_bad_length() {
    let (env, addr) = setup();
    let client = PqGuardianVerifierClient::new(&env, &addr);
    assert_eq!(
        client.try_verify(
            &BytesN::from_array(&env, &PAYLOAD),
            &Bytes::from_slice(&env, &[1u8; 64])
        ),
        Err(Ok(GuardianError::InvalidSignatureLength))
    );
}

#[test]
fn verify_rejects_empty_context_signature() {
    let (env, addr) = setup();
    let client = PqGuardianVerifierClient::new(&env, &addr);
    // Signed with empty context: domain separation must reject.
    let sig = sign(&PAYLOAD, b"");
    assert!(client
        .try_verify(
            &BytesN::from_array(&env, &PAYLOAD),
            &Bytes::from_slice(&env, &sig)
        )
        .is_err());
}

#[test]
fn verify_rejects_wrong_payload_and_wrong_key() {
    let (env, addr) = setup();
    let client = PqGuardianVerifierClient::new(&env, &addr);

    let sig_other_payload = sign(&[8; 32], GUARDIAN_CONTEXT);
    assert!(client
        .try_verify(
            &BytesN::from_array(&env, &PAYLOAD),
            &Bytes::from_slice(&env, &sig_other_payload)
        )
        .is_err());

    let (_pk, other_sk) = ml_dsa_65::KG::keygen_from_seed(&[0x99; 32]);
    let sig_wrong_key = other_sk
        .try_sign_with_seed(&[0u8; 32], &PAYLOAD, GUARDIAN_CONTEXT)
        .unwrap();
    assert!(client
        .try_verify(
            &BytesN::from_array(&env, &PAYLOAD),
            &Bytes::from_slice(&env, &sig_wrong_key)
        )
        .is_err());
}

#[test]
fn admin_can_rotate_guardian_pk() {
    let (env, addr) = setup();
    let client = PqGuardianVerifierClient::new(&env, &addr);
    let (new_pk, _sk) = ml_dsa_65::KG::keygen_from_seed(&[0x55; 32]);
    let new_pk_bytes = new_pk.into_bytes();
    client.set_guardian_pk(&BytesN::from_array(&env, &new_pk_bytes));
    assert_eq!(
        client.guardian_pk(),
        BytesN::from_array(&env, &new_pk_bytes)
    );
    // Old guardian signature no longer verifies.
    let sig = sign(&PAYLOAD, GUARDIAN_CONTEXT);
    assert!(client
        .try_verify(
            &BytesN::from_array(&env, &PAYLOAD),
            &Bytes::from_slice(&env, &sig)
        )
        .is_err());
}
