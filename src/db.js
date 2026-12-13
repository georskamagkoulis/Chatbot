// db.js — η βάση SQLite (better-sqlite3): κρατήσεις, μηνύματα και κατάσταση συζητήσεων.
// Όλα τα SQL είναι prepared statements με «?» για τις τιμές: ό,τι γράψει ο χρήστης δεν γίνεται ποτέ κομμάτι του SQL.
// Το better-sqlite3 είναι σύγχρονο (χωρίς await), οπότε κάθε συνάρτηση εδώ τελειώνει πριν τρέξει οτιδήποτε άλλο.

import fs from "node:fs"; // Για να υπάρχει ο φάκελος της βάσης
import path from "node:path"; // Για τη διαδρομή του φακέλου
import Database from "better-sqlite3"; // Ο οδηγός της SQLite
import { config } from "./config.js"; // DB_PATH και RETENTION_DAYS

// ---------- 1) Άνοιγμα της βάσης και δημιουργία πινάκων ----------

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true }); // Ο φάκελος (π.χ. data/) πρέπει να υπάρχει πριν ανοίξει το αρχείο
export const db = new Database(config.dbPath); // Ανοίγει (ή δημιουργεί) το αρχείο. Εξάγεται μόνο για τεστ και scripts
db.pragma("journal_mode = WAL"); // WAL: οι αναγνώσεις δεν μπλοκάρουν τις εγγραφές και το αρχείο αντέχει σε απότομο κλείσιμο
db.pragma("busy_timeout = 5000"); // Αν άλλο πρόγραμμα (π.χ. το script εισαγωγής) γράφει, περιμένει έως 5" αντί να αποτύχει αμέσως

const CREATE_BOOKINGS = `
  CREATE TABLE IF NOT EXISTS bookings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    date        TEXT NOT NULL,                     -- "YYYY-MM-DD"
    time        TEXT NOT NULL,                     -- "HH:MM"
    name        TEXT NOT NULL,
    service     TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
    session_id  TEXT,                              -- Ποια συζήτηση την έκλεισε (NULL για όσες εισήχθησαν από το bookings.json)
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    cancelled_at TEXT
  );`; // Ο πίνακας κρατήσεων (χρειάζεται και στη μετατροπή παρακάτω)

db.exec(CREATE_BOOKINGS); // Νέα βάση: δημιουργείται εδώ. Υπάρχουσα: μένει ως έχει

function migrateActiveToConfirmed() { // Βάσεις από την προηγούμενη έκδοση είχαν status 'active'· τις μετατρέπει σε 'confirmed' μία φορά
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bookings'").get(); // Ο ορισμός του πίνακα
  if (!row.sql.includes("'active'")) return; // Ήδη στη νέα μορφή
  db.transaction(() => { // Όλα ή τίποτα: αν κάτι αποτύχει, η βάση μένει όπως ήταν
    db.exec("DROP INDEX IF EXISTS uniq_active_slot; ALTER TABLE bookings RENAME TO bookings_old;"); // Ο παλιός πίνακας στην άκρη
    db.exec(CREATE_BOOKINGS); // Ο νέος, με CHECK για 'confirmed' (το CHECK δεν αλλάζει αλλιώς στη SQLite)
    db.exec(`INSERT INTO bookings (id, date, time, name, service, status, session_id, created_at, cancelled_at)
             SELECT id, date, time, name, service, CASE status WHEN 'active' THEN 'confirmed' ELSE status END, session_id, created_at, cancelled_at
             FROM bookings_old;
             DROP TABLE bookings_old;`); // Αντιγραφή με τα ίδια id και διαγραφή του παλιού
  })(); // Εκτέλεση της συναλλαγής
  console.error("[db] Οι κρατήσεις μετατράπηκαν από status 'active' σε 'confirmed'"); // Στο log
} // Τέλος της migrateActiveToConfirmed
migrateActiveToConfirmed(); // Τρέχει σε κάθε εκκίνηση, αλλά κάνει κάτι μόνο την πρώτη φορά

