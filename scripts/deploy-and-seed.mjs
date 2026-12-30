// Deploys the callback-bounty contract to Stellar testnet and seeds one
// fictional shop week that walks through every state the contract has:
// fund, staff list, missed calls, a voicemail try, fast callbacks, a slow
// callback, booked jobs, full claims, a short-pool partial claim, a top-up,
// pause and resume, period close, withdraw of free money, and a new period.
//
// Money is a test asset, TESTUSD, issued in this script by a throwaway
// issuer key and wrapped in its Stellar Asset Contract. It is worth nothing
// and is pegged to nothing.
//
// Every account is a fresh throwaway testnet keypair funded by friendbot.
// No secret is written to disk or printed. The public record (contract ID,
// wasm hash, every transaction hash) goes to deployments/testnet.json and
// web/deployment.json.
//
// Usage: npm ci --prefix scripts && node scripts/deploy-and-seed.mjs  (Node 20+)

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  rpc,
} from "@stellar/stellar-sdk";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const FRIENDBOT = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const EXPLORER = "https://stellar.expert/explorer/testnet";
const WASM_FILE = "artifacts/callback_bounty.wasm";

// TESTUSD has 7 decimals, like every classic Stellar asset.
const UNIT = 10_000_000n;
const TOKEN_CODE = "TESTUSD";

// Demo board terms. A real shop would use a 900 second (15 minute) window.
// The demo uses 90 seconds so the slow-callback and period-close steps run
// in a few minutes.
const WINDOW_SECS = 90;
const REWARD = 5n * UNIT; // per fast callback
const BONUS = 20n * UNIT; // per booked job

const server = new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith("http://") });
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txs = [];

// ---------- helpers ----------

async function fund(label) {
  const kp = Keypair.random();
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(`${FRIENDBOT}?addr=${kp.publicKey()}`);
    if (res.ok) {
      log(`funded ${label}: ${kp.publicKey()}`);
      return kp;
    }
    log(`friendbot ${res.status} for ${label}, retry ${attempt}`);
    await sleep(3000 * attempt);
  }
  throw new Error(`friendbot failed for ${label}`);
}

async function waitFor(hash, label) {
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const value = got.returnValue ? scValToNative(got.returnValue) : null;
      txs.push({ label, hash, url: `${EXPLORER}/tx/${hash}`, ledger: got.ledger });
      log(`ok ${label} ${hash}`);
      return { hash, value };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`${label}: transaction ${hash} failed`);
    }
    await sleep(1500);
  }
  throw new Error(`${label}: timed out waiting for ${hash}`);
}

async function send(tx, label) {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  return waitFor(sent.hash, label);
}

async function build(signer) {
  const account = await server.getAccount(signer.publicKey());
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE });
}

/** Soroban operation: simulate, assemble, sign, send. */
async function submit(signer, op, label) {
  const tx = (await build(signer)).addOperation(op).setTimeout(120).build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  return send(prepared, label);
}

/** Classic operation (trustline, payment): sign and send as is. */
async function submitClassic(signer, op, label) {
  const tx = (await build(signer)).addOperation(op).setTimeout(120).build();
  tx.sign(signer);
  return send(tx, label);
}

const u32 = (v) => nativeToScVal(Number(v), { type: "u32" });
const u64 = (v) => nativeToScVal(BigInt(v), { type: "u64" });
const i128 = (v) => nativeToScVal(BigInt(v), { type: "i128" });
const str = (v) => nativeToScVal(String(v), { type: "string" });
const bool = (v) => nativeToScVal(Boolean(v), { type: "bool" });
const bytes = (buf) => nativeToScVal(buf, { type: "bytes" });
const addr = (kp) => new Address(kp.publicKey()).toScVal();
const sacAddr = (id) => new Address(id).toScVal();
const sha256 = (buf) => createHash("sha256").update(buf).digest();
const tokens = (n) => (BigInt(n) * UNIT).toString();
const show = (units) => `${Number(BigInt(units)) / Number(UNIT)} ${TOKEN_CODE}`;

// ---------- main ----------

