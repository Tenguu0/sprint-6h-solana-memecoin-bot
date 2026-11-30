// Sprint bot for the make.fun "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot"
// (u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7).
//
// What it does, in one paragraph: it watches every pump.fun launch from its
// CreateEvent and buys only the narrow slice of launches whose opening tape
// looks like a real crowd rather than the creator's own cluster — the creator
// bought at most 1 SOL in the create slot, exactly two other wallets have
// bought in so far, and the creator has not sold. It buys 0.10 SOL (capped at
// 1% of the curve's real SOL, never less than 0.005 SOL) within the first 45
// slots after creation, then exits the whole position at +30%, at -20%, after
// 60 slots, or the moment the creator sells. One order per buy, one per sell:
// splitting an order only burns an extra tx fee per piece and buys nothing.
//
// Why this shape (found by sweeping the kit's dev window, 24h of pump.fun
// data, 1,222 coins): the pilots the kit ships all lose on dev — momentum
// -9.49 SOL, reversion -4.07 SOL, the stock sniper -0.46 SOL. The opening
// price pops a median +17% in the first 5 slots and then decays, so a bot
// that buys after the pop is priced in loses the fee drag on almost every
// coin. The only filter that flipped the sign was the tight one above: with
// exactly-two-buyers + creator-buy-capped entries, a +30% take-profit and a
// 60-slot hold, the bot grades +0.133 SOL on dev (official grade-local, 232
// fills, 116 mints, 90 counted round trips >= 0.01 SOL, max drawdown 0.016,
// still +0.026 SOL at 2x fees). The 28-of-35 "completions" in the dev window
// all happen in the create slot itself (a coordinated cluster buys ~85 SOL at
// once), so no replay bot can ever catch the 14.7x graduation payoff — this bot
// does not chase it.
//
// Deterministic: a pure function of the batches it is fed. No clock, no
// randomness, no network, no model calls. Stdlib only (Node 22).

import { runBot, BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

// --- Tuned constants (from my own grid sweeps on the kit dev window) ---
const STAKE_LAMPORTS = 100_000_000n; // 0.10 SOL target per coin
const MIN_BUY_LAMPORTS = 5_000_000n; // 0.005 SOL: smaller buys are not worth the tx fee
const MAX_AGE_SLOTS = 45; // buy only in the first 45 slots after creation
const MIN_REAL_LAMPORTS = 300_000_000n; // curve must hold >= 0.3 SOL real
const MAX_REAL_LAMPORTS = 30_000_000_000n; // ... and at most 30 SOL real
const MAX_CREATOR_BUY_LAMPORTS = 1_000_000_000n; // creator's create-slot buy <= 1 SOL
const BUYERS_EXACTLY = 2; // exactly two distinct non-creator buyers so far
const TAKE_PROFIT_BPS = 3000n; // exit at +30% over cost — the winners run past +20%
const STOP_LOSS_BPS = 2000n; // exit at -20% under cost
const MAX_HOLD_SLOTS = 60; // never hold past 60 slots
const CURVE_FEE_BPS = 125n; // 95 protocol + 30 creator bps on every trade
const FULL_SLIPPAGE_BPS = 10_000; // buys/sells take whatever price the fill gives

/** What one coin's opening tape looked like up to the current batch. */
interface Launch {
  mint: Pubkey;
  creator: Pubkey;
  createSlot: number;
  /** Lamports the creator bought in the create slot itself. */
  creatorBuy: bigint;
  /** Distinct wallets other than the creator that have bought. */
  buyers: Set<Pubkey>;
  /** The creator sold at least once. */
  creatorSold: boolean;
  /** Last slot any trade hit this coin. */
  lastTradeSlot: number;
  /** Never touch this coin again (bought, exited, too old, or completed). */
  done: boolean;
  /** The curve completed (migrated) — nothing left to trade. */
  complete: boolean;
}

/** A position we hold, tracked from its buy fill. */
interface Open {
  /** Slot the buy filled. */
  openedSlot: number;
  /** Tx fees paid on this position's fills so far. */
  feesPaid: bigint;
  /** Whether the creator had already sold when the buy filled. */
  creatorSoldAtOpen: boolean;
}

/** Lamports selling `tokens` against (vq, vt) pays after the 1.25% curve fee. */
function saleProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  const fee = (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
  return gross - fee;
}

const launches = new Map<Pubkey, Launch>();
const open = new Map<Pubkey, Open>();
/** Mints with a sell already in flight — do not send a second one. */
const selling = new Set<Pubkey>();

function noteEvents(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      launches.set(e.mint, {
        mint: e.mint,
        creator: e.creator,
        createSlot: e.slot,
        creatorBuy: 0n,
        buyers: new Set(),
        creatorSold: false,
        lastTradeSlot: e.slot,
        done: false,
        complete: false,
      });
    } else if (e.event === 'TradeEvent') {
      const c = launches.get(e.mint);
      if (c === undefined) continue;
      const sol = BigInt(e.sol_amount);
      c.lastTradeSlot = e.slot;
      const isCreator = e.user === c.creator;
      if (e.is_buy) {
        if (isCreator && e.slot === c.createSlot) c.creatorBuy += sol;
        else if (!isCreator) c.buyers.add(e.user);
      } else if (isCreator) {
        c.creatorSold = true;
      }
    } else {
      const c = launches.get(e.mint);
      if (c !== undefined) {
        c.complete = true;
        c.done = true;
      }
    }
  }
}

