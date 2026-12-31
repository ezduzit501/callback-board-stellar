// Callback Board web app. Static, no build step, read-only on chain.
//
// If ./deployment.json exists (written by scripts/deploy-and-seed.mjs), the
// board reads live contract state from Stellar testnet over Soroban RPC by
// simulating read-only calls. No wallet, no signing.
// If it does not exist, the board runs a local simulation (web/sim.js) of the
// same contract rules with a fictional shop.
import * as sim from "./sim.js";
import { V1_PROOF, WASM_SHA256 } from "./proof-v1.js";

const EXPLORER = "https://stellar.expert/explorer/testnet";
const DEFAULT_RPC = "https://soroban-testnet.stellar.org";
const SDK_SOURCES = [
  "https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@16.4.1/+esm",
  "https://esm.sh/@stellar/stellar-sdk@16.4.1",
];
const LIVE_REFRESH_MS = 20_000;
const RING_REASONS = [
  "burst pipe under sink",
  "AC blowing warm",
  "toilet running nonstop",
  "shingles off after storm",
  "water heater pilot out",
  "gas smell near furnace",
  "drain backing up",
  "thermostat dead",
];

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return n;
};

const state = {
  mode: "sim",
  board: null, // sim board
  now: 0, // sim clock, seconds
  speed: 1,
  ringCount: 0,
  live: null, // { dep, board, stats, staff, calls }
  lastTiles: {},
};

// ------------------------------------------------------------ formatting

const pad = (n) => String(n).padStart(2, "0");
const clockOf = (secs) => {
  const d = new Date(secs * 1000);
  return state.mode === "sim"
    ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const mmss = (secs) => `${Math.floor(secs / 60)}:${pad(Math.floor(secs % 60))}`;
const dur = (secs) => (secs < 3600 ? `${Math.floor(secs / 60)}m ${pad(secs % 60)}s` : `${(secs / 3600).toFixed(1)}h`);
const short = (a) => (a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a || "");

function money(v) {
  if (state.mode === "live") {
    const dec = state.live?.dep?.token?.decimals ?? 7;
    const code = state.live?.dep?.token?.code ?? "TOKEN";
    const n = Number(BigInt(v)) / 10 ** dec;
    return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${code}`;
  }
  return `$${Number(v).toLocaleString()}`;
}
const dollars = (v) => `$${Math.round(v).toLocaleString()}`;

function toast(msg, ok = false) {
  document.querySelector(".toast")?.remove();
  const t = el("div", { class: ok ? "toast ok" : "toast", role: "alert", text: msg });
  document.body.append(t);
  setTimeout(() => t.remove(), 3200);
}

// ------------------------------------------------------------ view model

/** One shape for both modes, so the renderers do not care where data came from. */
function view() {
  if (state.mode === "sim") {
    const b = state.board;
    return {
      name: b.name,
      reward: b.reward,
      bonus: b.bonus,
      windowSecs: b.windowSecs,
      stats: sim.stats(b),
      staff: b.staff.map((l) => ({ ...l, name: l.staff, address: null })),
      calls: b.calls.map((c) => ({ ...c, title: c.callHash, staffName: c.staff })),
      feed: b.events.map(simEventLine).filter(Boolean).reverse(),
      now: state.now,
    };
  }
  const { dep, board, stats, staff, calls } = state.live;
  const names = new Map((dep.demoAccounts?.staff || []).map((s) => [s.address, s.name]));
  const nameOf = (a) => names.get(a) || short(a);
  return {
    name: board.name,
    reward: board.reward,
    bonus: board.bonus,
    windowSecs: Number(board.window_secs),
    stats: {
      period: stats.period,
      periodOpen: stats.period_open,
      paused: stats.paused,
      missed: stats.missed,
      attempts: stats.attempts,
      calledBack: stats.called_back,
      withinWindow: stats.within_window,
      booked: stats.booked,
      notRecovered: stats.not_recovered,
      accrued: stats.accrued,
      paidOut: stats.paid_out,
      owed: stats.owed,
      poolBalance: stats.pool_balance,
      freeBalance: stats.free_balance,
      funded: stats.funded,
      withdrawn: stats.withdrawn,
    },
    staff: staff.map((l) => ({
      staff: l.staff,
      name: nameOf(l.staff),
      address: l.staff,
      active: l.active,
      earned: l.earned,
      paid: l.paid,
      fastCallbacks: l.fast_callbacks,
      bookedJobs: l.booked_jobs,
    })),
    calls: calls.map((c) => ({
      id: c.id,
      title: `Call #${c.id} · hash ${hex(c.call_hash).slice(0, 12)}…`,
      missedAt: Number(c.missed_at),
      attempts: c.attempts,
      status: Array.isArray(c.status) ? c.status[0] : c.status,
      staff: c.staff ?? null,
      staffName: c.staff ? nameOf(c.staff) : null,
      withinWindow: c.within_window,
      reward: c.reward,
      bonus: c.bonus,
    })),
    feed: (dep.transactions || [])
      .map((t, i) => ({ when: `#${i + 1}`, kind: kindOfLabel(t.label), text: t.label, url: t.url }))
      .reverse(),
    now: Math.floor(Date.now() / 1000),
  };
}

