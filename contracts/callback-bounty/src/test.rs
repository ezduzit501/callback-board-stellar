#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal, String, Symbol,
};

const START: u64 = 1_700_000_000;
const WINDOW: u64 = 900; // 15 minutes
const REWARD: i128 = 25;
const BONUS: i128 = 75;

struct Setup<'a> {
    env: Env,
    client: CallbackBountyClient<'a>,
    token: TokenClient<'a>,
    contract: Address,
    owner: Address,
    dispatcher: Address,
    rosa: Address,
    dev: Address,
    board: u32,
}

fn new_token<'a>(env: &Env) -> (TokenClient<'a>, StellarAssetClient<'a>) {
    let admin = Address::generate(env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    (
        TokenClient::new(env, &sac.address()),
        StellarAssetClient::new(env, &sac.address()),
    )
}

/// Fictional shop: owner, office dispatcher, two techs (Rosa and Dev).
/// Board 1 created, both techs added, owner holds 10_000 tokens unfunded.
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let (token, token_admin) = new_token(&env);
    let contract = env.register(CallbackBounty, ());
    let client = CallbackBountyClient::new(&env, &contract);

    let owner = Address::generate(&env);
    let dispatcher = Address::generate(&env);
    let rosa = Address::generate(&env);
    let dev = Address::generate(&env);
    token_admin.mint(&owner, &10_000);

    let board = client.create_board(
        &owner,
        &dispatcher,
        &token.address,
        &String::from_str(&env, "Fictional Ridge Plumbing"),
        &REWARD,
        &BONUS,
        &WINDOW,
    );
    client.add_staff(&board, &rosa);
    client.add_staff(&board, &dev);

    Setup {
        env,
        client,
        token,
        contract,
        owner,
        dispatcher,
        rosa,
        dev,
        board,
    }
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

fn advance(env: &Env, secs: u64) {
    let t = env.ledger().timestamp();
    env.ledger().set_timestamp(t + secs);
}

fn name(env: &Env) -> String {
    String::from_str(env, "Fictional Shop")
}

// ------------------------------------------------------------ config

#[test]
fn create_board_stores_config() {
    let s = setup();
    let b = s.client.get_board(&s.board);
    assert_eq!(s.board, 1);
    assert_eq!(s.client.board_count(), 1);
    assert_eq!(b.owner, s.owner);
    assert_eq!(b.dispatcher, s.dispatcher);
    assert_eq!(b.token, s.token.address);
    assert_eq!(b.reward, REWARD);
    assert_eq!(b.bonus, BONUS);
    assert_eq!(b.window_secs, WINDOW);
    assert_eq!(b.period, 1);
    assert!(b.period_open);
    assert!(!b.paused);
    assert_eq!(b.staff_count, 2);
    assert_eq!(b.created_at, START);
    assert_eq!(s.client.list_staff(&s.board).len(), 2);
}

#[test]
fn create_board_rejects_bad_config() {
    let s = setup();
    let e = &s.env;
    let t = &s.token.address;
    let mk = |reward: i128, bonus: i128, window: u64, n: &String| {
        s.client
            .try_create_board(&s.owner, &s.dispatcher, t, n, &reward, &bonus, &window)
    };
    assert_eq!(mk(0, 10, WINDOW, &name(e)), Err(Ok(Error::InvalidAmount)));
    assert_eq!(mk(-5, 10, WINDOW, &name(e)), Err(Ok(Error::InvalidAmount)));
    assert_eq!(mk(10, -1, WINDOW, &name(e)), Err(Ok(Error::InvalidAmount)));
    assert_eq!(mk(10, 0, 59, &name(e)), Err(Ok(Error::InvalidConfig)));
    assert_eq!(mk(10, 0, 86_401, &name(e)), Err(Ok(Error::InvalidConfig)));
    assert_eq!(
        mk(10, 0, WINDOW, &String::from_str(e, "")),
        Err(Ok(Error::InvalidConfig))
    );
    let long = String::from_str(e, &"x".repeat(65));
    assert_eq!(mk(10, 0, WINDOW, &long), Err(Ok(Error::InvalidConfig)));
    // Edge values are fine. A zero bonus is allowed.
    assert_eq!(mk(1, 0, 60, &name(e)), Ok(Ok(2)));
    assert_eq!(mk(1, 0, 86_400, &name(e)), Ok(Ok(3)));
}

