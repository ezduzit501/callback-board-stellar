// Tests for web/sim.js, the local mirror of the callback-bounty contract.
// The cases follow contracts/callback-bounty/src/test.rs so the two stay in step.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as sim from "../web/sim.js";

const T0 = 1_700_000_000;
const WINDOW = 900;

function fresh() {
  let b = sim.createBoard(
    { owner: "owner", dispatcher: "office", name: "Fictional Shop", reward: 25, bonus: 75, windowSecs: WINDOW },
    T0,
  );
  b = sim.addStaff(b, "rosa", T0);
  b = sim.addStaff(b, "dev", T0);
  return b;
}

const code = (name) => (err) => err instanceof sim.SimError && err.code === name;

test("create_board validates terms", () => {
  const base = { owner: "o", dispatcher: "d", name: "x", reward: 1, bonus: 0, windowSecs: 60 };
  assert.equal(sim.createBoard(base, T0).period, 1);
  assert.throws(() => sim.createBoard({ ...base, reward: 0 }, T0), code("InvalidAmount"));
  assert.throws(() => sim.createBoard({ ...base, bonus: -1 }, T0), code("InvalidAmount"));
  assert.throws(() => sim.createBoard({ ...base, windowSecs: 59 }, T0), code("InvalidConfig"));
  assert.throws(() => sim.createBoard({ ...base, windowSecs: 86_401 }, T0), code("InvalidConfig"));
  assert.throws(() => sim.createBoard({ ...base, name: "" }, T0), code("InvalidConfig"));
  assert.throws(() => sim.createBoard({ ...base, name: "x".repeat(65) }, T0), code("InvalidConfig"));
});

test("fast callback earns the reward, edge of window included", () => {
  let b = fresh();
  let r = sim.logMissed(b, "h1", T0);
  r = sim.callback(r.board, r.callId, "rosa", true, T0 + WINDOW);
  assert.equal(r.reward, 25);
  assert.equal(sim.owedTo(r.board, "rosa"), 25);
  const s = sim.stats(r.board);
  assert.equal(s.withinWindow, 1);
  assert.equal(s.owed, 25);
});

test("slow callback is counted but not paid, booking still pays", () => {
  let r = sim.logMissed(fresh(), "h1", T0);
  r = sim.callback(r.board, 1, "dev", true, T0 + WINDOW + 1);
  assert.equal(r.reward, 0);
  assert.equal(sim.stats(r.board).calledBack, 1);
  assert.equal(sim.stats(r.board).withinWindow, 0);
  const bk = sim.booked(r.board, 1, T0 + WINDOW + 2);
  assert.equal(bk.bonus, 75);
  assert.equal(sim.owedTo(bk.board, "dev"), 75);
});

test("unreached tries keep the call open", () => {
  let { board } = sim.logMissed(fresh(), "h1", T0);
  board = sim.callback(board, 1, "dev", false, T0 + 60).board;
  board = sim.callback(board, 1, "dev", false, T0 + 120).board;
  assert.equal(board.calls[0].status, "Missed");
  assert.equal(board.calls[0].attempts, 2);
  board = sim.callback(board, 1, "rosa", true, T0 + 200).board;
  assert.equal(sim.stats(board).attempts, 2);
  assert.equal(sim.owedTo(board, "rosa"), 25);
  assert.equal(sim.owedTo(board, "dev"), 0);
});

test("each call pays one reward and one bonus", () => {
  let { board } = sim.logMissed(fresh(), "h1", T0);
  board = sim.callback(board, 1, "rosa", true, T0 + 10).board;
  assert.throws(() => sim.callback(board, 1, "rosa", true, T0 + 11), code("AlreadyRecovered"));
  board = sim.booked(board, 1, T0 + 12).board;
  assert.throws(() => sim.booked(board, 1, T0 + 13), code("AlreadyBooked"));
  assert.equal(sim.owedTo(board, "rosa"), 100);
});

test("booking needs a recovered call", () => {
  let { board } = sim.logMissed(fresh(), "h1", T0);
  assert.throws(() => sim.booked(board, 1, T0), code("NotRecovered"));
  assert.throws(() => sim.booked(board, 9, T0), code("CallNotFound"));
});