const hex = (v) =>
  v instanceof Uint8Array ? Array.from(v, (x) => x.toString(16).padStart(2, "0")).join("") : String(v ?? "");

function kindOfLabel(label) {
  const l = label.toLowerCase();
  if (l.includes("after the window")) return "slow";
  if (l.includes("logs missed")) return "missed";
  if (l.includes("voicemail")) return "attempt";
  if (l.includes("reaches")) return "recovered";
  if (l.includes("booked")) return "booked";
  if (l.includes("claims")) return "claimed";
  if (l.includes("fund") || l.includes("tops up")) return "funded";
  if (l.includes("withdraw")) return "withdrawn";
  return "other";
}

function simEventLine(e) {
  const at = clockOf(e.at);
  const line = (kind, text) => ({ when: at, kind, text });
  switch (e.type) {
    case "missed":
      return line("missed", `Missed call #${e.callId} logged. Only its hash goes on chain.`);
    case "attempt":
      return line("attempt", `${e.staff} tried #${e.callId}. No answer (try ${e.attempts}). Not paid.`);
    case "recovered":
      return e.withinWindow
        ? line("recovered", `${e.staff} reached #${e.callId} in ${dur(e.secondsToCallback)}. +${money(e.reward)}`)
        : line("slow", `${e.staff} reached #${e.callId} in ${dur(e.secondsToCallback)}. Past the window, no reward.`);
    case "booked":
      return line("booked", `#${e.callId} booked a job. +${money(e.bonus)} bonus to ${e.staff}.`);
    case "claimed":
      return line(
        "claimed",
        `${e.staff} claimed ${money(e.amount)}.` + (e.stillOwed > 0 ? ` Pool short: ${money(e.stillOwed)} still owed.` : ""),
      );
    case "funded":
      return line("funded", `Owner funded ${money(e.amount)}. Pool ${money(e.pool)}.`);
    case "withdrawn":
      return line("withdrawn", `Owner withdrew ${money(e.amount)} of free money. Pool ${money(e.pool)}.`);
    case "paused":
      return line("other", e.paused ? "Owner paused the board." : "Owner resumed the board.");
    case "period_closed":
      return line("other", `Period ${e.period} closed. Pool ${money(e.pool)}, owed ${money(e.owed)}.`);
    case "period_started":
      return line("other", `Period ${e.period} started.`);
    case "staff_added":
      return line("other", `${e.staff} added to staff.`);
    case "staff_removed":
      return line("other", `${e.staff} removed from staff. Keeps ${money(e.stillOwed)} owed.`);
    default:
      return null;
  }
}

// ------------------------------------------------------------ render

function setTile(id, value) {
  const node = $(id);
  if (state.lastTiles[id] !== undefined && state.lastTiles[id] !== value) {
    const tile = node.closest(".tile");
    tile.classList.remove("flash");
    void tile.offsetWidth;
    tile.classList.add("flash");
  }
  state.lastTiles[id] = value;
  node.textContent = value;
}