// ------------------------------------------------------------ money in

#[test]
fn fund_and_top_up_move_tokens_into_contract() {
    let s = setup();
    assert_eq!(s.client.fund(&s.board, &1_000), 1_000);
    assert_eq!(s.client.fund(&s.board, &250), 1_250);
    assert_eq!(s.token.balance(&s.contract), 1_250);
    assert_eq!(s.token.balance(&s.owner), 8_750);
    let st = s.client.stats(&s.board);
    assert_eq!(st.pool_balance, 1_250);
    assert_eq!(st.funded, 1_250);
    assert_eq!(st.free_balance, 1_250);

    assert_eq!(
        s.client.try_fund(&s.board, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.client.try_fund(&s.board, &-1),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(s.client.try_fund(&99, &10), Err(Ok(Error::BoardNotFound)));
}

// ------------------------------------------------------------ accrual

#[test]
fn fast_callback_accrues_reward() {
    let s = setup();
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    assert_eq!(call, 1);
    advance(&s.env, WINDOW); // exactly on the edge still counts
    assert_eq!(s.client.callback(&call, &s.rosa, &true), REWARD);

    let c = s.client.get_call(&call);
    assert_eq!(c.status, CallStatus::Recovered);
    assert_eq!(c.staff, Some(s.rosa.clone()));
    assert!(c.within_window);
    assert_eq!(c.reward, REWARD);
    assert_eq!(c.called_back_at, START + WINDOW);

    let l = s.client.staff_of(&s.board, &s.rosa);
    assert_eq!(l.earned, REWARD);
    assert_eq!(l.fast_callbacks, 1);
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), REWARD);
    let st = s.client.stats(&s.board);
    assert_eq!(st.missed, 1);
    assert_eq!(st.called_back, 1);
    assert_eq!(st.within_window, 1);
    assert_eq!(st.owed, REWARD);
    assert_eq!(st.accrued, REWARD);
}

#[test]
fn slow_callback_is_counted_but_not_paid() {
    let s = setup();
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    advance(&s.env, WINDOW + 1);
    assert_eq!(s.client.callback(&call, &s.dev, &true), 0);
    let c = s.client.get_call(&call);
    assert_eq!(c.status, CallStatus::Recovered);
    assert!(!c.within_window);
    assert_eq!(c.reward, 0);
    let st = s.client.stats(&s.board);
    assert_eq!(st.called_back, 1);
    assert_eq!(st.within_window, 0);
    assert_eq!(st.owed, 0);
    assert_eq!(s.client.owed_to(&s.board, &s.dev), 0);
    // A slow callback can still book a job, and the bonus is paid.
    assert_eq!(s.client.booked(&call), BONUS);
    assert_eq!(s.client.owed_to(&s.board, &s.dev), BONUS);
}

#[test]
fn unreached_try_keeps_call_open_for_another_tech() {
    let s = setup();
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    advance(&s.env, 120);
    assert_eq!(s.client.callback(&call, &s.dev, &false), 0);
    advance(&s.env, 120);
    assert_eq!(s.client.callback(&call, &s.dev, &false), 0);
    let c = s.client.get_call(&call);
    assert_eq!(c.status, CallStatus::Missed);
    assert_eq!(c.attempts, 2);
    assert_eq!(c.staff, None);

    advance(&s.env, 60);
    assert_eq!(s.client.callback(&call, &s.rosa, &true), REWARD);
    let st = s.client.stats(&s.board);
    assert_eq!(st.attempts, 2);
    assert_eq!(st.called_back, 1);
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), REWARD);
    assert_eq!(s.client.owed_to(&s.board, &s.dev), 0);
}

