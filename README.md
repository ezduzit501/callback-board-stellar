# Callback Board on Stellar

**Count the leak. Pay the callback.**

A missed-call recovery bonus pool for home-service shops. The owner funds a weekly pool in a token. A Soroban contract pays techs automatically for verified fast callbacks and booked jobs.

DoraHacks build 57488, Stellar Hacks: Full Orbit.

## Who it is for

Small home-service shops: plumbers, HVAC, roofers, electricians. The owner is on a roof or under a sink. The phone rings out. Whoever is free could call the customer back, but nobody owns it and nobody gets paid for it.

## The problem

A missed call to a service shop is often a job that goes to the next shop on the list. Owners know they miss calls. They have no simple, trusted way to reward staff for calling back fast. Bonus promises made in a group text get forgotten, argued about, or paid late, so the incentive never sticks.

Callback Board makes the promise a contract:

- The reward rules are fixed when the board is created and readable by everyone.
- The money sits in the contract, not in the owner's pocket.
- A tech who calls back in time earns the reward the moment the callback is recorded, and pulls the money with their own signature.
- The owner cannot take back money a tech already earned.

## How it works

```mermaid
sequenceDiagram
    participant O as Owner
    participant D as Dispatcher key<br/>(phone system or office)
    participant C as callback-bounty<br/>Soroban contract
    participant T as Tech
    O->>C: create_board(token, reward, bonus, window, dispatcher)
    O->>C: add_staff(tech), fund(amount)
    Note over C: Pool holds the tokens
    D->>C: log_missed(call_hash)
    Note over C: Timestamp = ledger time.<br/>Only a SHA-256 hash, no phone number.
    D->>C: callback(call_id, tech, reached)
    Note over C: Reached inside the window:<br/>tech earns the reward
    D->>C: booked(call_id)
    Note over C: Tech earns the job bonus
    T->>C: claim(board, tech)
    C-->>T: Pays what it owes,<br/>or all it has if the pool is short
    O->>C: close_period, withdraw(free money only)
```

Rules the contract enforces:

- Each call pays at most one fast-callback reward and one booking bonus.
- A callback that did not reach the customer counts as a try. The call stays open for another tech.
- A callback after the window is recorded as recovered, with no reward. It can still earn the booking bonus.
- Only techs on the owner's staff list can be credited. A removed tech keeps what they earned and can still claim it.
- A claim on a short pool pays everything in the pool and keeps the rest owed. Nothing ever goes negative.
- The owner can withdraw only after closing the period, and only the part of the pool nobody is owed.
- A period cannot close while the last missed call can still earn a fast reward.
- Pausing stops the dispatcher key. It never stops a tech from claiming.
- The same call hash cannot be logged twice on one board.

## Contract API

Contract: `contracts/callback-bounty` (crate `callback-bounty`, soroban-sdk 30.1.0).

| Function | Who signs | Effect |
|---|---|---|
| `create_board(owner, dispatcher, token, name, reward, bonus, window_secs)` | owner | Opens a board, period 1 open. Reward above 0, bonus 0 or more, window 60 to 86400 s, name 1 to 64 bytes. Returns board id. |
| `fund(board_id, amount)` | owner | Moves tokens from owner into the contract pool. Also used to top up. |
| `add_staff(board_id, staff)` / `remove_staff(board_id, staff)` | owner | Manages the staff list (max 40 ever listed). |
| `set_dispatcher(board_id, dispatcher)` | owner | Rotates the attesting key. |
| `set_paused(board_id, paused)` | owner | Pauses or resumes dispatcher actions. |
| `log_missed(board_id, call_hash)` | dispatcher | Logs a missed call at ledger time. Returns call id. |
| `callback(call_id, staff, reached)` | dispatcher | Records a callback. Reached inside the window earns `reward`. |
| `booked(call_id)` | dispatcher | Recovered call booked a job. The tech who called back earns `bonus`. |
| `claim(board_id, staff)` | staff | Pays what is owed, or the whole pool if short. |
| `close_period(board_id)` / `start_period(board_id)` | owner | Ends and starts a bonus period. |
| `withdraw(board_id, amount)` | owner | Closed period only. Free money only (pool minus owed). |
| `get_board`, `get_call`, `stats`, `staff_of`, `owed_to`, `list_staff`, `list_calls`, `board_count`, `call_count` | nobody | Reads. |
| `leak(board_id, avg_job_value)` | nobody | Estimate: (missed minus reached) times the value you pass. Pure math. |

Every state change emits an event: `board_created`, `funded`, `staff_added`, `staff_removed`, `dispatcher_set`, `paused`, `missed`, `attempt`, `recovered`, `booked`, `claimed`, `period_closed`, `period_started`, `withdrawn`. Errors are typed (`#[contracterror]`, 19 codes). All money math is checked for overflow. Persistent entries get TTL bumps on every touch.

## Stellar tech used

- **Soroban smart contract** in Rust, soroban-sdk 30.1.0, built to `wasm32v1-none`.
- **Stellar Asset Contract** as the pool token. The demo issues a testnet-only asset, `TESTUSD`, from a throwaway key and wraps it in its asset contract. Any token with the standard token interface works the same way.
- **`require_auth`** for each role: owner, dispatcher, tech. The tech signs their own claim.
- **Contract events** for every state change, so a phone system, payroll export or dashboard can follow along.
- **Soroban RPC** `simulateTransaction` for read-only calls from the web board. No wallet needed to watch.
- **stellar.expert** links for every seeded transaction.

