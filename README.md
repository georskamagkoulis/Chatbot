# Barbershop chatbot

Ψηφιακός βοηθός για κουρείο (ή παρόμοια επιχείρηση με ραντεβού). Απαντά σε ερωτήσεις για τιμές, ωράριο και συχνές ερωτήσεις, και **κλείνει ραντεβού** μέσα από τη συζήτηση.
Μπαίνει σε οποιαδήποτε σελίδα με ένα μόνο `<script>` (το widget, κάτω δεξιά).

- **Server:** Node.js + Express (`src/`). Το μοντέλο καλείται μέσω OpenAI-compatible API.
- **Βάση:** PostgreSQL (κρατήσεις, συζητήσεις, μετρητές ορίων). Οι πίνακες δημιουργούνται μόνοι τους στην πρώτη εκκίνηση.
- **Στοιχεία επιχείρησης:** ένα αρχείο, το `data/business.json` (όνομα, ωράριο, υπηρεσίες, τιμές, FAQ). Αλλαγή εκεί = αλλαγή στο bot, χωρίς κώδικα.
- **Widget:** `public/widget.js`. Σελίδα δοκιμής: `public/demo.html`.

## Απαιτήσεις

- **Node.js 20.6 ή νεότερο** (χρειάζεται το `--env-file`). Έλεγχος: `node --version`.
- **Μια βάση PostgreSQL** (π.χ. δωρεάν στο Neon) και, για τα τεστ, **μια δεύτερη, ξεχωριστή**.
- **Κλειδί API** για OpenAI-compatible μοντέλο (π.χ. OpenAI `gpt-4o-mini`).

## Εγκατάσταση

```bash
git clone https://github.com/georskamagkoulis/Chatbot.git
cd Chatbot
npm ci                 # ακριβώς οι εκδόσεις του package-lock.json
npm run check-config   # ελέγχει το data/business.json
```

## Ρύθμιση `.env`

1. Αντέγραψε το `.env.example` σε `.env` (Windows: `copy .env.example .env`).
2. Συμπλήρωσε τα υποχρεωτικά: `API_KEY`, `BASE_URL`, `MODEL`, `DATABASE_URL`. Για τα τεστ και `TEST_DATABASE_URL`.
3. Όλα τα υπόλοιπα είναι προαιρετικά: κάθε γραμμή του `.env.example` εξηγεί τι κάνει και ποια είναι η προεπιλογή.

Αν κάτι λείπει ή είναι λάθος, ο server **δεν ξεκινά** και λέει ποια μεταβλητή φταίει (χωρίς να τυπώνει μυστικά).
Το `.env` δεν ανεβαίνει ποτέ στο git (είναι στο `.gitignore`).

## Τρέξιμο

| Εντολή | Πότε | Τι κάνει |
| --- | --- | --- |
| `npm run dev` | Ανάπτυξη | Ο server με τις ρυθμίσεις του `.env`. Άνοιξε http://localhost:3000 (πάει στο `/demo.html`). |
| `npm start` | Παραγωγή | Ο server **χωρίς** `.env`: οι ρυθμίσεις έρχονται από τον πάροχο ως μεταβλητές περιβάλλοντος. |
| `npm run cli` | Ανάπτυξη | Συζήτηση με το bot στο terminal (`/reset` για νέα συζήτηση). |
| `npm run check-config` | Πάντα μετά από αλλαγή στο `business.json` | Ελέγχει υποχρεωτικά πεδία, ώρες ΩΩ:ΛΛ, μοναδικά aliases, κλειστές ημέρες. |
| `npm run import-bookings` | Μία φορά | Μεταφέρει παλιές κρατήσεις από το `data/bookings.json` στη βάση (χωρίς διπλές). |

Έλεγχος ότι τρέχει: `GET /health` → `{"status":"ok"}`.

## Τεστ

Τα τεστ τρέχουν **μόνο** στη βάση του `TEST_DATABASE_URL`, γιατί τη σβήνουν και τη γεμίζουν από την αρχή.
Αν λείπει ή είναι ίδια με το `DATABASE_URL`, σταματούν πριν αγγίξουν οτιδήποτε.

| Εντολή | Τι τρέχει | Κόστος | Διάρκεια |
| --- | --- | --- | --- |
| `npm run test:offline` | Έλεγχοι κώδικα, βάσης, server, ορίων και επιθέσεων **χωρίς μοντέλο** | Δωρεάν | 1–5 λεπτά |
| `npm run test:llm` | Οι ερωτήσεις του `tests/questions.json` (3 φορές η καθεμία), η μνήμη και οι επιθέσεις του `tests/attacks.json` που περνούν από το μοντέλο | Λίγα tokens | ~10 λεπτά |
| `npm test` | Όλα τα παραπάνω | Λίγα tokens | ~15 λεπτά |

