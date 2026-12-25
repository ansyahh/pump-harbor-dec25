// Pump Harbor v3: established-curve momentum with a wide stop and a fixed take-profit.
// Dev-window analysis (realistic slot-batch + 2-slot latency simulation) showed:
// early sniping and tight stops lose to fees and intra-slot run-ups, while coins with
// real reserve >= 10 SOL, >= 40 trades, positive 200-slot momentum and buy volume over the last 200 trades
// > 1.5x sell volume continue often enough that TP +15% / SL -15% is positive
// (dev grade +0.53 SOL, 98 round trips, guardrails met; sized at 0.9% of
// real reserve because 0.99% paid too much price impact and 0.7% left PnL).
// hello -> batch -> orders; terms: hello, batch, orders, slot.
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

interface TradeRec { slot: number; isBuy: boolean; sol: number; user: string }
interface Track {
  trades: number;
  lastTradeSlot: number;
  complete: boolean;
  entered: boolean;
  samples: Array<[number, number]>; // [slot, spot price]
  recent: TradeRec[];
}
interface Held { entrySlot: number; entryPrice: number; anchored: boolean }

const tracks = new Map<string, Track>();
const held = new Map<string, Held>();
let seqCounter = 0;

function spot(vq: bigint, vt: bigint): number {
  return vt === 0n ? 0 : Number(vq) / Number(vt);
}
function priceAgo(t: Track, slot: number, ago: number): number | null {
  let best: number | null = null;
  for (const [s, p] of t.samples) {
    if (s <= slot - ago) best = p;
    else break;
  }
  return best;
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    const orders: any[] = [];
    const pendingMints = new Set([...state.pending.values()].map((p: any) => p.order.mint));
    const touched = new Set<string>();

    for (const ev of batch.events as any[]) {
      if (ev.event === 'CreateEvent') {
        if (!tracks.has(ev.mint)) {
          tracks.set(ev.mint, { trades: 0, lastTradeSlot: slot, complete: false, entered: false, samples: [], recent: [] });
        }
      } else if (ev.event === 'TradeEvent') {
        let t = tracks.get(ev.mint);
        if (!t) {
          t = { trades: 0, lastTradeSlot: slot, complete: false, entered: false, samples: [], recent: [] };
          tracks.set(ev.mint, t);
        }
        t.trades++;
        t.lastTradeSlot = slot;
        t.recent.push({ slot, isBuy: !!ev.is_buy, sol: Number(BigInt(ev.sol_amount)) / SOL, user: ev.user });
        if (t.recent.length > 400) t.recent.splice(0, t.recent.length - 400);
        touched.add(ev.mint);
      } else if (ev.event === 'CompleteEvent') {
        const t = tracks.get(ev.mint);
        if (t) t.complete = true;
      }
    }
    // price samples for touched mints (one per 10 slots)
    for (const mint of touched) {
      const t = tracks.get(mint)!;
      const curve = state.curves.get(mint);
      if (!curve) continue;
      const p = spot(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (p <= 0) continue;
      const last = t.samples[t.samples.length - 1];
      if (!last || slot - last[0] >= 10) t.samples.push([slot, p]);
      else last[1] = p;
      if (t.samples.length > 500) t.samples.splice(0, t.samples.length - 500);
    }

    // exits
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve) continue;
      const p = spot(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      let h = held.get(mint);
      if (!h) { h = { entrySlot: slot, entryPrice: p, anchored: false }; held.set(mint, h); }
      if (!h.anchored && pos.token_amount > 0n) {
        h.entryPrice = Number(pos.cost_lamports) / Number(pos.token_amount);
        h.anchored = true;
      }
      const ret = h.entryPrice > 0 ? p / h.entryPrice - 1 : 0;
      const age = slot - h.entrySlot;
      const t = tracks.get(mint);
      const stale = t ? slot - t.lastTradeSlot > 500 : false;
      let sell = false;
      if (ret <= -0.15) sell = true;
      else if (ret >= 0.15) sell = true;
      else if (age >= 1500) sell = true;
      else if (stale && age >= 200) sell = true;
      if (sell && !pendingMints.has(mint)) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 2500, client_id: `s${++seqCounter}` });
        held.delete(mint);
      }
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint)) held.delete(mint);
    }

    // entries
    const openCount = state.positions.size + [...state.pending.values()].filter((p: any) => p.order.side === 'buy').length;
    const room = Math.min(5 - openCount, 16 - orders.length);
    const cashSol = Number(state.cash) / SOL;
    if (room > 0 && cashSol > 0.5) {
      const cands: Array<{ mint: string; mom: number; realSol: number }> = [];
      for (const mint of touched) {
        const t = tracks.get(mint)!;
        if (t.entered || t.complete || state.positions.has(mint) || pendingMints.has(mint)) continue;
        if (t.trades < 40) continue;
        const curve = state.curves.get(mint);
        if (!curve) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        if (realSol < 10) continue;
        const p = spot(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const p200 = priceAgo(t, slot, 200);
        const p50 = priceAgo(t, slot, 50);
        if (!p200 || !p50 || p <= 0) continue;
        const mom = p / p200 - 1;
        if (mom < 0.03) continue;
        if (p / p50 - 1 <= 0) continue;
        let buyVol = 0, sellVol = 0;
        const buyers = new Set<string>();
        for (const r of t.recent.slice(-200)) {
          if (r.isBuy) { buyVol += r.sol; buyers.add(r.user); }
          else sellVol += r.sol;
        }
        if (buyVol <= sellVol * 1.5 || buyers.size < 8) continue;
        cands.push({ mint, mom, realSol });
      }
      cands.sort((a, b) => b.mom - a.mom);
      for (const c of cands.slice(0, room)) {
        const sizeSol = Math.min(c.realSol * 0.009, 0.60, cashSol * 0.15);
        if (sizeSol < 0.012) continue;
        const curve = state.curves.get(c.mint)!;
        const p = spot(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        tracks.get(c.mint)!.entered = true;
        held.set(c.mint, { entrySlot: slot, entryPrice: p, anchored: false });
        orders.push({
          side: 'buy', mint: c.mint,
          quote_lamports: BigInt(Math.floor(sizeSol * SOL)),
          max_slippage_bps: 1500, client_id: `b${++seqCounter}`,
        });
      }
    }

    return orders.slice(0, 16);
  },
});
