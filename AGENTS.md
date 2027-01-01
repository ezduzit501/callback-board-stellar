# AGENTS.md: Callback Board on Stellar

Commands for judges and coding agents. Environment variables: none required. Never add keys, seed phrases or secrets to this repo.

```bash
cargo test                          # 30 contract tests
cargo clippy --all-targets -- -D warnings
cargo fmt --all -- --check
sha256sum -c artifacts/SHA256SUMS   # committed wasm
npm test                            # 18 simulation tests (node --test)
npm start                           # web board on http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own testnet copy
```

- Contract: `contracts/callback-bounty/src/lib.rs`. Tests: `contracts/callback-bounty/src/test.rs`.
- Web: `web/` is static. `web/sim.js` mirrors the contract rules. If `web/deployment.json` exists the board reads the live contract, read-only.
- `callback-bounty` contract ID: `CCRIZKMIKVW6KF4BFNXU5PMWHFMMZZDR3ELNDCHGBIXEVZNGN7R2W6C6` (https://stellar.expert/explorer/testnet/contract/CCRIZKMIKVW6KF4BFNXU5PMWHFMMZZDR3ELNDCHGBIXEVZNGN7R2W6C6). Deploy transaction: `2cef72fb19a4ddc994b8797105372e875bdb1b96b896ba214c9532fb220dde75`. All 35 transactions are in `deployments/testnet.json`.
- `proofs/v1-2026-12-29.json` is the earlier v1 proof, made by the earlier version of the code (classic ManageData transaction, no contract).
- Demo shop, techs and calls are fictional. Testnet only.
