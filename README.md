# Callback Board on Stellar

Count the leak. Prove the callback.

Built for small business owners who miss calls. Owners do not know how many calls they miss or whether staff called back. Callback Board estimates the monthly leak and anchors a daily callback log hash for accountability.

## How it works
1. The private record stays off chain with the owner.
2. The app creates a SHA-256 hash from subject ID, category, timestamp, and record text.
3. `npm run demo` anchors that hash on Stellar testnet with ManageData (`callback_board`) and a hash memo.
4. A verifier recomputes the hash from the record the owner chooses to reveal.

Categories: leak-estimate, daily-callback-log, recovered-lead.

## Stellar testnet proof
See `proof.json` after running the demo. Explorer: https://stellar.expert/explorer/testnet/tx/48915fb2b1d40db6e6eef86bb809dbf3509bb6759aa76912154908780fd2b1c0

No personal data or document text is stored on chain. The demo key is a throwaway testnet key generated in memory and never saved or printed.

## Run
```bash
npm install
npm test
npm run demo
npm start
```
Open http://localhost:4173 after `npm start`.

## Honest scope
Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Production identity, sponsor countersignature, payments, and mainnet deployment are not claimed.