#[test]
fn each_call_pays_one_reward_and_one_bonus() {
    let s = setup();
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.client.callback(&call, &s.rosa, &true);
    assert_eq!(
        s.client.try_callback(&call, &s.rosa, &true),
        Err(Ok(Error::AlreadyRecovered))
    );
    assert_eq!(
        s.client.try_callback(&call, &s.dev, &false),
        Err(Ok(Error::AlreadyRecovered))
    );
    assert_eq!(s.client.booked(&call), BONUS);
    assert_eq!(s.client.try_booked(&call), Err(Ok(Error::AlreadyBooked)));
    assert_eq!(
        s.client.try_callback(&call, &s.dev, &true),
        Err(Ok(Error::AlreadyRecovered))
    );
    assert_eq!(s.client.get_call(&call).status, CallStatus::Booked);
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), REWARD + BONUS);
    let l = s.client.staff_of(&s.board, &s.rosa);
    assert_eq!(l.booked_jobs, 1);
    assert_eq!(l.fast_callbacks, 1);
}

#[test]
fn booked_needs_a_recovered_call() {
    let s = setup();
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    assert_eq!(s.client.try_booked(&call), Err(Ok(Error::NotRecovered)));
    s.client.callback(&call, &s.dev, &false);
    assert_eq!(s.client.try_booked(&call), Err(Ok(Error::NotRecovered)));
    assert_eq!(s.client.try_booked(&77), Err(Ok(Error::CallNotFound)));
    assert_eq!(s.client.stats(&s.board).booked, 0);
}

#[test]
fn duplicate_call_hash_is_refused_per_board() {
    let s = setup();
    s.client.log_missed(&s.board, &h(&s.env, 9));
    assert_eq!(
        s.client.try_log_missed(&s.board, &h(&s.env, 9)),
        Err(Ok(Error::DuplicateCall))
    );
    // The same hash on a different board is a different shop's call.
    let other = s.client.create_board(
        &s.owner,
        &s.dispatcher,
        &s.token.address,
        &name(&s.env),
        &REWARD,
        &0,
        &WINDOW,
    );
    assert_eq!(s.client.log_missed(&other, &h(&s.env, 9)), 2);
    assert_eq!(s.client.stats(&s.board).missed, 1);
    assert_eq!(
        s.client.try_log_missed(&99, &h(&s.env, 1)),
        Err(Ok(Error::BoardNotFound))
    );
}

// ------------------------------------------------------------ staff list

