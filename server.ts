import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';

dotenv.config();

const app = express();
const PORT = 3000;

// Capture rawBody for Cashfree webhook signature verification
app.use(
  express.json({
    verify: (req: Request & { rawBody?: string }, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

// Trusted Server-Side Package Pricing (Never trust amount sent by client)
const TRUSTED_PACKAGES: Record<
  string,
  { reelsCount: number; amount: number; label: string; displayPrice: string }
> = {
  '1499': { reelsCount: 1, amount: 1499, label: '1 Reel', displayPrice: '₹1,499/-' },
  '2999': { reelsCount: 2, amount: 2999, label: '2 Reels', displayPrice: '₹2,999/-' },
  '4499': { reelsCount: 3, amount: 4499, label: '3 Reels', displayPrice: '₹4,499/-' },
  '5999': { reelsCount: 4, amount: 5999, label: '4 Reels', displayPrice: '₹5,999/-' },
  '1': { reelsCount: 1, amount: 1499, label: '1 Reel', displayPrice: '₹1,499/-' },
  '2': { reelsCount: 2, amount: 2999, label: '2 Reels', displayPrice: '₹2,999/-' },
  '3': { reelsCount: 3, amount: 4499, label: '3 Reels', displayPrice: '₹4,499/-' },
  '4': { reelsCount: 4, amount: 5999, label: '4 Reels', displayPrice: '₹5,999/-' },
};

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL || 'https://xvljgiwtrbpzlytbkyre.supabase.co';
  const anonKey =
    process.env.SUPABASE_ANON_KEY || 'sb_publishable_ZyrntC89g9TgCpn8L0q8ZQ_PQh7pWAL';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || anonKey;
  return { url, anonKey, serviceKey };
}

function getCashfreeConfig() {
  const appId = process.env.CASHFREE_APP_ID || '';
  const secretKey = process.env.CASHFREE_SECRET_KEY || '';
  const env = (process.env.CASHFREE_ENV || 'SANDBOX').toUpperCase();
  const webhookSecret = process.env.CASHFREE_WEBHOOK_SECRET || secretKey;
  const baseUrl =
    env === 'PRODUCTION' || env === 'PROD'
      ? 'https://api.cashfree.com/pg/orders'
      : 'https://sandbox.cashfree.com/pg/orders';
  return {
    appId,
    secretKey,
    env: env === 'PRODUCTION' || env === 'PROD' ? 'production' : 'sandbox',
    webhookSecret,
    baseUrl,
  };
}

function sanitizePhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

// ============================================================================
// ADMIN AUTHENTICATION (In-memory scrypt hash + Bearer session tokens)
// ============================================================================
let claimedAdminHash: { salt: string; hash: string } | null = null;
const activeAdminTokens = new Set<string>();

function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function verifyPasscode(passcode: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE;
  if (envPass && envPass.trim().length > 0) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPass.trim());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (!claimedAdminHash) return false;
  const check = hashPasscode(passcode, claimedAdminHash.salt);
  return crypto.timingSafeEqual(
    Buffer.from(check.hash, 'hex'),
    Buffer.from(claimedAdminHash.hash, 'hex')
  );
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token || !activeAdminTokens.has(token)) {
    res.status(401).json({ error: 'Unauthorized: Valid admin session required.' });
    return;
  }
  next();
}

app.get('/api/admin/status', (_req: Request, res: Response) => {
  const hasEnvPass = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim());
  const requiresBootstrap = !hasEnvPass && !claimedAdminHash;
  res.json({
    requiresBootstrap,
    requiresAuth: true,
    cashfreeConfigured: Boolean(
      process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY
    ),
    cashfreeEnv: getCashfreeConfig().env,
  });
});

app.post('/api/admin/bootstrap', (req: Request, res: Response) => {
  const hasEnvPass = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim());
  if (hasEnvPass || claimedAdminHash) {
    res.status(403).json({ error: 'Admin passcode has already been configured.' });
    return;
  }
  const { passcode } = req.body || {};
  if (!passcode || typeof passcode !== 'string' || passcode.trim().length < 4) {
    res.status(400).json({ error: 'Passcode must be at least 4 characters.' });
    return;
  }
  claimedAdminHash = hashPasscode(passcode.trim());
  const token = crypto.randomBytes(32).toString('hex');
  activeAdminTokens.add(token);
  res.json({ token });
});