Τα logs των εργαλείων πάνε στο stderr: `npm test 2> tests/log.txt` για καθαρή οθόνη.
Το **CI** (`.github/workflows/ci.yml`) τρέχει `npm run check-config` και `npm run test:offline` σε κάθε push, με δική του προσωρινή βάση και χωρίς κανένα μυστικό.

## Deployment

Χρειάζονται δύο πράγματα: η **βάση** και ένας **πάροχος για τον server**. Η τρέχουσα εγκατάσταση: Neon (βάση) + Vercel (server), και τα δύο σε δωρεάν πλάνο.

### 1. Βάση

1. Νέο project στο https://neon.tech (ή σε άλλον πάροχο PostgreSQL), περιοχή Ευρώπης.
2. Αντέγραψε το connection string: αυτό είναι το `DATABASE_URL`.
3. Φτιάξε και ένα δεύτερο branch/βάση για τα τεστ (`TEST_DATABASE_URL`).

### 2. Server στο Vercel

1. https://vercel.com → **Add New → Project** → το repository → **Import**. Εντοπίζει μόνο του ότι είναι Express.
2. **Environment Variables:**

   | Μεταβλητή | Τιμή |
   | --- | --- |
   | `API_KEY`, `BASE_URL`, `MODEL` | Όπως στο `.env` σου |
   | `DATABASE_URL` | Το connection string της βάσης παραγωγής |
   | `ALLOWED_ORIGINS` | Η διεύθυνση του site όπου μπαίνει το widget, π.χ. `https://mysite.gr` |
   | `TRUST_PROXY` | `1` |
   | `TIMEZONE` | `Europe/Athens` |

3. **Deploy.** Κάθε push στο `main` κάνει νέο deploy αυτόματα.

Το `PORT` **δεν** μπαίνει. Στο Vercel ο server δεν ανοίγει θύρα: το Vercel παίρνει το app από το `export default` του `src/server.js`.
Σε πάροχο που τρέχει κανονικό server (Render, Railway, Fly.io): build `npm ci`, start `npm start`, health check `/health`, ίδιες μεταβλητές.

### 3. Μετά το πρώτο deploy

1. `https://ο-server-σου/health` → `{"status":"ok"}`. Σε αυτή την εκκίνηση δημιουργήθηκαν οι πίνακες.
2. Ενεργοποίησε Row Level Security (κλειδώνει τη βάση για όποιο δημόσιο API του παρόχου):
   `psql "$DATABASE_URL" -f scripts/enable-rls.sql` ή επικόλληση του αρχείου στον SQL Editor του παρόχου. Ο server δεν επηρεάζεται (είναι ιδιοκτήτης των πινάκων).
3. Τρέξε τις συνομιλίες του [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) στο δημόσιο URL.

### 4. Widget στο site

```html
<script src="https://ο-server-σου/widget.js" data-api="https://ο-server-σου" data-title="Όνομα κουρείου" defer></script>
```

Το site πρέπει να είναι στο `ALLOWED_ORIGINS`, αλλιώς ο browser μπλοκάρει τα αιτήματα (CORS).
Χωρίς `data-api`, το widget μιλά με τον server από τον οποίο φορτώθηκε (έτσι δουλεύει το `demo.html`).

## Backup και επαναφορά

- **Αυτόματο backup:** το `.github/workflows/db-backup.yml` τρέχει κάθε βράδυ (01:30 UTC) και χειροκίνητα (**Actions → Αντίγραφο βάσης → Run workflow**).
  Κάνει `pg_dump` σε μορφή custom, το **κρυπτογραφεί** και το ανεβάζει ως artifact για **14 ημέρες**.
- **Μυστικά που χρειάζεται** (GitHub → Settings → Secrets and variables → Actions):
  - `DATABASE_URL`: η βάση παραγωγής.
  - `BACKUP_PASSPHRASE`: μεγάλη τυχαία φράση. Φύλαξέ τη και **εκτός GitHub**: χωρίς αυτήν τα αντίγραφα δεν ανοίγουν.
