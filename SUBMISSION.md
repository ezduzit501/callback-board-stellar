# Callback Board on Stellar: DoraHacks submission text

DoraHacks build 57488. Stellar Hacks: Full Orbit.

## Name

Callback Board on Stellar

## Tagline

Count the leak. Pay the callback.

## Short description

A missed-call recovery bonus pool for home-service shops. The owner funds a weekly pool in a token. A Soroban contract pays techs automatically for verified fast callbacks and booked jobs.

## Who it is for

Small plumbing, HVAC and roofing shops. The owner is on a job, the phone rings out, and nobody is paid to call the customer back.

## Problem

A missed call to a service shop is often a job that goes to the next shop on the list. Owners have no simple, trusted way to reward staff for calling back fast. Bonus promises made in a group text get forgotten or argued about, so the incentive never sticks.

## Solution

The `callback-bounty` Soroban contract turns the bonus promise into code:

1. The owner creates a board: token, reward per fast callback, bonus per booked job, callback window, and a dispatcher key that attests calls. The owner funds the pool. The contract holds the money.
2. The dispatcher logs each missed call as a SHA-256 hash with ledger time. No phone number or name goes on chain.
3. The dispatcher records the callback. Reached inside the window, the tech earns the reward. A booked job adds the bonus. Each call pays at most once per type.
4. The tech signs their own claim. A short pool pays what it has and keeps the rest owed.
5. The owner closes the period and can only withdraw money nobody is owed. Pausing stops the dispatcher, never a claim.

The web board is a shop-floor screen: calls missed, recovered, fast, booked, pool left, a leak estimate, money earned per tech, a live callback queue with countdown bars, a callbacks feed, and a leak calculator.

## How Stellar is used

- Soroban contract in Rust (soroban-sdk 30.1.0): typed errors, events on every state change, `require_auth` per role, TTL bumps, checked math.
- Stellar Asset Contract for the pool token. The demo issues a testnet-only asset, TESTUSD, worth nothing.
- Soroban RPC simulation for read-only live reads in the web board.
- Every seeded transaction links to stellar.expert.

## Proof

- `callback-bounty` contract ID: `CCRIZKMIKVW6KF4BFNXU5PMWHFMMZZDR3ELNDCHGBIXEVZNGN7R2W6C6` (https://stellar.expert/explorer/testnet/contract/CCRIZKMIKVW6KF4BFNXU5PMWHFMMZZDR3ELNDCHGBIXEVZNGN7R2W6C6). Deploy transaction: `2cef72fb19a4ddc994b8797105372e875bdb1b96b896ba214c9532fb220dde75`. All 35 transactions are in `deployments/testnet.json`.
- Committed wasm and sha256: `artifacts/callback_bounty.wasm`, `artifacts/SHA256SUMS`.
- Earlier v1 proof, made by the earlier version of this code (classic ManageData transaction, not a contract): `48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0`, https://stellar.expert/explorer/testnet/tx/48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0. Kept in `proofs/v1-2026-12-29.json`.

## How to run

```bash
cargo test        # 30 contract tests
npm test          # 18 simulation tests
npm start         # http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own testnet copy
```

Environment variables: none required.

## Honest scope

- Real: the contract, 30 tests, committed wasm, deploy script, web board with a simulation that mirrors the contract rules.
- Fictional: the shop, techs and calls.
- Not built: phone system integration (the dispatcher is a plain Stellar key today), automated fraud checks on dispatcher attestations, wallet signing in the web board, mainnet.
- No users, partners or traction are claimed.
- Bonuses paid to staff may count as wages. Not legal, tax or payroll advice.

## Repo

https://github.com/ezduzit501/callback-board-stellar

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.
