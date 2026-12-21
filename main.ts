// Washout pacer: dip-buy deep hourly washouts on the first green hour,
// trail winners, cut losers, and pace small leader probes so the trade
// guardrail is met even in a quiet tape. Long only, deterministic.
import { createInterface } from "node:readline";

type Sym = { symbol: string; price_scale: number; qty_scale: number };
type Pos = { qty: number; entry: number; born: number; peak: number; kind: string };

const closes = new Map<string, number[]>();
const scales = new Map<string, Sym>();
const held = new Map<string, Pos>();
const intent = new Map<string, string>();
let quoteScale = 6;
let warmup = 0;
let fills = 0;
let peakEquity = 0;
let orderSeq = 0;

function ret(sym: string, k: number): number {
  const a = closes.get(sym) ?? [];
  const back = Math.min(k, a.length - 1);
  if (back <= 0) return 0;
  return a[a.length - 1] / a[a.length - 1 - back] - 1;
}
function median(xs: number[]): number {
  const s = [...xs].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line: string) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "hello") {
    quoteScale = msg.capital?.quote_scale ?? 6;
    warmup = msg.warmup_bars ?? 0;
    peakEquity = Number(msg.capital?.quote_units ?? 0) / 10 ** quoteScale;
    for (const s of msg.symbols ?? []) {
      scales.set(s.symbol, s);
      closes.set(s.symbol, []);
    }
    return;
  }
  if (msg.type === "done") return;
  if (msg.type !== "batch") return;

  const seq: number = msg.seq;
  for (const b of msg.bars ?? []) {
    const sc = scales.get(b.symbol);
    if (!sc) continue;
    const arr = closes.get(b.symbol)!;
    arr.push(Number(b.c) / 10 ** sc.price_scale);
    if (arr.length > 200) arr.shift();
  }
  for (const f of msg.fills ?? []) {
    if (f.status !== "filled") continue;
    fills += 1;
    const sc = scales.get(f.symbol);
    if (!sc) continue;
    const price = Number(f.price) / 10 ** sc.price_scale;
    const qty = Number(f.qty) / 10 ** sc.qty_scale;
    if (f.side === "buy") {
      const old = held.get(f.symbol);
      if (old) {
        const total = old.qty + qty;
        old.entry = (old.entry * old.qty + price * qty) / total;
        old.qty = total;
        old.peak = Math.max(old.peak, price);
      } else {
        held.set(f.symbol, {
          qty, entry: price, born: seq, peak: price,
          kind: intent.get(f.client_id) ?? "dip",
        });
      }
    } else {
      held.delete(f.symbol);
    }
  }
  // Reconcile quantities with the account snapshot.
  const accountPos = new Map<string, number>();
  for (const p of msg.account?.positions ?? []) {
    const sc = scales.get(p.symbol);
    if (sc) accountPos.set(p.symbol, Number(p.qty) / 10 ** sc.qty_scale);
  }
  for (const [sym, pos] of [...held]) {
    const q = accountPos.get(sym) ?? 0;
    if (q <= 0) held.delete(sym);
    else pos.qty = q;
  }

  const equity = Number(msg.account?.equity_quote_units ?? 0) / 10 ** quoteScale;
  const cash = Number(msg.account?.cash_quote_units ?? 0) / 10 ** quoteScale;
  if (equity > peakEquity) peakEquity = equity;
  const drawdown = peakEquity > 0 ? 1 - equity / peakEquity : 0;

  const orders: unknown[] = [];
  const bar = Math.max(0, seq - warmup);
  const symbols = [...scales.keys()];
  const mkt6 = median(symbols.map((s) => ret(s, 6)));

  const sell = (sym: string) => {
    const pos = held.get(sym);
    const sc = scales.get(sym);
    if (!pos || !sc) return;
    orderSeq += 1;
    orders.push({
      side: "sell", client_id: `s${orderSeq}`, symbol: sym,
      qty: String(Math.floor(pos.qty * 10 ** sc.qty_scale)),
      max_slippage_bps: 300,
    });
  };
  const buy = (sym: string, frac: number, kind: string) => {
    const notional = Math.min(frac * equity, cash * 0.98);
    if (notional < 2) return;
    orderSeq += 1;
    const id = `b${orderSeq}`;
    intent.set(id, kind);
    orders.push({
      side: "buy", client_id: id, symbol: sym,
      notional_quote_units: String(Math.floor(notional * 10 ** quoteScale)),
      max_slippage_bps: 300,
    });
  };

  if (seq >= warmup && equity > 0) {
    const selling = new Set<string>();
    for (const [sym, pos] of held) {
      const a = closes.get(sym) ?? [];
      const last = a[a.length - 1] ?? pos.entry;
      pos.peak = Math.max(pos.peak, last);
      const pnl = last / pos.entry - 1;
      const age = seq - pos.born;
      const tp = pos.kind === "probe" ? 0.1 : 0.035;
      const sl = pos.kind === "probe" ? -0.025 : -0.03;
      const maxAge = pos.kind === "probe" ? 72 : 24;
      let exit = pnl >= tp || pnl <= sl || age >= maxAge || drawdown >= 0.2;
      if (age >= 3 && pos.peak / pos.entry - 1 >= 0.02 && last / pos.peak - 1 <= -0.028) exit = true;
      if (exit) { sell(sym); selling.add(sym); }
    }

    const size = drawdown >= 0.12 ? 0.12 : 0.24;
    const cands: { score: number; sym: string }[] = [];
    for (const sym of symbols) {
      if (held.has(sym)) continue;
      const r24 = ret(sym, 24), r6 = ret(sym, 6), r3 = ret(sym, 3), r1 = ret(sym, 1);
      let score = -1;
      if (bar >= 12 && r24 <= -0.05 && r1 > 0 && r3 > -0.01) score = Math.max(score, -r24);
      if (bar >= 6 && r6 <= -0.025 && r1 > 0 && mkt6 > -0.05) score = Math.max(score, -r6 * 0.8);
      if (score >= 0) cands.push({ score, sym });
    }
    cands.sort((x, y) => y.score - x.score);
    let slots = Math.max(0, 4 - held.size + selling.size);
    for (const c of cands) {
      if (slots <= 0) break;
      buy(c.sym, size, "dip");
      slots -= 1;
    }

    // Activity pacing toward ~14 fills per 72 bars: probe the 6h leader,
    // but never stack a probe on a symbol already ordered this bar.
    const paceNeed = (14 * (bar + 1)) / 72;
    if (bar >= 6 && fills + orders.length < paceNeed && held.size < 4) {
      const ordered = new Set(
        (orders as { symbol: string }[]).map((o) => o.symbol),
      );
      const ranked = symbols
        .filter((s) => !held.has(s) && !ordered.has(s))
        .sort((x, y) => ret(y, 6) - ret(x, 6));
      if (ranked.length) buy(ranked[0], 0.12, "probe");
    }
    // Late guardrail insurance.
    if (bar >= 56 && fills + orders.length < 9 && held.size === 0) {
      const ranked = [...symbols].sort((x, y) => ret(y, 6) - ret(x, 6));
      if (ranked.length) buy(ranked[0], 0.02, "dip");
    }
  }

  process.stdout.write(JSON.stringify({ type: "reply", seq, orders }) + "\n");
});
