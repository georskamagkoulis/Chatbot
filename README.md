# Barbershop chatbot

Chatbot για κουρείο: απαντά σε ερωτήσεις (τιμές, ωράριο) και κλείνει ραντεβού. Μπαίνει σε οποιαδήποτε σελίδα με ένα `<script>` (το widget).
Server σε Node.js (Express) και βάση PostgreSQL.

## Τοπική εκτέλεση

1. Node.js 20.6 ή νεότερο, και `npm install`.
2. Μια βάση PostgreSQL. Οι πιο απλές επιλογές:
   - μια δωρεάν βάση σε πάροχο (Neon, Supabase κ.λπ.), ή
   - τοπικά με Docker: `docker run -d --name chatbot-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:17`
     και μετά `DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres`.
3. Αντέγραψε το `.env.example` σε `.env` και συμπλήρωσε `API_KEY`, `BASE_URL`, `MODEL` και `DATABASE_URL`.
4. `npm run dev` και άνοιξε το http://localhost:3000/demo.html.
   Οι πίνακες της βάσης δημιουργούνται μόνοι τους στην πρώτη εκκίνηση.

Άλλες εντολές:

| Εντολή | Τι κάνει |
| --- | --- |
| `npm run dev` | Ο server, με τις ρυθμίσεις του `.env` |
| `npm start` | Ο server χωρίς `.env` (για τον πάροχο, που δίνει τις ρυθμίσεις ως μεταβλητές περιβάλλοντος) |
| `npm run cli` | Συζήτηση με το bot στο terminal |
| `npm test` | Τα τεστ (θέλει `TEST_DATABASE_URL`, βλ. παρακάτω) |
| `npm run import-bookings` | Εφάπαξ εισαγωγή κρατήσεων από το παλιό `data/bookings.json` |

### Τεστ

Τα τεστ χρειάζονται **δική τους** βάση, γιατί σβήνουν ό,τι έχει μέσα. Βάλε στο `.env`:

```
TEST_DATABASE_URL=postgres://…/chatbot_test
```

Αν λείπει ή είναι ίδια με το `DATABASE_URL`, τα τεστ σταματούν πριν αγγίξουν οτιδήποτε.
Το Μέρος 2 των τεστ καλεί το πραγματικό μοντέλο (κοστίζει λίγα tokens).

## Deployment

Χρειάζεσαι δύο πράγματα: μια βάση PostgreSQL και έναν πάροχο που τρέχει Node.js (π.χ. Render, Railway, Fly.io).
Τα βήματα είναι ίδια σε όλους τους παρόχους, αλλάζουν μόνο τα ονόματα των κουμπιών.

### 1. Βάση

1. Φτιάξε μια βάση PostgreSQL στον πάροχο της επιλογής σου.
2. Αντέγραψε το connection string (`postgres://χρήστης:κωδικός@host:5432/βάση`). Αυτό είναι το `DATABASE_URL`.
   Βγάλε από το τέλος ό,τι παράμετρο `?sslmode=…` έχει: το SSL το ρυθμίζει το `DATABASE_SSL` (κενό = αυτόματα).
3. Αν ο πάροχος της βάσης δίνει και δημόσιο API (π.χ. Supabase), κλείδωσέ το μετά το βήμα 3 παρακάτω.

### 2. Server

Στον πάροχο, νέα «Web Service» από το repository του GitHub:

- **Build command:** `npm ci`
- **Start command:** `npm start`
- **Health check path:** `/health`
- **Μεταβλητές περιβάλλοντος:**

| Μεταβλητή | Τιμή |
| --- | --- |
| `API_KEY`, `BASE_URL`, `MODEL` | Όπως στο `.env` σου |
| `DATABASE_URL` | Το connection string της βάσης |
| `ALLOWED_ORIGINS` | Η διεύθυνση της σελίδας όπου θα μπει το widget, π.χ. `https://mysite.gr` |
| `TRUST_PROXY` | `1` (οι πάροχοι βάζουν έναν proxy μπροστά από τον server· χωρίς αυτό το όριο ανά IP μετράει όλους μαζί) |
| `TIMEZONE` | `Europe/Athens` (προαιρετικό, αυτή είναι και η προεπιλογή) |

