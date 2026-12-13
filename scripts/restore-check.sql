-- restore-check.sql — ελέγχει μια βάση που μόλις επαναφέρθηκε από backup (docs/RESTORE.md, .github/workflows/restore-test.yml)
-- Εκτέλεση: psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -f scripts/restore-check.sql
-- ΜΟΝΟ σε δοκιμαστική βάση: γράφει δύο δοκιμαστικές γραμμές (στο 2099) και τις αναιρεί στο τέλος (ROLLBACK).
-- Τυπώνει μόνο αριθμούς και ημερομηνίες, ποτέ ονόματα πελατών. Σε πρόβλημα σταματά με σαφές μήνυμα (και το psql βγαίνει με κωδικό ≠ 0).

BEGIN; -- Όλα σε μία συναλλαγή: το ROLLBACK στο τέλος αφήνει τη βάση όπως ήταν μετά την επαναφορά

DO $$
DECLARE
  missing text;    -- Πίνακες που λείπουν
  no_rls  text;    -- Πίνακες χωρίς Row Level Security
  broken  text;    -- Ποιο constraint έπιασε τη διπλή κράτηση
BEGIN
  -- 1) Υπάρχουν όλοι οι πίνακες της εφαρμογής
  SELECT string_agg(t, ', ') INTO missing
  FROM unnest(ARRAY['bookings', 'messages', 'sessions', 'llm_usage', 'session_usage']) AS t
  WHERE to_regclass('public.' || t) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Λείπουν πίνακες: %', missing; END IF;

  -- 2) Υπάρχει η προστασία από διπλές κρατήσεις
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'uniq_active_slot') THEN
    RAISE EXCEPTION 'Λείπει το ευρετήριο uniq_active_slot (προστασία από διπλές κρατήσεις)';
  END IF;

  -- 3) Νέα κράτηση γράφεται: ο μετρητής των id επανήλθε σωστά (αλλιώς θα συγκρουόταν με υπάρχον id)
  INSERT INTO bookings (date, time, name, service) VALUES ('2099-01-01', '10:00', 'έλεγχος επαναφοράς', 'Κούρεμα');

  -- 4) Διπλή κράτηση στην ίδια ώρα απορρίπτεται από το uniq_active_slot
  BEGIN
    INSERT INTO bookings (date, time, name, service) VALUES ('2099-01-01', '10:00', 'έλεγχος επαναφοράς 2', 'Κούρεμα');
    RAISE EXCEPTION 'Η διπλή κράτηση ΠΕΡΑΣΕ: η βάση δεν προστατεύει από διπλές κρατήσεις';
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS broken = CONSTRAINT_NAME;
    IF broken IS DISTINCT FROM 'uniq_active_slot' THEN
      RAISE EXCEPTION 'Η διπλή κράτηση απορρίφθηκε από λάθος constraint: % (ο μετρητής των id δεν επανήλθε σωστά;)', broken;
    END IF;
  END;

  -- 5) Row Level Security ενεργό σε όλους τους πίνακες (scripts/enable-rls.sql)
  SELECT string_agg(tablename, ', ') INTO no_rls FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity;
  IF no_rls IS NOT NULL THEN RAISE EXCEPTION 'Χωρίς Row Level Security: % (τρέξε scripts/enable-rls.sql)', no_rls; END IF;

  RAISE NOTICE 'Όλοι οι έλεγχοι πέρασαν';
END $$;

-- Σύνοψη: μόνο πλήθη και ημερομηνίες (χωρίς τις δύο δοκιμαστικές γραμμές του 2099)
SELECT 'bookings' AS πίνακας, count(*) AS γραμμές FROM bookings WHERE date <> '2099-01-01'
UNION ALL SELECT 'messages', count(*) FROM messages
UNION ALL SELECT 'sessions', count(*) FROM sessions
UNION ALL SELECT 'llm_usage', count(*) FROM llm_usage
UNION ALL SELECT 'session_usage', count(*) FROM session_usage;

SELECT count(*) FILTER (WHERE status = 'confirmed') AS ενεργές_κρατήσεις,
       count(*) FILTER (WHERE status = 'cancelled') AS ακυρωμένες,
       max(created_at) AS πιο_πρόσφατη_κράτηση
FROM bookings WHERE date <> '2099-01-01';

ROLLBACK; -- Αναιρεί τη δοκιμαστική κράτηση
