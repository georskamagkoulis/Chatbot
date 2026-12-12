// log.js — ασφαλές γράψιμο σφαλμάτων στο log: ποτέ κλειδιά, ποτέ ολόκληρα κείμενα, ποτέ στοίβα με δεδομένα.
// Ο πελάτης δεν βλέπει ΠΟΤΕ τίποτα από αυτά: σε εκείνον πηγαίνουν μόνο γενικά μηνύματα.

import { config } from "./config.js"; // Για το κλειδί, ώστε να το κρύβουμε

const MAX_LOG_TEXT = 200; // Πόσους χαρακτήρες από το μήνυμα ενός σφάλματος κρατάμε

export function safeText(text, max = MAX_LOG_TEXT) { // Κρύβει το κλειδί και κόβει το κείμενο
  let value = String(text ?? ""); // Ό,τι κι αν ήρθε, ως κείμενο
  if (config.apiKey) value = value.split(config.apiKey).join("***"); // Το κλειδί δεν γράφεται ποτέ
  value = value.replace(/\b(sk|key|token)[-_][A-Za-z0-9_-]{8,}/gi, "***"); // Και οτιδήποτε μοιάζει με κλειδί (π.χ. άλλου παρόχου)
  value = value.replace(/[\r\n]+/g, " "); // Μία γραμμή: κανείς δεν «πλαστογραφεί» γραμμές στο log με \n
  return value.length > max ? `${value.slice(0, max)}…` : value; // Κομμένο
} // Τέλος της safeText

export function logError(where, error) { // Γράφει ένα σφάλμα σύντομα: πού, τι είδους, και σύντομο μήνυμα
  const kind = error?.code ?? error?.name ?? "Error"; // Π.χ. SQLITE_BUSY, TypeError, LlmError
  console.error(`[${where}] ${kind}: ${safeText(error?.message ?? error)}`); // Χωρίς στοίβα και χωρίς τα δεδομένα του αιτήματος
} // Τέλος της logError
