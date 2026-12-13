// config.js — διαβάζει τις ρυθμίσεις από το .env, τις ελέγχει και τις δίνει στο υπόλοιπο πρόγραμμα ως ένα αντικείμενο

// Το .env το φορτώνει ήδη το Node με την επιλογή --env-file=.env, οπότε εδώ απλώς διαβάζουμε το process.env.

const REQUIRED = ["API_KEY", "BASE_URL", "MODEL", "DATABASE_URL"]; // Οι μεταβλητές χωρίς τις οποίες δεν γίνεται να ξεκινήσουμε

function readText(name) { // Διαβάζει μια μεταβλητή ως κείμενο, χωρίς κενά στις άκρες ("" αν λείπει)
  return (process.env[name] ?? "").trim(); // Το ?? δίνει "" όταν η μεταβλητή δεν υπάρχει καθόλου
} // Τέλος της readText

function fail(message) { // Τυπώνει ένα καθαρό μήνυμα και σταματά το πρόγραμμα
  console.error(message); // Το μήνυμα για τον χρήστη
  process.exit(1); // Έξοδος με κωδικό σφάλματος
} // Τέλος της fail

function readNumber(name, fallback) { // Διαβάζει μια μεταβλητή ως αριθμό, με προεπιλογή αν είναι κενή
  const text = readText(name); // Το κείμενο της μεταβλητής
  if (text === "") return fallback; // Κενή: ισχύει η προεπιλογή
  const value = Number(text); // Μετατροπή σε αριθμό
  if (Number.isNaN(value)) fail(`Το ${name} στο .env πρέπει να είναι αριθμός (τώρα: "${text}")`); // Π.χ. "δέκα"
  return value; // Ο αριθμός
} // Τέλος της readNumber

function readBoolean(name, fallback) { // Διαβάζει μια μεταβλητή ως true/false
  const text = readText(name).toLowerCase(); // Πεζά, ώστε το "TRUE" να μετράει ίδιο με το "true"
  if (text === "") return fallback; // Κενή: ισχύει η προεπιλογή
  if (text !== "true" && text !== "false") fail(`Το ${name} στο .env πρέπει να είναι true ή false (τώρα: "${text}")`); // Οτιδήποτε άλλο είναι λάθος
  return text === "true"; // Μετατροπή σε boolean
} // Τέλος της readBoolean

// 1) Έλεγχος υποχρεωτικών μεταβλητών
const missing = REQUIRED.filter((name) => readText(name) === ""); // Όσες λείπουν ή είναι κενές
if (missing.length > 0) fail(`Λείπουν στο .env: ${missing.join(", ")}`); // Σταματά αμέσως, πριν από οποιαδήποτε κλήση

// 2) Ανάγνωση και μετατροπή στον σωστό τύπο
const maxMessages = readNumber("MAX_MESSAGES", 6); // Μέγεθος του sliding window
if (!Number.isInteger(maxMessages) || maxMessages < 1) fail("Το MAX_MESSAGES στο .env πρέπει να είναι θετικός ακέραιος"); // Π.χ. 0 ή 2.5 δεν έχουν νόημα

const temperature = readNumber("TEMPERATURE", 0.2); // Η «τυχαιότητα» των απαντήσεων
if (temperature < 0 || temperature > 2) fail("Το TEMPERATURE στο .env πρέπει να είναι από 0 έως 2"); // Τα όρια που δέχονται τα OpenAI-compatible API

const timezone = readText("TIMEZONE") || "Europe/Athens"; // Η ζώνη ώρας
try { // Ελέγχει ότι η ζώνη ώρας υπάρχει
  new Intl.DateTimeFormat("en", { timeZone: timezone }); // Πετάει σφάλμα αν η ζώνη είναι άγνωστη
} catch { // Π.χ. "Europe/Athina"
  fail(`Άγνωστη ζώνη ώρας στο TIMEZONE: "${timezone}"`); // Καθαρό μήνυμα αντί για ακατανόητο σφάλμα αργότερα
} // Τέλος του try/catch

const port = readNumber("PORT", 3000); // Η θύρα του web server
if (!Number.isInteger(port) || port < 1 || port > 65535) fail("Το PORT στο .env πρέπει να είναι ακέραιος από 1 έως 65535"); // Τα όρια των θυρών

const retentionDays = readNumber("RETENTION_DAYS", 30); // Πόσες μέρες κρατάμε τα μηνύματα των συζητήσεων
if (!Number.isInteger(retentionDays) || retentionDays < 1) fail("Το RETENTION_DAYS στο .env πρέπει να είναι θετικός ακέραιος"); // Π.χ. 0 θα έσβηνε τα πάντα

function readPositiveInt(name, fallback) { // Θετικός ακέραιος με προεπιλογή (για όρια και μετρητές)
  const value = readNumber(name, fallback); // Αριθμός ή προεπιλογή
  if (!Number.isInteger(value) || value < 1) fail(`Το ${name} στο .env πρέπει να είναι θετικός ακέραιος`); // Π.χ. 0 ή 2.5
  return value; // Ο αριθμός
} // Τέλος της readPositiveInt

