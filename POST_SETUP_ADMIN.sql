-- Run this in your Supabase SQL Editor AFTER creating the admin user
-- via Authentication > Users > "Add user" in the dashboard.
--
-- Replace 'admin@geniuslab.edu.ng' with the email you used if different.

DO $$
DECLARE
  v_user_id uuid;
BEGIN
  SELECT id INTO v_user_id FROM auth.users WHERE email = 'admin@geniuslab.edu.ng';

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Admin user not found. Create the user in Auth > Users first.';
  END IF;

  -- Ensure profile row exists
  INSERT INTO public.profiles (user_id, full_name, email, username)
  VALUES (v_user_id, 'GeniusLab Admin', 'admin@geniuslab.edu.ng', 'admin')
  ON CONFLICT (user_id) DO UPDATE
    SET full_name = 'GeniusLab Admin',
        username  = COALESCE(profiles.username, 'admin');

  -- Grant admin role
  INSERT INTO public.user_roles (user_id, role)
  VALUES (v_user_id, 'admin')
  ON CONFLICT (user_id, role) DO NOTHING;

  -- Register admin credentials for username login
  INSERT INTO public.admin_credentials (username, user_id)
  VALUES ('@GENIUS_LAB', v_user_id)
  ON CONFLICT (username) DO UPDATE SET user_id = v_user_id;

  RAISE NOTICE 'Admin configured for user_id=%', v_user_id;
END $$;