db.exec(`
  -- Μερικό μοναδικό ευρετήριο: ΜΙΑ επιβεβαιωμένη κράτηση ανά ημερομηνία και ώρα.
  -- Οι ακυρωμένες δεν μετράνε, οπότε μια ακυρωμένη ώρα μπορεί να ξανακλειστεί.
  CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_slot ON bookings(date, time) WHERE status = 'confirmed';
  CREATE INDEX IF NOT EXISTS idx_bookings_session ON bookings(session_id, status);

  -- Ημερήσιος μετρητής κλήσεων στο μοντέλο (ένας για όλους τους χρήστες), για να μη φύγει ο λογαριασμός στα ύψη
  CREATE TABLE IF NOT EXISTS llm_usage (
    day   TEXT PRIMARY KEY,                        -- "YYYY-MM-DD" στη ζώνη ώρας του .env
    calls INTEGER NOT NULL DEFAULT 0
  );

  -- Μηνύματα ανά συζήτηση ανά ημέρα (ξεχωριστός πίνακας: το /reset σβήνει τα μηνύματα, ΟΧΙ τον μετρητή)
  CREATE TABLE IF NOT EXISTS session_usage (
    session_id TEXT NOT NULL,
    day        TEXT NOT NULL,                      -- "YYYY-MM-DD" στη ζώνη ώρας του .env
    messages   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, day)
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT PRIMARY KEY,                  -- Το sessionId του widget ή του terminal
    state       TEXT NOT NULL DEFAULT '{}',        -- JSON: { booking, pendingRequest }
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT, -- Αύξουσα σειρά = η σειρά της συζήτησης
    session_id   TEXT NOT NULL,
    role         TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content      TEXT,                              -- Το κείμενο (NULL σε assistant που μόνο καλεί tools)
    tool_calls   TEXT,                              -- JSON με τα tool_calls του assistant (αλλιώς NULL)
    tool_call_id TEXT,                              -- Σε μήνυμα tool: σε ποιο tool_call απαντά
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
`); // IF NOT EXISTS: τρέχει σε κάθε εκκίνηση χωρίς να πειράζει όσα υπάρχουν ήδη

// ---------- 2) Τα prepared statements (μεταγλωττίζονται μία φορά, ξαναχρησιμοποιούνται) ----------

const sql = {
  bookedTimes: db.prepare("SELECT time FROM bookings WHERE date = ? AND status = 'confirmed' ORDER BY time"),
  insertBooking: db.prepare("INSERT INTO bookings (date, time, name, service, session_id) VALUES (?, ?, ?, ?, ?)"),
  // Μόνο τα επερχόμενα: από αύριο και μετά, ή σήμερα σε ώρα που δεν έχει περάσει. Τα "HH:MM" συγκρίνονται σωστά ως κείμενο
  countSessionBookings: db.prepare(`SELECT COUNT(*) AS n FROM bookings
                                    WHERE session_id = ? AND status = 'confirmed' AND (date > ? OR (date = ? AND time > ?))`),
  isSessionIdle: db.prepare("SELECT updated_at < datetime('now', ?) AS idle FROM sessions WHERE id = ?"),
  cancelBooking: db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ? AND session_id = ? AND status = 'confirmed'"),
  llmCalls: db.prepare("SELECT calls FROM llm_usage WHERE day = ?"),
  addLlmCall: db.prepare("INSERT INTO llm_usage (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = calls + 1"),
  sessionMessages: db.prepare("SELECT messages FROM session_usage WHERE session_id = ? AND day = ?"),
  addSessionMessage: db.prepare("INSERT INTO session_usage (session_id, day, messages) VALUES (?, ?, 1) ON CONFLICT(session_id, day) DO UPDATE SET messages = messages + 1"),
  deleteOldUsage: db.prepare("DELETE FROM session_usage WHERE day < date('now', ?)"),
  deleteOldLlmUsage: db.prepare("DELETE FROM llm_usage WHERE day < date('now', ?)"),
  insertMessage: db.prepare("INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id) VALUES (?, ?, ?, ?, ?)"),
  recentMessages: db.prepare("SELECT role, content, tool_calls, tool_call_id FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?"),
  history: db.prepare(`SELECT role, content FROM messages
                       WHERE session_id = ? AND role IN ('user', 'assistant') AND tool_calls IS NULL AND content IS NOT NULL AND content <> ''
                       ORDER BY id DESC LIMIT ?`),
  getState: db.prepare("SELECT state FROM sessions WHERE id = ?"),
  saveState: db.prepare(`INSERT INTO sessions (id, state, updated_at) VALUES (?, ?, datetime('now'))
                         ON CONFLICT(id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`),
  touchSession: db.prepare(`INSERT INTO sessions (id, updated_at) VALUES (?, datetime('now'))
                            ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`),
  deleteSessionMessages: db.prepare("DELETE FROM messages WHERE session_id = ?"),
  deleteSession: db.prepare("DELETE FROM sessions WHERE id = ?"),
  deleteOldMessages: db.prepare("DELETE FROM messages WHERE created_at < datetime('now', ?)"),
  deleteOldSessions: db.prepare("DELETE FROM sessions WHERE updated_at < datetime('now', ?)"),
}; // Τέλος των statements

