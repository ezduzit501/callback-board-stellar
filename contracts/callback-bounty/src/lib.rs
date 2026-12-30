//! # Callback Bounty
//!
//! A missed-call recovery bonus pool for home-service shops (plumbers, HVAC,
//! roofers) on Stellar.
//!
//! An owner opens a *board*: the token it pays in, a reward for every fast
//! callback, a bonus for every callback that books a job, a callback window in
//! seconds, and a *dispatcher* key (the phone system or the office manager)
//! that attests calls. The owner funds the pool by moving tokens into this
//! contract. The contract holds the funds.
//!
//! * The dispatcher logs each missed call as a 32-byte hash (`log_missed`).
//!   No phone number or name goes on chain.
//! * The dispatcher records the callback (`callback`). If the customer was
//!   reached within the window, the tech earns the reward. A call that was not
//!   reached stays open for another try.
//! * The dispatcher marks a recovered call as booked (`booked`). The tech who
//!   made the callback earns the job bonus.
//! * Each call pays at most one reward and one bonus.
//! * Staff pull their own pay with `claim`. If the pool is short, the contract
//!   pays what it holds and keeps the rest owed. Balances never go negative.
//! * The owner can withdraw only money that nobody is owed, and only after
//!   closing the period.
//!
//! Board, call and staff entries live in persistent storage with TTL bumps on
//! every touch. Counters live in instance storage.
#![no_std]
// `create_board` takes the full board terms as plain arguments so callers
// (CLI, scripts) need no struct encoding. Clippy counts `env` as one of them.
#![allow(clippy::too_many_arguments)]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String, Vec,
};

const TTL_EXTEND_TO: u32 = 500_000;
const TTL_THRESHOLD: u32 = 100_000;
/// Largest page returned by `list_calls`.
pub const MAX_PAGE: u32 = 25;
/// Most staff a board can ever list (active and removed).
pub const MAX_STAFF: u32 = 40;
/// Shortest allowed callback window: one minute.
pub const MIN_WINDOW: u64 = 60;
/// Longest allowed callback window: one day.
pub const MAX_WINDOW: u64 = 86_400;
/// Longest board name in bytes.
pub const MAX_NAME_LEN: u32 = 64;

