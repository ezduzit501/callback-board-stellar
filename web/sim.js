// Local simulation of the callback-bounty Soroban contract.
//
// Pure functions that mirror contracts/callback-bounty/src/lib.rs rule for
// rule, so the web board can run with no network and test/sim.test.mjs can
// check the rules. Amounts are integers in the token's smallest unit. Every
// function takes a board state and returns a new one; nothing is mutated.
// Signatures are not simulated: the caller decides who is acting.

export const MIN_WINDOW = 60;
export const MAX_WINDOW = 86_400;
export const MAX_STAFF = 40;
export const MAX_NAME_LEN = 64;
export const MAX_PAGE = 25;

/** Contract error codes, same numbers as `enum Error` in the contract. */
export const ERRORS = {
  BoardNotFound: 1,
  CallNotFound: 2,
  NotStaff: 3,
  Paused: 4,
  PeriodClosed: 5,
  PeriodOpen: 6,
  InvalidAmount: 7,
  InvalidConfig: 8,
  AlreadyRecovered: 9,
  AlreadyBooked: 10,
  NotRecovered: 11,
  DuplicateCall: 12,
  NothingToClaim: 13,
  PoolEmpty: 14,
  InsufficientFree: 15,
  WindowStillOpen: 16,
  Overflow: 17,
  AlreadyStaff: 18,
  StaffLimit: 19,
};

/** Plain-language text for each error, used by the UI. */
export const ERROR_TEXT = {
  BoardNotFound: "No board with that id.",
  CallNotFound: "No call with that id.",
  NotStaff: "That tech is not on the staff list.",
  Paused: "The board is paused. Dispatcher actions are off.",
  PeriodClosed: "The period is closed.",
  PeriodOpen: "Close the period first.",
  InvalidAmount: "Amount must be above zero.",
  InvalidConfig: "Board settings are out of range.",
  AlreadyRecovered: "That call was already recovered.",
  AlreadyBooked: "That call was already booked.",
  NotRecovered: "Reach the customer before marking a booking.",
  DuplicateCall: "That call is already on the board.",
  NothingToClaim: "Nothing owed right now.",
  PoolEmpty: "The pool is empty. The owner needs to top up.",
  InsufficientFree: "That would touch money staff are owed.",
  WindowStillOpen: "The last missed call can still earn a fast reward.",
  Overflow: "Number too large.",
  AlreadyStaff: "Already on the staff list.",
  StaffLimit: "Staff list is full.",
};

export class SimError extends Error {
  constructor(name) {
    super(ERROR_TEXT[name] || name);
    this.name = "SimError";
    this.code = name;
    this.number = ERRORS[name];
  }
}

const fail = (name) => {
  throw new SimError(name);
};

const assertInt = (v) => {
  if (!Number.isSafeInteger(v)) fail("Overflow");
  return v;
};

/** create_board. Period 1 starts open. */
export function createBoard({ id = 1, owner, dispatcher, token = "TESTUSD", name, reward, bonus, windowSecs }, now) {
  if (!(reward > 0) || !(bonus >= 0)) fail("InvalidAmount");
  if (
    !Number.isInteger(windowSecs) ||
    windowSecs < MIN_WINDOW ||
    windowSecs > MAX_WINDOW ||
    !name ||
    new TextEncoder().encode(name).length > MAX_NAME_LEN
  ) {
    fail("InvalidConfig");
  }
  return {
    id,
    owner,
    dispatcher,
    token,
    name,
    reward,
    bonus,
    windowSecs,
    paused: false,
    period: 1,
    periodOpen: true,
    periodStartedAt: now,
    lastMissedAt: 0,
    createdAt: now,
    pool: 0,
    owed: 0,
    funded: 0,
    accrued: 0,
    paidOut: 0,
    withdrawn: 0,
    missed: 0,
    attempts: 0,
    calledBack: 0,
    withinWindow: 0,
    booked: 0,
    staffCount: 0,
    staff: [], // StaffLedger list, in the order added
    calls: [], // Call list, in logging order
    events: [], // newest last
  };
}

const withEvent = (b, type, data, now) => ({
  ...b,
  events: [...b.events, { type, at: now, ...data }],
});

