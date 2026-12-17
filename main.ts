// Pump.fun 6H Paper Sprint (Dec 17) — deterministic paper-trading bot.
//
// Strategy in one breath: only touch young coins whose recent flow is
// overwhelmingly other people buying, take one modest tranche, then let
// mechanical exits (take-profit, hard stop, trailing stop, time stop,
// creator-dump alarm) do all the deciding. No clock, no randomness, no
// network, no environment reads: the same replay always produces the
// same orders, which the two-executions-agree rule requires.
//
// Why flow-following rather than sniping creations: a fresh curve has no
// real SOL reserve, so the 1%-of-reserve order cap makes early buys
// dust, and most new coins die within minutes. Waiting until a coin has
// several SOL of real reserves and a crowd of distinct buyers means the
// cap allows a meaningful tranche and somebody else has already paid to
// discover whether the coin has a pulse. The cost is missing the first
// vertical leg; the benefit is not funding the graveyard.
//
// Guardrails from the rules shape the sizing: 10 SOL capital, at most 5
// open positions, a round trip of at least 0.01 SOL on at least 20
// distinct coins, and max drawdown of 50%. So tranches stay near 0.3 SOL
// (five of them is ~15% of capital at risk), new entries halt if equity
// sags toward 6.5 SOL, and if the round-trip count is still short late
// in the run, tiny qualifying trades fill the quota instead of letting
// a profitable book rank below every guardrail-meeting entry.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type OrderInput,
} from './vendor/makefun-bot.ts';

// ---- tunables (slots are ~0.4s, so 300 slots is roughly two minutes) ----
// Dev-window grading of the first, looser parameter set produced 650
// fills and let curve fees eat the book, so entry evidence is now much
// stricter and the tranche smaller: fewer, better-attested coins.
const MAX_AGE_SLOTS = 1_000; // only coins created within ~7 minutes
const FLOW_WINDOW_SLOTS = 300; // trailing window for buy-flow evidence
const MIN_REAL_RESERVE = 8n * LAMPORTS_PER_SOL;
const MAX_REAL_RESERVE = 35n * LAMPORTS_PER_SOL;
const MIN_BUYS_IN_WINDOW = 12;
const MIN_UNIQUE_BUYERS = 8;
const MIN_BUY_SHARE = 0.92; // buy volume / total volume in the window
const MIN_MOMENTUM = 0; // price must already be rising across the window
const MAX_MOMENTUM = 0.35; // above this we are chasing, not following
const TRANCHE_LAMPORTS = (LAMPORTS_PER_SOL * 35n) / 100n; // 0.35 SOL
const FALLBACK_LAMPORTS = (LAMPORTS_PER_SOL * 15n) / 1_000n; // 0.015 SOL
const MIN_BUY_LAMPORTS = LAMPORTS_PER_SOL / 100n; // 0.01 SOL round-trip bar
const TAKE_PROFIT = 0.25; // sell half at +25% versus cost
const HARD_STOP = -0.07; // sell everything at -7%
const TRAIL_ARM = 0.15; // trailing stop arms at +15%
const TRAIL_GIVEBACK = 0.07; // ...and fires 7 points below the peak
const TIME_STOP_SLOTS = 700; // ~7 minutes and no progress: leave
const EQUITY_FLOOR = (LAMPORTS_PER_SOL * 65n) / 10n; // 6.5 SOL
const BUY_SLIPPAGE_BPS = 1_500;
const SELL_SLIPPAGE_BPS = 10_000; // exits must fill; price second
const MAX_BUY_ATTEMPTS = 3;

interface FlowTrade {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: string;
}

interface CoinWatch {
  createdSlot: number;
  creator: string;
  creatorSold: boolean;
  flow: FlowTrade[];
  /** Price samples, oldest first, pruned to about two flow windows. */
  samples: { slot: number; price: number }[];
  lastPrice: number;
  buyAttempts: number;
  entrySlot: number | null;
  peakReturn: number;
  tookProfit: boolean;
  sellPending: boolean;
}

const watch = new Map<string, CoinWatch>();
const soldMints = new Set<string>();
let roundTrips = 0;
let firstSlot: number | null = null;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function ensureWatch(mint: string, slot: number, creator: string): CoinWatch {
  let w = watch.get(mint);
  if (w === undefined) {
    w = {
      createdSlot: slot,
      creator,
      creatorSold: false,
      flow: [],
      samples: [],
      lastPrice: 0,
      buyAttempts: 0,
      entrySlot: null,
      peakReturn: 0,
      tookProfit: false,
      sellPending: false,
    };
    watch.set(mint, w);
  }
  return w;
}

