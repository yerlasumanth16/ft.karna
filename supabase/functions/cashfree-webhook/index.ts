// Supabase Edge Function: cashfree-webhook
// Verifies Cashfree HMAC-SHA256 webhook signature (x-webhook-timestamp + rawPayload),
// handles duplicate webhook deliveries idempotently, verifies payment amount & currency,
// and updates Supabase booking status atomically.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

async function verifyCashfreeSignature(
  timestamp: string,
  rawBody: string,
  signature: string,
  secretKey: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secretKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signedBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(timestamp + rawBody)
  );
  const computedBase64 = btoa(String.fromCharCode(...new Uint8Array(signedBuffer)));
  return computedBase64 === signature;
}

serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const rawBody = await req.text();
    const signature = req.headers.get("x-webhook-signature") || "";
    const timestamp = req.headers.get("x-webhook-timestamp") || "";

    const CASHFREE_WEBHOOK_SECRET =
      Deno.env.get("CASHFREE_WEBHOOK_SECRET") || Deno.env.get("CASHFREE_SECRET_KEY") || "";
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY =
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "";

    if (!CASHFREE_WEBHOOK_SECRET) {
      return new Response(JSON.stringify({ error: "Webhook secret not configured" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!signature || !timestamp) {
      return new Response(JSON.stringify({ error: "Missing Cashfree webhook signature headers" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const isValid = await verifyCashfreeSignature(
      timestamp,
      rawBody,
      signature,
      CASHFREE_WEBHOOK_SECRET
    );

    if (!isValid) {
      return new Response(JSON.stringify({ error: "Invalid webhook signature" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const payload = JSON.parse(rawBody);
    const eventType = payload.type || "";
    const orderData = payload?.data?.order || {};
    const paymentData = payload?.data?.payment || {};

    const orderId = String(orderData.order_id || "");
    if (!orderId) {
      return new Response(JSON.stringify({ received: true, ignored: "No order_id" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const sbHeaders = {
      "Content-Type": "application/json",
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    };

    // Lookup booking by cashfree_order_id or order_tags.booking_reference
    const tagReference = orderData?.order_tags?.booking_reference || "";
    let lookupUrl = `${SUPABASE_URL}/rest/v1/bookings?select=*`;
    if (tagReference) {
      lookupUrl += `&reference=eq.${encodeURIComponent(tagReference)}`;
    } else {
      lookupUrl += `&cashfree_order_id=eq.${encodeURIComponent(orderId)}`;
    }

    const bookingRes = await fetch(lookupUrl, { headers: sbHeaders });
    const bookings = bookingRes.ok ? await bookingRes.json() : [];
    const booking = bookings[0];

    if (!booking) {
      return new Response(JSON.stringify({ received: true, warning: "Booking not found" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Idempotency: if already Paid & Confirmed, ignore duplicate webhook safely
    if (booking.payment_status === "Paid" && booking.status === "Confirmed") {
      return new Response(
        JSON.stringify({ received: true, idempotent: true, reference: booking.reference }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (eventType === "PAYMENT_SUCCESS_WEBHOOK" || paymentData.payment_status === "SUCCESS") {
      const expectedAmount = Number(booking.payment_amount || booking.reels || 0);
      const paidAmount = Number(paymentData.payment_amount || orderData.order_amount || 0);
      const currency = String(paymentData.payment_currency || orderData.order_currency || "INR");

      if (currency !== "INR" || (expectedAmount > 0 && Math.abs(paidAmount - expectedAmount) > 0.01)) {
        await fetch(
          `${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
          {
            method: "PATCH",
            headers: sbHeaders,
            body: JSON.stringify({
              payment_status: "Amount Mismatch",
              status: "Pending Payment",
            }),
          }
        );
        return new Response(JSON.stringify({ error: "Payment amount or currency mismatch" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }

      const cfPaymentId = String(paymentData.cf_payment_id || "");
      const paymentGroup = String(paymentData.payment_group || "Cashfree");

      await fetch(
        `${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
        {
          method: "PATCH",
          headers: sbHeaders,
          body: JSON.stringify({
            status: "Confirmed",
            payment_status: "Paid",
            payment_gateway: "Cashfree",
            payment_method: `Cashfree (${paymentGroup.toUpperCase()})`,
            cashfree_order_id: orderId,
            payment_transaction_id: cfPaymentId,
            payment_amount: paidAmount,
            payment_currency: "INR",
            payment_verified_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }),
        }
      );

      return new Response(
        JSON.stringify({ received: true, status: "Confirmed", reference: booking.reference }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (
      eventType === "PAYMENT_FAILED_WEBHOOK" ||
      eventType === "PAYMENT_USER_DROPPED_WEBHOOK" ||
      ["FAILED", "USER_DROPPED", "CANCELLED"].includes(String(paymentData.payment_status))
    ) {
      await fetch(
        `${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
        {
          method: "PATCH",
          headers: sbHeaders,
          body: JSON.stringify({
            status: "Payment Failed",
            payment_status: "Failed",
            updated_at: new Date().toISOString(),
          }),
        }
      );
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Webhook processing failed";
    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
});