#[test]
fn only_listed_staff_can_take_callbacks() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    assert_eq!(
        s.client.try_callback(&call, &stranger, &true),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(
        s.client.try_callback(&call, &stranger, &false),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(
        s.client.try_add_staff(&s.board, &s.rosa),
        Err(Ok(Error::AlreadyStaff))
    );
    assert_eq!(
        s.client.try_remove_staff(&s.board, &stranger),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(
        s.client.try_staff_of(&s.board, &stranger),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(s.client.owed_to(&s.board, &stranger), 0);
}

#[test]
fn removed_staff_keep_and_claim_earnings() {
    let s = setup();
    s.client.fund(&s.board, &500);
    let c1 = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.client.callback(&c1, &s.dev, &true);
    s.client.remove_staff(&s.board, &s.dev);
    assert!(!s.client.staff_of(&s.board, &s.dev).active);
    assert_eq!(s.client.get_board(&s.board).staff_count, 1);

    // Booking Dev's earlier callback still pays Dev.
    assert_eq!(s.client.booked(&c1), BONUS);
    let c2 = s.client.log_missed(&s.board, &h(&s.env, 2));
    assert_eq!(
        s.client.try_callback(&c2, &s.dev, &true),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(s.client.claim(&s.board, &s.dev), REWARD + BONUS);
    assert_eq!(s.token.balance(&s.dev), REWARD + BONUS);

    // Added back: same ledger, active again, no duplicate in the list.
    s.client.add_staff(&s.board, &s.dev);
    assert!(s.client.staff_of(&s.board, &s.dev).active);
    assert_eq!(s.client.list_staff(&s.board).len(), 2);
    assert_eq!(s.client.callback(&c2, &s.dev, &true), REWARD);
}

#[test]
fn staff_list_is_capped() {
    let s = setup();
    for _ in 2..MAX_STAFF {
        s.client.add_staff(&s.board, &Address::generate(&s.env));
    }
    assert_eq!(s.client.list_staff(&s.board).len(), MAX_STAFF);
    assert_eq!(
        s.client.try_add_staff(&s.board, &Address::generate(&s.env)),
        Err(Ok(Error::StaffLimit))
    );
}

// ------------------------------------------------------------ money out

#[test]
fn claim_pays_once_then_nothing_to_claim() {
    let s = setup();
    s.client.fund(&s.board, &1_000);
    let call = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.client.callback(&call, &s.rosa, &true);
    s.client.booked(&call);

    assert_eq!(s.client.claim(&s.board, &s.rosa), 100);
    assert_eq!(s.token.balance(&s.rosa), 100);
    assert_eq!(s.token.balance(&s.contract), 900);
    assert_eq!(
        s.client.try_claim(&s.board, &s.rosa),
        Err(Ok(Error::NothingToClaim))
    );
    assert_eq!(
        s.client.try_claim(&s.board, &s.dev),
        Err(Ok(Error::NothingToClaim))
    );
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_claim(&s.board, &stranger),
        Err(Ok(Error::NotStaff))
    );
    let st = s.client.stats(&s.board);
    assert_eq!(st.paid_out, 100);
    assert_eq!(st.owed, 0);
    assert_eq!(st.pool_balance, 900);
    let l = s.client.staff_of(&s.board, &s.rosa);
    assert_eq!(l.paid, 100);
    assert_eq!(l.earned, 100);
}

#[test]
fn short_pool_pays_what_it_has_and_keeps_the_rest_owed() {
    let s = setup();
    s.client.fund(&s.board, &60);
    for i in 0..3u8 {
        let c = s.client.log_missed(&s.board, &h(&s.env, i));
        s.client.callback(&c, &s.rosa, &true);
    }
    // Rosa earned 75. The pool holds 60.
    assert_eq!(s.client.claim(&s.board, &s.rosa), 60);
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), 15);
    let st = s.client.stats(&s.board);
    assert_eq!(st.pool_balance, 0);
    assert_eq!(st.owed, 15);
    assert_eq!(st.free_balance, 0);
    assert_eq!(s.token.balance(&s.contract), 0);

    // Empty pool: nothing moves, the debt stays.
    assert_eq!(
        s.client.try_claim(&s.board, &s.rosa),
        Err(Ok(Error::PoolEmpty))
    );
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), 15);

    // Owner tops up. The rest is paid and the free balance is what is left.
    s.client.fund(&s.board, &100);
    assert_eq!(s.client.stats(&s.board).free_balance, 85);
    assert_eq!(s.client.claim(&s.board, &s.rosa), 15);
    assert_eq!(s.token.balance(&s.rosa), 75);
    assert_eq!(s.client.stats(&s.board).pool_balance, 85);
}

