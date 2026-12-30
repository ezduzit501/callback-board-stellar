// Proof values shown on the board.
//
// The earlier v1 proof, made by the earlier version of this repo (a SHA-256
// helper and a classic ManageData transaction, no Soroban contract).
// Same values as proofs/v1-2026-12-29.json; test/sim.test.mjs checks they match.
export const V1_PROOF = {
  hash: "71c84de9c1ad9547671dad8496c4fb6857196d8f2baa02ec77cedd905d0bf0ed",
  category: "leak-estimate",
  issuedAt: "2026-12-29T14:12:41.312Z",
  issuer: "GDNH74ADVQVKM25U4TFF7ANEOT775UV7MN3KRI7766GRMQE2TIQCCCTE",
  txHash: "48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0",
  network: "Stellar testnet",
  personalDataOnChain: false,
};

// sha256 of artifacts/callback_bounty.wasm, the current contract build.
// test/sim.test.mjs checks it against artifacts/SHA256SUMS.
export const WASM_SHA256 = "cf91822057b5ea7666832f10655fb662e3ecf8b0150505faf30e9d64209b6620";