async function main() {
  const latest = await server.getLatestLedger();
  const protocol = Number(latest.protocolVersion);
  log(`testnet ledger ${latest.sequence}, protocol ${protocol}`);
  // The committed wasm declares protocol 30 in its env meta (soroban-sdk 30).
  if (protocol < 30) {
    throw new Error(`testnet is on protocol ${protocol}; the committed wasm needs protocol 30 or later`);
  }

  const wasm = readFileSync(join(ROOT, WASM_FILE));
  const wasmHash = sha256(wasm);
  log(`using ${WASM_FILE}, sha256 ${wasmHash.toString("hex")}`);

  // Roles. Every key is a throwaway, held in memory only.
  const issuer = await fund("token issuer (test asset only)");
  const owner = await fund("shop owner (fictional)");
  const dispatcher = await fund("dispatcher, office phone system (fictional)");
  const techNames = ["Rosa M. (fictional)", "Dev K. (fictional)", "Tasha W. (fictional)"];
  const techs = [];
  for (const name of techNames) techs.push({ name, kp: await fund(`tech ${name}`) });
  const [rosa, dev, tasha] = techs.map((t) => t.kp);

  // 1. Test asset: trustlines, issue to the owner, deploy its asset contract.
  const asset = new Asset(TOKEN_CODE, issuer.publicKey());
  for (const [kp, who] of [[owner, "owner"], [rosa, "Rosa"], [dev, "Dev"], [tasha, "Tasha"]]) {
    await submitClassic(kp, Operation.changeTrust({ asset }), `trustline ${TOKEN_CODE} for ${who}`);
  }
  await submitClassic(
    issuer,
    Operation.payment({ destination: owner.publicKey(), asset, amount: "1000" }),
    `issue 1000 ${TOKEN_CODE} to owner`,
  );
  await submit(issuer, Operation.createStellarAssetContract({ asset }), `deploy ${TOKEN_CODE} asset contract`);
  const tokenId = asset.contractId(PASSPHRASE);
  log(`token contract ${tokenId}`);

  // 2. Upload and deploy callback-bounty (no constructor).
  await submit(owner, Operation.uploadContractWasm({ wasm }), "upload wasm");
  const created = await submit(
    owner,
    Operation.createCustomContract({
      address: new Address(owner.publicKey()),
      wasmHash,
      salt: randomBytes(32),
    }),
    "deploy callback-bounty contract",
  );
  const contractId = created.value;
  log(`contract ${contractId}`);

  const call = (signer, method, args, label) =>
    submit(signer, new Contract(contractId).call(method, ...args), label);

  // 3. Board and staff.
  const b = await call(
    owner,
    "create_board",
    [
      addr(owner),
      addr(dispatcher),
      sacAddr(tokenId),
      str("Ridge Line Plumbing & Air (fictional)"),
      i128(REWARD),
      i128(BONUS),
      u64(WINDOW_SECS),
    ],
    `owner creates board: ${show(REWARD)} per fast callback, ${show(BONUS)} per booked job, ${WINDOW_SECS}s window`,
  );
  const boardId = Number(b.value);
  for (const t of techs) {
    await call(owner, "add_staff", [u32(boardId), addr(t.kp)], `owner adds ${t.name} to staff`);
  }
  // Funded short on purpose so a claim later runs into a partial pool.
  await call(owner, "fund", [u32(boardId), i128(tokens(40))], `owner funds pool with 40 ${TOKEN_CODE}`);

  const calls = {};
  const miss = async (key, record) => {
    const r = await call(
      dispatcher,
      "log_missed",
      [u32(boardId), bytes(sha256(Buffer.from(record)))],
      `dispatcher logs missed call ${key} (hash only)`,
    );
    calls[key] = Number(r.value);
    return calls[key];
  };
  const cb = (id, kp, who, reached, label) =>
    call(dispatcher, "callback", [u32(id), addr(kp), bool(reached)], label ?? `${who} callback`);
  const book = (id, who, key) =>
    call(dispatcher, "booked", [u32(id)], `call ${key} booked a job: ${show(BONUS)} bonus to ${who}`);

  // 4. Calls. Record text is fictional and never leaves this script; only its
  // SHA-256 goes on chain.
  const a = await miss("A", "fictional call A | water heater leak | line 1 | demo");
  await cb(a, rosa, "Rosa", true, `Rosa reaches call A inside the window: +${show(REWARD)}`);
  await book(a, "Rosa", "A");

  const bId = await miss("B", "fictional call B | AC not cooling | line 1 | demo");
  await cb(bId, dev, "Dev", false, "Dev tries call B, voicemail (counted, not paid)");
  await cb(bId, dev, "Dev", true, `Dev reaches call B inside the window: +${show(REWARD)}`);

  const c = await miss("C", "fictional call C | sump pump alarm | line 2 | demo");
  await cb(c, tasha, "Tasha", true, `Tasha reaches call C inside the window: +${show(REWARD)}`);
  await book(c, "Tasha", "C");

  await miss("D", "fictional call D | furnace quote | line 2 | demo"); // nobody calls back: the leak

  const e = await miss("E", "fictional call E | roof drip | line 1 | demo");
  const waitUntil = Date.now() + (WINDOW_SECS + 15) * 1000;
  while (Date.now() < waitUntil) {
    log(`waiting past the ${WINDOW_SECS}s window for call E (${Math.ceil((waitUntil - Date.now()) / 1000)}s)`);
    await sleep(10_000);
  }
  await cb(e, rosa, "Rosa", true, "Rosa reaches call E after the window: recovered, no reward");

  // 5. Money out. Owed: Rosa 25, Dev 5, Tasha 25. Pool: 40.
  await call(rosa, "claim", [u32(boardId), addr(rosa)], `Rosa claims 25 ${TOKEN_CODE}`);
  await call(tasha, "claim", [u32(boardId), addr(tasha)], `Tasha claims, pool short: paid 15 ${TOKEN_CODE}, 10 still owed`);
  await call(owner, "fund", [u32(boardId), i128(tokens(30))], `owner tops up 30 ${TOKEN_CODE}`);
  await call(tasha, "claim", [u32(boardId), addr(tasha)], `Tasha claims the remaining 10 ${TOKEN_CODE}`);

  // 6. Pause and resume (owner kill switch for the dispatcher key).
  await call(owner, "set_paused", [u32(boardId), bool(true)], "owner pauses the board");
  await call(owner, "set_paused", [u32(boardId), bool(false)], "owner resumes the board");

  // 7. Close the week, withdraw only free money (Dev's 5 stays protected), new week.
  await call(owner, "close_period", [u32(boardId)], "owner closes period 1");
  await call(owner, "withdraw", [u32(boardId), i128(tokens(15))], `owner withdraws 15 free ${TOKEN_CODE}; Dev's 5 stays in the pool`);
  await call(owner, "start_period", [u32(boardId)], "owner starts period 2");
  await miss("F", "fictional call F | no hot water | line 1 | demo");

  const out = {
    network: "testnet",
    rpcUrl: RPC_URL,
    protocolVersion: protocol,
    sorobanSdk: "30.1.0",
    contractId,
    contractUrl: `${EXPLORER}/contract/${contractId}`,
    wasmFile: WASM_FILE,
    wasmSha256: wasmHash.toString("hex"),
    token: {
      code: TOKEN_CODE,
      issuer: issuer.publicKey(),
      contractId: tokenId,
      decimals: 7,
      note: "Testnet-only asset issued by a throwaway key in the deploy script. Worth nothing.",
    },
    boardId,
    windowSecs: WINDOW_SECS,
    deployedAt: new Date().toISOString(),
    demoAccounts: {
      owner: owner.publicKey(),
      dispatcher: dispatcher.publicKey(),
      staff: techs.map((t) => ({ name: t.name, address: t.kp.publicKey() })),
    },
    demoCalls: calls,
    transactions: txs,
  };
  mkdirSync(join(ROOT, "deployments"), { recursive: true });
  writeFileSync(join(ROOT, "deployments/testnet.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "web/deployment.json"), JSON.stringify(out, null, 2) + "\n");
  log(`wrote deployments/testnet.json and web/deployment.json (${txs.length} transactions)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
