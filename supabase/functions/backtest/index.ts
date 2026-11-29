// Supabase Edge Function: backtest
// Runs a Strategy Lab test on the licensed MNQ history, which lives in the private "market-data"
// bucket and never leaves the server. Signed-in traders get results (trades and stats), not candles.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import "./lab-engine.js";
// deno-lint-ignore no-explicit-any
const E = (globalThis as any).LabEngine;

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

// The whole history is one file, mnq.json = {index, years: {"2022": {days: [...]}, ...}}, uploaded once to the
// private bucket. It is decoded on first use and kept in memory while the function stays warm.
// deno-lint-ignore no-explicit-any
let INDEX: any = null; let DAYS: any[] = []; let loadedAt = 0;
async function load() {
  if (INDEX && Date.now() - loadedAt < 6 * 3600e3) return;
  const { data, error } = await admin.storage.from("market-data").download("mnq.json");
  if (error || !data) throw new Error("Market data isn't uploaded yet.");
  const b = JSON.parse(await data.text());
  INDEX = b.index;
  DAYS = INDEX.years.flatMap((y: number) => (b.years[String(y)]?.days || []).map(E.decodeDay));
  loadedAt = Date.now();
}
async function loadDays(period: string) {
  await load();
  const last = new Date(INDEX.last + "T12:00:00Z");
  const from = period === "all" ? INDEX.first : new Date(last.getTime() - Number(period || 24) * 30.44 * 864e5).toISOString().slice(0, 10);
  return DAYS.filter((d: { date: string }) => d.date >= from);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "meta") { await load(); const i = INDEX; return json({ index: { first: i.first, last: i.last, days: i.days, source: i.source, kind: i.kind } }); }
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(token);
    if (!u?.user) return json({ error: "Sign in to use the Strategy Lab." }, 401);
    const days = await loadDays(String(body.period || "24"));
    const t0 = performance.now(), res = E.run(days, body.cfg || {});
    return json({ trades: res.trades, skipped: res.skipped, cfg: res.cfg, days: { n: days.length, first: days[0]?.date, last: days[days.length - 1]?.date }, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
