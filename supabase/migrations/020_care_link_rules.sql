-- Migration 020: care links, live alerts and caretaker IDs
--
-- Every link between a caretaker and a patient is written by the backend, which
-- checks the patient's ID first. The app itself reads and writes nothing in
-- these tables directly, so the rules below can be as narrow as the design:
--
--   1. care_relationships is read-only to signed-in users.
--   2. A profile is visible to its owner, to the patient's own caretakers and
--      to the caretaker's own patients. Finding a patient by ID goes through
--      GET /api/patients/lookup, which decides what may be shown.
--   3. Live SOS alerts are row changes on sos_alerts, delivered only to the
--      accounts that may read the row.
--   4. An account's short ID says what the account is: P for a patient, C for
--      a caretaker.
--
-- Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Care links are read-only to signed-in users
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Caretakers manage own relationships" ON public.care_relationships;

DROP POLICY IF EXISTS "Caretakers read own relationships" ON public.care_relationships;
CREATE POLICY "Caretakers read own relationships" ON public.care_relationships
  FOR SELECT TO authenticated
  USING (caretaker_id = auth.uid());

DROP POLICY IF EXISTS "Patients read own relationships" ON public.care_relationships;
CREATE POLICY "Patients read own relationships" ON public.care_relationships
  FOR SELECT TO authenticated
  USING (patient_id = auth.uid());

-- Same pinned search_path as the other SECURITY DEFINER helpers.
ALTER FUNCTION public.is_caretaker_of(UUID, UUID) SET search_path = public;

-- ---------------------------------------------------------------------------
-- 2. Profiles of patients without a caretaker
--
-- Read by the old name search, which the lookup by ID replaced.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Caretakers view unassigned patients" ON public.profiles;

-- ---------------------------------------------------------------------------
-- 3. Live SOS alerts
--
-- Migration 006 adds the table to the publication. Repeated here only for a
-- database where that step was skipped, because the dashboard relies on it.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'sos_alerts'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sos_alerts;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Short IDs follow the role
--
-- The signup trigger creates every profile as a patient, and the backend sets
-- the caretaker role a moment later. The ID was issued at the first step, so it
-- is issued again when the role changes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reissue_public_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  FOR attempt IN 1..10 LOOP
    NEW.public_id := public.generate_public_id(NEW.role);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE public_id = NEW.public_id);
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_reissue_public_id ON public.profiles;
CREATE TRIGGER profiles_reissue_public_id
  BEFORE UPDATE OF role ON public.profiles
  FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION public.reissue_public_id();

-- Caretakers who signed up before this migration.
DO $$
DECLARE
  r RECORD;
  candidate TEXT;
BEGIN
  FOR r IN
    SELECT id FROM public.profiles
     WHERE role = 'caretaker' AND public_id LIKE 'ARKA-P-%'
  LOOP
    FOR attempt IN 1..10 LOOP
      candidate := public.generate_public_id('caretaker');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE public_id = candidate);
    END LOOP;
    UPDATE public.profiles SET public_id = candidate WHERE id = r.id;
  END LOOP;
END;
$$;
