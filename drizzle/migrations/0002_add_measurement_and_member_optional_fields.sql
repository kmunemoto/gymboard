ALTER TABLE public.user_measurements
  ADD COLUMN muscle_mass numeric,
  ADD COLUMN basal_metabolism integer;

ALTER TABLE public.user_measurements
  ADD CONSTRAINT user_measurements_muscle_mass_range
    CHECK (muscle_mass IS NULL OR (muscle_mass > 0 AND muscle_mass < 200)),
  ADD CONSTRAINT user_measurements_basal_metabolism_range
    CHECK (basal_metabolism IS NULL OR (basal_metabolism > 0 AND basal_metabolism < 10000));

ALTER TABLE public.profiles
  ADD COLUMN height_cm numeric,
  ADD COLUMN birth_date date,
  ADD COLUMN address text,
  ADD COLUMN contact_email text;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_height_cm_range
    CHECK (height_cm IS NULL OR (height_cm >= 50 AND height_cm <= 250)),
  ADD CONSTRAINT profiles_birth_date_range
    CHECK (birth_date IS NULL OR birth_date >= DATE '1900-01-01'),
  ADD CONSTRAINT profiles_address_len
    CHECK (address IS NULL OR char_length(address) <= 200),
  ADD CONSTRAINT profiles_contact_email_len
    CHECK (contact_email IS NULL OR char_length(contact_email) <= 254);