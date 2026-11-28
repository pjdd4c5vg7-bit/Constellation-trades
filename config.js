// Constellation Trade & Co. — connection settings.
// Fill these in from Supabase: Project Settings → API.
// The anon key is meant to be public. Your data is protected by the
// row-level security rules in schema.sql, not by hiding this key.
window.SUPABASE_URL = "https://jcpkgjisgouvdslmausw.supabase.co";
window.SUPABASE_ANON_KEY = "sb_publishable_v0h29j7c0bmPTdlcSK0D9g__7EFaSen";

// Stripe (see README → Payments). Both are public links, safe to commit.
// Payment Link from Stripe → Payment Links, e.g. "https://buy.stripe.com/abc123"
window.STRIPE_PAYMENT_LINK = "https://buy.stripe.com/00w9AT5956y20Cbg4Sfbq00";
// Customer portal login link from Stripe → Settings → Billing → Customer portal
window.STRIPE_PORTAL_LINK = "";
// While true, every signed-in tester gets Pro features free. Set to false to start charging.
window.BETA_ALL_ACCESS = true;

// Support / privacy contact shown on the Privacy and Terms pages. Leave empty to show a fallback.
window.CONTACT_EMAIL = "";
