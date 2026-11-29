# Constellation Trade & Co. — build plan

The goal: one place a prop-firm futures trader plans, logs, audits and learns. Everything stays static (GitHub Pages) plus Supabase, so it can be run from an iPad.

## Phase 1 — Audit and payments ✅ (this branch)
- **Trade audit** (Pro): every trade checked against the plan in force when it was logged: stop logged, risk vs plan, session window, max trades, trading after the loss limit, planned reward under 2R, re-entry within 10 minutes of a loss, and the trader's own "broke plan" mark. Discipline score, clean-day streak, cost per broken rule, clean vs flagged expectancy.
- Each new trade saves a snapshot of that day's plan, so changing tomorrow's plan doesn't rewrite yesterday's audit.
- **Stripe Payment Link** → Supabase Edge Function webhook → `subscriptions` table. Pricing on the landing page. `BETA_ALL_ACCESS` keeps it free during beta.
- Fixed: every view was showing at once because the page CSS overrode `hidden`.

## Phase 2 — Learn section, part 1: the maths ✅
Shipped as `learn.html`, plus a quick simulator on the landing page. Also shipped: sign-up/demo flow, first-run guide, imported-trade review, calendar and time-of-day stats, privacy and terms pages.

Original plan:
Interactive lessons where every number is computed live from the trader's inputs, so nothing has to be taken on trust:
- Expectancy and break-even win rate for any reward-to-risk.
- **Prop evaluation simulator**: Monte Carlo of passing vs blowing an evaluation given win rate, R, risk per trade, profit target, trailing drawdown and daily loss limit. Answers "what are my real odds at this size?"
- Risk of ruin and why sizing down after losses matters.
- Optional: run each one on the trader's own journal numbers (Pro).

## Phase 2.5 — Live session mode ✅
A focused screen for during the session (`app.html#live`): clear / cooldown / locked states, trades left, P&L against the daily stop, session timer, two-tap logging, cooldown after a loss, lockout at max trades, daily stop and session end. Overriding needs a written reason that's stored on the trade and flagged in the audit. Installable to the home screen; works in iPad Split View. The browser extension will reuse this logic.

## Phase 2.6 — Strategy Lab ✅
Rule builder (break & retest of key levels, opening range breakout, level rejection, EMA trend pullback) with stops, targets, breakeven, time windows in New York or UK time, sizing and costs. Runs over 5-minute Nasdaq 100 history built by a GitHub Action from Dukascopy and refreshed every weekday. Reports win rate, expectancy, drawdown, losing streaks, first-half vs second-half, time-of-day, weekday, setup and monthly breakdowns, full trade list and CSV. Feeds its numbers into the prop evaluation simulator. Strategies save to the trader's account and share by link.

## Phase 2.7 — Prop accounts and share cards ✅
Accounts view with trailing-drawdown room, target distance, daily limit and odds of passing from the current position; trades tagged to accounts from live, import and the form (copier-safe). Live screen locks when one more loss would breach. Share cards: 1080×1350 image of the week, month or all time, in $ or R.

## Phase 3 — Browser extension (Chrome, Manifest V3)
- Signs in with the same Supabase account and reads that day's plan and trades.
- **Rule warnings**: a small overlay on TradingView and Tradovate showing trades left, P&L vs loss limit and time left in the session window; turns red and warns when the plan says stop. It never places, blocks or changes orders.
- **Quick log** from the overlay in two taps.
- **Auto-logging**: Tradovate first, by reading fills from the page the trader already has open. The page layout has to be mapped against a live, logged-in Tradovate tab before this can be built reliably, and it'll need re-checking whenever Tradovate changes its page. TradingView's own trade panel varies by broker, so it starts with warnings and quick log only.
- Limits: Chrome extensions run on desktop Chrome/Edge/Brave, not on iPad Safari, so it needs testing on a computer. Chrome Web Store listing is a one-off $5 developer fee.

## Phase 4 — Research library (Learn, part 2)
Built only on backtests that have actually been run, each published with its method: instrument, date range, data source, rules written out in full, costs and slippage assumed, sample size, and out-of-sample results. Losing and inconclusive results get published too. First study: the break-and-retest on MNQ from Project Constellation. Nothing goes up as "research" until the test behind it exists. Research pages are Pro-only, enforced by database rules.

## Later
- Weekly email review, TopstepX/Lucid/Tradovate CSV presets, coach notes from the journal, team/mentor sharing.