function render() {
  const v = view();
  const s = v.stats;
  $("shop-name").textContent = v.name;
  $("shop-terms").textContent =
    `${money(v.reward)} per fast callback · ${money(v.bonus)} per booked job · ${mmss(v.windowSecs)} window`;
  $("clock").textContent = clockOf(v.now);

  setTile("t-missed", String(s.missed));
  setTile("t-recovered", String(s.calledBack));
  $("t-recovered-s").textContent = s.missed ? `${Math.round((100 * s.calledBack) / s.missed)}% of missed` : "reached";
  setTile("t-fast", String(s.withinWindow));
  $("t-fast-s").textContent = `inside ${mmss(v.windowSecs)}`;
  setTile("t-booked", String(s.booked));
  setTile("t-pool", money(s.poolBalance));
  $("t-pool-s").textContent = `owed to techs ${money(s.owed)}`;
  const avg = Number(new FormData($("calc")).get("avgJobValue")) || 0;
  setTile("t-leak", dollars(s.notRecovered * avg));
  $("t-leak-s").textContent = `${s.notRecovered} unrecovered × ${dollars(avg)} job`;

  renderQueue(v);
  renderTechs(v);
  renderLedger(v);
  renderFeed(v);
}

function renderQueue(v) {
  const list = $("queue");
  const open = v.calls.filter((c) => c.status === "Missed" || c.status === "Recovered").slice().reverse();
  list.replaceChildren();
  if (!open.length) {
    list.append(el("li", { class: "empty", text: "No open calls. Every missed call was reached." }));
    return;
  }
  const active = v.staff.filter((l) => l.active);
  const simMode = state.mode === "sim";
  for (const c of open.slice(0, 12)) {
    if (c.status === "Missed") {
      const left = Math.max(0, c.missedAt + v.windowSecs - v.now);
      const pct = Math.round((100 * left) / v.windowSecs);
      const late = left === 0;
      const pick = el("select", { "aria-label": `Tech calling back #${c.id}` }, active.map((l) => el("option", { value: l.staff, text: l.name })));
      const actions = simMode
        ? el(
            "div",
            { class: "qactions" },
            pick,
            el("button", { class: "btn btn-green btn-small", text: "Reached", onclick: () => act(() => simCallback(c.id, pick.value, true)) }),
            el("button", { class: "btn btn-small", text: "Voicemail", onclick: () => act(() => simCallback(c.id, pick.value, false)) }),
          )
        : null;
      list.append(
        el(
          "li",
          { class: late ? "qcard late" : "qcard" },
          el(
            "div",
            { class: "qrow" },
            el("span", { class: "qtitle", text: c.title }),
            el("span", { class: "qtime", text: late ? "NO REWARD" : mmss(left) }),
          ),
          el("div", { class: "bar", "aria-hidden": "true" }, el("i", { style: `width:${pct}%` })),
          el("div", {
            class: "qmeta",
            text: `#${c.id} · missed ${clockOf(c.missedAt)}${c.attempts ? ` · ${c.attempts} tr${c.attempts > 1 ? "ies" : "y"}` : ""}${late ? " · still worth calling back" : ` · ${money(v.reward)} if reached in time`}`,
          }),
          actions,
        ),
      );
    } else {
      list.append(
        el(
          "li",
          { class: "qcard recovered" },
          el(
            "div",
            { class: "qrow" },
            el("span", { class: "qtitle", text: c.title }),
            el("span", { class: "qmeta", text: c.withinWindow ? `FAST +${money(c.reward)}` : "SLOW, NO REWARD" }),
          ),
          el("div", { class: "qmeta", text: `#${c.id} · reached by ${c.staffName}. Book the job to add ${money(v.bonus)}.` }),
          simMode
            ? el("div", { class: "qactions" }, el("button", { class: "btn btn-orange btn-small", text: "Booked job", onclick: () => act(() => simBooked(c.id)) }))
            : null,
        ),
      );
    }
  }
}