test("duplicate call hash is refused", () => {
  const { board } = sim.logMissed(fresh(), "h1", T0);
  assert.throws(() => sim.logMissed(board, "h1", T0 + 1), code("DuplicateCall"));
});

test("only active staff take callbacks, removed staff still claim", () => {
  let b = sim.fund(fresh(), 500, T0);
  b = sim.logMissed(b, "h1", T0).board;
  assert.throws(() => sim.callback(b, 1, "stranger", true, T0), code("NotStaff"));
  b = sim.callback(b, 1, "dev", true, T0 + 5).board;
  b = sim.removeStaff(b, "dev", T0 + 6);
  b = sim.logMissed(b, "h2", T0 + 7).board;
  assert.throws(() => sim.callback(b, 2, "dev", true, T0 + 8), code("NotStaff"));
  b = sim.booked(b, 1, T0 + 9).board;
  const c = sim.claim(b, "dev", T0 + 10);
  assert.equal(c.paid, 100);
  assert.throws(() => sim.addStaff(c.board, "rosa", T0), code("AlreadyStaff"));
  const back = sim.addStaff(c.board, "dev", T0 + 11);
  assert.equal(back.staff.length, 2);
});

test("claim pays once, then nothing to claim", () => {
  let b = sim.fund(fresh(), 1000, T0);
  b = sim.logMissed(b, "h1", T0).board;
  b = sim.callback(b, 1, "rosa", true, T0 + 1).board;
  b = sim.booked(b, 1, T0 + 2).board;
  const c = sim.claim(b, "rosa", T0 + 3);
  assert.equal(c.paid, 100);
  assert.throws(() => sim.claim(c.board, "rosa", T0 + 4), code("NothingToClaim"));
  assert.throws(() => sim.claim(c.board, "nobody", T0 + 4), code("NotStaff"));
  assert.equal(sim.stats(c.board).poolBalance, 900);
});

test("short pool pays what it has and keeps the rest owed", () => {
  let b = sim.fund(fresh(), 60, T0);
  for (let i = 0; i < 3; i++) {
    const r = sim.logMissed(b, `h${i}`, T0 + i);
    b = sim.callback(r.board, r.callId, "rosa", true, T0 + i + 1).board;
  }
  let c = sim.claim(b, "rosa", T0 + 10);
  assert.equal(c.paid, 60);
  assert.equal(sim.owedTo(c.board, "rosa"), 15);
  assert.throws(() => sim.claim(c.board, "rosa", T0 + 11), code("PoolEmpty"));
  b = sim.fund(c.board, 100, T0 + 12);
  assert.equal(sim.freeBalance(b), 85);
  c = sim.claim(b, "rosa", T0 + 13);
  assert.equal(c.paid, 15);
  assert.equal(sim.stats(c.board).owed, 0);
});

test("withdraw needs a closed period and only takes free money", () => {
  let b = sim.fund(fresh(), 500, T0);
  b = sim.logMissed(b, "h1", T0).board;
  b = sim.callback(b, 1, "rosa", true, T0 + 1).board;
  b = sim.booked(b, 1, T0 + 2).board;
  assert.throws(() => sim.withdraw(b, 100, T0 + 3), code("PeriodOpen"));
  assert.throws(() => sim.closePeriod(b, T0 + WINDOW), code("WindowStillOpen"));
  b = sim.closePeriod(b, T0 + WINDOW + 1);
  assert.throws(() => sim.withdraw(b, 401, T0 + WINDOW + 2), code("InsufficientFree"));
  assert.throws(() => sim.withdraw(b, 0, T0 + WINDOW + 2), code("InvalidAmount"));
  b = sim.withdraw(b, 400, T0 + WINDOW + 2);
  assert.equal(b.pool, 100);
  assert.throws(() => sim.logMissed(b, "h2", T0 + WINDOW + 3), code("PeriodClosed"));
  b = sim.startPeriod(b, T0 + WINDOW + 4);
  assert.equal(b.period, 2);
  assert.throws(() => sim.startPeriod(b, T0 + WINDOW + 5), code("PeriodOpen"));
});

