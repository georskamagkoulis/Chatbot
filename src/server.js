// server.js — το κανάλι του web: εκθέτει το bot μέσω HTTP (GET /health, POST /chat, GET /history). Όλη η λογική μένει στο bot.js.

import { fileURLToPath } from "node:url"; // Μετατρέπει το URL ενός φακέλου σε διαδρομή δίσκου
import express from "express"; // Ο web server
import cors from "cors"; // Ποιες σελίδες επιτρέπεται να καλούν τον server από τον browser
import helmet from "helmet"; // Κεφαλίδες ασφαλείας σε κάθε απάντηση
import { rateLimit } from "express-rate-limit"; // Όριο αιτημάτων ανά IP
import { config } from "./config.js"; // PORT, ALLOWED_ORIGINS και τα όρια
import { handleMessage } from "./bot.js"; // Ο πυρήνας, ίδιος με του terminal
import { getHistory, isSessionIdle, tryUseSessionMessage, closeDb } from "./db.js"; // Το ιστορικό και ο μετρητής μηνυμάτων ανά συζήτηση
import { nowParts } from "./tools.js"; // Η σημερινή ημερομηνία στη ζώνη ώρας του μαγαζιού
import { logError } from "./log.js"; // Ασφαλές log σφαλμάτων

const BODY_LIMIT = "10kb"; // Μέγιστο μέγεθος σώματος αιτήματος
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // Μορφή UUID, π.χ. "3f2b8c1e-9d4a-4f6b-8e2a-1c5d7e9f0a3b"
const MESSAGE_MAX = 500; // Μέγιστο μήκος μηνύματος
const HISTORY_LIMIT = 50; // Πόσα μηνύματα επιστρέφει το GET /history
const GENERIC_ERROR = "Κάτι πήγε στραβά. Δοκιμάστε ξανά σε λίγο."; // Το μόνο που βλέπει ο χρήστης σε απρόσμενο σφάλμα
const RATE_LIMIT_ERROR = "Στείλατε πολλά μηνύματα σε λίγο χρόνο. Περιμένετε ένα λεπτό και δοκιμάστε ξανά."; // 429 ανά IP
const SESSION_LIMIT_ERROR = "Φτάσατε το όριο μηνυμάτων για σήμερα. Για ραντεβού καλέστε μας στο τηλέφωνο του καταστήματος."; // 429 ανά συζήτηση
const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url)); // Ο φάκελος public/ δίπλα στο src/, όποιος κι αν είναι ο τρέχων φάκελος

// ---------- 0) Όριο ανά IP (ορίζεται εδώ, γιατί μπαίνει πριν από το express.json παρακάτω) ----------

const chatIpLimiter = rateLimit({ // Όριο ανά IP: προστατεύει από έναν που στέλνει ασταμάτητα (και με διαφορετικά sessionId)
  windowMs: 60_000, // Παράθυρο ενός λεπτού
  limit: config.rateLimitPerMin, // RATE_LIMIT_PER_MIN (προεπιλογή 20)
  standardHeaders: "draft-8", // Κεφαλίδα RateLimit: ο client βλέπει πόσα του μένουν
  legacyHeaders: false, // Όχι τις παλιές X-RateLimit-*
  handler: (req, res) => res.status(429).json({ error: RATE_LIMIT_ERROR }), // 429 με ελληνικό μήνυμα σε JSON
}); // Τέλος του chatIpLimiter. Ο μετρητής είναι στη μνήμη: αρκεί για έναν server (με πολλούς χρειάζεται κοινό store, π.χ. Redis)

// ---------- 1) Δημιουργία της εφαρμογής και middleware ----------

const app = express(); // Η εφαρμογή Express
app.set("trust proxy", config.trustProxy); // Από το TRUST_PROXY (εξήγηση στο config.js)· χωρίς proxy μένει false, ώστε το req.ip να είναι η πραγματική IP της σύνδεσης
app.use(helmet({ // Κεφαλίδες ασφαλείας (CSP, X-Content-Type-Options, Referrer-Policy, HSTS κ.λπ.)· κρύβει και το X-Powered-By
  crossOriginResourcePolicy: { policy: "cross-origin" }, // ΕΞΑΙΡΕΣΗ: το widget.js φορτώνεται από τις σελίδες των πελατών (άλλο origin)· με το "same-origin" ο browser θα το μπλόκαρε
})); // Τέλος του helmet
app.use(cors({ origin: config.allowedOrigins, methods: ["GET", "POST"] })); // Μόνο οι σελίδες της λίστας παίρνουν άδεια από τον browser
app.use(express.static(PUBLIC_DIR)); // Σερβίρει τα αρχεία του public/ (widget.js, demo.html) όπως είναι
app.use("/chat", chatIpLimiter); // Το όριο ανά IP ΠΡΙΝ το express.json: μετράνε και τα χαλασμένα ή τεράστια σώματα (αλλιώς θα περνούσαν απεριόριστα)
app.use(express.json({ limit: BODY_LIMIT })); // Διαβάζει σώμα JSON έως 10kb· μεγαλύτερο απορρίπτεται πριν φτάσει σε εμάς