// ---------- 3) Κρατήσεις ----------

export function getBookedTimes(date) { // Οι πιασμένες ώρες μιας μέρας, π.χ. ["12:00", "19:00"] (μόνο επιβεβαιωμένες κρατήσεις)
  return sql.bookedTimes.all(date).map((row) => row.time); // Κάθε γραμμή είναι { time }
} // Τέλος της getBookedTimes

export function countSessionBookings(sessionId, now) { // Πόσα επερχόμενα επιβεβαιωμένα ραντεβού έχει μια συζήτηση· now = { date: "YYYY-MM-DD", time: "HH:MM" }
  return sql.countSessionBookings.get(sessionId, now.date, now.date, now.time).n; // Τα ραντεβού που πέρασαν δεν μετράνε
} // Τέλος της countSessionBookings

// Γράφει κράτηση· επιστρέφει { ok: true, id }, { ok: false, taken: true } ή { ok: false, limit: true }.
// maxPerSession: πόσα επερχόμενα ραντεβού επιτρέπονται στην ίδια συζήτηση (null = χωρίς όριο, π.χ. στο script εισαγωγής).
// now: { date, time } στη ζώνη ώρας του μαγαζιού· χρειάζεται μαζί με το maxPerSession, για να μη μετράνε τα ραντεβού που πέρασαν.
// Μέτρηση και INSERT μέσα σε ΜΙΑ συναλλαγή: δύο ταυτόχρονα αιτήματα της ίδιας συζήτησης δεν περνούν και τα δύο το όριο.
export const createBooking = db.transaction(({ date, time, name, service, sessionId = null, maxPerSession = null, now = null }) => {
  if (sessionId !== null && maxPerSession !== null) { // Ισχύει όριο
    if (!now) throw new Error("createBooking: το maxPerSession χρειάζεται και now"); // Χωρίς «τώρα» θα μετρούσαμε και τα παλιά
    if (countSessionBookings(sessionId, now) >= maxPerSession) return { ok: false, limit: true }; // Έφτασε το όριο
  } // Τέλος του ελέγχου
  try { // ΔΕΝ ελέγχουμε πρώτα αν η ώρα είναι ελεύθερη: το αφήνουμε στη βάση, που το κάνει ατομικά (ακόμα και με δύο προγράμματα ταυτόχρονα)
    const info = sql.insertBooking.run(date, time, name, service, sessionId); // Η εγγραφή
    return { ok: true, id: Number(info.lastInsertRowid) }; // Το id της νέας κράτησης
  } catch (error) { // Η βάση αρνήθηκε την εγγραφή
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return { ok: false, taken: true }; // Το uniq_active_slot: υπάρχει ήδη επιβεβαιωμένη κράτηση εκείνη την ώρα
    throw error; // Οποιοδήποτε άλλο σφάλμα (π.χ. χαλασμένος δίσκος) δεν είναι «πιασμένη ώρα»: το αφήνουμε να φανεί
  } // Τέλος του try/catch
}); // Τέλος της createBooking

export function cancelBooking(id, sessionId) { // Ακυρώνει (δεν σβήνει) κράτηση ΜΟΝΟ της ίδιας συζήτησης· true αν ακυρώθηκε τώρα
  const info = sql.cancelBooking.run(id, sessionId); // WHERE id AND session_id AND status = 'confirmed': ξένη ή ήδη ακυρωμένη δεν αγγίζεται
  return info.changes === 1; // Ακριβώς μία γραμμή = επιτυχία· 0 = δεν υπάρχει, είναι άλλου, ή ήταν ήδη ακυρωμένη
} // Τέλος της cancelBooking

// ---------- 3β) Ημερήσιο όριο κλήσεων στο μοντέλο ----------