// ---------------------------------------------------------------- types

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CallStatus {
    /// Logged as missed. Nobody has reached the customer yet.
    Missed,
    /// A tech reached the customer.
    Recovered,
    /// The recovered call turned into a booked job. Final.
    Booked,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Board {
    pub id: u32,
    pub owner: Address,
    pub dispatcher: Address,
    pub token: Address,
    pub name: String,
    /// Paid for each callback that reaches the customer within the window.
    pub reward: i128,
    /// Paid on top when a recovered call books a job.
    pub bonus: i128,
    pub window_secs: u64,
    pub paused: bool,
    pub period: u32,
    pub period_open: bool,
    pub period_started_at: u64,
    pub last_missed_at: u64,
    pub created_at: u64,
    /// Tokens this board holds in the contract right now.
    pub pool: i128,
    /// Earned by staff and not yet paid.
    pub owed: i128,
    pub funded: i128,
    pub accrued: i128,
    pub paid_out: i128,
    pub withdrawn: i128,
    pub missed: u32,
    pub attempts: u32,
    pub called_back: u32,
    pub within_window: u32,
    pub booked: u32,
    pub staff_count: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Call {
    pub id: u32,
    pub board_id: u32,
    /// SHA-256 of the call record kept off chain (caller ID, time, line).
    pub call_hash: BytesN<32>,
    pub period: u32,
    pub missed_at: u64,
    /// Callback tries that did not reach the customer.
    pub attempts: u32,
    pub status: CallStatus,
    pub staff: Option<Address>,
    pub called_back_at: u64,
    pub within_window: bool,
    pub reward: i128,
    pub bonus: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StaffLedger {
    pub staff: Address,
    pub active: bool,
    pub earned: i128,
    pub paid: i128,
    pub fast_callbacks: u32,
    pub booked_jobs: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stats {
    pub period: u32,
    pub period_open: bool,
    pub paused: bool,
    pub missed: u32,
    pub attempts: u32,
    pub called_back: u32,
    pub within_window: u32,
    pub booked: u32,
    pub not_recovered: u32,
    pub accrued: i128,
    pub paid_out: i128,
    pub owed: i128,
    pub pool_balance: i128,
    /// Pool money nobody is owed. Only this part can be withdrawn.
    pub free_balance: i128,
    pub funded: i128,
    pub withdrawn: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BoardNotFound = 1,
    CallNotFound = 2,
    NotStaff = 3,
    Paused = 4,
    PeriodClosed = 5,
    PeriodOpen = 6,
    InvalidAmount = 7,
    InvalidConfig = 8,
    AlreadyRecovered = 9,
    AlreadyBooked = 10,
    NotRecovered = 11,
    DuplicateCall = 12,
    NothingToClaim = 13,
    PoolEmpty = 14,
    InsufficientFree = 15,
    WindowStillOpen = 16,
    Overflow = 17,
    AlreadyStaff = 18,
    StaffLimit = 19,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance: number of boards (last board id).
    BoardCount,
    /// Instance: number of calls across all boards (last call id).
    CallCount,
    /// Persistent: board by id.
    Board(u32),
    /// Persistent: call by global id.
    Call(u32),
    /// Persistent: call id for a call hash on a board (blocks double logging).
    CallHash(u32, BytesN<32>),
    /// Persistent: the n-th call (1-based) logged on a board.
    BoardCall(u32, u32),
    /// Persistent: staff ledger on a board.
    Staff(u32, Address),
    /// Persistent: every address ever added as staff on a board.
    StaffList(u32),
}

// ---------------------------------------------------------------- events

/// Topics: `["board_created", board_id]`.
#[contractevent(topics = ["board_created"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BoardCreatedEvent {
    #[topic]
    pub board_id: u32,
    pub owner: Address,
    pub dispatcher: Address,
    pub token: Address,
    pub reward: i128,
    pub bonus: i128,
    pub window_secs: u64,
}

/// Topics: `["funded", board_id]`.
#[contractevent(topics = ["funded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FundedEvent {
    #[topic]
    pub board_id: u32,
    pub amount: i128,
    pub pool: i128,
}

/// Topics: `["staff_added", board_id, staff]`.
#[contractevent(topics = ["staff_added"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StaffAddedEvent {
    #[topic]
    pub board_id: u32,
    #[topic]
    pub staff: Address,
}

/// Topics: `["staff_removed", board_id, staff]`.
#[contractevent(topics = ["staff_removed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StaffRemovedEvent {
    #[topic]
    pub board_id: u32,
    #[topic]
    pub staff: Address,
    pub still_owed: i128,
}

/// Topics: `["dispatcher_set", board_id]`.
#[contractevent(topics = ["dispatcher_set"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DispatcherSetEvent {
    #[topic]
    pub board_id: u32,
    pub dispatcher: Address,
}

/// Topics: `["paused", board_id]`.
#[contractevent(topics = ["paused"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PausedEvent {
    #[topic]
    pub board_id: u32,
    pub paused: bool,
}

/// Topics: `["missed", board_id]`.
#[contractevent(topics = ["missed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MissedEvent {
    #[topic]
    pub board_id: u32,
    pub call_id: u32,
    pub call_hash: BytesN<32>,
    pub missed_at: u64,
}

/// Topics: `["attempt", board_id, staff]`. A callback try that did not reach
/// the customer.
#[contractevent(topics = ["attempt"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttemptEvent {
    #[topic]
    pub board_id: u32,
    #[topic]
    pub staff: Address,
    pub call_id: u32,
    pub attempts: u32,
}

/// Topics: `["recovered", board_id, staff]`.
#[contractevent(topics = ["recovered"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveredEvent {
    #[topic]
    pub board_id: u32,
    #[topic]
    pub staff: Address,
    pub call_id: u32,
    pub seconds_to_callback: u64,
    pub within_window: bool,
    pub reward: i128,
}

/// Topics: `["booked", board_id, staff]`.
#[contractevent(topics = ["booked"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookedEvent {
    #[topic]
    pub board_id: u32,
    #[topic]
    pub staff: Address,
    pub call_id: u32,
    pub bonus: i128,
}

