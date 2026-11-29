/* Constellation Strategy Lab engine.
   Runs a rule-based Nasdaq strategy over 5-minute session bars and returns every trade.
   Works in the browser (window.LabEngine) and in Node (module.exports) so it can be tested.

   Fill rules (kept deliberately conservative and stated on the page):
   - Signals are checked when a candle closes; entry is at that close, plus slippage.
   - From the next candle on, the stop is checked before the target, so a candle that
     touches both counts as a loss.
   - Open trades are closed at the close of the candle that ends at the "exit by" time. */
(function (root) {
  const PV = { MNQ: 2, NQ: 20 };
  const LEVEL_NAMES = { pdh: "Prev day high", pdl: "Prev day low", pdc: "Prev day close", onh: "Overnight high", onl: "Overnight low", orh: "Opening range high", orl: "Opening range low", round: "Round number" };

  const toMin = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "")); return m ? +m[1] * 60 + +m[2] : null; };

  // Raw year file day -> decoded day with prices in points.
  function decodeDay(d) {
    const n = d.k.length, t = new Int16Array(n), o = new Float64Array(n), h = new Float64Array(n), l = new Float64Array(n), c = new Float64Array(n);
    for (let i = 0; i < n; i++) { const b = d.k[i]; t[i] = b[0] * 5; o[i] = (d.b + b[1]) / 4; h[i] = (d.b + b[2]) / 4; l[i] = (d.b + b[3]) / 4; c[i] = (d.b + b[4]) / 4; }
    const lv = (d.lv || []).map(v => v == null ? null : (d.b + v) / 4);
    const dow = new Date(d.d + "T12:00:00Z").getUTCDay();
    return { date: d.d, dow, ukShift: d.x, t, o, h, l, c, n, lv: { pdh: lv[0], pdl: lv[1], pdc: lv[2], onh: lv[3], onl: lv[4] } };
  }

  function ema(arr, len) {
    const out = new Float64Array(arr.length), k = 2 / (len + 1);
    let e = arr[0]; for (let i = 0; i < arr.length; i++) { e = i ? arr[i] * k + e * (1 - k) : arr[i]; out[i] = e; }
    return out;
  }
  function atr(day, len) {
    const out = new Float64Array(day.n); let a = day.h[0] - day.l[0];
    for (let i = 0; i < day.n; i++) {
      const tr = i ? Math.max(day.h[i] - day.l[i], Math.abs(day.h[i] - day.c[i - 1]), Math.abs(day.l[i] - day.c[i - 1])) : day.h[i] - day.l[i];
      a = i ? (a * (len - 1) + tr) / len : tr; out[i] = a;
    }
    return out;
  }

  const DEFAULTS = {
    name: "My strategy", notes: "", setup: "retest", dir: "both", tz: "ny",
    start: "09:30", end: "11:30", exitBy: "15:55",
    orStart: "09:30", orMins: 15, orRetest: false,
    levels: ["pdh", "pdl", "onh", "onl", "orh", "orl"], roundStep: 100, breakMin: 0, retestTol: 2, retestBars: 6,
    emaFast: 20, emaTrend: 50,
    stopType: "signal", stopBuf: 2, stopPts: 20, atrMult: 1.5, minStop: 2, maxStop: 0,
    targetType: "r", targetR: 2, targetPts: 40, be: false,
    maxTrades: 2, stopAfterLoss: false, stopAfterWin: false,
    inst: "MNQ", sizing: "fixed", contracts: 1, risk: 100, commission: 1.5, slipTicks: 1
  };

  function run(days, cfg) {
    const s = Object.assign({}, DEFAULTS, cfg);
    const pv = PV[s.inst] || 2, slip = (Number(s.slipTicks) || 0) * 0.25;
    const trades = [], skipped = { wide: 0, narrow: 0, size: 0 };
    const sideOK = d => s.dir === "both" || s.dir === d;
    for (const day of days) {
      const shift = s.tz === "uk" ? day.ukShift : 0;          // UK minutes = NY minutes + shift
      const W0 = toMin(s.start) - shift, W1 = toMin(s.end) - shift, X = toMin(s.exitBy) - shift;
      if (W0 == null || W1 == null || isNaN(W0) || isNaN(W1)) continue;
      const orS = toMin(s.orStart) - shift, orE = orS + Number(s.orMins || 15);
      let orh = null, orl = null;
      const needEMA = s.setup === "ema", eF = needEMA ? ema(day.c, s.emaFast) : null, eT = needEMA ? ema(day.c, s.emaTrend) : null;
      const at = s.stopType === "atr" ? atr(day, 14) : null;
      // Level book: name -> {px, up: state, dn: state}
      const lv = [];
      const addLv = (key, px) => { if (px != null && isFinite(px) && !lv.some(x => Math.abs(x.px - px) < 0.5)) lv.push({ key, px, up: null, dn: null, usedUp: false, usedDn: false }); };
      const wantLv = new Set(s.levels || []);
      for (const k of ["pdh", "pdl", "pdc"]) if (wantLv.has(k)) addLv(k, day.lv[k]);
      let onAdded = false;   // overnight high/low are only final at the New York open, so no peeking before 09:30
      let taken = 0, lost = false, won = false, pos = null, orbUp = false, orbDn = false, orbPend = null, roundDone = false;

      for (let i = 0; i < day.n; i++) {
        const t = day.t[i], tEnd = t + 5, o = day.o[i], h = day.h[i], l = day.l[i], c = day.c[i];
        if (!onAdded && t >= 570) { onAdded = true; for (const k of ["onh", "onl"]) if (wantLv.has(k)) addLv(k, day.lv[k]); }
        // opening range
        if (t >= orS && t < orE) { orh = orh == null ? h : Math.max(orh, h); orl = orl == null ? l : Math.min(orl, l); }
        if (tEnd === orE && orh != null) { if (wantLv.has("orh")) addLv("orh", orh); if (wantLv.has("orl")) addLv("orl", orl); }
        if (wantLv.has("round") && !roundDone && t >= W0 - 60) {
          const step = Number(s.roundStep) || 100, base = Math.round(c / step) * step;
          for (let m = -2; m <= 2; m++) addLv("round", base + m * step);
          roundDone = true;
        }
        // manage open position (from the candle after entry)
        if (pos && i > pos.i) {
          let exit = null, why = "";
          if (pos.dir > 0) { if (l <= pos.stop) { exit = pos.stop - slip; why = pos.stop === pos.entryRaw ? "breakeven" : "stop"; } else if (pos.target != null && h >= pos.target) { exit = pos.target; why = "target"; } }
          else { if (h >= pos.stop) { exit = pos.stop + slip; why = pos.stop === pos.entryRaw ? "breakeven" : "stop"; } else if (pos.target != null && l <= pos.target) { exit = pos.target; why = "target"; } }
          if (exit == null && s.be && !pos.beDone) {
            if ((pos.dir > 0 && h >= pos.entryRaw + pos.risk) || (pos.dir < 0 && l <= pos.entryRaw - pos.risk)) { pos.stop = pos.entryRaw; pos.beDone = true; }
          }
          if (exit == null && X != null && tEnd >= X) { exit = c - pos.dir * slip; why = "time"; }
          if (exit == null && i === day.n - 1) { exit = c - pos.dir * slip; why = "time"; }
          if (exit != null) {
            const pts = (exit - pos.entry) * pos.dir, pnl = pts * pv * pos.qty - Number(s.commission || 0) * pos.qty;
            const r = pnl / (pos.risk * pv * pos.qty);
            trades.push({ date: day.date, dow: day.dow, t: pos.t + shift, tExit: tEnd + shift, dir: pos.dir, setup: pos.label, entry: pos.entry, stop: pos.stop0, target: pos.target, exit, why, qty: pos.qty, pts, pnl, r, risk: pos.risk * pv * pos.qty });
            taken++; if (pnl < 0) lost = true; else if (pnl > 0) won = true;
            pos = null;
          }
          if (pos) continue;
        } else if (pos) continue;

        // look for a signal on this candle's close
        const inWindow = t >= W0 && tEnd <= W1 + 5 && t < W1;
        const allowed = inWindow && (!s.maxTrades || taken < s.maxTrades) && !(s.stopAfterLoss && lost) && !(s.stopAfterWin && won) && !(X != null && tEnd >= X);
        let sig = null;   // {dir, level, label}
        const prevC = i ? day.c[i - 1] : o;

        if (s.setup === "orb" && orh != null && tEnd > orE) {
          if (!s.orRetest) {
            if (!orbUp && c > orh + s.breakMin && prevC <= orh + s.breakMin) { orbUp = true; if (allowed && sideOK("long")) sig = { dir: 1, level: orh, label: "Opening range break" }; }
            else if (!orbDn && c < orl - s.breakMin && prevC >= orl - s.breakMin) { orbDn = true; if (allowed && sideOK("short")) sig = { dir: -1, level: orl, label: "Opening range break" }; }
          } else {
            if (!orbPend) {
              if (!orbUp && c > orh + s.breakMin) { orbUp = true; orbPend = { dir: 1, px: orh, i }; }
              else if (!orbDn && c < orl - s.breakMin) { orbDn = true; orbPend = { dir: -1, px: orl, i }; }
            } else if (i - orbPend.i > s.retestBars) orbPend = null;
            else if (orbPend.dir > 0 && l <= orbPend.px + s.retestTol && c > orbPend.px) { if (allowed && sideOK("long")) sig = { dir: 1, level: orbPend.px, label: "Opening range retest" }; orbPend = null; }
            else if (orbPend.dir < 0 && h >= orbPend.px - s.retestTol && c < orbPend.px) { if (allowed && sideOK("short")) sig = { dir: -1, level: orbPend.px, label: "Opening range retest" }; orbPend = null; }
            else if ((orbPend.dir > 0 && c < orbPend.px - s.retestTol) || (orbPend.dir < 0 && c > orbPend.px + s.retestTol)) orbPend = null;
          }
        }

        if ((s.setup === "retest" || s.setup === "fade") && lv.length) {
          for (const L of lv) {
            if (sig) break;
            if (s.setup === "retest") {
              // break up: close beyond after closing at/below; then retest within N candles and close back above
              if (L.up != null) {
                if (i - L.up > s.retestBars || c < L.px - s.retestTol) L.up = null;
                else if (i > L.up && l <= L.px + s.retestTol && c > L.px && !L.usedUp) { L.usedUp = true; L.up = null; if (allowed && sideOK("long")) sig = { dir: 1, level: L.px, label: LEVEL_NAMES[L.key] + " retest" }; }
              } else if (!L.usedUp && c > L.px + s.breakMin && prevC <= L.px) L.up = i;
              if (sig) break;
              if (L.dn != null) {
                if (i - L.dn > s.retestBars || c > L.px + s.retestTol) L.dn = null;
                else if (i > L.dn && h >= L.px - s.retestTol && c < L.px && !L.usedDn) { L.usedDn = true; L.dn = null; if (allowed && sideOK("short")) sig = { dir: -1, level: L.px, label: LEVEL_NAMES[L.key] + " retest" }; }
              } else if (!L.usedDn && c < L.px - s.breakMin && prevC >= L.px) L.dn = i;
            } else {
              // fade: wick through the level, close back on the original side
              if (!L.usedDn && h >= L.px && c < L.px - s.breakMin && prevC < L.px && inWindow) { L.usedDn = true; if (allowed && sideOK("short")) sig = { dir: -1, level: L.px, label: LEVEL_NAMES[L.key] + " rejection" }; }
              else if (!L.usedUp && l <= L.px && c > L.px + s.breakMin && prevC > L.px && inWindow) { L.usedUp = true; if (allowed && sideOK("long")) sig = { dir: 1, level: L.px, label: LEVEL_NAMES[L.key] + " rejection" }; }
            }
          }
        }

        if (s.setup === "ema" && allowed && i > 0) {
          const f = eF[i], tr = eT[i];
          if (sideOK("long") && c > tr && f > tr && l <= f + s.retestTol && c > f && c > o) sig = { dir: 1, level: f, label: "Pullback to EMA " + s.emaFast };
          else if (sideOK("short") && c < tr && f < tr && h >= f - s.retestTol && c < f && c < o) sig = { dir: -1, level: f, label: "Pullback to EMA " + s.emaFast };
        }

        if (!sig || !allowed) continue;
        // stop and target
        const d = sig.dir, entryRaw = c, entry = c + d * slip;
        let stop;
        if (s.stopType === "signal") stop = d > 0 ? l - s.stopBuf : h + s.stopBuf;
        else if (s.stopType === "level") stop = d > 0 ? sig.level - s.stopBuf : sig.level + s.stopBuf;
        else if (s.stopType === "range" && orh != null) stop = d > 0 ? orl - s.stopBuf : orh + s.stopBuf;
        else if (s.stopType === "atr") stop = entryRaw - d * at[i] * s.atrMult;
        else stop = entryRaw - d * Number(s.stopPts || 20);
        stop = Math.round(stop * 4) / 4;
        const risk = (entryRaw - stop) * d;
        if (!(risk > 0) || risk < (Number(s.minStop) || 0)) { skipped.narrow++; continue; }
        if (Number(s.maxStop) && risk > Number(s.maxStop)) { skipped.wide++; continue; }
        let qty = Math.max(1, Math.round(Number(s.contracts) || 1));
        if (s.sizing === "risk") { qty = Math.floor((Number(s.risk) || 0) / (risk * pv)); if (qty < 1) { skipped.size++; continue; } }
        let target = null;
        if (s.targetType === "r") target = entryRaw + d * risk * Number(s.targetR || 2);
        else if (s.targetType === "pts") target = entryRaw + d * Number(s.targetPts || 40);
        if (target != null) target = Math.round(target * 4) / 4;
        pos = { i, t, dir: d, entry, entryRaw, stop, stop0: stop, target, risk, qty, label: sig.label, beDone: false };
      }
    }
    return { trades, skipped, cfg: s };
  }

  function stats(trades) {
    const n = trades.length, wins = trades.filter(x => x.pnl > 0), losses = trades.filter(x => x.pnl <= 0);
    const sum = a => a.reduce((s, x) => s + x, 0), net = sum(trades.map(x => x.pnl));
    const gw = sum(wins.map(x => x.pnl)), gl = -sum(losses.map(x => x.pnl));
    let eq = 0, peak = 0, dd = 0, streak = 0, worst = 0;
    const days = {};
    for (const x of trades) {
      eq += x.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq);
      if (x.pnl <= 0) { streak++; worst = Math.max(worst, streak); } else streak = 0;
      days[x.date] = (days[x.date] || 0) + x.pnl;
    }
    const dv = Object.values(days);
    return {
      n, winRate: n ? wins.length / n : 0, net, pf: gl ? gw / gl : (gw ? Infinity : 0),
      avgWinR: wins.length ? sum(wins.map(x => x.r)) / wins.length : 0, avgLossR: losses.length ? sum(losses.map(x => x.r)) / losses.length : 0,
      expR: n ? sum(trades.map(x => x.r)) / n : 0, expUsd: n ? net / n : 0, maxDD: dd, worstStreak: worst,
      daysTraded: dv.length, bestDay: dv.length ? Math.max(...dv) : 0, worstDay: dv.length ? Math.min(...dv) : 0,
      avgRisk: n ? sum(trades.map(x => x.risk)) / n : 0
    };
  }


  // ---------- optimiser ----------
  // Searches small, sensible tweaks to the trader's own rules on the first two-thirds of the history, then checks
  // the winner on the last third, which the search never saw. A tweak only counts if it also holds up there.
  const addMin = (hhmm, d) => { const m = toMin(hhmm); if (m == null) return null; const x = m + d; return x < 0 || x > 1435 ? null : String(Math.floor(x / 60)).padStart(2, "0") + ":" + String(x % 60).padStart(2, "0"); };
  function knobs(c) {
    const K = [];
    K.push(["target", [1, 1.5, 2, 2.5, 3, 4].map(r => ({ targetType: "r", targetR: r })).concat([{ targetType: "eod" }])]);
    const stops = { retest: ["signal", "level", "atr"], orb: ["signal", "range", "atr"], fade: ["signal", "level", "atr"], ema: ["signal", "atr"] }[c.setup] || ["signal"];
    K.push(["stopType", stops.map(s => ({ stopType: s }))]);
    K.push(["stopBuf", [0, 1, 2, 3, 5].map(v => ({ stopBuf: v }))]);
    // Don't move a cash-session start back into the overnight session.
    const open = c.tz === "uk" ? "14:30" : "09:30", floor = c.start >= open ? open : "00:00";
    K.push(["start", [-15, 15, 30].map(d => ({ start: addMin(c.start, d) })).filter(x => x.start && x.start >= floor && x.start < c.end)]);
    K.push(["end", [-60, -30, 30, 60].map(d => ({ end: addMin(c.end, d) })).filter(x => x.end && x.end > c.start && (!c.exitBy || x.end < c.exitBy))]);
    K.push(["maxTrades", [1, 2, 3, 4].map(v => ({ maxTrades: v }))]);
    K.push(["stopAfterLoss", [{ stopAfterLoss: true }, { stopAfterLoss: false }]]);
    K.push(["be", [{ be: true }, { be: false }]]);
    K.push(["dir", ["both", "long", "short"].map(v => ({ dir: v }))]);
    if (c.setup === "retest") { K.push(["retestBars", [3, 6, 10].map(v => ({ retestBars: v }))]); K.push(["retestTol", [1, 2, 3, 5].map(v => ({ retestTol: v }))]); }
    if (c.setup === "orb") { K.push(["orMins", [5, 15, 30].map(v => ({ orMins: v }))]); K.push(["orRetest", [{ orRetest: true }, { orRetest: false }]]); }
    if (c.setup === "ema") { K.push(["emaFast", [9, 20, 34].map(v => ({ emaFast: v }))]); K.push(["emaTrend", [50, 100, 200].map(v => ({ emaTrend: v }))]); }
    if (c.setup === "fade") K.push(["breakMin", [0, 1, 2, 4].map(v => ({ breakMin: v }))]);
    return K;
  }
  const OPT_KEYS = ["targetType", "targetR", "stopType", "stopBuf", "start", "end", "maxTrades", "stopAfterLoss", "be", "dir", "retestBars", "retestTol", "orMins", "orRetest", "emaFast", "emaTrend", "breakMin"];
  function optimise(days, cfg, opts) {
    const o = Object.assign({ budgetMs: 900, now: () => Date.now() }, opts), t0 = o.now();
    const base = Object.assign({}, DEFAULTS, cfg), cut = Math.floor(days.length * 2 / 3);
    const train = days.slice(0, cut), test = days.slice(cut);
    const evalOn = (d, c) => stats(run(d, c).trades);
    const baseTrain = evalOn(train, base), minN = Math.max(20, Math.floor(baseTrain.n * 0.4));
    const score = s => s.n < minN ? -Infinity : s.expR * Math.sqrt(s.n);
    let best = base, bestScore = score(baseTrain), bestTrain = baseTrain, tries = 1;
    for (let pass = 0; pass < 2; pass++) {
      for (const [, cands] of knobs(best)) {
        for (const ch of cands) {
          if (o.now() - t0 > o.budgetMs) break;
          const c = Object.assign({}, best, ch);
          if (Object.keys(ch).every(k => best[k] === ch[k])) continue;
          const s = evalOn(train, c); tries++;
          const sc = score(s);
          if (sc > bestScore + 1e-9) { best = c; bestScore = sc; bestTrain = s; }
        }
      }
    }
    const baseTest = evalOn(test, base), bestTest = evalOn(test, best);
    const changes = OPT_KEYS.filter(k => JSON.stringify(best[k]) !== JSON.stringify(base[k]) && !(k === "targetR" && best.targetType === "eod")).map(k => ({ key: k, from: base[k], to: best[k] }));
    const improved = changes.length > 0 && bestTest.n >= 10 && bestTest.expR > 0 && bestTest.expR >= baseTest.expR + 0.03;
    const pick = s => ({ n: s.n, winRate: s.winRate, expR: s.expR, net: s.net, maxDD: s.maxDD, pf: isFinite(s.pf) ? s.pf : null });
    return {
      improved, changes, cfg: improved ? best : base, tries, ms: o.now() - t0,
      split: { train: [train[0]?.date, train[train.length - 1]?.date], test: [test[0]?.date, test[test.length - 1]?.date] },
      base: { train: pick(baseTrain), test: pick(baseTest) }, best: { train: pick(bestTrain), test: pick(bestTest) }
    };
  }

  const api = { decodeDay, run, stats, optimise, DEFAULTS, PV, LEVEL_NAMES, toMin };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.LabEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