// ---------- 2) Έλεγχος εισόδου ----------

function validateSessionId(sessionId) { // Κοινός έλεγχος για /chat και /history· μήνυμα σφάλματος ή null
  if (typeof sessionId !== "string" || !UUID.test(sessionId)) { // Μόνο κείμενο σε μορφή UUID: τίποτα άλλο δεν φτάνει στη βάση ή στα logs
    return "Το sessionId πρέπει να είναι UUID."; // Λάθος sessionId (π.χ. ?sessionId=a&sessionId=b δίνει πίνακα, όχι κείμενο)
  } // Τέλος του ελέγχου
  return null; // Σωστό
} // Τέλος της validateSessionId

function validateChatBody(body) { // Επιστρέφει μήνυμα σφάλματος ή null αν όλα είναι σωστά
  if (!body || typeof body !== "object") return "Το σώμα πρέπει να είναι αντικείμενο JSON."; // Π.χ. έλειπε το Content-Type
  const { sessionId, message } = body; // Τα δύο πεδία που περιμένουμε
  const sessionError = validateSessionId(sessionId); // Τύπος και μήκος
  if (sessionError) return sessionError; // Λάθος sessionId
  if (typeof message !== "string" || message.trim() === "") return "Το message πρέπει να είναι μη κενό κείμενο."; // Κενό ή όχι κείμενο (μόνο κενά = κενό)
  if ([...message].length > MESSAGE_MAX) return `Το message πρέπει να έχει 1–${MESSAGE_MAX} χαρακτήρες.`; // Μετράμε χαρακτήρες (ένα emoji = 1), όχι μονάδες UTF-16
  return null; // Όλα καλά
} // Τέλος της validateChatBody

// ---------- 2β) Όρια χρήσης ----------

async function sessionDailyLimit(req, res, next) { // Όριο ανά sessionId ανά ημέρα· τρέχει ΜΕΤΑ τον έλεγχο εισόδου, άρα το sessionId είναι έγκυρο UUID
  if (await tryUseSessionMessage(req.body.sessionId, nowParts().date, config.maxMessagesPerSessionDay)) return next(); // Μετράει +1 και συνεχίζει
  res.status(429).json({ error: SESSION_LIMIT_ERROR }); // Τέλος για σήμερα (στη βάση: δεν μηδενίζεται με επανεκκίνηση)
} // Τέλος της sessionDailyLimit

function validateChat(req, res, next) { // Ο έλεγχος εισόδου ως middleware, ώστε να τρέχει ΠΡΙΝ το όριο ανά συζήτηση
  const error = validateChatBody(req.body); // Πρώτα ο έλεγχος
  if (error) return res.status(400).json({ error }); // 400 = λάθος του client
  next(); // Σωστό: συνεχίζει
} // Τέλος της validateChat

// ---------- 3) Routes ----------

app.get("/", (req, res) => { // Η αρχική σελίδα του server: ανακατεύθυνση στη σελίδα δοκιμής του widget
  res.redirect(302, "/demo.html"); // 302 (προσωρινή): αν αργότερα μπει άλλη αρχική σελίδα, οι browsers δεν θα έχουν «απομνημονεύσει» την ανακατεύθυνση
}); // Τέλος του /

app.get("/health", (req, res) => { // Για να ελέγχει κάποιος (ή μια υπηρεσία hosting) ότι ο server ζει
  res.json({ status: "ok" }); // Δεν καλεί το μοντέλο, άρα είναι γρήγορο και δωρεάν
}); // Τέλος του /health

app.post("/chat", validateChat, sessionDailyLimit, async (req, res) => { // Σειρά: όριο IP (πιο πάνω) → έλεγχος εισόδου → όριο συζήτησης → bot
  const { reply, options } = await handleMessage(req.body.sessionId, req.body.message.trim()); // Ο πυρήνας κάνει όλη τη δουλειά
  res.json(options ? { reply, options } : { reply }); // { reply } ή { reply, options } αν υπάρχουν κουμπιά
}); // Τέλος του /chat. Αν πεταχτεί σφάλμα εδώ, το Express 5 το στέλνει μόνο του στο error handler