#[test]
fn withdraw_needs_closed_period_and_free_money() {
    let s = setup();
    s.client.fund(&s.board, &500);
    let c = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.client.callback(&c, &s.rosa, &true);
    s.client.booked(&c); // Rosa is owed 100

    assert_eq!(
        s.client.try_withdraw(&s.board, &100),
        Err(Ok(Error::PeriodOpen))
    );
    advance(&s.env, WINDOW + 1);
    s.client.close_period(&s.board);
    assert_eq!(
        s.client.try_withdraw(&s.board, &401),
        Err(Ok(Error::InsufficientFree))
    );
    assert_eq!(
        s.client.try_withdraw(&s.board, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(s.client.withdraw(&s.board, &400), 100);
    assert_eq!(s.token.balance(&s.owner), 10_000 - 500 + 400);
    assert_eq!(s.client.stats(&s.board).withdrawn, 400);
    assert_eq!(
        s.client.try_withdraw(&s.board, &1),
        Err(Ok(Error::InsufficientFree))
    );
    // Rosa's 100 was protected the whole time.
    assert_eq!(s.client.claim(&s.board, &s.rosa), 100);
    assert_eq!(s.token.balance(&s.contract), 0);
}

#[test]
fn close_period_waits_for_last_window_then_blocks_new_calls() {
    let s = setup();
    s.client.log_missed(&s.board, &h(&s.env, 1));
    advance(&s.env, WINDOW);
    assert_eq!(
        s.client.try_close_period(&s.board),
        Err(Ok(Error::WindowStillOpen))
    );
    advance(&s.env, 1);
    s.client.close_period(&s.board);
    assert_eq!(
        s.client.try_close_period(&s.board),
        Err(Ok(Error::PeriodClosed))
    );
    assert_eq!(
        s.client.try_log_missed(&s.board, &h(&s.env, 2)),
        Err(Ok(Error::PeriodClosed))
    );
    // A late callback on last period's call is still recorded, for stats.
    assert_eq!(s.client.callback(&1, &s.dev, &true), 0);

    assert_eq!(s.client.start_period(&s.board), 2);
    assert_eq!(
        s.client.try_start_period(&s.board),
        Err(Ok(Error::PeriodOpen))
    );
    let c2 = s.client.log_missed(&s.board, &h(&s.env, 2));
    assert_eq!(s.client.get_call(&c2).period, 2);
    let b = s.client.get_board(&s.board);
    assert_eq!(b.period_started_at, START + WINDOW + 1);
}

#[test]
fn empty_board_can_close_right_away() {
    let s = setup();
    s.client.close_period(&s.board);
    assert!(!s.client.stats(&s.board).period_open);
}

#[test]
fn pause_blocks_dispatcher_but_not_claims() {
    let s = setup();
    s.client.fund(&s.board, &100);
    let c = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.client.callback(&c, &s.rosa, &true);
    s.client.set_paused(&s.board, &true);
    assert!(s.client.stats(&s.board).paused);

    assert_eq!(
        s.client.try_log_missed(&s.board, &h(&s.env, 2)),
        Err(Ok(Error::Paused))
    );
    assert_eq!(s.client.try_booked(&c), Err(Ok(Error::Paused)));
    let c2 = 1u32;
    assert_eq!(
        s.client.try_callback(&c2, &s.rosa, &true),
        Err(Ok(Error::Paused))
    );
    // Earned money is never frozen by a pause.
    assert_eq!(s.client.claim(&s.board, &s.rosa), REWARD);

    s.client.set_paused(&s.board, &false);
    assert_eq!(s.client.booked(&c), BONUS);
}

#[test]
fn set_dispatcher_rotates_the_attesting_key() {
    let s = setup();
    let new_key = Address::generate(&s.env);
    s.client.set_dispatcher(&s.board, &new_key);
    assert_eq!(s.client.get_board(&s.board).dispatcher, new_key);
    s.client.log_missed(&s.board, &h(&s.env, 1));
    let auths = s.env.auths();
    assert_eq!(auths[0].0, new_key);
}

#[test]
fn boards_keep_separate_pools_and_tokens() {
    let s = setup();
    let (t2, t2_admin) = new_token(&s.env);
    let owner2 = Address::generate(&s.env);
    t2_admin.mint(&owner2, &1_000);
    let b2 = s.client.create_board(
        &owner2,
        &s.dispatcher,
        &t2.address,
        &name(&s.env),
        &10,
        &5,
        &WINDOW,
    );
    s.client.add_staff(&b2, &s.rosa);
    s.client.fund(&s.board, &50);
    s.client.fund(&b2, &700);

    let c = s.client.log_missed(&b2, &h(&s.env, 1));
    s.client.callback(&c, &s.rosa, &true);
    assert_eq!(s.client.owed_to(&b2, &s.rosa), 10);
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), 0);
    assert_eq!(s.client.claim(&b2, &s.rosa), 10);
    assert_eq!(t2.balance(&s.rosa), 10);
    assert_eq!(s.token.balance(&s.rosa), 0);
    assert_eq!(s.client.stats(&s.board).pool_balance, 50);
    assert_eq!(s.client.stats(&b2).pool_balance, 690);
    assert_eq!(s.client.stats(&s.board).missed, 0);
}

