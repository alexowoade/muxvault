use super::*;
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer as _};
const SEED:[u8;32]=[0x42;32];
fn fixture(env:&Env)->(BytesN<1952>,[u8;3309]){
 let (pk,sk)=ml_dsa_65::KG::keygen_from_seed(&SEED);
 let sig=sk.try_sign_with_seed(&[0u8;32], b"muxvault:sandbox:freeze-check:1", b"muxvault-sandbox-v1").unwrap();
 (BytesN::from_array(env,&pk.into_bytes()),sig)
}
#[test] fn valid_passes(){
 let env=Env::default(); let addr=env.register(MlDsaEchoVerifier,());
 let client=MlDsaEchoVerifierClient::new(&env,&addr);
 let (pk,sig)=fixture(&env);
 assert!(client.verify(&pk,&Bytes::from_slice(&env,b"muxvault:sandbox:freeze-check:1"),&BytesN::from_array(&env,&sig),&Bytes::from_slice(&env,b"muxvault-sandbox-v1")));
}
#[test] fn tampered_fails(){
 let env=Env::default(); let addr=env.register(MlDsaEchoVerifier,());
 let client=MlDsaEchoVerifierClient::new(&env,&addr);
 let (pk,mut sig)=fixture(&env); sig[16]^=1;
 assert!(client.try_verify(&pk,&Bytes::from_slice(&env,b"muxvault:sandbox:freeze-check:1"),&BytesN::from_array(&env,&sig),&Bytes::from_slice(&env,b"muxvault-sandbox-v1")).is_err());
}
