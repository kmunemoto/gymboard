ALTER POLICY booking_closed_days_select ON public.booking_closed_days
  TO authenticated
  USING (tenant_id IS NOT NULL AND tenant_id = public.get_my_tenant_id());