function renderTechs(v) {
  const body = $("techs");
  body.replaceChildren();
  const rows = v.staff.slice().sort((a, b) => Number(BigInt(b.earned) - BigInt(a.earned)));
  rows.forEach((l, i) => {
    const owed = BigInt(l.earned) - BigInt(l.paid);
    const nameCell = el(
      "td",
      { class: "name" },
      el("span", { class: "rank", text: String(i + 1) }),
      l.name,
      l.active ? null : " (removed)",
      l.address ? el("a", { class: "addr", href: `${EXPLORER}/account/${l.address}`, target: "_blank", rel: "noopener", text: short(l.address) }) : null,
    );
    const claimBtn =
      state.mode === "sim"
        ? el("button", {
            class: "btn btn-orange btn-small",
            text: "Claim",
            disabled: owed <= 0n,
            onclick: () => act(() => simClaim(l.staff)),
          })
        : null;
    body.append(
      el(
        "tr",
        { class: l.active ? "" : "inactive" },
        nameCell,
        el("td", { class: "num", text: String(l.fastCallbacks) }),
        el("td", { class: "num", text: String(l.bookedJobs) }),
        el("td", { class: "earned", text: money(l.earned) }),
        el("td", { class: "owed", text: money(owed) }),
        el("td", {}, claimBtn),
      ),
    );
  });
}

function renderLedger(v) {
  const s = v.stats;
  $("period-label").textContent = `Period ${s.period}, ${s.periodOpen ? "open" : "closed"}${s.paused ? ", PAUSED" : ""}`;
  const rows = [
    ["Pool left", money(s.poolBalance), true],
    ["Owed to techs", money(s.owed)],
    ["Free (withdrawable once closed)", money(s.freeBalance)],
    ["Funded so far", money(s.funded)],
    ["Paid to techs", money(s.paidOut)],
    ["Withdrawn by owner", money(s.withdrawn)],
    ["Callback tries that missed", String(s.attempts)],
  ];
  $("ledger").replaceChildren(...rows.flatMap(([k, val, big]) => [el("dt", { text: k }), el("dd", { class: big ? "big" : "", text: val })]));
  if (state.mode === "sim") {
    $("pause").textContent = s.paused ? "Resume board" : "Pause board";
    $("close").disabled = !s.periodOpen;
    $("next").disabled = s.periodOpen;
    $("withdraw").disabled = s.periodOpen || s.freeBalance <= 0;
    $("ring").disabled = s.paused || !s.periodOpen;
  }
}

function renderFeed(v) {
  const list = $("feed");
  list.replaceChildren(
    ...v.feed.slice(0, 60).map((f) =>
      el(
        "li",
        { class: `k-${f.kind}` },
        el("time", { text: f.when }),
        el("span", {}, f.text, f.url ? [" ", el("a", { href: f.url, target: "_blank", rel: "noopener", text: "tx ↗" })] : null),
      ),
    ),
  );
}

function renderCalc() {
  const f = Object.fromEntries(new FormData($("calc")));
  const r = sim.leakCalculator(f);
  const tile = (k, v, s, cls = "") => el("div", { class: `tile ${cls}` }, el("span", { class: "k", text: k }), el("span", { class: "v", text: v }), el("span", { class: "s", text: s }));
  $("calc-out").replaceChildren(
    tile("WEEKLY LEAK", dollars(r.weeklyLeak), `${r.lostCalls} calls nobody reached`, "tile-miss"),
    tile("MONTHLY LEAK", dollars(r.monthlyLeak), "weekly × 52 ÷ 12", "tile-leak"),
    tile("YEARLY LEAK", dollars(r.yearlyLeak), "weekly × 52", "tile-leak"),
    tile("RECOVERED / WEEK", dollars(r.recoveredRevenue), `${r.bookedJobs} booked jobs`, "tile-ok"),
    tile("BONUS COST / WEEK", dollars(r.bonusCost), `${r.fast} fast + ${r.bookedJobs} booked`, "tile-pool"),
    tile("NET AFTER BONUS", dollars(r.netAfterBonus), "recovered minus bonuses", "tile-book"),
    el("p", {
      class: "note",
      text: "Estimate only, from the numbers you typed. It assumes every unreached call was a lost job at your average value, which overstates the loss when some callers would have rebooked anyway. The contract's leak() uses the same rule on its own counters.",
    }),
  );
  if (state.board || state.live) render();
}

