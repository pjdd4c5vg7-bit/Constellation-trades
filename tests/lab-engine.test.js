const E = require("../lab-engine.js");
let fails = 0; const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
// build a day from [nyMinute, o, h, l, c] in points
function day(date, bars, lv = {}) {
  const b = Math.round(bars[0][1] * 4);
  return E.decodeDay({ d: date, x: 300, b, lv: [lv.pdh, lv.pdl, lv.pdc, lv.onh, lv.onl].map(v => v == null ? null : Math.round(v * 4) - b),
    k: bars.map(([t, o, h, l, c]) => [t / 5, Math.round(o * 4) - b, Math.round(h * 4) - b, Math.round(l * 4) - b, Math.round(c * 4) - b]) });
}
const base = { slipTicks: 0, commission: 0, minStop: 0, maxTrades: 5, start: "09:30", end: "11:00", exitBy: "15:55" };

// 1) Break and retest of prev-day high at 100: break 09:35 close 103, retest 09:40 low 101 close 104 -> long @104, stop signal low-2 = 99, risk 5, target 2R = 114, hit at 09:50.
let d = day("2026-11-02", [[565,98,99,97,98],[570,98,100,97,99],[575,99,104,99,103],[580,103,105,101,104],[585,104,108,103,107],[590,107,115,106,112],[595,112,113,111,112]], { pdh: 100 });
let r = E.run([d], { ...base, setup: "retest", levels: ["pdh"], stopType: "signal", stopBuf: 2, targetType: "r", targetR: 2, retestTol: 2 });
ok(r.trades.length === 1, "retest: one trade");
let t = r.trades[0] || {};
ok(t.dir === 1 && t.entry === 104 && t.stop === 99 && t.target === 114 && t.why === "target" && Math.abs(t.r - 2) < 1e-9, `retest long fills: entry ${t.entry} stop ${t.stop} tgt ${t.target} why ${t.why} r ${t.r}`);
ok(Math.abs(t.pnl - 20) < 1e-9, `MNQ pnl 10pts x $2 = $20 (got ${t.pnl})`);

// 2) Candle touching both stop and target counts as a stop.
d = day("2026-11-03", [[575,99,104,99,103],[580,103,105,101,104],[585,104,120,90,105]], { pdh: 100 });
r = E.run([d], { ...base, setup: "retest", levels: ["pdh"], stopType: "signal", stopBuf: 2, targetR: 2 });
ok(r.trades[0] && r.trades[0].why === "stop" && r.trades[0].exit === 99, "both hit in one candle -> stop first");

// 3) Costs: 1 tick slippage each side + $1.50 commission, 1 MNQ.
r = E.run([d], { ...base, setup: "retest", levels: ["pdh"], stopType: "signal", stopBuf: 2, targetR: 2, slipTicks: 1, commission: 1.5 });
t = r.trades[0]; ok(t && t.entry === 104.25 && t.exit === 98.75 && Math.abs(t.pnl - (-5.5 * 2 - 1.5)) < 1e-9, `costs: entry ${t.entry} exit ${t.exit} pnl ${t.pnl}`);

// 4) Opening range breakout: OR 09:30-09:45 high 105 low 95; close 107 at 09:50 -> long, stop range low-0 = 95, risk 12, target 1R=119; time exit at 15:55.
d = day("2026-11-04", [[570,100,105,98,101],[575,101,104,95,99],[580,99,104,97,103],[585,103,108,102,107],[590,107,110,106,109],[950,109,111,108,110]]);
r = E.run([d], { ...base, setup: "orb", orStart: "09:30", orMins: 15, stopType: "range", stopBuf: 0, targetR: 1 });
t = r.trades[0] || {}; ok(t.entry === 107 && t.stop === 95 && t.target === 119 && t.why === "time" && t.exit === 110, `orb: entry ${t.entry} stop ${t.stop} tgt ${t.target} why ${t.why} exit ${t.exit}`);

// 5) UK clock: window 14:30-16:00 UK == 09:30-11:00 NY when shift 300.
r = E.run([d], { ...base, tz: "uk", start: "14:30", end: "16:00", exitBy: "20:55", orStart: "14:30", setup: "orb", orMins: 15, stopType: "range", stopBuf: 0, targetR: 1 });
ok(r.trades.length === 1 && r.trades[0].t === 585 + 300, "uk clock maps to NY bars, trade time shown in UK");