app.post('/api/admin/login', (req: Request, res: Response) => {
  const { passcode } = req.body || {};
  if (!passcode || typeof passcode !== 'string' || !verifyPasscode(passcode.trim())) {
    res.status(401).json({ error: 'Invalid administrator passcode.' });
    return;
  }
  const token = crypto.randomBytes(32).toString('hex');
  activeAdminTokens.add(token);
  res.json({ token });
});

// ============================================================================
// 1. CREATE CASHFREE ORDER & PENDING SUPABASE BOOKING
// ============================================================================
app.post('/api/create-cashfree-order', async (req: Request, res: Response) => {
  try {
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
    } = req.body || {};

    if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
      res.status(400).json({ error: 'Valid full name is required.' });
      return;
    }
    const cleanPhone = sanitizePhone(contact);
    if (cleanPhone.length !== 10) {
      res.status(400).json({ error: 'Valid 10-digit contact number is required.' });
      return;
    }
    const emailStr = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailStr)) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (!eventType || !date || !time || !location || !brief) {
      res.status(400).json({ error: 'All event slot details and reel brief are required.' });
      return;
    }

    const pkg = TRUSTED_PACKAGES[String(reels)];
    if (!pkg) {
      res.status(400).json({ error: 'Invalid reel package selected.' });
      return;
    }

    const cf = getCashfreeConfig();
    const sb = getSupabaseConfig();

    if (!cf.appId || !cf.secretKey) {
      res.status(503).json({
        error:
          'Cashfree API credentials (CASHFREE_APP_ID and CASHFREE_SECRET_KEY) are not configured yet. Please provide your Cashfree credentials in environment secrets.',
        code: 'MISSING_CREDENTIALS',
      });
      return;
    }

    const yearShort = String(new Date().getFullYear()).slice(-2);
    const randomCode = Math.random().toString(36).substring(2, 6).toUpperCase();
    const reference =
      existingReference && /^FT-\d{2}-[A-Z0-9]{3,6}$/.test(existingReference)
        ? existingReference
        : `FT-${yearShort}-${randomCode}`;

    const orderId = `CF_${reference.replace(/[^A-Z0-9]/g, '')}_${Date.now()}`;

    const sbHeaders = {
      'Content-Type': 'application/json',
      apikey: sb.serviceKey,
      Authorization: `Bearer ${sb.serviceKey}`,
      Prefer: 'return=representation',
    };

    const extendedBookingPayload = {
      reference,
      status: 'Pending Payment',
      creator: 'Pending assignment',
      full_name: fullName.trim(),
      contact: String(contact).trim(),
      email: emailStr,
      event: String(eventType).trim(),
      booking_date: String(date).trim(),
      booking_time: String(time).trim(),
      location: String(location).trim(),
      reels: String(pkg.amount),
      price: pkg.displayPrice,
      payment_method: 'Cashfree',
      brief: String(brief).trim(),
      payment_gateway: 'Cashfree',
      cashfree_order_id: orderId,
      payment_amount: pkg.amount,
      payment_currency: 'INR',
      payment_status: 'Pending',
    };

    let sbRes = await fetch(`${sb.url}/rest/v1/bookings`, {
      method: 'POST',
      headers: sbHeaders,
      body: JSON.stringify(extendedBookingPayload),
    });

    if (!sbRes.ok) {
      const baseBookingPayload = {
        reference,
        status: 'Pending Payment',
        creator: 'Pending assignment',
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
      sbRes = await fetch(`${sb.url}/rest/v1/bookings`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify(baseBookingPayload),
      });
      if (!sbRes.ok) {
        const errText = await sbRes.text();
        throw new Error(`Failed to store pending booking in Supabase: ${errText}`);
      }
    }

    const safeOrigin = returnUrlBase
      ? String(returnUrlBase).replace(/\/$/, '')
      : process.env.APP_URL || 'http://localhost:3000';
    const returnUrl = `${safeOrigin}/booking%20slot.html?order_id={order_id}&ref=${encodeURIComponent(
      reference
    )}`;

    const cfOrderBody = {
      order_id: orderId,
      order_amount: pkg.amount,
      order_currency: 'INR',
      customer_details: {
        customer_id: `CUST_${reference.replace(/[^A-Z0-9]/g, '')}`,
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

    const cfRes = await fetch(cf.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-version': '2023-08-01',
        'x-client-id': cf.appId,
        'x-client-secret': cf.secretKey,
      },
      body: JSON.stringify(cfOrderBody),
    });

    const cfData = await cfRes.json();
    if (!cfRes.ok || !cfData.payment_session_id) {
      throw new Error(cfData.message || 'Cashfree API failed to create payment session.');
    }

    await fetch(`${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(reference)}`, {
      method: 'PATCH',
      headers: sbHeaders,
      body: JSON.stringify({ cashfree_session_id: cfData.payment_session_id }),
    }).catch(() => {});

    res.json({
      reference,
      order_id: cfData.order_id || orderId,
      payment_session_id: cfData.payment_session_id,
      order_amount: pkg.amount,
      order_currency: 'INR',
      environment: cf.env,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to create Cashfree order';
    res.status(400).json({ error: message });
  }
});

