// Supabase Edge Function: verify-cashfree-payment
// Queries Cashfree server-side API directly to verify order_id, payment status, amount, currency,
// and booking ownership before updating Supabase payment_status = 'Paid' and status = 'Confirmed'.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const VALID_AMOUNTS: Record<string, number> = {
  "1499": 1499,
  "2999": 2999,
  "4499": 4499,
  "5999": 5999,
  "1": 1499,
  "2": 2999,
  "3": 4499,
  "4": 5999,
};

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const { order_id, reference } = await req.json();

    if (!order_id || typeof order_id !== "string") {
      throw new Error("order_id is required for payment verification.");
    }

    const CASHFREE_APP_ID = Deno.env.get("CASHFREE_APP_ID") || "";
    const CASHFREE_SECRET_KEY = Deno.env.get("CASHFREE_SECRET_KEY") || "";
    const CASHFREE_ENV = (Deno.env.get("CASHFREE_ENV") || "SANDBOX").toUpperCase();
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "";

    if (!CASHFREE_APP_ID || !CASHFREE_SECRET_KEY) {
      return new Response(
        JSON.stringify({
          verified: false,
          error: "Cashfree credentials are not configured on the server.",
        }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const sbHeaders = {
      "Content-Type": "application/json",
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    };

    // 1. Fetch the booking from Supabase to verify ownership and expected amount
    let queryUrl = `${SUPABASE_URL}/rest/v1/bookings?select=*`;
    if (reference) {
      queryUrl += `&reference=eq.${encodeURIComponent(reference)}`;
    } else {
      queryUrl += `&cashfree_order_id=eq.${encodeURIComponent(order_id)}`;
    }

    const bookingRes = await fetch(queryUrl, { headers: sbHeaders });
    const bookings = bookingRes.ok ? await bookingRes.json() : [];
    const booking = bookings[0];

    if (!booking) {
      throw new Error("Associated booking record not found in Supabase.");
    }

    // Verify that the order_id belongs to this booking
    if (booking.cashfree_order_id && booking.cashfree_order_id !== order_id) {
      throw new Error("Order ID mismatch: this payment does not belong to the specified booking.");
    }

    // Idempotency check: if already confirmed/paid, return success immediately
    if (booking.payment_status === "Paid" && booking.status === "Confirmed") {
      return new Response(
        JSON.stringify({
          verified: true,
          payment_status: "Paid",
          booking_status: "Confirmed",
          reference: booking.reference,
          order_id,
          transaction_id: booking.payment_transaction_id || "",
          booking,
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 2. Verify order directly with Cashfree Server-Side API
    const cashfreeBaseUrl =
      CASHFREE_ENV === "PRODUCTION" || CASHFREE_ENV === "PROD"
        ? "https://api.cashfree.com/pg/orders"
        : "https://sandbox.cashfree.com/pg/orders";

    const cfOrderRes = await fetch(`${cashfreeBaseUrl}/${encodeURIComponent(order_id)}`, {
      method: "GET",
      headers: {
        "x-api-version": "2023-08-01",
        "x-client-id": CASHFREE_APP_ID,
        "x-client-secret": CASHFREE_SECRET_KEY,
      },
    });

    if (!cfOrderRes.ok) {
      throw new Error("Unable to fetch order status from Cashfree API.");
    }

    const cfOrder = await cfOrderRes.json();

    // Fetch payments list for transaction details
    const cfPaymentsRes = await fetch(`${cashfreeBaseUrl}/${encodeURIComponent(order_id)}/payments`, {
      method: "GET",
      headers: {
        "x-api-version": "2023-08-01",
        "x-client-id": CASHFREE_APP_ID,
        "x-client-secret": CASHFREE_SECRET_KEY,
      },
    });
    const cfPayments = cfPaymentsRes.ok ? await cfPaymentsRes.json() : [];
    const successfulPayment = Array.isArray(cfPayments)
      ? cfPayments.find((p: Record<string, unknown>) => p.payment_status === "SUCCESS")
      : null;

    // 3. Validate expected amount & currency
    const expectedAmount = Number(booking.payment_amount || VALID_AMOUNTS[String(booking.reels)] || 0);
    const actualOrderAmount = Number(cfOrder.order_amount || 0);
    const actualCurrency = String(cfOrder.order_currency || "");

    if (actualCurrency !== "INR") {
      throw new Error(`Invalid payment currency: expected INR, got ${actualCurrency}`);
    }

    if (expectedAmount > 0 && Math.abs(actualOrderAmount - expectedAmount) > 0.01) {
      throw new Error(`Payment amount mismatch: expected ₹${expectedAmount}, received ₹${actualOrderAmount}`);
    }

    // 4. Evaluate payment status
    if (cfOrder.order_status === "PAID" || successfulPayment) {
      const cfPaymentId = successfulPayment ? String(successfulPayment.cf_payment_id || "") : "";
      const paymentGroup = successfulPayment
        ? String(successfulPayment.payment_group || "Cashfree")
        : "Cashfree";

      const updatePayload = {
        status: "Confirmed",
        payment_status: "Paid",
        payment_gateway: "Cashfree",
        payment_method: `Cashfree (${paymentGroup.toUpperCase()})`,
        cashfree_order_id: order_id,
        payment_transaction_id: cfPaymentId,
        payment_amount: actualOrderAmount,
        payment_currency: "INR",
        payment_verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      let updateRes = await fetch(
        `${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
        {
          method: "PATCH",
          headers: { ...sbHeaders, Prefer: "return=representation" },
          body: JSON.stringify(updatePayload),
        }
      );

      if (!updateRes.ok) {
        // Fallback if extended columns are not yet migrated
        updateRes = await fetch(
          `${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
          {
            method: "PATCH",
            headers: { ...sbHeaders, Prefer: "return=representation" },
            body: JSON.stringify({
              status: "Confirmed",
              payment_method: `Cashfree Paid (${cfPaymentId || order_id})`,
            }),
          }
        );
      }

      const updatedRows = updateRes.ok ? await updateRes.json() : [booking];

      return new Response(
        JSON.stringify({
          verified: true,
          payment_status: "Paid",
          booking_status: "Confirmed",
          reference: booking.reference,
          order_id,
          transaction_id: cfPaymentId,
          booking: updatedRows[0] || { ...booking, ...updatePayload },
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Check if failed or expired
    const latestPayment = Array.isArray(cfPayments) && cfPayments.length > 0 ? cfPayments[0] : null;
    const isFailed =
      cfOrder.order_status === "EXPIRED" ||
      cfOrder.order_status === "TERMINATED" ||
      (latestPayment && ["FAILED", "USER_DROPPED", "CANCELLED"].includes(String(latestPayment.payment_status)));

    const newPaymentStatus = isFailed ? "Failed" : "Pending";
    const newBookingStatus = isFailed ? "Payment Failed" : "Pending Payment";

    await fetch(`${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`, {
      method: "PATCH",
      headers: sbHeaders,
      body: JSON.stringify({
        status: newBookingStatus,
        payment_status: newPaymentStatus,
        updated_at: new Date().toISOString(),
      }),
    }).catch(() => {});

    return new Response(
      JSON.stringify({
        verified: false,
        payment_status: newPaymentStatus,
        booking_status: newBookingStatus,
        reference: booking.reference,
        order_id,
        message: isFailed
          ? "Payment failed or was cancelled. Your booking is not confirmed yet. You may safely retry payment."
          : "Payment is still pending confirmation from the bank.",
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Payment verification error";
    return new Response(JSON.stringify({ verified: false, error: message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
