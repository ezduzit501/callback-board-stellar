# Callback Board on Stellar submission copy

Status: Submitted. DoraHacks build 57488

## Name

Callback Board on Stellar

## Tagline

Count the leak. Prove the callback.

## Short description

Callback Board estimates the monthly leak and anchors a daily callback log hash for accountability, without putting customer details on chain.

## Problem

Owners do not know how many calls they miss or whether staff called back. The leak stays invisible, so it stays unfixed.

## Solution

Callback Board estimates the monthly leak and anchors a daily callback log hash for accountability, without putting customer details on chain. Categories: leak-estimate, daily-callback-log, recovered-lead.

## How Stellar is used

The private record stays off chain. The app hashes subject ID, category, timestamp, and record text with SHA-256 (`src/receipt.js`), then anchors only that hash on Stellar testnet with a ManageData entry named `callback_board` and a hash memo (`src/demo-testnet.js`). A verifier recomputes the hash from the record the owner chooses to reveal. No personal data or document text is stored on chain. There is no Soroban contract in this build, and none is claimed.

## Proof

- Network: Stellar testnet
- Category: `leak-estimate`
- Issued at: `2026-12-29T14:12:41.312Z`
- Receipt hash: `71c84de9c1ad9547671dad8496c4fb6857196d8f2baa02ec77cedd905d0bf0ed`
- Issuer: `GDNH74ADVQVKM25U4TFF7ANEOT775UV7MN3KRI7766GRMQE2TIQCCCTE` (https://stellar.expert/explorer/testnet/account/GDNH74ADVQVKM25U4TFF7ANEOT775UV7MN3KRI7766GRMQE2TIQCCCTE)
- Transaction: `48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0` (https://stellar.expert/explorer/testnet/tx/48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0)

## Judge quickstart

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

Create a receipt hash on the page, paste it into the verify box, change one character in the record, and create again to see the mismatch. Then open the transaction link above. Note: `npm run demo` anchors a fresh hash from a new Friendbot-funded testnet account and overwrites `proof.json`, so verify the committed proof first.

## 60 second video script

0:00 to 0:10. "Count the leak. Prove the callback. Owners do not know how many calls they miss or whether staff called back. The leak stays invisible, so it stays unfixed."
0:10 to 0:30. Show the page. Create a receipt hash. Point out the record text never leaves the browser in this step.
0:30 to 0:45. Paste the hash into the verify box, change one character, create again, show the no match verdict.
0:45 to 0:60. Open the Stellar Expert transaction. Show the hash memo and the `callback_board` entry. Close with the honest scope line below.

## Honest scope

Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Production identity, sponsor countersignature, payments, telephony integration, and mainnet deployment are not claimed.

## Still needed before submitting or updating

- Public repo URL pasted into the submission form (no repo URL is recorded in this folder).
- Live demo URL, or a clear note that judges run it locally with the quickstart above.
- 60 second video recorded from the script above.
- Logo from `public/logo.png` where present.
