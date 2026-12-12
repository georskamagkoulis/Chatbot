// config.js — διαβάζει τις ρυθμίσεις από το .env, τις ελέγχει και τις δίνει στο υπόλοιπο πρόγραμμα ως ένα αντικείμενο

// Το .env το φορτώνει ήδη το Node με την επιλογή --env-file=.env, οπότε εδώ απλώς διαβάζουμε το process.env.

import { fileURLToPath } from "node:url"; // URL αρχείου → διαδρομή δίσκου (το better-sqlite3 θέλει διαδρομή)

const REQUIRED = ["API_KEY", "BASE_URL", "MODEL"]; // Οι μεταβλητές χωρίς τις οποίες δεν γίνεται να ξεκινήσουμε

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

const dbPath = readText("DB_PATH") || fileURLToPath(new URL("../data/chatbot.db", import.meta.url)); // Το αρχείο της βάσης (σχετική διαδρομή = από τον φάκελο που τρέχεις)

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
  dbPath, // Η βάση SQLite (κρατήσεις, μηνύματα, συζητήσεις). Τα τεστ βάζουν εδώ προσωρινό αρχείο
  retentionDays, // Μετά από τόσες μέρες τα μηνύματα σβήνονται
}; // Τέλος των ρυθμίσεων