// ------------------------------------------------------------ reads

#[test]
fn leak_estimate_is_unrecovered_calls_times_value() {
    let s = setup();
    for i in 0..5u8 {
        s.client.log_missed(&s.board, &h(&s.env, i));
    }
    s.client.callback(&1, &s.rosa, &true);
    s.client.callback(&2, &s.dev, &false); // a try does not recover the call
    assert_eq!(s.client.stats(&s.board).not_recovered, 4);
    assert_eq!(s.client.leak(&s.board, &350), 1_400);
    assert_eq!(s.client.leak(&s.board, &0), 0);
    assert_eq!(
        s.client.try_leak(&s.board, &-1),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.client.try_leak(&s.board, &i128::MAX),
        Err(Ok(Error::Overflow))
    );
    assert_eq!(s.client.try_leak(&42, &1), Err(Ok(Error::BoardNotFound)));
}

#[test]
fn list_calls_pages_in_order() {
    let s = setup();
    for i in 0..30u8 {
        s.client.log_missed(&s.board, &h(&s.env, i));
    }
    assert_eq!(s.client.call_count(), 30);
    let first = s.client.list_calls(&s.board, &1, &100);
    assert_eq!(first.len(), MAX_PAGE);
    assert_eq!(first.get(0).unwrap().id, 1);
    assert_eq!(first.get(0).unwrap().call_hash, h(&s.env, 0));
    let rest = s.client.list_calls(&s.board, &26, &25);
    assert_eq!(rest.len(), 5);
    assert_eq!(rest.get(4).unwrap().id, 30);
    assert_eq!(s.client.list_calls(&s.board, &0, &2).len(), 2);
    assert_eq!(s.client.list_calls(&s.board, &31, &5).len(), 0);
    assert_eq!(s.client.list_calls(&s.board, &u32::MAX, &25).len(), 0);
    assert_eq!(
        s.client.try_list_calls(&9, &1, &5),
        Err(Ok(Error::BoardNotFound))
    );
}

// ------------------------------------------------------------ auth

#[test]
fn auth_is_recorded_for_each_role() {
    let s = setup();
    let check = |who: &Address, func: &str| {
        let auths = s.env.auths();
        assert_eq!(auths.len(), 1, "{func}");
        assert_eq!(&auths[0].0, who, "{func}");
        match &auths[0].1.function {
            AuthorizedFunction::Contract((addr, f, _)) => {
                assert_eq!(addr, &s.contract);
                assert_eq!(f, &Symbol::new(&s.env, func));
            }
            _ => panic!("unexpected auth for {func}"),
        }
    };

    s.client.fund(&s.board, &200);
    check(&s.owner, "fund");
    let c = s.client.log_missed(&s.board, &h(&s.env, 1));
    check(&s.dispatcher, "log_missed");
    s.client.callback(&c, &s.rosa, &true);
    check(&s.dispatcher, "callback");
    s.client.booked(&c);
    check(&s.dispatcher, "booked");
    s.client.claim(&s.board, &s.rosa);
    check(&s.rosa, "claim");
    s.client.set_paused(&s.board, &false);
    check(&s.owner, "set_paused");
    advance(&s.env, WINDOW + 1);
    s.client.close_period(&s.board);
    check(&s.owner, "close_period");
    s.client.withdraw(&s.board, &100);
    check(&s.owner, "withdraw");

    // Reads need no signature.
    s.client.stats(&s.board);
    assert_eq!(s.env.auths().len(), 0);
}

