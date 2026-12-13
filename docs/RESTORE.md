# Επαναφορά βάσης από backup

Τα αντίγραφα φτιάχνονται από το `.github/workflows/db-backup.yml`: `pg_dump` σε μορφή custom, κρυπτογραφημένο με `gpg` (AES-256), artifact 14 ημερών.
Αυτός ο οδηγός επαναφέρει ένα αντίγραφο σε **δοκιμαστική** βάση, για να ελέγξεις ότι τα αντίγραφα δουλεύουν.
Κάν' το **τουλάχιστον μία φορά τον μήνα**: ένα backup που δεν έχει δοκιμαστεί δεν είναι backup.

## Ο εύκολος τρόπος: αυτόματη δοκιμή στο GitHub

**Actions → Δοκιμή επαναφοράς → Run workflow** (τρέχει και μόνο του την 1η κάθε μήνα).
Κατεβάζει το πιο πρόσφατο backup, το αποκρυπτογραφεί με το `BACKUP_PASSPHRASE`, το επαναφέρει σε προσωρινή PostgreSQL 18
και τρέχει το `scripts/restore-check.sql`. Δεν χρειάζεται τίποτα στον υπολογιστή σου και δεν αγγίζει τη βάση παραγωγής.
Πράσινο = το backup ανοίγει και η βάση επανέρχεται πλήρης. Τα αποτελέσματα (μόνο πλήθη) είναι στη σύνοψη του run.

Ο χειροκίνητος τρόπος παρακάτω χρειάζεται όταν θέλεις να **δεις** τα δεδομένα ή σε πραγματική καταστροφή.

> **Ποτέ** μην κάνεις αυτή τη δοκιμή πάνω στη βάση παραγωγής (`DATABASE_URL`). Για πραγματική καταστροφή, δες το τέλος.

## Τι χρειάζεσαι

- Τη **φράση** `BACKUP_PASSPHRASE` (από τον password manager, όχι από το GitHub: εκεί δεν ξαναδιαβάζεται).
- **gpg**: υπάρχει ήδη στο Git Bash των Windows (`gpg --version`).
- **pg_restore 18 ή νεότερο** (η βάση είναι PostgreSQL 18). Ένα από τα δύο:
  - **Docker Desktop** (πιο απλό: τα εργαλεία είναι μέσα στο image), ή
  - **PostgreSQL 18** από το https://www.postgresql.org/download/windows/ (αρκεί το «Command Line Tools»).

Όλες οι εντολές είναι για **Git Bash**, σε έναν άδειο φάκελο έξω από το repository (π.χ. `~/restore-test`).
Τα αρχεία του αντιγράφου έχουν **προσωπικά δεδομένα πελατών**: δεν μπαίνουν ποτέ στο repository (το `.gitignore` αγνοεί `backups/` και `*.dump`) και σβήνονται στο βήμα 6.

## 1. Λήψη του αντιγράφου

1. GitHub → repository → **Actions** → **Αντίγραφο βάσης**.
2. Διάλεξε ένα πετυχημένο run (πράσινο). Για φρέσκο αντίγραφο: **Run workflow** και περίμενε 1–2 λεπτά.
3. Κάτω κάτω, στα **Artifacts**, κατέβασε το `db-backup-…` (zip) και αποσυμπίεσέ το στον φάκελο. Θα δεις ένα `chatbot-ΗΜΕΡΟΜΗΝΙΑ.dump.gpg`.

## 2. Αποκρυπτογράφηση

```bash
gpg --output chatbot.dump --decrypt chatbot-*.dump.gpg
```

Ζητά τη φράση. Με λάθος φράση βγάζει `Bad session key` και δεν φτιάχνει αρχείο.
Έλεγχος ότι το αρχείο διαβάζεται (πρέπει να δεις τους πίνακες `bookings`, `messages`, `sessions`, `llm_usage`, `session_usage`):

```bash
pg_restore --list chatbot.dump | grep "TABLE public"
# ή με Docker:  docker run --rm -v "$PWD:/b" postgres:18 pg_restore --list /b/chatbot.dump | grep "TABLE public"
```

## 3. Άδεια δοκιμαστική βάση

**Α. Με Docker (προτείνεται):**

```bash
docker run -d --name restore-test -e POSTGRES_PASSWORD=restore -p 5433:5432 postgres:18
RESTORE_URL="postgres://postgres:restore@localhost:5433/postgres"
```