/// Topics: `["claimed", board_id, staff]`.
#[contractevent(topics = ["claimed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimedEvent {
    #[topic]
    pub board_id: u32,
    #[topic]
    pub staff: Address,
    pub amount: i128,
    pub still_owed: i128,
    pub pool: i128,
}

/// Topics: `["period_closed", board_id]`.
#[contractevent(topics = ["period_closed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PeriodClosedEvent {
    #[topic]
    pub board_id: u32,
    pub period: u32,
    pub closed_at: u64,
    pub pool: i128,
    pub owed: i128,
}

/// Topics: `["period_started", board_id]`.
#[contractevent(topics = ["period_started"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PeriodStartedEvent {
    #[topic]
    pub board_id: u32,
    pub period: u32,
    pub started_at: u64,
}

/// Topics: `["withdrawn", board_id]`.
#[contractevent(topics = ["withdrawn"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawnEvent {
    #[topic]
    pub board_id: u32,
    pub amount: i128,
    pub pool: i128,
}

// ---------------------------------------------------------------- helpers

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
    env.storage().persistent().set(key, value);
    bump(env, key);
}

fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::Overflow)
}

fn sub(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_sub(b).ok_or(Error::Overflow)
}

fn inc(a: u32) -> Result<u32, Error> {
    a.checked_add(1).ok_or(Error::Overflow)
}

fn next_id(env: &Env, key: &DataKey) -> Result<u32, Error> {
    let id = inc(env.storage().instance().get::<_, u32>(key).unwrap_or(0))?;
    env.storage().instance().set(key, &id);
    bump_instance(env);
    Ok(id)
}

fn load_board(env: &Env, id: u32) -> Result<Board, Error> {
    let key = DataKey::Board(id);
    let board: Board = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::BoardNotFound)?;
    bump(env, &key);
    Ok(board)
}

fn save_board(env: &Env, board: &Board) {
    put(env, &DataKey::Board(board.id), board);
    bump_instance(env);
}

fn load_call(env: &Env, id: u32) -> Result<Call, Error> {
    let key = DataKey::Call(id);
    let call: Call = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::CallNotFound)?;
    bump(env, &key);
    Ok(call)
}

fn load_staff(env: &Env, board_id: u32, staff: &Address) -> Option<StaffLedger> {
    let key = DataKey::Staff(board_id, staff.clone());
    let ledger: Option<StaffLedger> = env.storage().persistent().get(&key);
    if ledger.is_some() {
        bump(env, &key);
    }
    ledger
}

fn save_staff(env: &Env, board_id: u32, ledger: &StaffLedger) {
    put(env, &DataKey::Staff(board_id, ledger.staff.clone()), ledger);
}

fn staff_list(env: &Env, board_id: u32) -> Vec<Address> {
    let key = DataKey::StaffList(board_id);
    match env.storage().persistent().get::<_, Vec<Address>>(&key) {
        Some(list) => {
            bump(env, &key);
            list
        }
        None => Vec::new(env),
    }
}

fn free_balance(board: &Board) -> i128 {
    if board.pool > board.owed {
        board.pool - board.owed
    } else {
        0
    }
}

/// Board for a dispatcher action: dispatcher signs and the board is live.
fn dispatcher_board(env: &Env, board_id: u32) -> Result<Board, Error> {
    let board = load_board(env, board_id)?;
    board.dispatcher.require_auth();
    if board.paused {
        return Err(Error::Paused);
    }
    Ok(board)
}