- Η κρυπτογράφηση είναι απαραίτητη γιατί το repository είναι δημόσιο, και τα artifacts δημόσιου repository τα κατεβάζει όποιος έχει λογαριασμό GitHub.
- **Δοκιμή επαναφοράς:** το `.github/workflows/restore-test.yml` (την 1η κάθε μήνα και χειροκίνητα) επαναφέρει το πιο πρόσφατο backup σε προσωρινή βάση και τρέχει το `scripts/restore-check.sql`.
- **Επαναφορά με το χέρι:** βήμα βήμα στο [docs/RESTORE.md](docs/RESTORE.md).
- Το GitHub **απενεργοποιεί** τα προγραμματισμένα workflows αν το repository μείνει 60 ημέρες χωρίς καμία κίνηση. Αν συμβεί, το ενεργοποιείς ξανά από την καρτέλα Actions.
- Επιπλέον, το Neon κρατά ιστορικό αλλαγών για λίγες ώρες (point-in-time restore), χρήσιμο για πρόσφατα λάθη.

## Νέος πελάτης

Κάθε πελάτης (επιχείρηση) έχει **δικό του** deployment και **δική του** βάση. Ο κώδικας είναι ίδιος.

1. Συμπλήρωσε μαζί του τις ερωτήσεις του [docs/ONBOARDING.md](docs/ONBOARDING.md).
2. Φτιάξε αντίγραφο του repository (fork ή νέο repository) και γράψε τις απαντήσεις στο `data/business.json`.
3. `npm run check-config` μέχρι να περάσει.
4. Νέα βάση (βλ. Deployment → 1) και νέο project στο Vercel με **δικά του** `DATABASE_URL` και `ALLOWED_ORIGINS` (το site του πελάτη).
5. `scripts/enable-rls.sql`, μυστικά backup στο νέο repository, χειροκίνητο πρώτο backup.
6. Βάλε το `<script>` στο site του, με `data-title` το όνομα της επιχείρησης.
7. Τρέξε το [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) στο δημόσιο URL και δώσε στον πελάτη το [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Γνωστοί περιορισμοί

- **Χωρίς διαχειριστικό:** οι κρατήσεις φαίνονται και αλλάζουν μόνο με SQL στον πάροχο της βάσης (βλ. [docs/RUNBOOK.md](docs/RUNBOOK.md)).
- **Χωρίς ειδοποιήσεις:** ούτε το κατάστημα ούτε ο πελάτης παίρνουν email/SMS για νέα κράτηση ή ακύρωση.
- **Μόνο όνομα πελάτη:** δεν ζητείται τηλέφωνο ή email.
- **Ένα ραντεβού ανά ώρα:** μία καρέκλα. Όλες οι υπηρεσίες κρατούν ένα slot (`slotMinutes`).
- **Ίδιο ωράριο κάθε μέρα:** χωρίς διάλειμμα, χωρίς αργίες ή άδειες σε συγκεκριμένες ημερομηνίες, χωρίς ωράριο μετά τα μεσάνυχτα.
- **Κρατήσεις έως 14 ημέρες μπροστά** και **έως 2 επερχόμενες ανά συζήτηση** (σταθερές στο `src/tools.js`).
- **Ακύρωση και αλλαγή μόνο τηλεφωνικά:** το bot κλείνει ραντεβού αλλά δεν τα ακυρώνει. Το κατάστημα τα ακυρώνει με SQL ([docs/RUNBOOK.md](docs/RUNBOOK.md) §2).
- **Η συζήτηση ζει στον browser:** αναγνωρίζεται από το `sessionId` στο `localStorage`. Σε άλλη συσκευή ξεκινά νέα συζήτηση (και νέο όριο 2 κρατήσεων).
- **Μόνο ελληνικά** (καταλαβαίνει και greeklish).
- **Το μοντέλο μπορεί να κάνει λάθος:** τα κρίσιμα (ημερομηνίες, διαθεσιμότητα, όρια) τα ελέγχει ο κώδικας, όχι το μοντέλο. Τα τεστ τρέχουν κάθε ερώτηση 3 φορές.
- **Vercel:** το όριο «αιτήματα ανά IP ανά λεπτό» μετριέται χωριστά σε κάθε αντίγραφο του server. Τα όρια ανά συζήτηση και ανά ημέρα είναι στη βάση και ισχύουν κανονικά.
- **Δωρεάν πλάνα:** η βάση του Neon «κοιμάται» χωρίς κίνηση. Το πρώτο μήνυμα μετά από ώρα αργεί λίγα δευτερόλεπτα (το widget δείχνει «Το bot ξεκινά...»).
- **Δύο σημεία για την αδράνεια:** το `CONVERSATION_IDLE_MINUTES` του server και το `IDLE_MINUTES` στο `public/widget.js` πρέπει να είναι ίδια.
- Τα παλιά μηνύματα σβήνονται (`RETENTION_DAYS`) μόνο όταν ξεκινά ο server.