const findStaff = (b, who) => b.staff.find((s) => s.staff === who);
const replaceStaff = (b, ledger) => b.staff.map((s) => (s.staff === ledger.staff ? ledger : s));
const findCall = (b, callId) => {
  const c = b.calls.find((x) => x.id === callId);
  if (!c) fail("CallNotFound");
  return c;
};
const replaceCall = (b, call) => b.calls.map((c) => (c.id === call.id ? call : c));

export const freeBalance = (b) => Math.max(0, b.pool - b.owed);
export const owedTo = (b, who) => {
  const l = findStaff(b, who);
  return l ? l.earned - l.paid : 0;
};

/** fund (owner). Top-ups use the same call. */
export function fund(b, amount, now) {
  if (!(amount > 0)) fail("InvalidAmount");
  const pool = assertInt(b.pool + amount);
  return withEvent({ ...b, pool, funded: assertInt(b.funded + amount) }, "funded", { amount, pool }, now);
}

/** add_staff (owner). A removed tech can be added back. */
export function addStaff(b, who, now) {
  const existing = findStaff(b, who);
  let staff;
  if (existing) {
    if (existing.active) fail("AlreadyStaff");
    staff = replaceStaff(b, { ...existing, active: true });
  } else {
    if (b.staff.length >= MAX_STAFF) fail("StaffLimit");
    staff = [...b.staff, { staff: who, active: true, earned: 0, paid: 0, fastCallbacks: 0, bookedJobs: 0 }];
  }
  return withEvent({ ...b, staff, staffCount: b.staffCount + 1 }, "staff_added", { staff: who }, now);
}

/** remove_staff (owner). Earnings stay claimable. */
export function removeStaff(b, who, now) {
  const l = findStaff(b, who);
  if (!l || !l.active) fail("NotStaff");
  const next = { ...b, staff: replaceStaff(b, { ...l, active: false }), staffCount: Math.max(0, b.staffCount - 1) };
  return withEvent(next, "staff_removed", { staff: who, stillOwed: l.earned - l.paid }, now);
}

/** set_paused (owner). */
export function setPaused(b, paused, now) {
  return withEvent({ ...b, paused: !!paused }, "paused", { paused: !!paused }, now);
}

/** set_dispatcher (owner). */
export function setDispatcher(b, dispatcher, now) {
  return withEvent({ ...b, dispatcher }, "dispatcher_set", { dispatcher }, now);
}

/** close_period (owner). Refused while the last call can still earn. */
export function closePeriod(b, now) {
  if (!b.periodOpen) fail("PeriodClosed");
  if (b.missed > 0 && now <= b.lastMissedAt + b.windowSecs) fail("WindowStillOpen");
  return withEvent({ ...b, periodOpen: false }, "period_closed", { period: b.period, pool: b.pool, owed: b.owed }, now);
}

/** start_period (owner). */
export function startPeriod(b, now) {
  if (b.periodOpen) fail("PeriodOpen");
  const next = { ...b, period: b.period + 1, periodOpen: true, periodStartedAt: now };
  return withEvent(next, "period_started", { period: next.period }, now);
}

/** withdraw (owner). Only free money, only while closed. */
export function withdraw(b, amount, now) {
  if (b.periodOpen) fail("PeriodOpen");
  if (!(amount > 0)) fail("InvalidAmount");
  if (amount > freeBalance(b)) fail("InsufficientFree");
  const next = { ...b, pool: b.pool - amount, withdrawn: assertInt(b.withdrawn + amount) };
  return withEvent(next, "withdrawn", { amount, pool: next.pool }, now);
}

/** log_missed (dispatcher). Returns { board, callId }. */
export function logMissed(b, callHash, now, callId = null) {
  if (b.paused) fail("Paused");
  if (!b.periodOpen) fail("PeriodClosed");
  if (b.calls.some((c) => c.callHash === callHash)) fail("DuplicateCall");
  const id = callId ?? (b.calls.length ? Math.max(...b.calls.map((c) => c.id)) + 1 : 1);
  const call = {
    id,
    boardId: b.id,
    callHash,
    period: b.period,
    missedAt: now,
    attempts: 0,
    status: "Missed",
    staff: null,
    calledBackAt: 0,
    withinWindow: false,
    reward: 0,
    bonus: 0,
  };
  const next = { ...b, missed: b.missed + 1, lastMissedAt: now, calls: [...b.calls, call] };
  return { board: withEvent(next, "missed", { callId: id, callHash }, now), callId: id };
}