/// Board for an owner action: owner signs.
fn owner_board(env: &Env, board_id: u32) -> Result<Board, Error> {
    let board = load_board(env, board_id)?;
    board.owner.require_auth();
    Ok(board)
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct CallbackBounty;

#[contractimpl]
impl CallbackBounty {
    // ------------------------------------------------------------ owner

    /// Opens a board and returns its id (ids start at 1). Period 1 starts open.
    /// `reward` must be above zero, `bonus` zero or above, `window_secs`
    /// between 60 and 86400, `name` at most 64 bytes.
    pub fn create_board(
        env: Env,
        owner: Address,
        dispatcher: Address,
        token: Address,
        name: String,
        reward: i128,
        bonus: i128,
        window_secs: u64,
    ) -> Result<u32, Error> {
        owner.require_auth();
        if reward <= 0 || bonus < 0 {
            return Err(Error::InvalidAmount);
        }
        if !(MIN_WINDOW..=MAX_WINDOW).contains(&window_secs)
            || name.is_empty()
            || name.len() > MAX_NAME_LEN
        {
            return Err(Error::InvalidConfig);
        }
        let id = next_id(&env, &DataKey::BoardCount)?;
        let now = env.ledger().timestamp();
        let board = Board {
            id,
            owner: owner.clone(),
            dispatcher: dispatcher.clone(),
            token: token.clone(),
            name,
            reward,
            bonus,
            window_secs,
            paused: false,
            period: 1,
            period_open: true,
            period_started_at: now,
            last_missed_at: 0,
            created_at: now,
            pool: 0,
            owed: 0,
            funded: 0,
            accrued: 0,
            paid_out: 0,
            withdrawn: 0,
            missed: 0,
            attempts: 0,
            called_back: 0,
            within_window: 0,
            booked: 0,
            staff_count: 0,
        };
        save_board(&env, &board);
        BoardCreatedEvent {
            board_id: id,
            owner,
            dispatcher,
            token,
            reward,
            bonus,
            window_secs,
        }
        .publish(&env);
        Ok(id)
    }

    /// Owner moves `amount` of the board token into the pool. Works any time,
    /// so it doubles as a top-up. Returns the new pool balance.
    pub fn fund(env: Env, board_id: u32, amount: i128) -> Result<i128, Error> {
        let mut board = owner_board(&env, board_id)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        board.pool = add(board.pool, amount)?;
        board.funded = add(board.funded, amount)?;
        token::Client::new(&env, &board.token).transfer(
            &board.owner,
            env.current_contract_address(),
            &amount,
        );
        save_board(&env, &board);
        FundedEvent {
            board_id,
            amount,
            pool: board.pool,
        }
        .publish(&env);
        Ok(board.pool)
    }

    /// Owner adds a tech to the staff list. A removed tech can be added back.
    pub fn add_staff(env: Env, board_id: u32, staff: Address) -> Result<(), Error> {
        let mut board = owner_board(&env, board_id)?;
        let ledger = match load_staff(&env, board_id, &staff) {
            Some(l) if l.active => return Err(Error::AlreadyStaff),
            Some(mut l) => {
                l.active = true;
                l
            }
            None => {
                let mut list = staff_list(&env, board_id);
                if list.len() >= MAX_STAFF {
                    return Err(Error::StaffLimit);
                }
                list.push_back(staff.clone());
                put(&env, &DataKey::StaffList(board_id), &list);
                StaffLedger {
                    staff: staff.clone(),
                    active: true,
                    earned: 0,
                    paid: 0,
                    fast_callbacks: 0,
                    booked_jobs: 0,
                }
            }
        };
        save_staff(&env, board_id, &ledger);
        board.staff_count = inc(board.staff_count)?;
        save_board(&env, &board);
        StaffAddedEvent { board_id, staff }.publish(&env);
        Ok(())
    }

    /// Owner removes a tech. They take no new callbacks but keep what they
    /// are owed and can still claim it.
    pub fn remove_staff(env: Env, board_id: u32, staff: Address) -> Result<(), Error> {
        let mut board = owner_board(&env, board_id)?;
        let mut ledger = match load_staff(&env, board_id, &staff) {
            Some(l) if l.active => l,
            _ => return Err(Error::NotStaff),
        };
        ledger.active = false;
        save_staff(&env, board_id, &ledger);
        board.staff_count = board.staff_count.saturating_sub(1);
        save_board(&env, &board);
        StaffRemovedEvent {
            board_id,
            staff,
            still_owed: sub(ledger.earned, ledger.paid)?,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner rotates the dispatcher key (new phone system, lost device).
    pub fn set_dispatcher(env: Env, board_id: u32, dispatcher: Address) -> Result<(), Error> {
        let mut board = owner_board(&env, board_id)?;
        board.dispatcher = dispatcher.clone();
        save_board(&env, &board);
        DispatcherSetEvent {
            board_id,
            dispatcher,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner pauses or resumes the board. A paused board takes no dispatcher
    /// actions. Staff can still claim what they already earned.
    pub fn set_paused(env: Env, board_id: u32, paused: bool) -> Result<(), Error> {
        let mut board = owner_board(&env, board_id)?;
        board.paused = paused;
        save_board(&env, &board);
        PausedEvent { board_id, paused }.publish(&env);
        Ok(())
    }

    /// Owner closes the current period. New missed calls are refused until
    /// `start_period`. Fails while the last missed call can still earn a fast
    /// callback reward, so staff are never cut off mid-window.
    pub fn close_period(env: Env, board_id: u32) -> Result<(), Error> {
        let mut board = owner_board(&env, board_id)?;
        if !board.period_open {
            return Err(Error::PeriodClosed);
        }
        let now = env.ledger().timestamp();
        if board.missed > 0 && now <= board.last_missed_at.saturating_add(board.window_secs) {
            return Err(Error::WindowStillOpen);
        }
        board.period_open = false;
        save_board(&env, &board);
        PeriodClosedEvent {
            board_id,
            period: board.period,
            closed_at: now,
            pool: board.pool,
            owed: board.owed,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner opens the next period. Returns the new period number.
    pub fn start_period(env: Env, board_id: u32) -> Result<u32, Error> {
        let mut board = owner_board(&env, board_id)?;
        if board.period_open {
            return Err(Error::PeriodOpen);
        }
        board.period = inc(board.period)?;
        board.period_open = true;
        board.period_started_at = env.ledger().timestamp();
        save_board(&env, &board);
        PeriodStartedEvent {
            board_id,
            period: board.period,
            started_at: board.period_started_at,
        }
        .publish(&env);
        Ok(board.period)
    }

    /// Owner takes back unused pool money while the period is closed. Only the
    /// part nobody is owed can leave. Returns the new pool balance.
    pub fn withdraw(env: Env, board_id: u32, amount: i128) -> Result<i128, Error> {
        let mut board = owner_board(&env, board_id)?;
        if board.period_open {
            return Err(Error::PeriodOpen);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > free_balance(&board) {
            return Err(Error::InsufficientFree);
        }
        board.pool = sub(board.pool, amount)?;
        board.withdrawn = add(board.withdrawn, amount)?;
        save_board(&env, &board);
        token::Client::new(&env, &board.token).transfer(
            &env.current_contract_address(),
            &board.owner,
            &amount,
        );
        WithdrawnEvent {
            board_id,
            amount,
            pool: board.pool,
        }
        .publish(&env);
        Ok(board.pool)
    }

    // ------------------------------------------------------------ dispatcher

    /// Dispatcher logs a missed call by the hash of its off-chain record.
    /// Uses the ledger time as the missed time. Returns the call id.
    pub fn log_missed(env: Env, board_id: u32, call_hash: BytesN<32>) -> Result<u32, Error> {
        let mut board = dispatcher_board(&env, board_id)?;
        if !board.period_open {
            return Err(Error::PeriodClosed);
        }
        let hash_key = DataKey::CallHash(board_id, call_hash.clone());
        if env.storage().persistent().has(&hash_key) {
            return Err(Error::DuplicateCall);
        }
        let call_id = next_id(&env, &DataKey::CallCount)?;
        let now = env.ledger().timestamp();
        board.missed = inc(board.missed)?;
        board.last_missed_at = now;

        let call = Call {
            id: call_id,
            board_id,
            call_hash: call_hash.clone(),
            period: board.period,
            missed_at: now,
            attempts: 0,
            status: CallStatus::Missed,
            staff: None,
            called_back_at: 0,
            within_window: false,
            reward: 0,
            bonus: 0,
        };
        put(&env, &DataKey::Call(call_id), &call);
        put(&env, &hash_key, &call_id);
        put(&env, &DataKey::BoardCall(board_id, board.missed), &call_id);
        save_board(&env, &board);

        MissedEvent {
            board_id,
            call_id,
            call_hash,
            missed_at: now,
        }
        .publish(&env);
        Ok(call_id)
    }

    /// Dispatcher records a callback by `staff`. If `reached` is false the try
    /// is counted and the call stays open. If `reached` is true the call is
    /// recovered, and a callback within the window earns the reward. Returns
    /// the reward earned (0 for a miss or a slow callback).
    pub fn callback(env: Env, call_id: u32, staff: Address, reached: bool) -> Result<i128, Error> {
        let mut call = load_call(&env, call_id)?;
        let mut board = dispatcher_board(&env, call.board_id)?;
        if call.status != CallStatus::Missed {
            return Err(Error::AlreadyRecovered);
        }
        let mut ledger = match load_staff(&env, board.id, &staff) {
            Some(l) if l.active => l,
            _ => return Err(Error::NotStaff),
        };

        if !reached {
            call.attempts = inc(call.attempts)?;
            board.attempts = inc(board.attempts)?;
            put(&env, &DataKey::Call(call_id), &call);
            save_board(&env, &board);
            AttemptEvent {
                board_id: board.id,
                staff,
                call_id,
                attempts: call.attempts,
            }
            .publish(&env);
            return Ok(0);
        }

        let now = env.ledger().timestamp();
        let elapsed = now.saturating_sub(call.missed_at);
        let fast = elapsed <= board.window_secs;
        let reward = if fast { board.reward } else { 0 };

        call.status = CallStatus::Recovered;
        call.staff = Some(staff.clone());
        call.called_back_at = now;
        call.within_window = fast;
        call.reward = reward;

        board.called_back = inc(board.called_back)?;
        if fast {
            board.within_window = inc(board.within_window)?;
            board.accrued = add(board.accrued, reward)?;
            board.owed = add(board.owed, reward)?;
            ledger.earned = add(ledger.earned, reward)?;
            ledger.fast_callbacks = inc(ledger.fast_callbacks)?;
            save_staff(&env, board.id, &ledger);
        }
        put(&env, &DataKey::Call(call_id), &call);
        save_board(&env, &board);

        RecoveredEvent {
            board_id: board.id,
            staff,
            call_id,
            seconds_to_callback: elapsed,
            within_window: fast,
            reward,
        }
        .publish(&env);
        Ok(reward)
    }

    /// Dispatcher marks a recovered call as a booked job. The tech who made
    /// the callback earns the job bonus. Returns the bonus.
    pub fn booked(env: Env, call_id: u32) -> Result<i128, Error> {
        let mut call = load_call(&env, call_id)?;
        let mut board = dispatcher_board(&env, call.board_id)?;
        let staff = match call.status {
            CallStatus::Missed => return Err(Error::NotRecovered),
            CallStatus::Booked => return Err(Error::AlreadyBooked),
            CallStatus::Recovered => call.staff.clone().ok_or(Error::NotRecovered)?,
        };
        let mut ledger = load_staff(&env, board.id, &staff).ok_or(Error::NotStaff)?;
        let bonus = board.bonus;

        call.status = CallStatus::Booked;
        call.bonus = bonus;
        board.booked = inc(board.booked)?;
        board.accrued = add(board.accrued, bonus)?;
        board.owed = add(board.owed, bonus)?;
        ledger.earned = add(ledger.earned, bonus)?;
        ledger.booked_jobs = inc(ledger.booked_jobs)?;

        save_staff(&env, board.id, &ledger);
        put(&env, &DataKey::Call(call_id), &call);
        save_board(&env, &board);

        BookedEvent {
            board_id: board.id,
            staff,
            call_id,
            bonus,
        }
        .publish(&env);
        Ok(bonus)
    }

    // ------------------------------------------------------------ staff

    /// Staff pull what they are owed. Pays the full amount if the pool can
    /// cover it, otherwise everything in the pool, and keeps the rest owed.
    /// Works while paused and for removed staff. Returns the amount paid.
    pub fn claim(env: Env, board_id: u32, staff: Address) -> Result<i128, Error> {
        staff.require_auth();
        let mut board = load_board(&env, board_id)?;
        let mut ledger = load_staff(&env, board_id, &staff).ok_or(Error::NotStaff)?;
        let owed = sub(ledger.earned, ledger.paid)?;
        if owed <= 0 {
            return Err(Error::NothingToClaim);
        }
        let pay = if owed < board.pool { owed } else { board.pool };
        if pay <= 0 {
            return Err(Error::PoolEmpty);
        }
        ledger.paid = add(ledger.paid, pay)?;
        board.pool = sub(board.pool, pay)?;
        board.owed = sub(board.owed, pay)?;
        board.paid_out = add(board.paid_out, pay)?;
        save_staff(&env, board_id, &ledger);
        save_board(&env, &board);

        token::Client::new(&env, &board.token).transfer(
            &env.current_contract_address(),
            &staff,
            &pay,
        );
        ClaimedEvent {
            board_id,
            staff,
            amount: pay,
            still_owed: sub(owed, pay)?,
            pool: board.pool,
        }
        .publish(&env);
        Ok(pay)
    }

    // ------------------------------------------------------------ reads

    pub fn get_board(env: Env, board_id: u32) -> Result<Board, Error> {
        load_board(&env, board_id)
    }

    pub fn get_call(env: Env, call_id: u32) -> Result<Call, Error> {
        load_call(&env, call_id)
    }

    /// Counters and money for one board.
    pub fn stats(env: Env, board_id: u32) -> Result<Stats, Error> {
        let b = load_board(&env, board_id)?;
        Ok(Stats {
            period: b.period,
            period_open: b.period_open,
            paused: b.paused,
            missed: b.missed,
            attempts: b.attempts,
            called_back: b.called_back,
            within_window: b.within_window,
            booked: b.booked,
            not_recovered: b.missed.saturating_sub(b.called_back),
            accrued: b.accrued,
            paid_out: b.paid_out,
            owed: b.owed,
            pool_balance: b.pool,
            free_balance: free_balance(&b),
            funded: b.funded,
            withdrawn: b.withdrawn,
        })
    }

    /// Leak estimate: missed calls nobody reached, times the average job
    /// value the owner supplies. Pure math on the board counters. It is an
    /// estimate, not a measured loss: not every missed call was a lost job.
    pub fn leak(env: Env, board_id: u32, avg_job_value: i128) -> Result<i128, Error> {
        if avg_job_value < 0 {
            return Err(Error::InvalidAmount);
        }
        let b = load_board(&env, board_id)?;
        let lost = b.missed.saturating_sub(b.called_back) as i128;
        lost.checked_mul(avg_job_value).ok_or(Error::Overflow)
    }

    /// Ledger for one tech on one board.
    pub fn staff_of(env: Env, board_id: u32, staff: Address) -> Result<StaffLedger, Error> {
        load_board(&env, board_id)?;
        load_staff(&env, board_id, &staff).ok_or(Error::NotStaff)
    }

    /// What a tech is owed right now (0 if not on the board).
    pub fn owed_to(env: Env, board_id: u32, staff: Address) -> i128 {
        match load_staff(&env, board_id, &staff) {
            Some(l) => l.earned.saturating_sub(l.paid),
            None => 0,
        }
    }

    /// Every tech ever added to the board, active or removed (at most 40).
    pub fn list_staff(env: Env, board_id: u32) -> Result<Vec<StaffLedger>, Error> {
        load_board(&env, board_id)?;
        let mut out = Vec::new(&env);
        for addr in staff_list(&env, board_id).iter() {
            if let Some(l) = load_staff(&env, board_id, &addr) {
                out.push_back(l);
            }
        }
        Ok(out)
    }

    /// Calls on a board in logging order, up to `limit` (capped at 25)
    /// starting at 1-based position `start` (0 is read as 1).
    pub fn list_calls(env: Env, board_id: u32, start: u32, limit: u32) -> Result<Vec<Call>, Error> {
        let board = load_board(&env, board_id)?;
        let mut out = Vec::new(&env);
        let mut n = start.max(1);
        let end = n.saturating_add(limit.min(MAX_PAGE));
        while n < end && n <= board.missed {
            let key = DataKey::BoardCall(board_id, n);
            if let Some(call_id) = env.storage().persistent().get::<_, u32>(&key) {
                bump(&env, &key);
                if let Ok(call) = load_call(&env, call_id) {
                    out.push_back(call);
                }
            }
            n += 1;
        }
        Ok(out)
    }

    /// Number of boards (also the highest board id).
    pub fn board_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, u32>(&DataKey::BoardCount)
            .unwrap_or(0)
    }

    /// Number of calls across all boards (also the highest call id).
    pub fn call_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, u32>(&DataKey::CallCount)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
