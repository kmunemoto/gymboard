CREATE POLICY profiles_staff_upsert_existing ON public.profiles
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (
    public.is_staff_of_user(user_id)
    AND public.shares_tenant_with_me(user_id)
    AND EXISTS (SELECT 1 FROM public.profiles existing WHERE existing.user_id = profiles.user_id)
  );