// ============================================================================
// 2. SERVER-SIDE CASHFREE PAYMENT VERIFICATION
// ============================================================================
app.post('/api/verify-cashfree-payment', async (req: Request, res: Response) => {
  try {
    const { order_id, reference } = req.body || {};
    if (!order_id || typeof order_id !== 'string') {
      res.status(400).json({ verified: false, error: 'order_id is required.' });
      return;
    }

    const cf = getCashfreeConfig();
    const sb = getSupabaseConfig();

    if (!cf.appId || !cf.secretKey) {
      res.status(503).json({
        verified: false,
        error: 'Cashfree server credentials are not configured.',
      });
      return;
    }

    const sbHeaders = {
      'Content-Type': 'application/json',
      apikey: sb.serviceKey,
      Authorization: `Bearer ${sb.serviceKey}`,
    };

    let queryUrl = `${sb.url}/rest/v1/bookings?select=*`;
    if (reference) {
      queryUrl += `&reference=eq.${encodeURIComponent(reference)}`;
    } else {
      queryUrl += `&cashfree_order_id=eq.${encodeURIComponent(order_id)}`;
    }

    const bookingRes = await fetch(queryUrl, { headers: sbHeaders });
    const bookings = bookingRes.ok ? await bookingRes.json() : [];
    const booking = bookings[0];

    if (!booking) {
      res.status(404).json({ verified: false, error: 'Booking record not found in Supabase.' });
      return;
    }

    if (booking.cashfree_order_id && booking.cashfree_order_id !== order_id) {
      res.status(400).json({
        verified: false,
        error: 'Order ID mismatch: payment does not match booking reference.',
      });
      return;
    }

    // Idempotent check
    if (booking.payment_status === 'Paid' && booking.status === 'Confirmed') {
      res.json({
        verified: true,
        payment_status: 'Paid',
        booking_status: 'Confirmed',
        reference: booking.reference,
        order_id,
        transaction_id: booking.payment_transaction_id || '',
        booking,
      });
      return;
    }

    const cfOrderRes = await fetch(`${cf.baseUrl}/${encodeURIComponent(order_id)}`, {
      method: 'GET',
      headers: {
        'x-api-version': '2023-08-01',
        'x-client-id': cf.appId,
        'x-client-secret': cf.secretKey,
      },
    });

    if (!cfOrderRes.ok) {
      throw new Error('Failed to verify order with Cashfree API.');
    }

    const cfOrder = await cfOrderRes.json();

    const cfPaymentsRes = await fetch(`${cf.baseUrl}/${encodeURIComponent(order_id)}/payments`, {
      method: 'GET',
      headers: {
        'x-api-version': '2023-08-01',
        'x-client-id': cf.appId,
        'x-client-secret': cf.secretKey,
      },
    });
    const cfPayments = cfPaymentsRes.ok ? await cfPaymentsRes.json() : [];
    const successfulPayment = Array.isArray(cfPayments)
      ? cfPayments.find((p: Record<string, unknown>) => p.payment_status === 'SUCCESS')
      : null;

    const pkg = TRUSTED_PACKAGES[String(booking.reels)];
    const expectedAmount = Number(booking.payment_amount || (pkg ? pkg.amount : 0));
    const actualOrderAmount = Number(cfOrder.order_amount || 0);
    const actualCurrency = String(cfOrder.order_currency || '');

    if (actualCurrency !== 'INR') {
      throw new Error(`Invalid currency: expected INR, received ${actualCurrency}`);
    }

    if (expectedAmount > 0 && Math.abs(actualOrderAmount - expectedAmount) > 0.01) {
      throw new Error(
        `Payment amount mismatch: expected ₹${expectedAmount}, received ₹${actualOrderAmount}`
      );
    }

    if (cfOrder.order_status === 'PAID' || successfulPayment) {
      const cfPaymentId = successfulPayment ? String(successfulPayment.cf_payment_id || '') : '';
      const paymentGroup = successfulPayment
        ? String(successfulPayment.payment_group || 'Cashfree')
        : 'Cashfree';

      const updatePayload = {
        status: 'Confirmed',
        payment_status: 'Paid',
        payment_gateway: 'Cashfree',
        payment_method: `Cashfree (${paymentGroup.toUpperCase()})`,
        cashfree_order_id: order_id,
        payment_transaction_id: cfPaymentId,
        payment_amount: actualOrderAmount,
        payment_currency: 'INR',
        payment_verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      let updateRes = await fetch(
        `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
        {
          method: 'PATCH',
          headers: { ...sbHeaders, Prefer: 'return=representation' },
          body: JSON.stringify(updatePayload),
        }
      );

      if (!updateRes.ok) {
        updateRes = await fetch(
          `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
          {
            method: 'PATCH',
            headers: { ...sbHeaders, Prefer: 'return=representation' },
            body: JSON.stringify({
              status: 'Confirmed',
              payment_method: `Cashfree Paid (${cfPaymentId || order_id})`,
            }),
          }
        );
      }

      const updatedRows = updateRes.ok ? await updateRes.json() : [booking];

      res.json({
        verified: true,
        payment_status: 'Paid',
        booking_status: 'Confirmed',
        reference: booking.reference,
        order_id,
        transaction_id: cfPaymentId,
        booking: updatedRows[0] || { ...booking, ...updatePayload },
      });
      return;
    }

    const latestPayment = Array.isArray(cfPayments) && cfPayments.length > 0 ? cfPayments[0] : null;
    const isFailed =
      cfOrder.order_status === 'EXPIRED' ||
      cfOrder.order_status === 'TERMINATED' ||
      (latestPayment &&
        ['FAILED', 'USER_DROPPED', 'CANCELLED'].includes(String(latestPayment.payment_status)));

    const newPaymentStatus = isFailed ? 'Failed' : 'Pending';
    const newBookingStatus = isFailed ? 'Payment Failed' : 'Pending Payment';

    await fetch(
      `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
      {
        method: 'PATCH',
        headers: sbHeaders,
        body: JSON.stringify({
          status: newBookingStatus,
          payment_status: newPaymentStatus,
          updated_at: new Date().toISOString(),
        }),
      }
    ).catch(() => {});

    res.json({
      verified: false,
      payment_status: newPaymentStatus,
      booking_status: newBookingStatus,
      reference: booking.reference,
      order_id,
      message: isFailed
        ? 'Payment failed or was cancelled. Your booking remains unconfirmed. You may retry safely.'
        : 'Payment is currently pending confirmation.',
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Payment verification failed';
    res.status(400).json({ verified: false, error: message });
  }
});

// ============================================================================
// 3. CASHFREE WEBHOOK ENDPOINT (Signature Verification + Idempotency)
// ============================================================================
app.post(
  '/api/cashfree-webhook',
  async (req: Request & { rawBody?: string }, res: Response) => {
    try {
      const rawBody = req.rawBody || JSON.stringify(req.body || {});
      const signature = String(req.headers['x-webhook-signature'] || '');
      const timestamp = String(req.headers['x-webhook-timestamp'] || '');

      const cf = getCashfreeConfig();
      const sb = getSupabaseConfig();

      if (!cf.webhookSecret) {
        res.status(503).json({ error: 'Webhook secret is not configured.' });
        return;
      }

      if (!signature || !timestamp) {
        res.status(401).json({ error: 'Missing Cashfree webhook signature headers.' });
        return;
      }

      const expectedSignature = crypto
        .createHmac('sha256', cf.webhookSecret)
        .update(timestamp + rawBody)
        .digest('base64');

      const sigBuf = Buffer.from(signature);
      const expBuf = Buffer.from(expectedSignature);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        res.status(401).json({ error: 'Invalid Cashfree webhook signature.' });
        return;
      }

      const payload = req.body || {};
      const eventType = payload.type || '';
      const orderData = payload?.data?.order || {};
      const paymentData = payload?.data?.payment || {};
      const orderId = String(orderData.order_id || '');

      if (!orderId) {
        res.json({ received: true, ignored: 'No order_id' });
        return;
      }

      const sbHeaders = {
        'Content-Type': 'application/json',
        apikey: sb.serviceKey,
        Authorization: `Bearer ${sb.serviceKey}`,
      };

      const tagRef = orderData?.order_tags?.booking_reference || '';
      let lookupUrl = `${sb.url}/rest/v1/bookings?select=*`;
      if (tagRef) {
        lookupUrl += `&reference=eq.${encodeURIComponent(tagRef)}`;
      } else {
        lookupUrl += `&cashfree_order_id=eq.${encodeURIComponent(orderId)}`;
      }

      const bookingRes = await fetch(lookupUrl, { headers: sbHeaders });
      const bookings = bookingRes.ok ? await bookingRes.json() : [];
      const booking = bookings[0];

      if (!booking) {
        res.json({ received: true, warning: 'Booking not found' });
        return;
      }

      // Idempotent duplicate webhook protection
      if (booking.payment_status === 'Paid' && booking.status === 'Confirmed') {
        res.json({ received: true, idempotent: true, reference: booking.reference });
        return;
      }

      if (eventType === 'PAYMENT_SUCCESS_WEBHOOK' || paymentData.payment_status === 'SUCCESS') {
        const pkg = TRUSTED_PACKAGES[String(booking.reels)];
        const expectedAmount = Number(booking.payment_amount || (pkg ? pkg.amount : 0));
        const paidAmount = Number(paymentData.payment_amount || orderData.order_amount || 0);
        const currency = String(
          paymentData.payment_currency || orderData.order_currency || 'INR'
        );

        if (currency !== 'INR' || (expectedAmount > 0 && Math.abs(paidAmount - expectedAmount) > 0.01)) {
          await fetch(
            `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
            {
              method: 'PATCH',
              headers: sbHeaders,
              body: JSON.stringify({
                payment_status: 'Amount Mismatch',
                status: 'Pending Payment',
              }),
            }
          ).catch(() => {});
          res.status(400).json({ error: 'Payment amount or currency mismatch detected.' });
          return;
        }

        const cfPaymentId = String(paymentData.cf_payment_id || '');
        const paymentGroup = String(paymentData.payment_group || 'Cashfree');

        await fetch(
          `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
          {
            method: 'PATCH',
            headers: sbHeaders,
            body: JSON.stringify({
              status: 'Confirmed',
              payment_status: 'Paid',
              payment_gateway: 'Cashfree',
              payment_method: `Cashfree (${paymentGroup.toUpperCase()})`,
              cashfree_order_id: orderId,
              payment_transaction_id: cfPaymentId,
              payment_amount: paidAmount,
              payment_currency: 'INR',
              payment_verified_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }),
          }
        ).catch(() => {});

        res.json({ received: true, status: 'Confirmed', reference: booking.reference });
        return;
      }

      if (
        eventType === 'PAYMENT_FAILED_WEBHOOK' ||
        eventType === 'PAYMENT_USER_DROPPED_WEBHOOK' ||
        ['FAILED', 'USER_DROPPED', 'CANCELLED'].includes(String(paymentData.payment_status))
      ) {
        await fetch(
          `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(booking.reference)}`,
          {
            method: 'PATCH',
            headers: sbHeaders,
            body: JSON.stringify({
              status: 'Payment Failed',
              payment_status: 'Failed',
              updated_at: new Date().toISOString(),
            }),
          }
        ).catch(() => {});
      }

      res.json({ received: true });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Webhook handling error';
      res.status(400).json({ error: message });
    }
  }
);

// ============================================================================
// 4. SECURE CUSTOMER BOOKING RETRIEVAL (/api/my-bookings)
// ============================================================================
app.post('/api/my-bookings', async (req: Request, res: Response) => {
  try {
    const { query, contact } = req.body || {};
    const primary = String(query || '').trim();
    const contactDigits = sanitizePhone(contact);

    if (!primary || contactDigits.length !== 10) {
      res.status(400).json({
        error: 'Both Reference/Email and a 10-digit registered contact number are required.',
      });
      return;
    }

    const sb = getSupabaseConfig();
    const filterParam = primary.includes('@')
      ? `email=ilike.${encodeURIComponent(primary)}`
      : `reference=eq.${encodeURIComponent(primary.toUpperCase())}`;

    const sbRes = await fetch(`${sb.url}/rest/v1/bookings?${filterParam}&select=*&order=reference.desc`, {
      headers: {
        apikey: sb.serviceKey,
        Authorization: `Bearer ${sb.serviceKey}`,
      },
    });

    if (!sbRes.ok) {
      throw new Error('Failed to query bookings from Supabase.');
    }

    const rows = await sbRes.json();
    const verifiedBookings = Array.isArray(rows)
      ? rows.filter((r: Record<string, unknown>) => sanitizePhone(String(r.contact || '')) === contactDigits)
      : [];

    res.json({ bookings: verifiedBookings });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to retrieve bookings';
    res.status(400).json({ error: message });
  }
});

// ============================================================================
// 5. PROTECTED ADMIN ROUTES (Read bookings & update creator/workflow status)
// ============================================================================
app.get('/api/admin/bookings', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const sb = getSupabaseConfig();
    const sbRes = await fetch(`${sb.url}/rest/v1/bookings?select=*&order=reference.desc`, {
      headers: {
        apikey: sb.serviceKey,
        Authorization: `Bearer ${sb.serviceKey}`,
      },
    });
    if (!sbRes.ok) {
      throw new Error('Unable to fetch bookings from Supabase');
    }
    const bookings = await sbRes.json();
    res.json({ bookings });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Admin fetch error';
    res.status(400).json({ error: message });
  }
});

app.post('/api/admin/update-workflow', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { reference, creator, status } = req.body || {};
    if (!reference || typeof reference !== 'string') {
      res.status(400).json({ error: 'Booking reference is required.' });
      return;
    }

    const sb = getSupabaseConfig();
    const sbHeaders = {
      'Content-Type': 'application/json',
      apikey: sb.serviceKey,
      Authorization: `Bearer ${sb.serviceKey}`,
    };

    // Fetch existing booking to enforce rule: unpaid bookings cannot be marked Confirmed/Paid
    const checkRes = await fetch(
      `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(reference)}&select=*`,
      { headers: sbHeaders }
    );
    const rows = checkRes.ok ? await checkRes.json() : [];
    const existing = rows[0];

    if (!existing) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }

    const isPaid =
      existing.payment_status === 'Paid' ||
      existing.status === 'Confirmed' ||
      existing.status === 'Payment Completed';

    const paidOnlyStatuses = [
      'Confirmed',
      'Shooting Scheduled',
      'Editing',
      'Delivered',
      'Completed',
    ];

    if (!isPaid && paidOnlyStatuses.includes(String(status))) {
      res.status(403).json({
        error:
          'Security restriction: An unpaid booking cannot be marked as Confirmed or scheduled until Cashfree server verification marks payment as Paid.',
      });
      return;
    }

    // Notice payment_status is NEVER updated by admin workflow route
    const updateRes = await fetch(
      `${sb.url}/rest/v1/bookings?reference=eq.${encodeURIComponent(reference)}`,
      {
        method: 'PATCH',
        headers: sbHeaders,
        body: JSON.stringify({
          creator: String(creator || 'Pending assignment').trim(),
          status: String(status || existing.status).trim(),
        }),
      }
    );

    if (!updateRes.ok) {
      throw new Error('Failed to update booking workflow in Supabase.');
    }

    res.json({ success: true, reference });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Workflow update failed';
    res.status(400).json({ error: message });
  }
});

// ============================================================================
// VITE DEV MIDDLEWARE / STATIC ASSETS SERVING
// ============================================================================
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FT Karnaa Server listening on http://localhost:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
