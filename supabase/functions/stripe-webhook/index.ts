// Supabase Edge Function: stripe-webhook
// Stripe calls this after checkout and whenever a subscription changes.
// It records the trader's Pro status in public.subscriptions.
//
// Secrets to set in Supabase (Edge Functions → Secrets):
//   STRIPE_SECRET_KEY       sk_live_... (or sk_test_... while testing)
//   STRIPE_WEBHOOK_SECRET   whsec_...  (from the Stripe webhook endpoint)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
// Turn OFF "Enforce JWT verification" for this function: Stripe can't send a Supabase login.

import Stripe from "npm:stripe@17.7.0";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "");
const whsec = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function periodEnd(sub: Stripe.Subscription): string | null {
  // Newer Stripe API versions keep the period on the subscription item.
  // deno-lint-ignore no-explicit-any
  const t = (sub as any).current_period_end ?? (sub.items?.data?.[0] as any)?.current_period_end;
  return t ? new Date(t * 1000).toISOString() : null;
}

async function saveSub(sub: Stripe.Subscription, userId?: string | null) {
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  let uid = userId ?? null;
  if (!uid) {
    const { data } = await db.from("subscriptions").select("user_id").eq("stripe_customer_id", customer).maybeSingle();
    uid = data?.user_id ?? null;
  }
  // A subscription event can arrive before checkout.session.completed. That's fine:
  // the checkout event links the customer to the trader and saves the same data.
  if (!uid) { console.log("No trader linked yet for", customer); return; }
  const { error } = await db.from("subscriptions").upsert({
    user_id: uid,
    stripe_customer_id: customer,
    stripe_subscription_id: sub.id,
    status: sub.status,
    price_id: sub.items?.data?.[0]?.price?.id ?? null,
    current_period_end: periodEnd(sub),
    cancel_at_period_end: sub.cancel_at_period_end,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, req.headers.get("stripe-signature") ?? "", whsec, undefined, cryptoProvider);
  } catch (e) {
    return new Response(`Bad signature: ${(e as Error).message}`, { status: 400 });
  }
  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const s = event.data.object as Stripe.Checkout.Session;
        const uid = s.client_reference_id;
        if (s.mode === "subscription" && s.subscription && uid && UUID.test(uid)) {
          const id = typeof s.subscription === "string" ? s.subscription : s.subscription.id;
          await saveSub(await stripe.subscriptions.retrieve(id), uid);
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await saveSub(event.data.object as Stripe.Subscription);
        break;
    }
  } catch (e) {
    console.error(e);
    return new Response("Handler error", { status: 500 }); // Stripe retries automatically
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "content-type": "application/json" } });
});