export const tryUseLlmCall = db.transaction((day, maxPerDay) => { // Αν υπάρχει περιθώριο, μετράει μία κλήση και επιστρέφει true· αλλιώς false
  const used = sql.llmCalls.get(day)?.calls ?? 0; // Πόσες έγιναν σήμερα
  if (used >= maxPerDay) return false; // Τέλος για σήμερα
  sql.addLlmCall.run(day); // +1 (ανάγνωση και αύξηση στην ίδια συναλλαγή: δεν «χάνονται» μετρήσεις)
  return true; // Επιτρέπεται
}); // Τέλος της tryUseLlmCall

export const tryUseSessionMessage = db.transaction((sessionId, day, maxPerDay) => { // Ίδια λογική με το tryUseLlmCall, ανά συζήτηση
  const used = sql.sessionMessages.get(sessionId, day)?.messages ?? 0; // Πόσα μηνύματα έστειλε σήμερα αυτή η συζήτηση
  if (used >= maxPerDay) return false; // Τέλος για σήμερα
  sql.addSessionMessage.run(sessionId, day); // +1
  return true; // Επιτρέπεται
}); // Τέλος της tryUseSessionMessage

export function getLlmCalls(day) { // Πόσες κλήσεις έγιναν μια μέρα (για log και τεστ)
  return sql.llmCalls.get(day)?.calls ?? 0; // 0 αν καμία
} // Τέλος της getLlmCalls

// ---------- 4) Μηνύματα ----------

export function saveMessage(sessionId, message) { // Αποθηκεύει ένα μήνυμα στη μορφή του API: { role, content, tool_calls?, tool_call_id? }
  const toolCalls = message.tool_calls ? JSON.stringify(message.tool_calls) : null; // Τα tool_calls ως κείμενο JSON
  sql.insertMessage.run(sessionId, message.role, message.content ?? null, toolCalls, message.tool_call_id ?? null); // Η εγγραφή
  sql.touchSession.run(sessionId); // Η συζήτηση «ζει»: ενημερώνει το updated_at (για τη διαγραφή παλιών)
} // Τέλος της saveMessage

function rowToMessage(row) { // Γραμμή του πίνακα → μήνυμα στη μορφή που περιμένει το API
  const message = { role: row.role, content: row.content }; // Ρόλος και κείμενο
  if (row.tool_calls) message.tool_calls = JSON.parse(row.tool_calls); // Ο assistant ζήτησε tools
  if (row.tool_call_id) message.tool_call_id = row.tool_call_id; // Απάντηση tool
  return message; // Το μήνυμα
} // Τέλος της rowToMessage

function completeBlocksOnly(messages) { // Κρατά μόνο ολόκληρα μπλοκ: κάθε assistant με tool_calls ΜΑΖΙ με όλες τις απαντήσεις tool του
  const result = []; // Τα έγκυρα μηνύματα
  for (let i = 0; i < messages.length; i++) { // Με τη σειρά
    const message = messages[i]; // Το τρέχον
    if (message.role === "tool") continue; // «Ορφανό» tool (το assistant του έμεινε έξω από το όριο): πετιέται
    if (!message.tool_calls) { result.push(message); continue; } // Απλό μήνυμα user/assistant
    const ids = message.tool_calls.map((call) => call.id); // Ποιες απαντήσεις χρειάζονται
    const tools = []; // Οι απαντήσεις που ακολουθούν
    while (messages[i + 1]?.role === "tool") tools.push(messages[++i]); // Μαζεύει τα tool αμέσως μετά
    if (ids.every((id) => tools.some((t) => t.tool_call_id === id))) result.push(message, ...tools); // Ολόκληρο: μπαίνει όλο
  } // Τέλος του βρόχου (μισό μπλοκ, π.χ. από διακοπή ρεύματος στη μέση, πετιέται ολόκληρο)
  return result; // Το ιστορικό, έτοιμο για το API
} // Τέλος της completeBlocksOnly

export function getRecentMessages(sessionId, limit) { // Τα τελευταία έως limit μηνύματα, από το παλιότερο στο νεότερο, χωρίς σπασμένα ζεύγη
  const rows = sql.recentMessages.all(sessionId, limit).reverse(); // Τα πιο πρόσφατα (DESC) και μετά αντιστροφή σε χρονική σειρά
  return completeBlocksOnly(rows.map(rowToMessage)); // Αν το όριο έκοψε ένα μπλοκ στη μέση, το μισό κομμάτι φεύγει
} // Τέλος της getRecentMessages