test("pause blocks the dispatcher but never a claim", () => {
  let b = sim.fund(fresh(), 100, T0);
  b = sim.logMissed(b, "h1", T0).board;
  b = sim.callback(b, 1, "rosa", true, T0 + 1).board;
  b = sim.setPaused(b, true, T0 + 2);
  assert.throws(() => sim.logMissed(b, "h2", T0 + 3), code("Paused"));
  assert.throws(() => sim.booked(b, 1, T0 + 3), code("Paused"));
  assert.equal(sim.claim(b, "rosa", T0 + 4).paid, 25);
});

test("leak is unrecovered calls times job value", () => {
  let b = fresh();
  for (let i = 0; i < 5; i++) b = sim.logMissed(b, `h${i}`, T0 + i).board;
  b = sim.callback(b, 1, "rosa", true, T0 + 10).board;
  b = sim.callback(b, 2, "dev", false, T0 + 10).board;
  assert.equal(sim.leak(b, 350), 1400);
  assert.throws(() => sim.leak(b, -1), code("InvalidAmount"));
});

test("leak calculator math", () => {
  const r = sim.leakCalculator({
    missedPerWeek: 20,
    recoveredPct: 60,
    fastPct: 50,
    bookRatePct: 40,
    avgJobValue: 400,
    reward: 15,
    bonus: 40,
  });
  assert.equal(r.reached, 12);
  assert.equal(r.fast, 6);
  assert.equal(r.bookedJobs, 5);
  assert.equal(r.lostCalls, 8);
  assert.equal(r.weeklyLeak, 3200);
  assert.equal(r.yearlyLeak, 166400);
  assert.equal(r.monthlyLeak, 13866.67);
  assert.equal(r.recoveredRevenue, 2000);
  assert.equal(r.bonusCost, 6 * 15 + 5 * 40);
  assert.equal(r.netAfterBonus, 2000 - 290);
  const zero = sim.leakCalculator({ missedPerWeek: -3, recoveredPct: 500, bookRatePct: "x", avgJobValue: -1 });
  assert.equal(zero.weeklyLeak, 0);
  assert.equal(zero.bonusCost, 0);
});

test("window countdown", () => {
  const { board } = sim.logMissed(fresh(), "h1", T0);
  assert.equal(sim.windowLeft(board, board.calls[0], T0 + 100), WINDOW - 100);
  assert.equal(sim.windowLeft(board, board.calls[0], T0 + WINDOW + 5), 0);
});

test("fictional demo day is consistent", () => {
  const { board } = sim.demoDay();
  const s = sim.stats(board);
  assert.equal(s.missed, 7);
  assert.equal(s.calledBack, 5);
  assert.equal(s.withinWindow, 4);
  assert.equal(s.booked, 3);
  assert.equal(s.attempts, 1);
  assert.equal(s.notRecovered, 2);
  // 4 fast callbacks x 15 + 3 bookings x 40
  assert.equal(s.accrued, 180);
  assert.equal(s.paidOut + s.owed, s.accrued);
  assert.equal(s.poolBalance, 400 - s.paidOut);
  assert.ok(board.events.length > 10);
  // Sum of staff ledgers matches the board totals.
  const earned = board.staff.reduce((a, l) => a + l.earned, 0);
  assert.equal(earned, s.accrued);
});

test("embedded v1 proof matches proofs/v1-2026-12-29.json", async () => {
  const { readFile } = await import("node:fs/promises");
  const { V1_PROOF } = await import("../web/proof-v1.js");
  const file = JSON.parse(await readFile(new URL("../proofs/v1-2026-12-29.json", import.meta.url), "utf8"));
  assert.deepEqual(V1_PROOF, file);
});

test("board shows the committed wasm hash", async () => {
  const { readFile } = await import("node:fs/promises");
  const { WASM_SHA256 } = await import("../web/proof-v1.js");
  const sums = await readFile(new URL("../artifacts/SHA256SUMS", import.meta.url), "utf8");
  assert.match(sums, new RegExp(`^${WASM_SHA256}  artifacts/callback_bounty.wasm$`, "m"));
});