/** callback (dispatcher). Returns { board, reward }. */
export function callback(b, callId, who, reached, now) {
  const call = findCall(b, callId);
  if (b.paused) fail("Paused");
  if (call.status !== "Missed") fail("AlreadyRecovered");
  const ledger = findStaff(b, who);
  if (!ledger || !ledger.active) fail("NotStaff");

  if (!reached) {
    const c = { ...call, attempts: call.attempts + 1 };
    const next = { ...b, attempts: b.attempts + 1, calls: replaceCall(b, c) };
    return { board: withEvent(next, "attempt", { callId, staff: who, attempts: c.attempts }, now), reward: 0 };
  }

  const elapsed = Math.max(0, now - call.missedAt);
  const fast = elapsed <= b.windowSecs;
  const reward = fast ? b.reward : 0;
  const c = { ...call, status: "Recovered", staff: who, calledBackAt: now, withinWindow: fast, reward };
  let next = { ...b, calledBack: b.calledBack + 1, calls: replaceCall(b, c) };
  if (fast) {
    next = {
      ...next,
      withinWindow: b.withinWindow + 1,
      accrued: assertInt(b.accrued + reward),
      owed: assertInt(b.owed + reward),
      staff: replaceStaff(next, {
        ...ledger,
        earned: assertInt(ledger.earned + reward),
        fastCallbacks: ledger.fastCallbacks + 1,
      }),
    };
  }
  const ev = { callId, staff: who, secondsToCallback: elapsed, withinWindow: fast, reward };
  return { board: withEvent(next, "recovered", ev, now), reward };
}

/** booked (dispatcher). Returns { board, bonus }. */
export function booked(b, callId, now) {
  const call = findCall(b, callId);
  if (b.paused) fail("Paused");
  if (call.status === "Missed") fail("NotRecovered");
  if (call.status === "Booked") fail("AlreadyBooked");
  const ledger = findStaff(b, call.staff);
  if (!ledger) fail("NotStaff");
  const bonus = b.bonus;
  const c = { ...call, status: "Booked", bonus };
  const next = {
    ...b,
    booked: b.booked + 1,
    accrued: assertInt(b.accrued + bonus),
    owed: assertInt(b.owed + bonus),
    calls: replaceCall(b, c),
    staff: replaceStaff(b, { ...ledger, earned: assertInt(ledger.earned + bonus), bookedJobs: ledger.bookedJobs + 1 }),
  };
  return { board: withEvent(next, "booked", { callId, staff: call.staff, bonus }, now), bonus };
}

/** claim (staff). Pays what the pool can cover. Returns { board, paid }. */
export function claim(b, who, now) {
  const ledger = findStaff(b, who);
  if (!ledger) fail("NotStaff");
  const owed = ledger.earned - ledger.paid;
  if (owed <= 0) fail("NothingToClaim");
  const pay = Math.min(owed, b.pool);
  if (pay <= 0) fail("PoolEmpty");
  const next = {
    ...b,
    pool: b.pool - pay,
    owed: b.owed - pay,
    paidOut: assertInt(b.paidOut + pay),
    staff: replaceStaff(b, { ...ledger, paid: ledger.paid + pay }),
  };
  const ev = { staff: who, amount: pay, stillOwed: owed - pay, pool: next.pool };
  return { board: withEvent(next, "claimed", ev, now), paid: pay };
}

/** stats(board_id). */
export function stats(b) {
  return {
    period: b.period,
    periodOpen: b.periodOpen,
    paused: b.paused,
    missed: b.missed,
    attempts: b.attempts,
    calledBack: b.calledBack,
    withinWindow: b.withinWindow,
    booked: b.booked,
    notRecovered: Math.max(0, b.missed - b.calledBack),
    accrued: b.accrued,
    paidOut: b.paidOut,
    owed: b.owed,
    poolBalance: b.pool,
    freeBalance: freeBalance(b),
    funded: b.funded,
    withdrawn: b.withdrawn,
  };
}

/** leak(board_id, avg_job_value): missed calls nobody reached times value. */
export function leak(b, avgJobValue) {
  if (!(avgJobValue >= 0)) fail("InvalidAmount");
  return assertInt(Math.max(0, b.missed - b.calledBack) * avgJobValue);
}

