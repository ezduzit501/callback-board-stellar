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
- Testnet contract ID: pending deploy. The deploy script writes it to `deployments/testnet.json`.
- `proofs/v1-2026-12-29.json` is the earlier v1 proof, made by the earlier version of the code (classic ManageData transaction, no contract).
- Demo shop, techs and calls are fictional. Testnet only.
