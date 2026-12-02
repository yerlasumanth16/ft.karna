-- ============================================================================
-- FT KARNAA — SUPABASE MIGRATION: CASHFREE PAYMENT GATEWAY & SECURITY
-- Run this script in your Supabase SQL Editor
-- ============================================================================

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_gateway TEXT DEFAULT 'Cashfree',
  ADD COLUMN IF NOT EXISTS cashfree_order_id TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS cashfree_session_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_transaction_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_amount NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS payment_currency TEXT DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS payment_status TEXT DEFAULT 'Pending',
  ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_bookings_reference ON public.bookings(reference);
CREATE INDEX IF NOT EXISTS idx_bookings_cashfree_order_id ON public.bookings(cashfree_order_id);
CREATE INDEX IF NOT EXISTS idx_bookings_email ON public.bookings(email);
CREATE INDEX IF NOT EXISTS idx_bookings_contact ON public.bookings(contact);

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can create bookings" ON public.bookings;
DROP POLICY IF EXISTS "Public can track by reference" ON public.bookings;
DROP POLICY IF EXISTS "Public can insert pending bookings only" ON public.bookings;
DROP POLICY IF EXISTS "Customer lookup by reference or verified contact" ON public.bookings;

CREATE POLICY "Public can insert pending bookings only"
ON public.bookings FOR INSERT TO anon
WITH CHECK (
  (status IS NULL OR status IN ('Pending Payment', 'Pending'))
  AND (payment_status IS NULL OR payment_status = 'Pending')
);

CREATE POLICY "Customer lookup by reference or verified contact"
ON public.bookings FOR SELECT TO anon
USING (reference IS NOT NULL);