**Β. Χωρίς Docker:** μια **νέα, άδεια** βάση στο branch δοκιμών του Neon (όχι στη `neondb` που χρησιμοποιούν τα τεστ):

```bash
psql "$TEST_DATABASE_URL" -c "CREATE DATABASE restore_check;"
RESTORE_URL="…το TEST_DATABASE_URL με /restore_check αντί για /neondb…"
```

## 4. Επαναφορά

```bash
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$RESTORE_URL" chatbot.dump
```

Με Docker (Α), χωρίς τοπικά εργαλεία:

```bash
docker cp chatbot.dump restore-test:/tmp/chatbot.dump
docker exec restore-test pg_restore -U postgres --no-owner --no-privileges --exit-on-error -d postgres /tmp/chatbot.dump
```

`--no-owner --no-privileges`: οι ρόλοι του Neon δεν υπάρχουν στη δοκιμαστική βάση. Τα δεδομένα και τα ευρετήρια επανέρχονται κανονικά.
`--exit-on-error`: σταματά στο πρώτο σφάλμα, αντί να αφήσει μισή βάση.

## 5. Έλεγχος

Οι ίδιοι έλεγχοι με την αυτόματη δοκιμή (πίνακες, προστασία από διπλές κρατήσεις, νέα κράτηση, RLS, πλήθη):

```bash
psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -f scripts/restore-check.sql
```

Και για να δεις τις πιο πρόσφατες κρατήσεις:

```bash
psql "$RESTORE_URL" <<'SQL'
-- Πόσες γραμμές έχει κάθε πίνακας (σύγκρινε με ό,τι περιμένεις)
SELECT 'bookings' AS πίνακας, count(*) FROM bookings
UNION ALL SELECT 'messages', count(*) FROM messages
UNION ALL SELECT 'sessions', count(*) FROM sessions;
-- Η πιο πρόσφατη κράτηση: πρέπει να είναι κοντά στην ώρα του backup
SELECT id, date, time, name, service, status, created_at FROM bookings ORDER BY created_at DESC LIMIT 3;
-- Η προστασία από διπλές κρατήσεις υπάρχει
SELECT indexdef FROM pg_indexes WHERE indexname = 'uniq_active_slot';
-- Το RLS είναι ενεργό (rowsecurity = t)
SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;
SQL
```

Προαιρετικά, το bot πάνω στην επαναφερμένη βάση (οι μεταβλητές της γραμμής εντολών υπερισχύουν του `.env`):

```bash
cd /διαδρομή/του/repository
DATABASE_URL="$RESTORE_URL" PORT=3100 npm run dev
# http://localhost:3100 → ρώτα «Ποιες ώρες είναι ελεύθερες αύριο;» και σύγκρινε με τις κρατήσεις
```

## 6. Καθάρισμα

```bash
rm -f chatbot.dump chatbot-*.dump.gpg *.zip          # Προσωπικά δεδομένα: δεν μένουν στον δίσκο
docker rm -f restore-test                            # Αν χρησιμοποίησες Docker
# ή:  psql "$TEST_DATABASE_URL" -c "DROP DATABASE restore_check;"
```

Σημείωσε στο ημερολόγιο συντήρησης: ημερομηνία, ποιο αντίγραφο, πόσες κρατήσεις, αποτέλεσμα.

## Πραγματική καταστροφή (χάθηκε η βάση παραγωγής)

1. Πρώτα κάνε τα βήματα 1–5 σε δοκιμαστική βάση, για να ξέρεις ότι το αντίγραφο είναι σωστό.
2. Αν το πρόβλημα είναι **πρόσφατο** (λίγες ώρες), προτίμησε το **point-in-time restore** του Neon (Console → Branches → Restore): χάνεις λιγότερα δεδομένα από το βραδινό backup.
3. Αλλιώς: νέα, **άδεια** βάση παραγωγής (νέο project ή branch στο Neon) → βήμα 4 με αυτήν ως `RESTORE_URL` → βήμα 5.
4. Βάλε το νέο connection string στο `DATABASE_URL` του Vercel **και** στο μυστικό `DATABASE_URL` του GitHub → **Redeploy**.
5. Τρέξε `scripts/enable-rls.sql` στη νέα βάση, αν το βήμα 5 έδειξε `rowsecurity = f`.
6. Κρατήσεις μεταξύ του backup και της καταστροφής **χάθηκαν**. Το κατάστημα πρέπει να τις συμπληρώσει από τηλέφωνα/σημειώσεις (βλ. [RUNBOOK.md](RUNBOOK.md) → «Χάθηκε η βάση»).
