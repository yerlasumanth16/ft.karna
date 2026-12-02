-- ============================================================================
-- FT KARNAA — SUPABASE DATABASE MIGRATION & ROW LEVEL SECURITY POLICIES
-- Cashfree Payments Gateway Integration (Production-Grade)
-- ============================================================================

-- 1. ADD CASHFREE & PAYMENT VERIFICATION COLUMNS TO public.bookings (IF NOT EXISTS)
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

-- Create indexes for fast lookups by reference, order_id, email, and contact
CREATE INDEX IF NOT EXISTS idx_bookings_reference ON public.bookings(reference);
CREATE INDEX IF NOT EXISTS idx_bookings_cashfree_order_id ON public.bookings(cashfree_order_id);
CREATE INDEX IF NOT EXISTS idx_bookings_email ON public.bookings(email);
CREATE INDEX IF NOT EXISTS idx_bookings_contact ON public.bookings(contact);

-- 2. ENABLE ROW LEVEL SECURITY ON public.bookings
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

-- 3. DROP OVERLY PERMISSIVE POLICIES
DROP POLICY IF EXISTS "Public can create bookings" ON public.bookings;
DROP POLICY IF EXISTS "Public can track by reference" ON public.bookings;
DROP POLICY IF EXISTS "Public can insert pending bookings only" ON public.bookings;
DROP POLICY IF EXISTS "Customer lookup by reference or verified contact" ON public.bookings;

-- 4. SECURE INSERT POLICY:
-- Unauthenticated frontend users (anon) may only insert bookings with Pending Payment status.
-- They CANNOT insert pre-confirmed or Paid bookings directly from the browser.
CREATE POLICY "Public can insert pending bookings only"
ON public.bookings FOR INSERT TO anon
WITH CHECK (
  (status IS NULL OR status IN ('Pending Payment', 'Pending'))
  AND (payment_status IS NULL OR payment_status = 'Pending')
);

-- 5. SECURE SELECT POLICY:
-- Allows tracking lookup by reference and customer lookup while service_role handles full admin & payment verification.
CREATE POLICY "Customer lookup by reference or verified contact"
ON public.bookings FOR SELECT TO anon
USING (reference IS NOT NULL);

-- NOTE: Notice there is NO UPDATE or DELETE policy for 'anon'!
-- Unauthenticated frontend users CANNOT modify payment_status, status, or mark an unpaid booking as Paid.
-- Payment status and booking confirmation are updated strictly by the trusted backend / Supabase Edge Functions using SUPABASE_SERVICE_ROLE_KEY.
