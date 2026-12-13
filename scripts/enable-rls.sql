-- enable-rls.sql — ενεργοποιεί Row Level Security (RLS) σε όλους τους πίνακες του chatbot, ΧΩΡΙΣ policies.
--
-- Τι κάνει: με RLS ενεργό και καμία policy, ένας ρόλος που ΔΕΝ είναι ιδιοκτήτης του πίνακα δεν βλέπει και δεν αλλάζει
-- καμία γραμμή. Αυτό κλειδώνει π.χ. το δημόσιο API του Supabase (ρόλοι anon / authenticated), που αλλιώς θα μπορούσε
-- να διαβάσει κρατήσεις και συζητήσεις με το δημόσιο κλειδί.
--
-- Τι ΔΕΝ επηρεάζει: τον server του chatbot. Συνδέεται με το DATABASE_URL ως ο ρόλος που δημιούργησε τους πίνακες
-- (ιδιοκτήτης), και ο ιδιοκτήτης παρακάμπτει το RLS (δεν χρησιμοποιούμε FORCE ROW LEVEL SECURITY).
--
-- Εκτέλεση μία φορά, ΑΦΟΥ ξεκινήσει ο server την πρώτη φορά (εκείνος δημιουργεί τους πίνακες):
--   psql "$DATABASE_URL" -f scripts/enable-rls.sql
-- ή αντιγραφή-επικόλληση στο SQL Editor του παρόχου. Μπορεί να ξανατρέξει χωρίς πρόβλημα.

ALTER TABLE bookings      ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages      ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE llm_usage     ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_usage ENABLE ROW LEVEL SECURITY;

-- Έλεγχος: όλες οι γραμμές πρέπει να δείχνουν rowsecurity = true
SELECT tablename, rowsecurity FROM pg_tables
WHERE schemaname = current_schema() AND tablename IN ('bookings', 'messages', 'sessions', 'llm_usage', 'session_usage')
ORDER BY tablename;