function renderProof() {
  const box = $("proof");
  const dep = state.live?.dep;
  const cards = [];
  if (dep) {
    cards.push(
      el(
        "div",
        { class: "card" },
        el("h4", { text: "callback-bounty contract, Stellar testnet" }),
        el("p", {}, "Contract: ", el("a", { href: dep.contractUrl || `${EXPLORER}/contract/${dep.contractId}`, target: "_blank", rel: "noopener", text: dep.contractId })),
        el("p", { text: `Wasm sha256: ${dep.wasmSha256}` }),
        el("p", { text: `Token: ${dep.token?.code} (${dep.token?.contractId}), a testnet-only asset worth nothing. Deployed ${dep.deployedAt}.` }),
        el(
          "ol",
          {},
          (dep.transactions || []).map((t) => el("li", {}, el("a", { href: t.url, target: "_blank", rel: "noopener", text: t.label }))),
        ),
      ),
    );
  } else {
    cards.push(
      el(
        "div",
        { class: "card" },
        el("h4", { text: "callback-bounty contract" }),
        el("p", { text: "Testnet contract ID: pending deploy. Run scripts/deploy-and-seed.mjs to deploy a copy and fill this card." }),
        el("p", { text: `Committed release wasm: artifacts/callback_bounty.wasm, sha256 ${WASM_SHA256}.` }),
      ),
    );
  }
  cards.push(
    el(
      "div",
      { class: "card v1" },
      el("h4", { text: "Earlier v1 proof (made by the earlier version of this code)" }),
      el("p", { text: "A SHA-256 hash of a fictional callback log, anchored with a classic ManageData transaction. No Soroban contract in v1." }),
      el("p", {}, "Tx: ", el("a", { href: `${EXPLORER}/tx/${V1_PROOF.txHash}`, target: "_blank", rel: "noopener", text: V1_PROOF.txHash })),
      el("p", { text: `Hash: ${V1_PROOF.hash} · ${V1_PROOF.issuedAt}` }),
    ),
  );
  box.replaceChildren(...cards);
}

// ------------------------------------------------------------ simulation actions

function act(fn) {
  try {
    fn();
    render();
  } catch (err) {
    toast(err instanceof sim.SimError ? `${err.message} (${err.code})` : String(err.message || err));
  }
}

function simCallback(id, who, reached) {
  const r = sim.callback(state.board, id, who, reached, state.now);
  state.board = r.board;
  if (reached) toast(r.reward > 0 ? `${who} earned ${money(r.reward)}` : `${who} reached them, past the window`, r.reward > 0);
}
function simBooked(id) {
  const r = sim.booked(state.board, id, state.now);
  state.board = r.board;
  toast(`Booked. +${money(r.bonus)} bonus`, true);
}
function simClaim(who) {
  const r = sim.claim(state.board, who, state.now);
  state.board = r.board;
  const left = sim.owedTo(state.board, who);
  toast(left > 0 ? `Paid ${money(r.paid)}. Pool short, ${money(left)} still owed.` : `Paid ${money(r.paid)} to ${who}`, left === 0);
}

function wireSim() {
  $("ring").addEventListener("click", () =>
    act(() => {
      state.ringCount += 1;
      const n = state.board.calls.length + 1;
      const reason = RING_REASONS[(n + state.ringCount) % RING_REASONS.length];
      state.board = sim.logMissed(state.board, `fictional call ${pad(n)}: ${reason}`, state.now).board;
    }),
  );
  document.querySelectorAll("[data-skip]").forEach((b) =>
    b.addEventListener("click", () => {
      state.now += Number(b.dataset.skip);
      render();
    }),
  );
  $("autoplay").addEventListener("click", (e) => {
    state.speed = state.speed === 1 ? 30 : 1;
    e.currentTarget.setAttribute("aria-pressed", String(state.speed > 1));
  });
  $("topup").addEventListener("click", () => act(() => (state.board = sim.fund(state.board, 100, state.now))));
  $("pause").addEventListener("click", () => act(() => (state.board = sim.setPaused(state.board, !state.board.paused, state.now))));
  $("close").addEventListener("click", () => act(() => (state.board = sim.closePeriod(state.board, state.now))));
  $("withdraw").addEventListener("click", () =>
    act(() => (state.board = sim.withdraw(state.board, sim.freeBalance(state.board), state.now))),
  );
  $("next").addEventListener("click", () => act(() => (state.board = sim.startPeriod(state.board, state.now))));
  setInterval(() => {
    state.now += state.speed;
    render();
  }, 1000);
}

