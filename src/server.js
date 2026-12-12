// server.js — το κανάλι του web: εκθέτει το bot μέσω HTTP (GET /health, POST /chat). Όλη η λογική μένει στο bot.js.

import { fileURLToPath } from "node:url"; // Μετατρέπει το URL ενός φακέλου σε διαδρομή δίσκου
import express from "express"; // Ο web server
import cors from "cors"; // Ποιες σελίδες επιτρέπεται να καλούν τον server από τον browser
import { config } from "./config.js"; // PORT και ALLOWED_ORIGINS
import { handleMessage } from "./bot.js"; // Ο πυρήνας, ίδιος με του terminal

const BODY_LIMIT = "10kb"; // Μέγιστο μέγεθος σώματος αιτήματος
const SESSION_ID_MIN = 8; // Ελάχιστο μήκος του sessionId
const SESSION_ID_MAX = 100; // Μέγιστο μήκος του sessionId
const MESSAGE_MAX = 500; // Μέγιστο μήκος μηνύματος
const GENERIC_ERROR = "Κάτι πήγε στραβά. Δοκιμάστε ξανά σε λίγο."; // Το μόνο που βλέπει ο χρήστης σε απρόσμενο σφάλμα
const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url)); // Ο φάκελος public/ δίπλα στο src/, όποιος κι αν είναι ο τρέχων φάκελος

// ---------- 1) Δημιουργία της εφαρμογής και middleware ----------

const app = express(); // Η εφαρμογή Express
app.disable("x-powered-by"); // Δεν λέμε στον κόσμο ότι τρέχουμε Express
app.use(cors({ origin: config.allowedOrigins, methods: ["GET", "POST"] })); // Μόνο οι σελίδες της λίστας παίρνουν άδεια από τον browser
app.use(express.static(PUBLIC_DIR)); // Σερβίρει τα αρχεία του public/ (widget.js, demo.html) όπως είναι
app.use(express.json({ limit: BODY_LIMIT })); // Διαβάζει σώμα JSON έως 10kb· μεγαλύτερο απορρίπτεται πριν φτάσει σε εμάς

// ---------- 2) Έλεγχος εισόδου ----------

function validateChatBody(body) { // Επιστρέφει μήνυμα σφάλματος ή null αν όλα είναι σωστά
  if (!body || typeof body !== "object") return "Το σώμα πρέπει να είναι αντικείμενο JSON."; // Π.χ. έλειπε το Content-Type
  const { sessionId, message } = body; // Τα δύο πεδία που περιμένουμε
  if (typeof sessionId !== "string" || sessionId.length < SESSION_ID_MIN || sessionId.length > SESSION_ID_MAX) { // Τύπος και μήκος
    return `Το sessionId πρέπει να είναι κείμενο ${SESSION_ID_MIN}–${SESSION_ID_MAX} χαρακτήρων.`; // Λάθος sessionId
  } // Τέλος του ελέγχου
  if (typeof message !== "string" || message.trim() === "") return "Το message πρέπει να είναι μη κενό κείμενο."; // Κενό ή όχι κείμενο
  if (message.length > MESSAGE_MAX) return `Το message πρέπει να έχει έως ${MESSAGE_MAX} χαρακτήρες.`; // Πολύ μεγάλο
  return null; // Όλα καλά
} // Τέλος της validateChatBody

// ---------- 3) Routes ----------

app.get("/health", (req, res) => { // Για να ελέγχει κάποιος (ή μια υπηρεσία hosting) ότι ο server ζει
  res.json({ status: "ok" }); // Δεν καλεί το μοντέλο, άρα είναι γρήγορο και δωρεάν
}); // Τέλος του /health

app.post("/chat", async (req, res) => { // Ένα μήνυμα χρήστη → μία απάντηση bot
  const error = validateChatBody(req.body); // Πρώτα ο έλεγχος
  if (error) return res.status(400).json({ error }); // 400 = λάθος του client, με συγκεκριμένο μήνυμα
  const { reply, options } = await handleMessage(req.body.sessionId, req.body.message.trim()); // Ο πυρήνας κάνει όλη τη δουλειά
  res.json(options ? { reply, options } : { reply }); // { reply } ή { reply, options } αν υπάρχουν κουμπιά
}); // Τέλος του /chat. Αν πεταχτεί σφάλμα εδώ, το Express 5 το στέλνει μόνο του στο error handler

app.use((req, res) => { // Οποιαδήποτε άλλη διαδρομή
  res.status(404).json({ error: "Δεν βρέθηκε." }); // 404 σε JSON, όχι σελίδα HTML
}); // Τέλος του 404

// ---------- 4) Χειρισμός σφαλμάτων ----------

app.use((err, req, res, next) => { // Το Express αναγνωρίζει το error handler από τα 4 ορίσματα
  if (err.type === "entity.too.large") return res.status(413).json({ error: `Το σώμα ξεπερνά τα ${BODY_LIMIT}.` }); // Από το express.json
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Το σώμα δεν είναι έγκυρο JSON." }); // Χαλασμένο JSON
  console.error(`[server] ${req.method} ${req.path}:`, err); // Το πραγματικό σφάλμα, ολόκληρο, ΜΟΝΟ στο log
  res.status(500).json({ error: GENERIC_ERROR }); // Ο χρήστης βλέπει μόνο γενικό μήνυμα, χωρίς λεπτομέρειες του κώδικα
}); // Τέλος του error handler

// ---------- 5) Εκκίνηση ----------

app.listen(config.port, (error) => { // Ξεκινά να ακούει στη θύρα
  if (error) { // Π.χ. η θύρα είναι πιασμένη από άλλο πρόγραμμα
    console.error(`[server] Δεν ξεκίνησε στη θύρα ${config.port}: ${error.message}`); // Καθαρό μήνυμα
    process.exit(1); // Σταματά με κωδικό σφάλματος
  } // Τέλος του ελέγχου
  const origins = config.allowedOrigins.length > 0 ? config.allowedOrigins.join(", ") : "καμία (μόνο κλήσεις εκτός browser)"; // Για το μήνυμα εκκίνησης
  console.log(`Server στο http://localhost:${config.port} | Μοντέλο: ${config.model} | Επιτρεπτές σελίδες: ${origins}`); // Επιβεβαίωση
}); // Τέλος της εκκίνησης