// 6) Short side + breakeven: break of pdl 100 down, retest, then +1R reached then back to entry -> breakeven exit.
d = day("2026-11-05", [[575,101,101,96,97],[580,97,99,96,96],[585,96,96,90,92],[590,92,97,91,96.5],[595,96,99,95,98]], { pdl: 100 });
r = E.run([d], { ...base, setup: "retest", levels: ["pdl"], stopType: "signal", stopBuf: 2, targetR: 3, be: true });
t = r.trades[0] || {}; ok(t.dir === -1 && t.entry === 96 && t.stop === 101 && t.why === "breakeven" && Math.abs(t.pnl) < 1e-9, `short BE: entry ${t.entry} stop ${t.stop} why ${t.why} pnl ${t.pnl}`);

// 7) Risk sizing: risk $100, stop 5 pts on MNQ ($10/contract) -> 10 contracts; NQ ($100) -> 1.
d = day("2026-11-06", [[575,99,104,99,103],[580,103,105,101,104],[585,104,115,103,114]], { pdh: 100 });
r = E.run([d], { ...base, setup: "retest", levels: ["pdh"], stopType: "signal", stopBuf: 2, sizing: "risk", risk: 100, inst: "MNQ" });
ok(r.trades[0] && r.trades[0].qty === 10, "risk sizing MNQ -> 10 contracts");
r = E.run([d], { ...base, setup: "retest", levels: ["pdh"], stopType: "signal", stopBuf: 2, sizing: "risk", risk: 100, inst: "NQ" });
ok(r.trades[0] && r.trades[0].qty === 1 && Math.abs(r.trades[0].pnl - 200) < 1e-9, "risk sizing NQ -> 1 contract, +$200");

// 8) Max trades & stop after loss.
const many = []; for (let k = 0; k < 3; k++) many.push(day("2026-11-1" + k, [[575,99,104,99,103],[580,103,105,101,104],[585,104,104,90,92]], { pdh: 100, pdl: 50 }));
r = E.run(many, { ...base, setup: "retest", levels: ["pdh"], maxTrades: 1 });
ok(r.trades.length === 3, "one trade per day across 3 days");
const s = E.stats(r.trades); ok(s.n === 3 && s.winRate === 0 && s.worstStreak === 3, `stats: n ${s.n} wr ${s.winRate} streak ${s.worstStreak}`);
// 9) No trade outside the window.
r = E.run([day("2026-11-07", [[575,99,104,99,103],[580,103,105,101,104],[585,104,115,103,114]], { pdh: 100 })], { ...base, setup: "retest", levels: ["pdh"], start: "10:00", end: "11:00" });
ok(r.trades.length === 0, "respects entry window");
console.log(fails ? `${fails} FAILED` : "ALL PASS");
// 10) No lookahead: overnight high at 100 broken at 08:05 NY must not trade; the 09:35 break and retest does.
{
  const d2 = day("2026-11-09", [[480,99,104,99,103],[485,103,105,101,104],[490,104,115,103,114],[565,99,99,97,98],[570,98,100,97,99],[575,99,104,99,103],[580,103,105,101,104],[585,104,115,103,114]], { onh: 100 });
  const r2 = E.run([d2], { ...base, setup: "retest", levels: ["onh"], start: "08:00", end: "11:00" });
  ok(r2.trades.length === 1 && r2.trades[0].t === 580, "overnight levels only used from 09:30 NY (no lookahead)");
}
console.log(fails ? `${fails} FAILED` : "ALL PASS");
// 11) Optimiser: longs win and shorts lose every day, so it should find "longs only", and it must hold on the unseen third.
{
  const ds = [];
  for (let i = 0; i < 90; i++) {
    const dt = new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
    ds.push(i % 2 ? day(dt, [[575,99,104,99,103],[580,103,105,101,104],[585,104,115,103,114]], { pdh: 100, pdl: 50 })
                  : day(dt, [[575,101,101,96,97],[580,97,99,96,96],[585,96,108,95,107]], { pdl: 100, pdh: 150 }));
  }
  const o = E.optimise(ds, { ...base, setup: "retest", levels: ["pdh", "pdl"], dir: "both", maxTrades: 1, targetR: 2 }, { budgetMs: 5000 });
  ok(o.improved && o.cfg.dir === "long" && o.best.test.expR > o.base.test.expR, `optimiser finds longs only (dir ${o.cfg.dir}, test ${o.base.test.expR.toFixed(2)} -> ${o.best.test.expR.toFixed(2)})`);
  ok(o.split.test[0] > o.split.train[1], "optimiser checks on later, unseen days");
  // Nothing to gain: every trade identical -> no change claimed.
  const flat = ds.filter((_, i) => i % 2);
  const o2 = E.optimise(flat, { ...base, setup: "retest", levels: ["pdh"], dir: "long", maxTrades: 1, targetR: 2 }, { budgetMs: 5000 });
  ok(o2.best.test.expR >= o2.base.test.expR - 1e-9, "optimiser never reports a worse version as better");
}
console.log(fails ? `${fails} FAILED` : "ALL PASS");