Το `PORT` **δεν** το βάζεις: ο πάροχος το ορίζει μόνος του και ο server το διαβάζει από το `process.env.PORT`.
Τα μυστικά (`API_KEY`, `DATABASE_URL`) μπαίνουν μόνο στις ρυθμίσεις του παρόχου, ποτέ σε αρχείο του repository.

### 2β. Εναλλακτικά: Vercel (δωρεάν πλάνο Hobby)

1. Εγγραφή στο https://vercel.com με το GitHub.
2. **Add New → Project**, επιλογή του repository, **Import**. Framework: εντοπίζεται μόνο του (Express). Build και start commands: όπως τα προτείνει.
3. **Environment Variables**: ίδιες με τον πίνακα παραπάνω (`API_KEY`, `BASE_URL`, `MODEL`, `DATABASE_URL`, `TRUST_PROXY=1`, `TIMEZONE`, `ALLOWED_ORIGINS`).
4. **Deploy**. Το URL είναι της μορφής `https://όνομα.vercel.app`.

Στο Vercel ο server δεν ανοίγει δική του θύρα: το Vercel παίρνει το app από το `export default` του `src/server.js` (το καταλαβαίνει από τη μεταβλητή `VERCEL`, που ορίζει μόνο του).
Τα αρχεία του `public/` (`widget.js`, `demo.html`) τα σερβίρει απευθείας το Vercel.
Το όριο «αιτήματα ανά IP ανά λεπτό» μετριέται χωριστά σε κάθε αντίγραφο του server, άρα είναι πιο χαλαρό· τα όρια ανά συζήτηση και ανά ημέρα είναι στη βάση και ισχύουν κανονικά.

### 3. Πρώτη εκκίνηση

1. Μετά το deploy, άνοιξε `https://ο-server-σου/health`. Πρέπει να δεις `{"status":"ok"}`.
   Σε αυτή την εκκίνηση δημιουργήθηκαν και οι πίνακες.
2. Κλείδωσε το δημόσιο API της βάσης (μόνο αν ο πάροχος έχει τέτοιο, π.χ. Supabase): τρέξε το `scripts/enable-rls.sql`
   στο SQL Editor του παρόχου ή με `psql "$DATABASE_URL" -f scripts/enable-rls.sql`.
   Ενεργοποιεί Row Level Security χωρίς policies: το δημόσιο API δεν βλέπει τίποτα, ο server δουλεύει κανονικά.
3. Προαιρετικά, μετέφερε παλιές κρατήσεις από το `data/bookings.json`:
   `DATABASE_URL=… npm run import-bookings` από τον υπολογιστή σου. Μπορεί να ξανατρέξει χωρίς διπλές εγγραφές.

### 4. Widget στη σελίδα

```html
<script src="https://ο-server-σου/widget.js" data-api="https://ο-server-σου" defer></script>
```

Χωρίς `data-api`, το widget μιλά με τον server από τον οποίο φορτώθηκε.
Η σελίδα πρέπει να είναι στο `ALLOWED_ORIGINS`, αλλιώς ο browser μπλοκάρει τα αιτήματα.

### Δωρεάν πλάνα που «κοιμούνται»

Σε πολλά δωρεάν πλάνα ο server σταματά όταν δεν έχει κίνηση και θέλει λίγα δευτερόλεπτα για να ξεκινήσει ξανά. Το widget το χειρίζεται έτσι:

- στέλνει `GET /health` μόλις φορτώσει η σελίδα, ώστε ο server να ξυπνά πριν γράψει ο επισκέπτης,
- αν μια απάντηση αργεί πάνω από 3 δευτερόλεπτα, δείχνει «Το bot ξεκινά, δώσε μου λίγο...»,
- περιμένει έως 90 δευτερόλεπτα και μετά δείχνει ευγενικό μήνυμα σφάλματος.

## Από SQLite σε PostgreSQL

Οι παλιότερες εκδόσεις κρατούσαν τα δεδομένα στο `data/chatbot.db` (SQLite). Αυτό το αρχείο **δεν** μεταφέρεται αυτόματα.
Οι κρατήσεις του `data/bookings.json` μεταφέρονται με το `npm run import-bookings`.