const rateLimitPerMin = readPositiveInt("RATE_LIMIT_PER_MIN", 20); // Αιτήματα στο /chat ανά IP ανά λεπτό
const maxMessagesPerSessionDay = readPositiveInt("MAX_MESSAGES_PER_SESSION_DAY", 100); // Μηνύματα ανά sessionId ανά 24ωρο
const maxLlmCallsPerDay = readPositiveInt("MAX_LLM_CALLS_PER_DAY", 1000); // Συνολικές κλήσεις στο μοντέλο ανά ημέρα (όλοι οι χρήστες μαζί)
const maxTokens = readPositiveInt("MAX_TOKENS", 300); // Μέγιστο μήκος κάθε απάντησης του μοντέλου (tokens)
const conversationIdleMinutes = readPositiveInt("CONVERSATION_IDLE_MINUTES", 60); // Μετά από τόση αδράνεια η συζήτηση ξεκινά από την αρχή

// TRUST_PROXY: χρειάζεται ΜΟΝΟ όταν ο server τρέχει πίσω από reverse proxy (Nginx, Render, Railway, Cloudflare κ.λπ.).
// Τότε όλα τα αιτήματα έρχονται από την IP του proxy, και η πραγματική IP του επισκέπτη είναι στην κεφαλίδα X-Forwarded-For.
// Χωρίς proxy ΜΗΝ το ενεργοποιείς: οποιοσδήποτε θα έστελνε ψεύτικο X-Forwarded-For και θα παρέκαμπτε το όριο ανά IP.
// Τιμές: κενό/false = απενεργοποιημένο (προεπιλογή), 1 = ένας proxy μπροστά (το συνηθισμένο), ή λίστα IP/subnet των proxy.
function readTrustProxy() { // Μετατρέπει το TRUST_PROXY στη μορφή που περιμένει το Express
  const text = readText("TRUST_PROXY"); // Το κείμενο
  if (text === "" || text.toLowerCase() === "false") return false; // Απενεργοποιημένο
  if (/^\d+$/.test(text)) return Number(text); // Πλήθος proxy μπροστά από τον server
  if (text.toLowerCase() === "true") fail("Το TRUST_PROXY=true εμπιστεύεται ΚΑΘΕ X-Forwarded-For. Βάλε 1 (έναν proxy) ή τις IP των proxy σου."); // Επικίνδυνο: όποιος θέλει αλλάζει την IP του
  return text; // Π.χ. "loopback" ή "10.0.0.1, 10.0.0.2"
} // Τέλος της readTrustProxy
const trustProxy = readTrustProxy(); // Η ρύθμιση

const databaseUrl = readText("DATABASE_URL"); // postgres://χρήστης:κωδικός@host:5432/βάση (μυστικό: δεν τυπώνεται ποτέ)
try { new URL(databaseUrl); } catch { fail("Το DATABASE_URL στο .env δεν είναι έγκυρη διεύθυνση (π.χ. postgres://user:pass@host:5432/db)"); } // Χωρίς να τυπώσουμε την τιμή: έχει μέσα τον κωδικό
const databaseSsl = readText("DATABASE_SSL").toLowerCase(); // "" = αυτόματα, "true", "verify" ή "false" (εξήγηση στο db.js)
if (!["", "true", "verify", "false"].includes(databaseSsl)) fail('Το DATABASE_SSL στο .env πρέπει να είναι κενό, "true", "verify" ή "false"'); // Τίποτα άλλο

const allowedOrigins = readText("ALLOWED_ORIGINS") // Π.χ. "http://localhost:5173, https://mysite.gr"
  .split(",") // Σπάει στα κόμματα
  .map((origin) => origin.trim()) // Βγάζει τα κενά γύρω από κάθε διεύθυνση
  .filter((origin) => origin !== ""); // Πετάει τα κενά (π.χ. από κόμμα στο τέλος). Κενή λίστα = καμία άλλη σελίδα δεν επιτρέπεται

export const config = { // Όλες οι ρυθμίσεις σε ένα σημείο
  port, // Η θύρα του server
  allowedOrigins, // Οι σελίδες (origins) που επιτρέπεται να καλούν τον server από τον browser
  apiKey: readText("API_KEY"), // Το μυστικό κλειδί (δεν τυπώνεται ποτέ)
  baseUrl: readText("BASE_URL").replace(/\/+$/, ""), // Το endpoint χωρίς «/» στο τέλος, ώστε να μη γίνει «//chat/completions»
  model: readText("MODEL"), // Το μοντέλο
  maxMessages, // Το μέγεθος του ιστορικού που στέλνεται
  useRetrieval: readBoolean("USE_RETRIEVAL", false), // Αν μπαίνουν μόνο οι σχετικές FAQ
  temperature, // Η θερμοκρασία
  timezone, // Η ζώνη ώρας
  businessFile: new URL("../data/business.json", import.meta.url), // Τα στοιχεία της επιχείρησης
  databaseUrl, // Η βάση PostgreSQL (κρατήσεις, μηνύματα, συζητήσεις). Τα τεστ βάζουν εδώ το TEST_DATABASE_URL
  databaseSsl, // Πώς κρυπτογραφείται η σύνδεση με τη βάση
  retentionDays, // Μετά από τόσες μέρες τα μηνύματα σβήνονται
  rateLimitPerMin, // Όριο αιτημάτων ανά IP ανά λεπτό
  maxMessagesPerSessionDay, // Όριο μηνυμάτων ανά συζήτηση ανά 24ωρο
  maxLlmCallsPerDay, // Συνολικό ημερήσιο όριο κλήσεων στο μοντέλο
  maxTokens, // max_tokens σε κάθε κλήση
  conversationIdleMinutes, // Λεπτά αδράνειας μέχρι να «καθαρίσει» η συζήτηση
  trustProxy, // false, αριθμός proxy ή λίστα IP
}; // Τέλος των ρυθμίσεων
