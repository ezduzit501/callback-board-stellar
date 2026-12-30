# Proofs

`v1-2026-12-29.json` is the v1 proof. It was made by the earlier version of this
repo, before the Soroban rewrite. That version hashed a fictional callback log
with SHA-256 and anchored the hash in a classic Stellar testnet transaction
(a `callback_board` ManageData entry and a hash memo). It is not a Soroban
contract and it is not produced by the current code.

- Transaction: https://stellar.expert/explorer/testnet/tx/48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0
- Issuer (throwaway testnet key): https://stellar.expert/explorer/testnet/account/GDNH74ADVQVKM25U4TFF7ANEOT775UV7MN3KRI7766GRMQE2TIQCCCTE

The file is kept byte for byte as the v1 code wrote it. The current contract's
proof goes to `deployments/testnet.json` when `scripts/deploy-and-seed.mjs` runs.
