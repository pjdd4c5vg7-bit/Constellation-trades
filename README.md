# Constellation Trade & Co.

A trading journal for prop-firm futures traders: plan the session, log every trade, and see what breaking your own rules costs you.

## What's in here

| File | What it is |
|---|---|
| `index.html` | The landing page: sign-up, demo, quick pass simulator, pricing, FAQ |
| `lab.html`, `lab-engine.js` | Strategy Lab: build rules, backtest them on 5-minute Nasdaq history |
| `supabase/functions/backtest/` | Runs Lab tests, the optimiser (Pro only sees the rules; status `active`, `trialing` or `comp` in `subscriptions`) and the Shadow trader on the server. The licensed MNQ history (`mnq.json`, built with `scripts/import_mnq_csv.py`) lives in the private `market-data` storage bucket and is never sent to browsers. Keep `lab-engine.js` here in sync with the root copy. |
| `supabase/functions/strategy-parse/` | Reads a trader's own description of a strategy with Claude and turns it into Lab rules. Needs the `ANTHROPIC_API_KEY` secret (Supabase → Edge Functions → Secrets). Capped at 40 a day per user (`lab_usage` table). |
| `learn.html` | Free lessons: expectancy, prop evaluation simulator, losing streaks, sizing |
| `privacy.html`, `terms.html` | Privacy policy and terms of use (set `CONTACT_EMAIL` in `config.js`) |
| `favicon.svg`, `og.png` | Browser icon and the preview image shown when the link is shared |
| `app.html` | The journal: sign-up, Today, Live session, Journal (imports + review), Stats, Audit, Sky |
| `manifest.webmanifest`, `icon-*.png` | Lets traders add the journal to their home screen as an app |
| `config.js` | Your Supabase address and public key |
| `schema.sql` | The database tables and the privacy rules that keep every trader's data their own |
| `supabase/functions/stripe-webhook/index.ts` | Tells Supabase who has paid for Pro, using Stripe's webhook |
| `ROADMAP.md` | The build plan: audit, payments, browser extension, research library |

No build step. Every file runs as it is.

## Setup (all doable from an iPad)

1. **Database.** In Supabase, open your project, go to **SQL Editor → New query**, paste everything from `schema.sql`, and tap **Run**.
2. **Keys.** In Supabase, go to **Project Settings → API**. Copy the **Project URL** and the **anon public** key into `config.js` (edit the file on GitHub with the pencil icon, then commit).
3. **Go live.** On GitHub, go to this repo's **Settings → Pages**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save. The site appears at `https://pjdd4c5vg7-bit.github.io/Constellation-trades/` after a minute or two.
4. **Sign-in links.** In Supabase, go to **Authentication → URL Configuration**. Set **Site URL** to the address from step 3 and add `.../app.html` under **Redirect URLs**, so confirmation and password-reset emails bring people back to the journal.

## Payments (Stripe Payment Link)

How it works: a signed-in trader taps **Go Pro**, the app sends them to your Stripe Payment Link with their account ID attached, Stripe calls the `stripe-webhook` function when they pay, and the function marks them as Pro in the `subscriptions` table. Do every step in **test mode** first (the toggle in Stripe's top bar), then repeat steps 2, 3 and 6 in live mode, because test and live are kept separate.

1. **Database.** Run the latest `schema.sql` again in Supabase's SQL Editor. It's safe to re-run and adds the `subscriptions` table.
2. **Product.** Stripe → **Product catalogue → Add product**. Name it *Constellation Pro*, choose **Recurring**, **£20.00 GBP**, **Monthly**. Save.
3. **Payment Link.** Stripe → **Payment Links → New**. Pick *Constellation Pro*. On the **After payment** tab choose **Don't show confirmation page** and enter `https://pjdd4c5vg7-bit.github.io/Constellation-trades/app.html?paid=1#audit`. Create it, copy the `https://buy.stripe.com/...` link and paste it into `STRIPE_PAYMENT_LINK` in `config.js`.
4. **Billing page.** Stripe → **Settings → Billing → Customer portal**. Turn it on, allow cancelling, and copy the **login link** into `STRIPE_PORTAL_LINK` in `config.js`.
5. **Webhook function.** Supabase → **Edge Functions → Deploy a new function → Via editor**. Name it `stripe-webhook`, paste in everything from `supabase/functions/stripe-webhook/index.ts`, and deploy. In the function's settings, turn **off** JWT verification (Stripe can't log in to Supabase; the function checks Stripe's signature instead).
6. **Webhook in Stripe.** Stripe → **Developers → Webhooks → Add endpoint**. URL: `https://jcpkgjisgouvdslmausw.supabase.co/functions/v1/stripe-webhook`. Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`. Save, then reveal and copy the **signing secret** (`whsec_...`).
7. **Secrets.** Supabase → **Edge Functions → Secrets**. Add `STRIPE_SECRET_KEY` (Stripe → Developers → API keys → Secret key) and `STRIPE_WEBHOOK_SECRET` (the `whsec_...` from step 6). Never paste either into this repo.
8. **Test.** Set `BETA_ALL_ACCESS = false` in `config.js`, sign in to the journal, tap **Go Pro** and pay with card `4242 4242 4242 4242`, any future date, any CVC. You should land back on the Audit tab unlocked. If not, check Stripe → Webhooks → your endpoint for failed deliveries.

While the beta runs, leave `BETA_ALL_ACCESS = true` so testers get Pro free. Pro unlocking is checked in the browser, which is fine for the audit (it only reads the trader's own data). Paid content like the research library will be locked by database rules too when it ships.

## Notes

- Never put the Supabase **service_role** key or your database password in this repo. Only the anon key goes in `config.js`.
- This is a journal and planning tool. It does not give financial advice or trade signals.