/** Buy-flow evidence over the trailing window for one coin. */
function flowStats(w: CoinWatch, nowSlot: number) {
  const cutoff = nowSlot - FLOW_WINDOW_SLOTS;
  let buys = 0;
  let buySol = 0n;
  let totalSol = 0n;
  const buyers = new Set<string>();
  for (const t of w.flow) {
    if (t.slot < cutoff) continue;
    totalSol += t.sol;
    if (t.isBuy) {
      buys += 1;
      buySol += t.sol;
      buyers.add(t.user);
    }
  }
  const share = totalSol > 0n ? Number(buySol) / Number(totalSol) : 0;
  return { buys, uniqueBuyers: buyers.size, share };
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    if (firstSlot === null) firstSlot = slot;
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // Fold fills into bookkeeping: entry timing, round-trip count, and
    // clearing the sell-pending latch so a rejected exit can retry.
    for (const fill of batch.fills) {
      const w = watch.get(fill.mint);
      if (w === undefined) continue;
      if (fill.side === 'buy' && fill.status === 'filled' && w.entrySlot === null) {
        w.entrySlot = fill.slot;
      }
      if (fill.side === 'sell') {
        w.sellPending = false;
        if (fill.status === 'filled' && !soldMints.has(fill.mint)) {
          soldMints.add(fill.mint);
          roundTrips += 1;
        }
      }
    }

    // Ingest this slot's events: births, flow, creator behaviour, price.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        ensureWatch(e.mint, e.slot, e.creator);
        continue;
      }
      if (e.event !== 'TradeEvent') continue;
      const w = ensureWatch(e.mint, e.slot, e.creator);
      const sol = BigInt(e.sol_amount);
      w.flow.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
      if (!e.is_buy && e.user === w.creator) w.creatorSold = true;
      const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      if (price > 0) {
        w.samples.push({ slot: e.slot, price });
        w.lastPrice = price;
      }
      // Prune flow and samples older than two windows; memory stays
      // bounded no matter how chatty a coin gets.
      const cutoff = slot - FLOW_WINDOW_SLOTS * 2;
      while (w.flow.length > 0 && w.flow[0].slot < cutoff) w.flow.shift();
      while (w.samples.length > 1 && w.samples[0].slot < cutoff) w.samples.shift();
    }

    // ---- exits first: protecting capital outranks finding entries ----
    for (const [mint, holding] of state.positions) {
      if (orders.length >= maxOrders) break;
      const w = watch.get(mint);
      const curve = state.curves.get(mint);
      if (w === undefined || curve === undefined || curve.complete) continue;
      if (w.sellPending || holding.token_amount === 0n) continue;
      const value =
        curve.virtual_token_reserves > 0n
          ? (holding.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves
          : 0n;
      const ret =
        holding.cost_lamports > 0n ? Number(value) / Number(holding.cost_lamports) - 1 : 0;
      if (ret > w.peakReturn) w.peakReturn = ret;
      const heldSlots = w.entrySlot === null ? 0 : slot - w.entrySlot;

      let sellAll = false;
      let sellHalf = false;
      if (w.creatorSold) sellAll = true; // the creator is leaving; so are we
      else if (ret <= HARD_STOP) sellAll = true;
      else if (w.peakReturn >= TRAIL_ARM && ret <= w.peakReturn - TRAIL_GIVEBACK) sellAll = true;
      else if (heldSlots >= TIME_STOP_SLOTS && ret < TAKE_PROFIT) sellAll = true;
      else if (!w.tookProfit && ret >= TAKE_PROFIT) sellHalf = true;

      if (sellAll || sellHalf) {
        const amount = sellAll ? holding.token_amount : holding.token_amount / 2n;
        if (amount > 0n) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: amount,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
          });
          w.sellPending = true;
          if (sellHalf) w.tookProfit = true;
        }
      }
    }

    // ---- entries ----
    // Equity estimate: cash plus positions marked at curve price.
    let equity = state.cash;
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve !== undefined && curve.virtual_token_reserves > 0n) {
        equity +=
          (holding.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves;
      }
    }
    const slotsOpen = state.hello.caps.max_open_positions - state.committedPositionCount();
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    // Late-run quota pressure: if round trips are short after ~4 hours
    // of slots, allow small qualifying trades on looser flow evidence.
    const elapsed = firstSlot === null ? 0 : slot - firstSlot;
    const quotaHungry = roundTrips < 20 && elapsed > 36_000;

    if (equity >= EQUITY_FLOOR && slotsOpen > 0) {
      let room = slotsOpen;
      // Deterministic candidate order: strongest buy share first, then
      // most unique buyers, then mint address as a stable tiebreak.
      const candidates: { mint: string; share: number; buyers: number }[] = [];
      for (const [mint, w] of watch) {
        if (state.positions.has(mint) || w.buyAttempts >= MAX_BUY_ATTEMPTS) continue;
        if (w.creatorSold || slot - w.createdSlot > MAX_AGE_SLOTS) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const reserve = curve.real_quote_reserves;
        if (reserve < MIN_REAL_RESERVE || reserve > MAX_REAL_RESERVE) continue;
        const stats = flowStats(w, slot);
        const minBuys = quotaHungry ? 4 : MIN_BUYS_IN_WINDOW;
        const minShare = quotaHungry ? 0.7 : MIN_BUY_SHARE;
        if (stats.buys < minBuys || stats.uniqueBuyers < MIN_UNIQUE_BUYERS) continue;
        if (stats.share < minShare) continue;
        // Momentum versus the oldest sample still inside the window:
        // following a rise is fine, arriving after the vertical is not.
        const windowStart = slot - FLOW_WINDOW_SLOTS;
        const reference = w.samples.find((s) => s.slot >= windowStart);
        const momentum =
          reference !== undefined && reference.price > 0 && w.lastPrice > 0
            ? w.lastPrice / reference.price - 1
            : 0;
        if (momentum < MIN_MOMENTUM || momentum > MAX_MOMENTUM) continue;
        candidates.push({ mint, share: stats.share, buyers: stats.uniqueBuyers });
      }
      candidates.sort(
        (a, b) => b.share - a.share || b.buyers - a.buyers || (a.mint < b.mint ? -1 : 1),
      );

      for (const c of candidates) {
        if (orders.length >= maxOrders || room <= 0) break;
        const cap = state.maxBuyLamports(c.mint);
        const wanted = quotaHungry && roundTrips + room < 20 ? FALLBACK_LAMPORTS : TRANCHE_LAMPORTS;
        const amount = cap < wanted ? (cap * 90n) / 100n : wanted;
        if (amount < MIN_BUY_LAMPORTS) continue;
        if (free < amount + tx) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: amount,
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        const w = watch.get(c.mint);
        if (w !== undefined) w.buyAttempts += 1;
        free -= amount + tx;
        room -= 1;
      }
    }

    return orders;
  },
});