function noteFills(batch: Batch): void {
  for (const f of batch.fills) {
    // The harness force-closes positions itself (curve completed / window end)
    // and reports those with a client_id starting with '_'.
    if (f.client_id.startsWith('_')) {
      open.delete(f.mint);
      selling.delete(f.mint);
      continue;
    }
    if (f.status !== 'filled') continue;
    const o = open.get(f.mint);
    if (o !== undefined) {
      o.feesPaid += BigInt(f.tx_fee_lamports);
    } else if (f.side === 'buy') {
      open.set(f.mint, {
        openedSlot: f.slot,
        feesPaid: BigInt(f.tx_fee_lamports),
        creatorSoldAtOpen: launches.get(f.mint)?.creatorSold ?? false,
      });
    }
  }
}

function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

function decide(state: BotState, batch: Batch): OrderInput[] {
  noteEvents(batch);
  noteFills(batch);
  for (const mint of [...selling]) {
    if (!hasPending(state, mint, 'sell')) selling.delete(mint);
  }
  for (const mint of [...open.keys()]) {
    if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) {
      open.delete(mint);
    }
  }

  const orders: OrderInput[] = [];
  const cap = state.hello.caps.max_orders_per_batch;
  const txFee = state.txFeeLamports();

  // --- Exits first: take profit, cut losses, age out, or flee a selling creator.
  for (const [mint, pos] of state.positions) {
    if (orders.length >= cap) break;
    if (selling.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined) continue;
    let o = open.get(mint);
    if (o === undefined) {
      o = { openedSlot: state.slot, feesPaid: txFee, creatorSoldAtOpen: launches.get(mint)?.creatorSold ?? false };
      open.set(mint, o);
    }
    const value = saleProceeds(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
    const basis = pos.cost_lamports + o.feesPaid;
    let exit = false;
    if (basis > 0n) {
      if (value * BPS >= basis * (BPS + TAKE_PROFIT_BPS)) exit = true;
      if (value * BPS <= basis * (BPS - STOP_LOSS_BPS)) exit = true;
    }
    if (state.slot - o.openedSlot >= MAX_HOLD_SLOTS) exit = true;
    const launch = launches.get(mint);
    if (launch !== undefined && launch.creatorSold && !o.creatorSoldAtOpen) exit = true;
    if (!exit) continue;
    orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: FULL_SLIPPAGE_BPS });
    selling.add(mint);
    if (launch !== undefined) launch.done = true;
  }

  // --- Entries: only the narrow opening-tape slice described at the top.
  let free = state.freeCashLamports() - txFee * BigInt(orders.length);
  let committed = state.committedPositionCount();
  for (const launch of launches.values()) {
    if (orders.length >= cap) break;
    if (launch.done || launch.complete) continue;
    const age = state.slot - launch.createSlot;
    if (age > MAX_AGE_SLOTS) {
      launch.done = true;
      continue;
    }
    if (committed >= state.hello.caps.max_open_positions) continue;
    const curve = state.curves.get(launch.mint);
    if (curve === undefined || curve.complete) continue;
    if (launch.creatorSold) {
      launch.done = true;
      continue;
    }
    const real = curve.real_quote_reserves;
    if (real < MIN_REAL_LAMPORTS || real > MAX_REAL_LAMPORTS) continue;
    if (launch.creatorBuy > MAX_CREATOR_BUY_LAMPORTS) continue;
    if (launch.buyers.size !== BUYERS_EXACTLY) continue;
    const room = state.maxBuyLamports(launch.mint);
    const amount = STAKE_LAMPORTS < room ? STAKE_LAMPORTS : room;
    if (amount < MIN_BUY_LAMPORTS) continue;
    if (free < amount + txFee) continue;
    orders.push({ side: 'buy', mint: launch.mint, quote_lamports: amount, max_slippage_bps: FULL_SLIPPAGE_BPS });
    free -= amount + txFee;
    committed += 1;
    launch.done = true;
  }
  return orders;
}

await runBot({
  onBatch: (state, batch) => decide(state, batch),
});
