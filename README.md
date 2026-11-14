# Constellation Trade & Co.

A trading journal for prop-firm futures traders: plan the session, log every trade, and see what breaking your own rules costs you.

## What's in here

| File | What it is |
|---|---|
| `index.html` | The landing page, with the beta waitlist sign-up |
| `app.html` | The journal: sign-in, Today, Journal (with TopstepX import), Stats, Sky |
| `config.js` | Your Supabase address and public key |
| `schema.sql` | The database tables and the privacy rules that keep every trader's data their own |

No build step. Every file runs as it is.

## Setup (all doable from an iPad)

1. **Database.** In Supabase, open your project, go to **SQL Editor → New query**, paste everything from `schema.sql`, and tap **Run**.
2. **Keys.** In Supabase, go to **Project Settings → API**. Copy the **Project URL** and the **anon public** key into `config.js` (edit the file on GitHub with the pencil icon, then commit).
3. **Go live.** On GitHub, go to this repo's **Settings → Pages**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save. The site appears at `https://pjdd4c5vg7-bit.github.io/Constellation-trades/` after a minute or two.
4. **Sign-in links.** In Supabase, go to **Authentication → URL Configuration**. Set **Site URL** to the address from step 3 and add `.../app.html` under **Redirect URLs**, so confirmation and password-reset emails bring people back to the journal.

## Notes

- Never put the Supabase **service_role** key or your database password in this repo. Only the anon key goes in `config.js`.
- This is a journal and planning tool. It does not give financial advice or trade signals.