app.get("/history", async (req, res) => { // Τα τελευταία μηνύματα μιας συζήτησης, για να τα ξαναδείξει το widget όταν ανοίγει
  const error = validateSessionId(req.query.sessionId); // Ο ίδιος έλεγχος με το /chat
  if (error) return res.status(400).json({ error }); // 400 με συγκεκριμένο μήνυμα
  if (await isSessionIdle(req.query.sessionId, config.conversationIdleMinutes)) return res.json({ messages: [] }); // Αδρανής συζήτηση: το widget ξεκινά καθαρό (σβήνεται στο επόμενο μήνυμα)
  res.json({ messages: await getHistory(req.query.sessionId, HISTORY_LIMIT) }); // Μόνο user/assistant με κείμενο: ποτέ tools, ποτέ σημειώσεις του κώδικα
}); // Τέλος του /history

app.use((req, res) => { // Οποιαδήποτε άλλη διαδρομή
  res.status(404).json({ error: "Δεν βρέθηκε." }); // 404 σε JSON, όχι σελίδα HTML
}); // Τέλος του 404

// ---------- 4) Χειρισμός σφαλμάτων ----------

app.use((err, req, res, next) => { // Το Express αναγνωρίζει το error handler από τα 4 ορίσματα
  if (err.type === "entity.too.large") return res.status(413).json({ error: `Το σώμα ξεπερνά τα ${BODY_LIMIT}.` }); // Από το express.json
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Το σώμα δεν είναι έγκυρο JSON." }); // Χαλασμένο JSON
  logError(`server ${req.method} ${req.path}`, err); // Τύπος και σύντομο μήνυμα ΜΟΝΟ στο log (χωρίς κλειδιά, χωρίς το σώμα του αιτήματος)
  res.status(500).json({ error: GENERIC_ERROR }); // Ο χρήστης βλέπει μόνο γενικό μήνυμα, χωρίς λεπτομέρειες του κώδικα
}); // Τέλος του error handler

// ---------- 5) Εκκίνηση ----------
// Στο Vercel ο server ΔΕΝ ανοίγει δική του θύρα: το Vercel παίρνει το app από το export default παρακάτω και το τρέχει ως Function.
// Το Vercel ορίζει μόνο του τη μεταβλητή VERCEL· τοπικά (npm run dev) και σε άλλους παρόχους (Render κ.λπ.) ο server ακούει κανονικά στο PORT.

if (!process.env.VERCEL) { // Όχι στο Vercel
  const server = app.listen(config.port, (error) => { // Ξεκινά να ακούει στη θύρα: το PORT το δίνει ο πάροχος hosting (process.env.PORT, μέσω config.js), αλλιώς 3000
    if (error) { // Π.χ. η θύρα είναι πιασμένη από άλλο πρόγραμμα
      console.error(`[server] Δεν ξεκίνησε στη θύρα ${config.port}: ${error.message}`); // Καθαρό μήνυμα
      process.exit(1); // Σταματά με κωδικό σφάλματος
    } // Τέλος του ελέγχου
    const origins = config.allowedOrigins.length > 0 ? config.allowedOrigins.join(", ") : "καμία (μόνο κλήσεις εκτός browser)"; // Για το μήνυμα εκκίνησης
    console.log(`Server στο http://localhost:${config.port} | Μοντέλο: ${config.model} | Επιτρεπτές σελίδες: ${origins}`); // Επιβεβαίωση
  }); // Τέλος της εκκίνησης

  // ---------- 6) Τερματισμός ----------

  const shutdown = (signal) => { // Ο πάροχος στέλνει SIGTERM πριν σταματήσει ή αντικαταστήσει τον server (π.χ. σε νέο deploy)
    console.log(`[server] ${signal}: κλείσιμο`); // Στο log
    server.close(() => closeDb().finally(() => process.exit(0))); // Τελειώνει τα αιτήματα που τρέχουν, κλείνει τις συνδέσεις της βάσης, βγαίνει
    setTimeout(() => process.exit(1), 10_000).unref(); // Αν κάτι κολλήσει, έξοδος σε 10"
  }; // Τέλος της shutdown
  process.on("SIGTERM", () => shutdown("SIGTERM")); // Από τον πάροχο
  process.on("SIGINT", () => shutdown("SIGINT")); // Ctrl+C στο terminal
} // Τέλος του «όχι στο Vercel»

export default app; // Για το Vercel (το express.static εκεί αγνοείται: τα αρχεία του public/ τα σερβίρει το ίδιο το Vercel)
