ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can create bookings" ON public.bookings;
CREATE POLICY "Public can create bookings"
ON public.bookings FOR INSERT TO anon
WITH CHECK (true);

DROP POLICY IF EXISTS "Public can track by reference" ON public.bookings;
CREATE POLICY "Public can track by reference"
ON public.bookings FOR SELECT TO anon
USING (true);