/**
 * Leak calculator for the planning panel. Every output is an estimate built
 * from the owner's own inputs. Nothing here is measured.
 *   missedPerWeek  calls that ring out per week
 *   recoveredPct   share of those calls a tech reaches (0-100)
 *   fastPct        share of reached calls reached inside the window (0-100)
 *   bookRatePct    share of reached calls that book a job (0-100)
 *   avgJobValue    average ticket in dollars
 *   reward, bonus  bonus terms in dollars
 */
export function leakCalculator({ missedPerWeek, recoveredPct, fastPct = 100, bookRatePct, avgJobValue, reward, bonus }) {
  const clampPct = (v) => Math.min(100, Math.max(0, Number(v) || 0)) / 100;
  const missed = Math.max(0, Math.floor(Number(missedPerWeek) || 0));
  const value = Math.max(0, Number(avgJobValue) || 0);
  const reached = Math.round(missed * clampPct(recoveredPct));
  const fast = Math.round(reached * clampPct(fastPct));
  const bookedJobs = Math.round(reached * clampPct(bookRatePct));
  const lostCalls = missed - reached;
  const weeklyLeak = lostCalls * value;
  const recoveredRevenue = bookedJobs * value;
  const bonusCost = fast * Math.max(0, Number(reward) || 0) + bookedJobs * Math.max(0, Number(bonus) || 0);
  const round = (v) => Math.round(v * 100) / 100;
  return {
    missed,
    reached,
    fast,
    bookedJobs,
    lostCalls,
    weeklyLeak: round(weeklyLeak),
    monthlyLeak: round((weeklyLeak * 52) / 12),
    yearlyLeak: round(weeklyLeak * 52),
    recoveredRevenue: round(recoveredRevenue),
    bonusCost: round(bonusCost),
    netAfterBonus: round(recoveredRevenue - bonusCost),
  };
}

/** Seconds left for a missed call to earn the fast reward (0 when expired). */
export function windowLeft(b, call, now) {
  if (call.status !== "Missed") return 0;
  return Math.max(0, call.missedAt + b.windowSecs - now);
}

/**
 * A fictional shop day, used as the starting state of the web board.
 * Names and calls are made up. Amounts are in whole fictional dollars.
 */
export function demoDay(start = 1_766_966_400) {
  const techs = ["Rosa M.", "Dev K.", "Tasha W.", "Marco P."];
  let t = start;
  let b = createBoard(
    {
      owner: "Owner (fictional)",
      dispatcher: "Office dispatcher (fictional)",
      name: "Ridge Line Plumbing & Air (fictional)",
      reward: 15,
      bonus: 40,
      windowSecs: 900,
    },
    t,
  );
  for (const tech of techs) b = addStaff(b, tech, t);
  b = fund(b, 400, t);

  const step = (secs) => {
    t += secs;
  };
  const miss = (label) => {
    const r = logMissed(b, label, t);
    b = r.board;
    return r.callId;
  };
  const cb = (id, who, reached) => {
    b = callback(b, id, who, reached, t).board;
  };
  const book = (id) => {
    b = booked(b, id, t).board;
  };

  step(7 * 3600); // 7:00
  const c1 = miss("fictional call 01: water heater leak");
  step(240);
  cb(c1, "Rosa M.", true);
  book(c1);
  step(1500);
  const c2 = miss("fictional call 02: AC not cooling");
  step(420);
  cb(c2, "Dev K.", false);
  step(300);
  cb(c2, "Dev K.", true);
  book(c2);
  step(2400);
  const c3 = miss("fictional call 03: roof drip over garage");
  step(1800); // 30 minutes, past the window
  cb(c3, "Tasha W.", true);
  step(900);
  const c4 = miss("fictional call 04: clogged main line");
  step(180);
  cb(c4, "Marco P.", true);
  step(3600);
  miss("fictional call 05: furnace tune-up quote");
  step(1200);
  const c6 = miss("fictional call 06: sump pump alarm");
  step(360);
  cb(c6, "Rosa M.", true);
  book(c6);
  b = claim(b, "Rosa M.", t).board;
  step(2400);
  miss("fictional call 07: no hot water");
  step(120);
  return { board: b, now: t, techs };
}
