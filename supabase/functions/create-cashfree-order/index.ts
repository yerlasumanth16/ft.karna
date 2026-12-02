// Supabase Edge Function: create-cashfree-order
// Validates customer & slot details, enforces trusted server-side package pricing,
// creates a Pending Payment booking in Supabase, and creates a Cashfree PG v2023-08-01 order session.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Trusted Server-Side Package Pricing (Never trust amount from frontend)
const TRUSTED_PACKAGES: Record<string, { reelsCount: number; amount: number; label: string; displayPrice: string }> = {
  "1499": { reelsCount: 1, amount: 1499, label: "1 Reel", displayPrice: "₹1,499/-" },
  "2999": { reelsCount: 2, amount: 2999, label: "2 Reels", displayPrice: "₹2,999/-" },
  "4499": { reelsCount: 3, amount: 4499, label: "3 Reels", displayPrice: "₹4,499/-" },
  "5999": { reelsCount: 4, amount: 5999, label: "4 Reels", displayPrice: "₹5,999/-" },
  "1": { reelsCount: 1, amount: 1499, label: "1 Reel", displayPrice: "₹1,499/-" },
  "2": { reelsCount: 2, amount: 2999, label: "2 Reels", displayPrice: "₹2,999/-" },
  "3": { reelsCount: 3, amount: 4499, label: "3 Reels", displayPrice: "₹4,499/-" },
  "4": { reelsCount: 4, amount: 5999, label: "4 Reels", displayPrice: "₹5,999/-" },
};

function sanitizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits;
}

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
    const body = await req.json();
    const {
      fullName,
      contact,
      email,
      eventType,
      date,
      time,
      location,
      reels,
      brief,
      returnUrlBase,
      existingReference,
    } = body;

    // 1. Validate all required booking fields
    if (!fullName || typeof fullName !== "string" || fullName.trim().length < 2) {
      throw new Error("Valid full name is required.");
    }
    const cleanPhone = sanitizePhone(String(contact || ""));
    if (cleanPhone.length !== 10) {
      throw new Error("Valid 10-digit contact number is required.");
    }
    const emailStr = String(email || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailStr)) {
      throw new Error("Valid email address is required.");
    }
    if (!eventType || !date || !time || !location || !brief) {
      throw new Error("All event slot details and reel brief are required.");
    }

    // 2. Calculate actual amount from trusted server-side package pricing
    const pkg = TRUSTED_PACKAGES[String(reels)];
    if (!pkg) {
      throw new Error("Invalid reel package selected.");
    }

    const CASHFREE_APP_ID = Deno.env.get("CASHFREE_APP_ID") || "";
    const CASHFREE_SECRET_KEY = Deno.env.get("CASHFREE_SECRET_KEY") || "";
    const CASHFREE_ENV = (Deno.env.get("CASHFREE_ENV") || "SANDBOX").toUpperCase();
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "";

    if (!CASHFREE_APP_ID || !CASHFREE_SECRET_KEY) {
      return new Response(
        JSON.stringify({
          error: "Cashfree credentials (CASHFREE_APP_ID / CASHFREE_SECRET_KEY) are not configured in backend secrets.",
          code: "MISSING_CREDENTIALS",
        }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 3. Generate unique booking reference & Cashfree Order ID
    const yearShort = String(new Date().getFullYear()).slice(-2);
    const randomCode = Math.random().toString(36).substring(2, 6).toUpperCase();
    const reference = existingReference && /^FT-\d{2}-[A-Z0-9]{3,6}$/.test(existingReference)
      ? existingReference
      : `FT-${yearShort}-${randomCode}`;

    const orderId = `CF_${reference.replace(/[^A-Z0-9]/g, "")}_${Date.now()}`;

    // 4. Create or update PENDING booking in Supabase BEFORE redirecting to Cashfree
    const bookingPayload: Record<string, unknown> = {
      reference,
      status: "Pending Payment",
      creator: "Pending assignment",
      full_name: fullName.trim(),
      contact: String(contact).trim(),
      email: emailStr,
      event: String(eventType).trim(),
      booking_date: String(date).trim(),
      booking_time: String(time).trim(),
      location: String(location).trim(),
      reels: String(pkg.amount),
      price: pkg.displayPrice,
      payment_method: "Cashfree",
      brief: String(brief).trim(),
      payment_gateway: "Cashfree",
      cashfree_order_id: orderId,
      payment_amount: pkg.amount,
      payment_currency: "INR",
      payment_status: "Pending",
    };

    const sbHeaders = {
      "Content-Type": "application/json",
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      Prefer: "return=representation",
    };

    // Attempt full schema insert first; fall back to base schema columns if migration hasn't been executed yet
    let sbRes = await fetch(`${SUPABASE_URL}/rest/v1/bookings`, {
      method: "POST",
      headers: sbHeaders,
      body: JSON.stringify(bookingPayload),
    });

    if (!sbRes.ok) {
      const fallbackPayload = {
        reference,
        status: "Pending Payment",
        creator: "Pending assignment",
        full_name: fullName.trim(),
        contact: String(contact).trim(),
        email: emailStr,
        event: String(eventType).trim(),
        booking_date: String(date).trim(),
        booking_time: String(time).trim(),
        location: String(location).trim(),
        reels: String(pkg.amount),
        price: pkg.displayPrice,
        payment_method: `Cashfree (${orderId})`,
        brief: String(brief).trim(),
      };
      sbRes = await fetch(`${SUPABASE_URL}/rest/v1/bookings`, {
        method: "POST",
        headers: sbHeaders,
        body: JSON.stringify(fallbackPayload),
      });
      if (!sbRes.ok) {
        const errText = await sbRes.text();
        throw new Error(`Failed to create pending booking in Supabase: ${errText}`);
      }
    }

    // 5. Create Cashfree Order & Payment Session using Official API v2023-08-01
    const cashfreeBaseUrl =
      CASHFREE_ENV === "PRODUCTION" || CASHFREE_ENV === "PROD"
        ? "https://api.cashfree.com/pg/orders"
        : "https://sandbox.cashfree.com/pg/orders";

    const safeOrigin = returnUrlBase ? String(returnUrlBase).replace(/\/$/, "") : "";
    const returnUrl = `${safeOrigin}/booking%20slot.html?order_id={order_id}&ref=${encodeURIComponent(reference)}`;

    const cfOrderBody = {
      order_id: orderId,
      order_amount: pkg.amount,
      order_currency: "INR",
      customer_details: {
        customer_id: `CUST_${reference.replace(/[^A-Z0-9]/g, "")}`,
        customer_name: fullName.trim(),
        customer_email: emailStr,
        customer_phone: cleanPhone,
      },
      order_meta: {
        return_url: returnUrl,
      },
      order_note: `FT Karnaa Booking ${reference} - ${pkg.label}`,
      order_tags: {
        booking_reference: reference,
        package_reels: String(pkg.reelsCount),
      },
    };

    const cfRes = await fetch(cashfreeBaseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-version": "2023-08-01",
        "x-client-id": CASHFREE_APP_ID,
        "x-client-secret": CASHFREE_SECRET_KEY,
      },
      body: JSON.stringify(cfOrderBody),
    });

    const cfData = await cfRes.json();

    if (!cfRes.ok || !cfData.payment_session_id) {
      throw new Error(cfData.message || "Unable to create Cashfree payment session.");
    }

    // Store payment_session_id in Supabase if extended columns exist
    await fetch(`${SUPABASE_URL}/rest/v1/bookings?reference=eq.${encodeURIComponent(reference)}`, {
      method: "PATCH",
      headers: sbHeaders,
      body: JSON.stringify({
        cashfree_session_id: cfData.payment_session_id,
      }),
    }).catch(() => {});

    return new Response(
      JSON.stringify({
        reference,
        order_id: cfData.order_id || orderId,
        payment_session_id: cfData.payment_session_id,
        order_amount: pkg.amount,
        order_currency: "INR",
        environment: CASHFREE_ENV === "PRODUCTION" || CASHFREE_ENV === "PROD" ? "production" : "sandbox",
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unexpected error creating Cashfree order";
    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