## How to run

Environment variables: none required. No keys or secrets are needed for anything below.

```bash
# Contract: 30 tests, including a smoke test against the committed wasm
cargo test

# Web simulation logic: 18 tests
npm test

# Web board on http://localhost:4173
npm start

# Deploy your own copy to testnet and seed the fictional demo week
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

**Deploy from GitHub, no local setup:** open this repo's **Actions** tab, pick **Deploy to testnet**, press **Run workflow**. It runs `scripts/deploy-and-seed.mjs` on GitHub's machines with fresh throwaway testnet accounts and commits `deployments/testnet.json` and `web/deployment.json` back to `main`.


The deploy script makes fresh friendbot-funded throwaway accounts, uploads `artifacts/callback_bounty.wasm`, seeds one fictional week that hits every state, and writes `deployments/testnet.json` and `web/deployment.json`. When `web/deployment.json` exists, the web board switches from simulation to live reads. It takes a few minutes because it waits past the 90 second demo window. The same thing runs from GitHub Actions: **Deploy to testnet** (`workflow_dispatch`).

To rebuild the wasm yourself (needs stellar-cli 30+):

```bash
stellar contract build
sha256sum target/wasm32v1-none/release/callback_bounty.wasm   # compare with artifacts/SHA256SUMS
```

The hash matches when the Rust toolchain and stellar-cli versions match the ones used here. `cargo test` also runs a smoke test against the committed wasm bytes.

## Testnet proof

**`callback-bounty` is deployed on Stellar testnet** (December 31, 2026, protocol 30, by this repo's Deploy to testnet GitHub Action).

- Contract ID: `CCRIZKMIKVW6KF4BFNXU5PMWHFMMZZDR3ELNDCHGBIXEVZNGN7R2W6C6` ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CCRIZKMIKVW6KF4BFNXU5PMWHFMMZZDR3ELNDCHGBIXEVZNGN7R2W6C6))
- Deploy transaction: `2cef72fb19a4ddc994b8797105372e875bdb1b96b896ba214c9532fb220dde75` ([stellar.expert](https://stellar.expert/explorer/testnet/tx/2cef72fb19a4ddc994b8797105372e875bdb1b96b896ba214c9532fb220dde75))
- Wasm SHA-256 on chain: `cf91822057b5ea7666832f10655fb662e3ecf8b0150505faf30e9d64209b6620`, the same as `artifacts/SHA256SUMS`.
- All 35 transactions (upload, deploy and demo seeding), each labeled with its explorer link: [`deployments/testnet.json`](deployments/testnet.json).

Committed wasm: `artifacts/callback_bounty.wasm` (33,770 bytes, built with stellar-cli 30.1.0, env meta protocol 30), sha256 `cf91822057b5ea7666832f10655fb662e3ecf8b0150505faf30e9d64209b6620`.

**Earlier v1 proof (made by the earlier version of this code, not by the current contract):** `proofs/v1-2026-12-29.json`. The v1 code hashed a fictional callback log with SHA-256 and anchored the hash with a classic ManageData transaction. No Soroban contract was involved.

| Field | Value |
|---|---|
| Transaction | [`48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0`](https://stellar.expert/explorer/testnet/tx/48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0) |
| Issuer (throwaway testnet key) | [`GDNH74ADVQVKM25U4TFF7ANEOT775UV7MN3KRI7766GRMQE2TIQCCCTE`](https://stellar.expert/explorer/testnet/account/GDNH74ADVQVKM25U4TFF7ANEOT775UV7MN3KRI7766GRMQE2TIQCCCTE) |
| Hash | `71c84de9c1ad9547671dad8496c4fb6857196d8f2baa02ec77cedd905d0bf0ed` |
| Time | 2026-12-29T14:12:41Z |

## Honest scope

Real and tested:

- The `callback-bounty` contract, its 30 unit tests, and the committed release wasm.
- The deploy and seed script. It passes `node --check` and its transactions build offline. It has not run against testnet from this build environment.
- The web board's simulation, which runs the same rules as the contract (`web/sim.js`, 18 tests).

Simulated or fictional:

- The shop, techs and calls are fictional. No real customer data exists anywhere in this repo.
- In simulation mode the clock is virtual and every button acts for the right role. No signatures are simulated.

Not built yet:

- No phone system integration. The dispatcher key is a plain Stellar account. In production it would be a signer behind a phone system webhook, so a call log, not a person, attests the callback.
- The contract trusts the dispatcher. A dispatcher and a tech could collude on fake callbacks. The owner can pause the board and rotate the key, and every attestation is public, but there is no automated fraud check.
- No wallet signing in the web board. It is read-only.
- No mainnet deployment and no real users or partners.

Paying staff bonuses can count as wages for tax and labor purposes. Not legal, tax or payroll advice.

## Code map

```
contracts/callback-bounty/src/lib.rs    contract
contracts/callback-bounty/src/test.rs   30 tests
artifacts/                              release wasm + SHA256SUMS
scripts/deploy-and-seed.mjs             testnet deploy + fictional demo week
web/index.html, app.js, styles.css      shop-floor board (static, no build)
web/sim.js                              contract rules as pure functions
web/proof-v1.js                         v1 proof values for the board
test/sim.test.mjs                       simulation tests
proofs/v1-2026-12-29.json               earlier v1 proof (classic tx)
.github/workflows/                      CI and manual testnet deploy
```

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.

## License

MIT. See `LICENSE`.