export function getHistory(sessionId, limit = 50) { // Για το widget: μόνο ό,τι είδε ο πελάτης (user/assistant με κείμενο), χωρίς tools
  return sql.history.all(sessionId, limit).reverse().map((row) => ({ role: row.role, text: row.content })); // Σε χρονική σειρά
} // Τέλος της getHistory

// ---------- 5) Κατάσταση συζήτησης (αντί για το Map στη μνήμη) ----------

export function isSessionIdle(sessionId, idleMinutes) { // true αν η συζήτηση υπάρχει και δεν είχε κίνηση για τουλάχιστον idleMinutes
  return sql.isSessionIdle.get(`-${idleMinutes} minutes`, sessionId)?.idle === 1; // Το updated_at αλλάζει σε κάθε μήνυμα· άγνωστη συζήτηση = όχι αδρανής
} // Τέλος της isSessionIdle

export function getSessionState(sessionId) { // Η αποθηκευμένη κατάσταση, ή null αν η συζήτηση δεν υπάρχει / δεν έχει κατάσταση
  const row = sql.getState.get(sessionId); // { state } ή undefined
  if (!row) return null; // Νέα συζήτηση
  const state = JSON.parse(row.state); // Κείμενο JSON → αντικείμενο
  return Object.keys(state).length > 0 ? state : null; // '{}' = υπάρχει μόνο από τα μηνύματα, χωρίς κατάσταση ακόμα
} // Τέλος της getSessionState

export function saveSessionState(sessionId, state) { // Αποθηκεύει (ή αντικαθιστά) την κατάσταση της συζήτησης
  sql.saveState.run(sessionId, JSON.stringify(state)); // INSERT ή UPDATE σε ένα statement
} // Τέλος της saveSessionState

export const deleteSession = db.transaction((sessionId) => { // Σβήνει μηνύματα και κατάσταση μιας συζήτησης (εντολή /reset). Όλα ή τίποτα
  sql.deleteSessionMessages.run(sessionId); // Τα μηνύματα
  sql.deleteSession.run(sessionId); // Η κατάσταση
}); // Τέλος της deleteSession

// ---------- 6) Διαγραφή παλιών δεδομένων ----------

export const deleteOldData = db.transaction((days) => { // Σβήνει μηνύματα και συζητήσεις παλαιότερα από days μέρες· επιστρέφει πόσα σβήστηκαν
  const age = `-${days} days`; // Η μορφή που καταλαβαίνει το datetime('now', ...) της SQLite, π.χ. "-30 days"
  const messages = sql.deleteOldMessages.run(age).changes; // Τα παλιά μηνύματα
  const sessions = sql.deleteOldSessions.run(age).changes; // Οι συζητήσεις που δεν «μίλησαν» τόσες μέρες
  sql.deleteOldUsage.run(age); // Και οι παλιοί μετρητές (δεν χρειάζονται μετά την ημέρα τους)
  sql.deleteOldLlmUsage.run(age); // Το ίδιο για τις κλήσεις στο μοντέλο
  return { messages, sessions }; // Για το log
}); // Τέλος της deleteOldData. Οι κρατήσεις ΔΕΝ σβήνονται: είναι στοιχεία του μαγαζιού, όχι συζητήσεις

export function closeDb() { // Κλείνει τη βάση (για τεστ και scripts, ώστε να σβήνονται τα προσωρινά αρχεία)
  if (db.open) db.close(); // Μόνο αν είναι ανοιχτή
} // Τέλος της closeDb

// ---------- 7) Στην εκκίνηση: διαγραφή όσων ξεπέρασαν το RETENTION_DAYS ----------

const removed = deleteOldData(config.retentionDays); // Τρέχει μία φορά, όταν φορτώνεται το αρχείο (δηλαδή όταν ξεκινά ο server ή το terminal)
if (removed.messages > 0 || removed.sessions > 0) console.error(`[db] Διαγράφηκαν ${removed.messages} μηνύματα και ${removed.sessions} συζητήσεις παλαιότερα από ${config.retentionDays} μέρες`); // Στο log