// ------------------------------------------------------------ live mode

async function loadDeployment() {
  try {
    const res = await fetch("./deployment.json", { cache: "no-store" });
    if (!res.ok) return null;
    const dep = await res.json();
    return typeof dep.contractId === "string" && /^C[A-Z2-7]{55}$/.test(dep.contractId) ? dep : null;
  } catch {
    return null;
  }
}

async function loadSdk() {
  let last;
  for (const url of SDK_SOURCES) {
    try {
      const mod = await import(url);
      const sdk = mod.rpc ? mod : mod.default;
      if (sdk?.rpc?.Server && sdk.scValToNative) return sdk;
    } catch (err) {
      last = err;
    }
  }
  throw last || new Error("Could not load @stellar/stellar-sdk");
}

async function liveReader(dep) {
  const sdk = await loadSdk();
  const server = new sdk.rpc.Server(dep.rpcUrl || DEFAULT_RPC);
  const contract = new sdk.Contract(dep.contractId);
  const u32 = (n) => sdk.nativeToScVal(Number(n), { type: "u32" });
  const read = async (method, ...args) => {
    const source = new sdk.Account(sdk.Keypair.random().publicKey(), "0");
    const tx = new sdk.TransactionBuilder(source, { fee: sdk.BASE_FEE, networkPassphrase: sdk.Networks.TESTNET })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const res = await server.simulateTransaction(tx);
    if (sdk.rpc.Api.isSimulationError(res)) throw new Error(`${method}: ${res.error}`);
    return res.result?.retval ? sdk.scValToNative(res.result.retval) : undefined;
  };
  return async () => {
    const id = u32(dep.boardId ?? 1);
    const [board, stats, staff] = await Promise.all([read("get_board", id), read("stats", id), read("list_staff", id)]);
    const calls = [];
    for (let start = 1; start <= board.missed; start += sim.MAX_PAGE) {
      calls.push(...(await read("list_calls", id, u32(start), u32(sim.MAX_PAGE))));
    }
    return { board, stats, staff, calls };
  };
}

async function startLive(dep) {
  document.body.classList.add("live");
  $("mode-pill").textContent = "LIVE TESTNET";
  $("mode-pill").className = "pill live";
  const banner = $("banner");
  banner.hidden = false;
  banner.className = "banner live";
  banner.textContent = `Live: reading contract ${short(dep.contractId)} on Stellar testnet. Read-only. Demo shop and techs are fictional.`;
  $("queue-hint").textContent = "Open calls on the contract. Updated every 20 seconds.";
  $("feed-hint").textContent = "Every seeded transaction, oldest at the bottom. Links open stellar.expert.";
  const fetchAll = await liveReader(dep);
  const refresh = async () => {
    state.live = { dep, ...(await fetchAll()) };
    render();
  };
  await refresh();
  renderProof();
  setInterval(() => refresh().catch((e) => console.error(e)), LIVE_REFRESH_MS);
  setInterval(() => state.live && render(), 1000);
}

function startSim(note) {
  state.mode = "sim";
  document.body.classList.remove("live");
  $("mode-pill").textContent = "SIMULATION";
  $("mode-pill").className = "pill sim";
  const banner = $("banner");
  banner.hidden = false;
  banner.className = note ? "banner error" : "banner";
  banner.textContent = note || "Not deployed yet. Simulation mode with fictional data. The rules match the Soroban contract.";
  const day = sim.demoDay();
  state.board = day.board;
  state.now = day.now;
  wireSim();
  renderProof();
  render();
}

async function boot() {
  $("calc").addEventListener("input", renderCalc);
  renderCalc();
  const dep = await loadDeployment();
  if (!dep) return startSim();
  state.mode = "live";
  try {
    await startLive(dep);
  } catch (err) {
    console.error(err);
    state.live = null;
    startSim(`Could not read the testnet contract (${err.message}). Showing the simulation with fictional data instead.`);
  }
}

boot();