#[test]
fn log_missed_signed_by_wrong_key_fails() {
    let s = setup();
    let hash = h(&s.env, 1);
    // Owner signs, but only the dispatcher may attest calls.
    s.env.mock_auths(&[MockAuth {
        address: &s.owner,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name: "log_missed",
            args: (s.board, hash.clone()).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_log_missed(&s.board, &hash).is_err());

    // The real dispatcher signature works.
    s.env.mock_auths(&[MockAuth {
        address: &s.dispatcher,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name: "log_missed",
            args: (s.board, hash.clone()).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(s.client.log_missed(&s.board, &hash), 1);
}

#[test]
fn staff_cannot_self_report_callbacks() {
    let s = setup();
    let c = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.env.mock_auths(&[MockAuth {
        address: &s.rosa,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name: "callback",
            args: (c, s.rosa.clone(), true).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_callback(&c, &s.rosa, &true).is_err());
    s.env.mock_all_auths();
    assert_eq!(s.client.get_call(&c).status, CallStatus::Missed);
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), 0);
}

#[test]
fn nobody_else_can_claim_for_a_tech() {
    let s = setup();
    s.client.fund(&s.board, &100);
    let c = s.client.log_missed(&s.board, &h(&s.env, 1));
    s.client.callback(&c, &s.rosa, &true);
    // Dev signs a claim for Rosa's ledger.
    s.env.mock_auths(&[MockAuth {
        address: &s.dev,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name: "claim",
            args: (s.board, s.rosa.clone()).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_claim(&s.board, &s.rosa).is_err());
    s.env.mock_all_auths();
    assert_eq!(s.client.owed_to(&s.board, &s.rosa), REWARD);
    assert_eq!(s.token.balance(&s.dev), 0);
}

#[test]
fn owner_actions_need_the_owner() {
    let s = setup();
    s.client.fund(&s.board, &300);
    s.client.close_period(&s.board);
    s.env.set_auths(&[]);
    assert!(s.client.try_withdraw(&s.board, &300).is_err());
    assert!(s.client.try_fund(&s.board, &10).is_err());
    assert!(s.client.try_set_paused(&s.board, &true).is_err());
    assert!(s
        .client
        .try_add_staff(&s.board, &Address::generate(&s.env))
        .is_err());
    assert!(s.client.try_set_dispatcher(&s.board, &s.rosa).is_err());
    assert!(s.client.try_start_period(&s.board).is_err());
    s.env.mock_all_auths();
    assert_eq!(s.client.stats(&s.board).pool_balance, 300);
    assert_eq!(s.token.balance(&s.contract), 300);
}

#[test]
fn create_board_without_owner_signature_fails() {
    let env = Env::default();
    let (token, _) = new_token(&env);
    let contract = env.register(CallbackBounty, ());
    let client = CallbackBountyClient::new(&env, &contract);
    let r = client.try_create_board(
        &Address::generate(&env),
        &Address::generate(&env),
        &token.address,
        &name(&env),
        &REWARD,
        &BONUS,
        &WINDOW,
    );
    assert!(r.is_err());
    assert_eq!(client.board_count(), 0);
}

// ------------------------------------------------------------ story

/// One fictional week at a small plumbing shop, end to end.
#[test]
fn full_week_story() {
    let s = setup();
    s.client.fund(&s.board, &300);

    // Monday: three missed calls while both techs are on jobs.
    let a = s.client.log_missed(&s.board, &h(&s.env, 0xa1));
    advance(&s.env, 30);
    let b = s.client.log_missed(&s.board, &h(&s.env, 0xb2));
    advance(&s.env, 30);
    let c = s.client.log_missed(&s.board, &h(&s.env, 0xc3));

    // Rosa calls A back in 6 minutes and books a water heater job.
    advance(&s.env, 300);
    assert_eq!(s.client.callback(&a, &s.rosa, &true), REWARD);
    assert_eq!(s.client.booked(&a), BONUS);
    // Dev gets voicemail on B, then reaches them inside the window.
    assert_eq!(s.client.callback(&b, &s.dev, &false), 0);
    advance(&s.env, 400);
    assert_eq!(s.client.callback(&b, &s.dev, &true), REWARD);
    // Nobody calls C back. That one leaks.

    // Midweek top-up, then both techs claim.
    s.client.fund(&s.board, &100);
    assert_eq!(s.client.claim(&s.board, &s.rosa), REWARD + BONUS);
    assert_eq!(s.client.claim(&s.board, &s.dev), REWARD);

    let st = s.client.stats(&s.board);
    assert_eq!(st.missed, 3);
    assert_eq!(st.attempts, 1);
    assert_eq!(st.called_back, 2);
    assert_eq!(st.within_window, 2);
    assert_eq!(st.booked, 1);
    assert_eq!(st.not_recovered, 1);
    assert_eq!(st.accrued, 125);
    assert_eq!(st.paid_out, 125);
    assert_eq!(st.owed, 0);
    assert_eq!(st.pool_balance, 275);
    assert_eq!(s.client.leak(&s.board, &400), 400);

    // Friday: owner closes the week and pulls back what is left.
    advance(&s.env, WINDOW);
    s.client.close_period(&s.board);
    assert_eq!(s.client.withdraw(&s.board, &275), 0);
    assert_eq!(s.token.balance(&s.owner), 10_000 - 400 + 275);
    assert_eq!(s.token.balance(&s.contract), 0);
    assert_eq!(s.client.start_period(&s.board), 2);

    let calls = s.client.list_calls(&s.board, &1, &10);
    assert_eq!(calls.len(), 3);
    assert_eq!(calls.get(0).unwrap().status, CallStatus::Booked);
    assert_eq!(calls.get(1).unwrap().status, CallStatus::Recovered);
    assert_eq!(calls.get(1).unwrap().attempts, 1);
    assert_eq!(calls.get(2).unwrap().status, CallStatus::Missed);
    let _ = c;
}

/// Runs a short story against the committed release wasm in `artifacts/`
/// (the exact bytes the deploy script uploads). Skips if it is missing.
#[test]
fn compiled_wasm_smoke() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../artifacts/callback_bounty.wasm");
    let Ok(wasm) = std::fs::read(&path) else {
        std::println!("skipping: {} not built", path.display());
        return;
    };
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let (token, token_admin) = new_token(&env);
    let contract = env.register(wasm.as_slice(), ());
    let client = CallbackBountyClient::new(&env, &contract);

    let owner = Address::generate(&env);
    let dispatcher = Address::generate(&env);
    let tech = Address::generate(&env);
    token_admin.mint(&owner, &1_000);
    let board = client.create_board(
        &owner,
        &dispatcher,
        &token.address,
        &name(&env),
        &REWARD,
        &BONUS,
        &WINDOW,
    );
    client.add_staff(&board, &tech);
    client.fund(&board, &80);
    let c = client.log_missed(&board, &h(&env, 1));
    assert_eq!(client.callback(&c, &tech, &true), REWARD);
    assert_eq!(client.booked(&c), BONUS);
    assert_eq!(client.claim(&board, &tech), 80);
    assert_eq!(client.owed_to(&board, &tech), 20);
    assert_eq!(client.try_claim(&board, &tech), Err(Ok(Error::PoolEmpty)));
    assert_eq!(client.leak(&board, &100), 0);
    assert_eq!(token.balance(&tech), 80);
}
