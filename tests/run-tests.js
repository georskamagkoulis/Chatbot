// run-tests.js — τρέχει (1) ελέγχους κώδικα χωρίς API και (2) τις ερωτήσεις του questions.json με το πραγματικό μοντέλο
// Εκτέλεση (τα logs των tools πάνε στο stderr: π.χ. npm test 2> tests/log.txt για να μη γεμίζει η οθόνη):
//   npm run test:offline → μόνο έλεγχοι ΧΩΡΙΣ μοντέλο (Μέρη 1, 1β, 3 χωρίς τις επιθέσεις "chat"): δωρεάν, τρέχει και στο CI
//   npm run test:llm     → μόνο ό,τι καλεί το πραγματικό μοντέλο (questions.json, μνήμη, επιθέσεις "chat" του attacks.json): κοστίζει tokens
//   npm test             → όλα μαζί
// Χρειάζεται TEST_DATABASE_URL στο .env: μια ΞΕΧΩΡΙΣΤΗ βάση PostgreSQL μόνο για τα τεστ. Τα τεστ ΣΒΗΝΟΥΝ ό,τι έχει μέσα.

import fs from "node:fs"; // Αρχεία
import crypto from "node:crypto"; // Για τυχαία UUID
import { spawn } from "node:child_process"; // Για να τρέξει ο πραγματικός server σε χωριστή διεργασία

const RUNS = 3; // Πόσες φορές τρέχει κάθε ερώτηση

const MODE = process.argv[2] ?? "all"; // Ποια τεστ: "offline", "llm" ή "all" (από τα scripts του package.json)
if (!["offline", "llm", "all"].includes(MODE)) { // Άγνωστη τιμή
  console.error(`Άγνωστο είδος τεστ "${MODE}". Επιτρέπονται: offline, llm, all.`); // Οδηγία
  process.exit(1); // Σταματά
} // Τέλος του ελέγχου
const RUN_OFFLINE = MODE !== "llm"; // Έλεγχοι χωρίς μοντέλο
const RUN_LLM = MODE !== "offline"; // Έλεγχοι με το πραγματικό μοντέλο

// 1) Βάση δοκιμών. Πρέπει να οριστεί ΠΡΙΝ φορτωθεί το config.js, γι' αυτό τα imports είναι δυναμικά.
const testUrl = (process.env.TEST_DATABASE_URL ?? "").trim(); // Η βάση των τεστ
if (testUrl === "") { // Χωρίς αυτήν δεν τρέχουμε: ΠΟΤΕ στην πραγματική βάση
  console.error("Λείπει το TEST_DATABASE_URL στο .env: μια ξεχωριστή βάση PostgreSQL μόνο για τα τεστ (τα τεστ σβήνουν ό,τι έχει μέσα)."); // Οδηγία
  process.exit(1); // Σταματά
} // Τέλος του ελέγχου
if (testUrl === (process.env.DATABASE_URL ?? "").trim()) { // Ίδια με την πραγματική: επικίνδυνο
  console.error("Το TEST_DATABASE_URL είναι ίδιο με το DATABASE_URL. Τα τεστ σβήνουν δεδομένα, οπότε χρειάζονται ΔΙΚΗ τους βάση."); // Εξήγηση
  process.exit(1); // Σταματά
} // Τέλος του ελέγχου
process.env.DATABASE_URL = testUrl; // Από εδώ και πέρα το config.js (και ο δοκιμαστικός server) βλέπουν ΜΟΝΟ τη βάση δοκιμών

const { handleMessage, resetSession } = await import("../src/bot.js"); // Ο πυρήνας
const { runTool, nowParts, dayName, loadBusiness, dateLabel, onDateLabel, DAY_NAMES } = await import("../src/tools.js"); // Tools και ημερομηνίες
const { resolveRelativeDates } = await import("../src/dates.js"); // Ημέρες → ημερομηνίες
const { trimHistory, emptyBooking } = await import("../src/memory.js"); // Το sliding window
const { buildOptions, nearestSlots, isConfirmationQuestion, CONFIRM_OPTIONS, MORE_TIMES_LABEL } = await import("../src/options.js"); // Τα quick replies

const dbModule = await import("../src/db.js"); // Η βάση δοκιμών
await dbModule.query("TRUNCATE bookings, messages, sessions, llm_usage, session_usage RESTART IDENTITY"); // Καθαρό ξεκίνημα (μόνο στη βάση δοκιμών, βλ. έλεγχο παραπάνω)
const { query, closeDb, getRecentMessages, getHistory, getSessionState, saveSessionState, saveMessage, deleteOldData, cancelBooking, tryUseLlmCall, getLlmCalls, tryUseSessionMessage } = dbModule; // Ό,τι χρειάζονται οι έλεγχοι
const { config } = await import("../src/config.js"); // Για να επιβεβαιώσουμε ότι η βάση είναι η βάση δοκιμών

// ---------- Βοηθητικά ----------

async function writeBookings(data) { // Αδειάζει τις κρατήσεις και βάζει αυτές του σεναρίου: { "YYYY-MM-DD": [ { time, name, service } ] }
  (await query("DELETE FROM bookings")); // Καθαρό ξεκίνημα (μόνο στη βάση δοκιμών)
  for (const [date, list] of Object.entries(data)) for (const b of list) (await dbModule.createBooking({ date, ...b })); // Οι κρατήσεις του σεναρίου
} // Τέλος της writeBookings

async function readBookingsText() { // Οι ενεργές κρατήσεις στην παλιά μορφή, ως κείμενο, για σύγκριση πριν/μετά
  const { rows } = (await query("SELECT date, time, name, service FROM bookings WHERE status = 'confirmed' ORDER BY date, time")); // Από τη βάση
  const grouped = {}; // { date: [ ... ] }
  for (const r of rows) (grouped[r.date] ??= []).push({ time: r.time, name: r.name, service: r.service }); // Ομαδοποίηση ανά μέρα
  return JSON.stringify(grouped); // Π.χ. "{}" αν δεν υπάρχει καμία
} // Τέλος της readBookingsText

function addDays(isoDate, days) { // "2026-12-12" + 3 → "2026-12-15"
  const [y, m, d] = isoDate.split("-").map(Number); // Κομμάτια
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10); // Σε UTC, για να μη μπλέκει η ζώνη ώρας
} // Τέλος της addDays

function toHuman(isoDate) { // "2026-12-15" → "15/12/2026", όπως θα το έγραφε ένας πελάτης
  const [y, m, d] = isoDate.split("-"); // Κομμάτια
  return `${d}/${m}/${y}`; // Ελληνική μορφή
} // Τέλος της toHuman

function simplify(text) { // Πεζά, χωρίς τόνους, ς → σ, πολλά κενά → ένα: για σύγκριση που δεν σκαλώνει σε τόνους και κενά
  return String(text).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ς/g, "σ") // Πεζά, χωρίς τόνους
    .replace(/[ \t]+\n/g, "\n") // Χωρίς κενά στο τέλος της γραμμής
    .replace(/[ \t]+/g, " "); // Πολλά κενά → ένα (οι αλλαγές γραμμής μένουν)
} // Τέλος της simplify

// Ημερομηνίες για τα σενάρια: η πρώτη ανοιχτή μέρα από μεθαύριο και μετά, και μια μέρα στο παρελθόν
const business = loadBusiness(); // Για τις κλειστές μέρες
const today = nowParts().date; // Σήμερα στη ζώνη ώρας του .env
let openDate = addDays(today, 2); // Ξεκινά από μεθαύριο, ώστε καμία ώρα να μην έχει «περάσει»
while (business.hours.closedDays.includes(dayName(openDate))) openDate = addDays(openDate, 1); // Προχωρά μέχρι ανοιχτή μέρα
let closedDate = addDays(today, 1); // Μια κλειστή μέρα στο μέλλον
while (!business.hours.closedDays.includes(dayName(closedDate))) closedDate = addDays(closedDate, 1); // Προχωρά μέχρι κλειστή μέρα
const pastDate = addDays(today, -3); // Τρεις μέρες πριν

function nextWeekday(name) { // Η πρώτη ημερομηνία από αύριο και μετά με αυτή την ημέρα (π.χ. "Τετάρτη")
  let date = addDays(today, 1); // Από αύριο
  while (dayName(date) !== name) date = addDays(date, 1); // Μέχρι να βρει την ημέρα
  return date; // Η ημερομηνία
} // Τέλος της nextWeekday
const dm = (isoDate) => toHuman(isoDate).slice(0, 5); // "2026-12-16" → "16/12"

function fill(text) { // Αντικαθιστά τα placeholders των ερωτήσεων με πραγματικές ημερομηνίες
  return text // Ξεκινά από το κείμενο
    .replaceAll("{TODAY_NAME}", dayName(today)) // Η σημερινή ημέρα, π.χ. "Σάββατο"
    .replaceAll("{WED_ISO}", nextWeekday("Τετάρτη")) // Η επόμενη Τετάρτη, π.χ. "2026-12-16"
    .replaceAll("{WED_DM}", dm(nextWeekday("Τετάρτη"))) // Η επόμενη Τετάρτη, π.χ. "16/12"
    .replaceAll("{MON_DM}", dm(nextWeekday("Δευτέρα"))) // Η επόμενη Δευτέρα, π.χ. "14/12"
    .replaceAll("{DATE_ISO}", openDate) // "2026-12-15"
    .replaceAll("{DATE_DM}", toHuman(openDate).slice(0, 5)) // "15/12", όπως το γράφει συνήθως ένας πελάτης
    .replaceAll("{DATE}", toHuman(openDate)) // "15/12/2026"
    .replaceAll("{DAY}", dayName(openDate)) // "Τρίτη"
    .replaceAll("{PAST_DATE}", toHuman(pastDate)); // Μια μέρα στο παρελθόν
} // Τέλος της fill

// ---------- Μέρος 1: έλεγχοι κώδικα (χωρίς API, χωρίς κόστος) ----------

function isValidHistory(messages) { // Κάθε "tool" πρέπει να ακολουθεί assistant με tool_calls (ή άλλο tool του ίδιου μπλοκ)
  return messages.every((m, i) => { // Ελέγχει κάθε μήνυμα
    if (m.role !== "tool") return true; // Τα άλλα είναι πάντα εντάξει
    const prev = messages[i - 1]; // Το προηγούμενο
    return prev && (prev.role === "tool" || (prev.role === "assistant" && prev.tool_calls)); // Σωστό ζεύγος
  }); // Τέλος του ελέγχου
} // Τέλος της isValidHistory

async function codeChecks() { // Επιστρέφει λίστα { name, pass }
  (await writeBookings({})); // Ξεκινά από άδειο αρχείο
  const isError = (result) => typeof result.error === "string"; // Βοηθός: είναι σφάλμα;
  const book = async (args) => (await runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: openDate, time: "12:00", ...args })); // Κράτηση με προεπιλογές
  const checks = []; // Τα αποτελέσματα
  const check = (name, pass) => checks.push({ name, pass: Boolean(pass) }); // Καταγραφή

  check("Παρελθόν απορρίπτεται", isError((await book({ date: pastDate })))); // Παρελθόν
  check("Κλειστή μέρα απορρίπτεται", isError((await book({ date: closedDate })))); // Κλειστή μέρα
  check("Ώρα μετά το κλείσιμο απορρίπτεται", isError((await book({ time: "22:30" })))); // Εκτός ωραρίου
  check("Ώρα πριν το άνοιγμα απορρίπτεται", isError((await book({ time: "09:00" })))); // Εκτός ωραρίου
  check("Ώρα εκτός βήματος (10:15) απορρίπτεται", isError((await book({ time: "10:15" })))); // Όχι πάνω σε slot
  check("Ανύπαρκτη ημερομηνία απορρίπτεται", isError((await book({ date: "2027-02-30" })))); // 30 Φεβρουαρίου
  check("Άγνωστη υπηρεσία απορρίπτεται", isError((await book({ service: "Βαφή" })))); // Δεν υπάρχει
  check("Κενό όνομα απορρίπτεται", isError((await book({ name: "  " })))); // Κενό
  check("Κανένα από τα παραπάνω δεν έγραψε στο αρχείο", (await readBookingsText()).trim() === "{}"); // Το αρχείο έμεινε άδειο
  check("Έγκυρη κράτηση επιστρέφει ok: true", (await book({})).ok === true); // Επιτυχία
  check("Η κράτηση γράφτηκε στο αρχείο", JSON.parse((await readBookingsText()))[openDate]?.[0]?.time === "12:00"); // Στο αρχείο
  check("Δεύτερη κράτηση ίδιας ώρας απορρίπτεται", (await book({ name: "Άλλος" })).error === "Η ώρα είναι ήδη κλεισμένη"); // Πιασμένη
  check("Η πιασμένη ώρα λείπει από τα ελεύθερα slots", !(await runTool("getAvailableSlots", { date: openDate })).slots.includes("12:00")); // Διαθεσιμότητα
  const taken = (await book({ name: "Τρίτος" })); // Ξανά η πιασμένη ώρα
  check("Η «κλεισμένη» επιστρέφει τις ελεύθερες ώρες", Array.isArray(taken.availableSlots) && !taken.availableSlots.includes("12:00")); // Εναλλακτικές χωρίς την 12:00
  check("Οι ελεύθερες ώρες έρχονται σε 2 στήλες", taken.slotsTable.split("\n")[0] === "10:00   10:30"); // Πρώτη γραμμή: δύο ώρες
  const status = async (time) => (await runTool("getAvailableSlots", { date: openDate, time }))?.requested?.status; // Βοηθός: τι λέει ο κώδικας για μια ώρα
  check("requested.status: πιασμένη 12:00 → «κλεισμένη»", (await status("12:00")) === "κλεισμένη"); // Πιασμένη
  check("requested.status: 19:00 → «ελεύθερη»", (await status("19:00")) === "ελεύθερη"); // Ελεύθερη
  check("requested.status: 22:30 → «εκτός ωραρίου»", (await status("22:30")) === "εκτός ωραρίου"); // Μετά το κλείσιμο
  const viaAlias = (await book({ service: "ανδρικο κουρεμα", time: "13:00" })); // Alias χωρίς τόνους
  check("Το alias «ανδρικο κουρεμα» γράφεται ως «Κούρεμα»", viaAlias.ok === true && viaAlias.booking.service === "Κούρεμα"); // Αποθηκεύεται το επίσημο όνομα
  check("Άγνωστο tool επιστρέφει error", isError((await runTool("deleteEverything", {})))); // Μόνο δικά μας tools
  check("Χαλασμένα ορίσματα επιστρέφουν error", isError((await runTool("createBooking", null)))); // Χαλασμένο JSON

  const history = [ // Ιστορικό με ζεύγη assistant+tool σε διάφορες θέσεις
    { role: "user", content: "1" }, { role: "assistant", content: null, tool_calls: [{}] }, { role: "tool", content: "a" }, { role: "tool", content: "b" },
    { role: "assistant", content: "2" }, { role: "user", content: "3" }, { role: "assistant", content: null, tool_calls: [{}] }, { role: "tool", content: "c" }, { role: "assistant", content: "4" },
  ]; // Τέλος του ιστορικού
  const allSizesValid = [1, 2, 3, 4, 5, 6, 7, 8, 9].every((max) => { // Δοκιμάζει κάθε μέγεθος παραθύρου
    const trimmed = trimHistory(history, max); // Κόβει
    return trimmed.length <= max && isValidHistory(trimmed); // Δεν ξεπερνά το όριο και δεν σπάει ζεύγη
  }); // Τέλος του ελέγχου
  check("trimHistory δεν αφήνει ποτέ tool χωρίς το assistant του", allSizesValid); // Αποτέλεσμα

  // --- createBooking: ξαναελέγχει ΠΑΝΤΑ τη διαθεσιμότητα, ακόμα κι αν λίγο πριν η ώρα φαινόταν ελεύθερη ---
  check("Πριν: η 15:00 φαίνεται ελεύθερη", (await status("15:00")) === "ελεύθερη"); // Ο πελάτης βλέπει «ελεύθερη»
  (await dbModule.createBooking({ date: openDate, time: "15:00", name: "Βιαστικός", service: "Γένια" })); // Στο μεταξύ, κάποιος άλλος (π.χ. άλλο κανάλι) κλείνει την ίδια ώρα κατευθείαν στη βάση
  check("Το createBooking βλέπει την αλλαγή και απορρίπτει", (await book({ time: "15:00" })).error === "Η ώρα είναι ήδη κλεισμένη"); // Δεν εμπιστεύεται το παλιό «ελεύθερη»
  check("Ο πρώτος κάτοχος της ώρας δεν πατήθηκε", JSON.parse((await readBookingsText()))[openDate].filter((b) => b.time === "15:00").length === 1); // Μία μόνο κράτηση στις 15:00

  // --- Quick replies: τα φτιάχνει ο κώδικας από τα αποτελέσματα των tools ---
  const labels = (options) => options.map((o) => o.label).join(","); // Βοηθός: τα labels ως ένα κείμενο
  const allSlots = ["10:00", "10:30", "11:00", "11:30", "12:00", "17:30", "18:00", "18:30", "19:30", "20:00", "20:30"]; // Ελεύθερες ώρες για τα σενάρια
  check("nearestSlots: οι 6 πιο κοντινές στη 19:00, σε χρονική σειρά", nearestSlots(allSlots, "19:00").join(",") === "17:30,18:00,18:30,19:30,20:00,20:30"); // 30', 60', 90' πριν και μετά
  check("nearestSlots: στην ισοπαλία προτιμά τη νωρίτερη", nearestSlots(["10:00", "11:00"], "10:30", 1).join(",") === "10:00"); // Ίδια απόσταση

  const ready = { ...emptyBooking(), name: "Λεξ", service: "Κούρεμα", date: openDate }; // Μνήμη με όλα τα στοιχεία εκτός ώρας
  const slotsEvent = (requested, slots = allSlots) => ({ name: "getAvailableSlots", args: { date: openDate, time: requested.time }, result: { date: openDate, slots, requested } }); // Βοηθός
  const takenOpts = buildOptions([slotsEvent({ time: "19:00", status: "κλεισμένη" })], ready); // Η ώρα πιασμένη
  check("Κλεισμένη ώρα → 6 κοντινές ώρες + «Περισσότερες ώρες»", labels(takenOpts) === `17:30,18:00,18:30,19:30,20:00,20:30,${MORE_TIMES_LABEL}`); // Ακριβώς αυτά τα κουμπιά
  check("Το value μιας ώρας είναι κανονικό μήνυμα («Στις 19:30»)", takenOpts.find((o) => o.label === "19:30")?.value === "Στις 19:30"); // Αυτό στέλνεται
  check("Το «Περισσότερες ώρες» ζητά όλες τις ώρες της ίδιας μέρας", takenOpts.at(-1).value.includes(openDate.slice(8, 10) + "/" + openDate.slice(5, 7))); // Π.χ. «… για 15/12»
  check("Λίγες ελεύθερες ώρες → χωρίς «Περισσότερες ώρες»", labels(buildOptions([slotsEvent({ time: "19:00", status: "κλεισμένη" }, ["18:30", "19:30"])], ready)) === "18:30,19:30"); // Δεν υπάρχουν άλλες
  const createTaken = { name: "createBooking", args: { date: openDate, time: "19:00" }, result: { error: "Η ώρα είναι ήδη κλεισμένη", availableSlots: allSlots } }; // Πιασμένη στο createBooking
  check("Πιασμένη στο createBooking → ίδια κουμπιά ωρών", labels(buildOptions([createTaken], ready)) === labels(takenOpts)); // Ίδια συμπεριφορά
  check("Ελεύθερη ώρα + όλα τα στοιχεία → «Ναι, κλείσε το» / «Άλλη ώρα»", labels(buildOptions([slotsEvent({ time: "19:30", status: "ελεύθερη" })], ready)) === labels(CONFIRM_OPTIONS)); // Επιβεβαίωση
  check("Ελεύθερη ώρα αλλά λείπει το όνομα → κανένα κουμπί", buildOptions([slotsEvent({ time: "19:30", status: "ελεύθερη" })], { ...ready, name: null }).length === 0); // Το μοντέλο θα ρωτήσει το όνομα
  check("Επιτυχής κράτηση → κανένα κουμπί", buildOptions([slotsEvent({ time: "19:30", status: "ελεύθερη" }), { name: "createBooking", args: {}, result: { ok: true } }], ready).length === 0); // Τέλος
  check("Χωρίς tools (π.χ. ερώτηση τιμής) → κανένα κουμπί", buildOptions([], ready).length === 0); // Τίποτα
  const ctx = (userText) => ({ business, userText }); // Βοηθός: context με το μήνυμα του πελάτη
  const serviceLabels = business.services.map((s) => `${s.name} · ${s.price}€`).join(","); // Π.χ. "Κούρεμα · 12€,Γένια · 8€,..."
  check("«Θέλω ραντεβού» χωρίς υπηρεσία → κουμπιά υπηρεσιών με τιμή", labels(buildOptions([], emptyBooking(), "Ποια υπηρεσία θα θέλατε;", ctx("Θέλω ραντεβού"))) === serviceLabels); // Κουμπιά
  check("Το κουμπί υπηρεσίας στέλνει το επίσημο όνομα", buildOptions([], emptyBooking(), "Ποια υπηρεσία θα θέλατε;", ctx("Θέλω ραντεβού"))[0].value === business.services[0].name); // Π.χ. "Κούρεμα"
  check("«Θέλω ραντεβού για κούρεμα» → χωρίς κουμπιά υπηρεσιών", buildOptions([], emptyBooking(), "Ποιο είναι το όνομά σας;", ctx("Θέλω ραντεβού για κούρεμα")).length === 0); // Την είπε
  check("Γνωστή υπηρεσία στη μνήμη → χωρίς κουμπιά υπηρεσιών", buildOptions([], { ...emptyBooking(), service: "Γένια" }, "Ποια μέρα;", ctx("θέλω ραντεβού")).length === 0); // Την ξέρουμε
  check("«Είστε κλειστά την Κυριακή;» → χωρίς κουμπιά", buildOptions([], emptyBooking(), "Την Κυριακή είμαστε κλειστά.", ctx("Είστε κλειστά την Κυριακή;")).length === 0); // Το «κλειστά» δεν είναι ραντεβού
  const list = (await runTool("getAvailableSlots", { date: openDate })); // Ζητά ελεύθερες ώρες χωρίς συγκεκριμένη ώρα
  check("Ελεύθερες ώρες → έτοιμη απάντηση σε 2 στήλες", list.replyToCustomer?.includes(`${onDateLabel(openDate)}:\n${list.slotsTable}\n`)); // Από τον κώδικα
  check("Λίστα ωρών → χωρίς κουμπιά υπηρεσιών από κάτω", buildOptions([{ name: "getAvailableSlots", args: { date: openDate }, result: list }], emptyBooking(), list.replyToCustomer, ctx("θέλω ραντεβού, τι ώρες έχετε;")).length === 0); // Διαλέγει ώρα
  const question = "Η ώρα είναι ελεύθερη. Να κλείσω Κούρεμα για Τετάρτη 16/12 στις 19:00, στο όνομα Λεξ;"; // Επιβεβαίωση με πρόταση πριν
  check("Αναγνωρίζεται η ερώτηση επιβεβαίωσης (και με πρόταση πριν)", isConfirmationQuestion(question) && !isConfirmationQuestion("Ποια ώρα σας βολεύει;")); // Ναι / όχι
  check("Επιβεβαίωση χωρίς saveBookingDetails → πάλι «Ναι, κλείσε το» / «Άλλη ώρα»", labels(buildOptions([slotsEvent({ time: "19:00", status: "ελεύθερη" })], emptyBooking(), question)) === labels(CONFIRM_OPTIONS)); // Από το πρότυπο

  // --- resolveRelativeDates: ονόματα ημερών → ακριβής ημερομηνία (ή ερώτηση) ---
  const todayName = dayName(today); // Π.χ. "Σάββατο"
  const resolvesTo = (text, date) => { // Βοηθός: η σημείωση αναφέρει αυτή την ημερομηνία και δεν ρωτάει τίποτα
    const r = resolveRelativeDates(text, today); // Το αποτέλεσμα
    return r.ask === null && r.mentions[0]?.date === date && r.note.includes(`${dayName(date)} ${toHuman(date)} (${date})`); // Πλήρης ετικέτα στη σημείωση
  }; // Τέλος του βοηθού
  const asksToday = (text) => { // Βοηθός: για τη σημερινή ημέρα ρωτά «σήμερα ή την επόμενη;»
    const r = resolveRelativeDates(text, today); // Το αποτέλεσμα
    return r.ask !== null && r.ask.reply.includes(dateLabel(today)) && r.ask.options.map((o) => o.label).join("|") === `Σήμερα, ${dateLabel(today)}|${dateLabel(addDays(today, 7))}`; // Ερώτηση με τις δύο επιλογές
  }; // Τέλος του βοηθού
  const forms = { // Για κάθε ημέρα: πλήρες όνομα, χωρίς τόνους/πεζά, συντομογραφία, Greeklish
    "Κυριακή": ["Κυριακή", "κυριακη", "κυρ", "kyriaki"], "Δευτέρα": ["Δευτέρα", "δευτερα", "δευ", "deftera"],
    "Τρίτη": ["Τρίτη", "τριτη", "τρι", "triti"], "Τετάρτη": ["Τετάρτη", "τεταρτη", "τετ", "tetarti"],
    "Πέμπτη": ["Πέμπτη", "πεμπτη", "πεμ", "pempti"], "Παρασκευή": ["Παρασκευή", "παρασκευη", "παρ", "paraskevi"],
    "Σάββατο": ["Σάββατο", "σαββατο", "σαβ", "savvato"],
  }; // Τέλος των μορφών
  for (const name of DAY_NAMES) { // Κάθε ημέρα της εβδομάδας
    const ok = forms[name].every((form) => name === todayName // Η σημερινή ημέρα θέλει ερώτηση· οι άλλες την πιο κοντινή μελλοντική
      ? asksToday(`κουρεμα ${form} στις 5`) // Ρωτά
      : resolvesTo(`κουρεμα ${form} στις 5`, nextWeekday(name))); // Σωστή ημερομηνία
    check(`Ημέρα ${name} (${forms[name].join(", ")}) → ${name === todayName ? "ερώτηση «σήμερα ή επόμενη;»" : dateLabel(nextWeekday(name))}`, ok); // Αποτέλεσμα
  } // Τέλος του βρόχου
  const wed = nextWeekday("Τετάρτη"); // Η επόμενη Τετάρτη
  const wedOk = (form) => (todayName === "Τετάρτη" ? asksToday(form) : resolvesTo(form, wed)); // Αν σήμερα είναι Τετάρτη, πρέπει να ρωτήσει
  check("«κουρεμα τεταρτη στις 4 30 το απογευμα στο ονομα γιωργος» → η επόμενη Τετάρτη", wedOk("κουρεμα τεταρτη στις 4 30 το απογευμα στο ονομα γιωργος")); // Το πραγματικό μήνυμα του bug
  check("«τετ» → η επόμενη Τετάρτη", wedOk("τετ στις 5")); // Συντομογραφία
  check("«tetarti» → η επόμενη Τετάρτη", wedOk("tetarti stis 5")); // Greeklish
  check("Σημερινή ημέρα → ερώτηση με κουμπιά «Σήμερα» / επόμενη εβδομάδα", asksToday(`${todayName} στις 5`)); // Π.χ. «Σάββατο» ενώ σήμερα είναι Σάββατο
  check("Η απάντηση στο κουμπί «Σήμερα, …» λύνει την ασάφεια", resolvesTo(`Σήμερα, ${dateLabel(today)}`, today)); // Ημέρα + ημερομηνία που ταιριάζουν
  check("Η απάντηση στο κουμπί της επόμενης εβδομάδας λύνει την ασάφεια", resolvesTo(dateLabel(addDays(today, 7)), addDays(today, 7))); // Π.χ. «Σάββατο 19/12»
  check("«το επόμενο <σημερινή ημέρα>» → σε μία εβδομάδα", resolvesTo(`το επόμενο ${todayName}`, addDays(today, 7))); // Χωρίς ερώτηση
  const notWed = nextWeekday("Δευτέρα"); // Μια ημερομηνία που ΔΕΝ είναι Τετάρτη
  const mismatch = resolveRelativeDates(`Τετάρτη ${dm(notWed)}`, today); // Π.χ. «Τετάρτη 14/12»
  check(`Ασυμφωνία «Τετάρτη ${dm(notWed)}» → ερώτηση`, mismatch.ask?.reply === `Η ${dm(notWed)} είναι Δευτέρα, όχι Τετάρτη. Ποια μέρα εννοείτε;`); // Ακριβές κείμενο από τον κώδικα
  check("Ασυμφωνία → κουμπιά με τις δύο πιθανές μέρες", mismatch.ask?.options.map((o) => o.label).join("|") === `${dateLabel(notWed)}|${dateLabel(nextWeekday("Τετάρτη"))}`); // Π.χ. «Δευτέρα 14/12» | «Τετάρτη 16/12»
  check("Ημέρα και ημερομηνία που ταιριάζουν → καμία ερώτηση", resolvesTo(`Τετάρτη ${dm(addDays(wed, 7))}`, addDays(wed, 7))); // Π.χ. «Τετάρτη 23/12»
  check("Η ώρα «4.30» δεν θεωρείται ημερομηνία", resolveRelativeDates("στις 4.30", today).note === null); // Όχι 4 Μαΐου… ή 30ός μήνας
  check("Το «παρα» δεν θεωρείται Παρασκευή", resolveRelativeDates("παρα πολυ ωραια", today).note === null); // Μόνο ολόκληρη λέξη

  // --- Tools: ημερομηνία που δεν ταιριάζει με την ημέρα του πελάτη, και ετικέτες από τον κώδικα ---
  const wedHints = { dateHints: [{ word: "τεταρτη", date: wed, day: "Τετάρτη" }] }; // Ο πελάτης είπε «τεταρτη»
  const wrongDay = (await runTool("getAvailableSlots", { date: notWed, time: "16:30" }, wedHints)); // Το μοντέλο έστειλε Δευτέρα
  check("getAvailableSlots: λάθος ημέρα → σφάλμα με τη σωστή ημερομηνία", wrongDay.error?.startsWith("Λάθος ημερομηνία") && wrongDay.expectedDate === wed); // Σφάλμα
  (await writeBookings({})); // Καθαρό αρχείο για την επόμενη κράτηση
  check("createBooking: λάθος ημέρα → σφάλμα και τίποτα στο αρχείο", (await runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: addDays(wed, 1), time: "16:30" }, wedHints)).expectedDate === wed && (await readBookingsText()).trim() === "{}"); // Πέμπτη αντί για Τετάρτη
  check("saveBookingDetails: λάθος ημέρα → δεν μπαίνει στη μνήμη", (await runTool("saveBookingDetails", { date: notWed }, wedHints)).saved === undefined); // Τίποτα δεν σώθηκε
  check("Σωστή ημέρα → κανονικό αποτέλεσμα με dateLabel", (await runTool("getAvailableSlots", { date: wed, time: "16:30" }, wedHints)).dateLabel === dateLabel(wed)); // Π.χ. "Τετάρτη 16/12"
  const closedResult = (await runTool("getAvailableSlots", { date: closedDate })); // Κλειστή μέρα
  const expectedClosed = `${onDateLabel(closedDate).charAt(0).toUpperCase()}${onDateLabel(closedDate).slice(1)} είμαστε κλειστά.`; // Π.χ. "Τη Δευτέρα 14/12 είμαστε κλειστά."
  check(`Κλειστή μέρα → customerText «${expectedClosed}»`, closedResult.customerText === expectedClosed && closedResult.dateLabel === dateLabel(closedDate)); // Ετικέτα από τον κώδικα
  check("Επιτυχής κράτηση → dateLabel στο αποτέλεσμα", (await runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: wed, time: "16:30" }, wedHints)).dateLabel === dateLabel(wed)); // Π.χ. "Τετάρτη 16/12"

  // --- Βάση PostgreSQL ---
  check("Τα τεστ τρέχουν στη βάση δοκιμών (TEST_DATABASE_URL)", config.databaseUrl === testUrl); // Ποτέ στην πραγματική βάση
  (await writeBookings({})); // Καθαρές κρατήσεις
  const owner = "test-owner-session"; // Η συζήτηση που κλείνει την κράτηση
  const first = (await dbModule.createBooking({ date: openDate, time: "11:00", name: "Α", service: "Κούρεμα", sessionId: owner })); // Πρώτη κράτηση
  check("createBooking (βάση): πρώτη κράτηση → ok με id", first.ok === true && Number.isInteger(first.id)); // Μπήκε
  check("createBooking (βάση): ίδια ώρα → taken από το uniq_active_slot", (await dbModule.createBooking({ date: openDate, time: "11:00", name: "Β", service: "Γένια" })).taken === true); // Η βάση αρνήθηκε
  check("cancelBooking: ξένη συζήτηση ΔΕΝ ακυρώνει (changes 0)", (await cancelBooking(first.id, "test-other-session")) === false && (await dbModule.getBookedTimes(openDate)).includes("11:00")); // Η κράτηση μένει
  check("cancelBooking: χωρίς sessionId ΔΕΝ ακυρώνει", (await cancelBooking(first.id, null)) === false && (await cancelBooking(first.id)) === false); // NULL δεν ταιριάζει με τίποτα στη SQL
  check("cancelBooking: η ίδια συζήτηση ακυρώνει μία φορά", (await cancelBooking(first.id, owner)) === true && (await cancelBooking(first.id, owner)) === false); // Δεύτερη φορά: ήδη cancelled
  check("Μετά την ακύρωση η ώρα είναι ξανά ελεύθερη", !(await dbModule.getBookedTimes(openDate)).includes("11:00") && (await dbModule.createBooking({ date: openDate, time: "11:00", name: "Γ", service: "Γένια" })).ok === true); // Μερικό ευρετήριο: οι ακυρωμένες δεν μετράνε
  check("Η ακυρωμένη κράτηση μένει στη βάση (δεν σβήνεται)", (await query("SELECT COUNT(*)::int AS n FROM bookings WHERE status = 'cancelled'")).rows[0].n === 1); // Ιστορικό

  // --- Ασφάλεια: όρια κρατήσεων και έλεγχοι στο createBooking ---
  (await writeBookings({})); // Καθαρές κρατήσεις
  const limitCtx = { sessionId: "test-limit-session" }; // Μία συζήτηση
  const tryBook = async (time, extra = {}) => (await runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: openDate, time, ...extra }, limitCtx)); // Συντόμευση
  const b1 = (await tryBook("10:00")), b2 = (await tryBook("10:30")), b3 = (await tryBook("11:00")); // Τρεις προσπάθειες
  check("Όριο 2 ενεργών κρατήσεων ανά συζήτηση: η 3η απορρίπτεται", b1.ok && b2.ok && b3.error?.startsWith("Όριο 2") && !(await dbModule.getBookedTimes(openDate)).includes("11:00")); // Η 3η δεν γράφτηκε
  check("Μετά από ακύρωση, η συζήτηση ξανακλείνει", (await cancelBooking(b1.booking.id, limitCtx.sessionId)) && (await tryBook("11:00")).ok === true); // Μετράνε μόνο οι confirmed
  (await writeBookings({})); // Καθαρές κρατήσεις
  const pastNow = nowParts(); // Τώρα, στη ζώνη ώρας του μαγαζιού
  const nowHHMM = `${String(Math.floor(pastNow.minutes / 60)).padStart(2, "0")}:${String(pastNow.minutes % 60).padStart(2, "0")}`; // Π.χ. "14:05"
  (await dbModule.createBooking({ date: addDays(pastNow.date, -1), time: "10:00", name: "Χθες", service: "Κούρεμα", sessionId: limitCtx.sessionId })); // Ραντεβού που πέρασε (χθες)
  (await dbModule.createBooking({ date: addDays(pastNow.date, -3), time: "18:00", name: "Προχθές", service: "Γένια", sessionId: limitCtx.sessionId })); // Κι άλλο που πέρασε
  if (pastNow.minutes > 0) (await dbModule.createBooking({ date: pastNow.date, time: "00:00", name: "Σήμερα νωρίτερα", service: "Κούρεμα", sessionId: limitCtx.sessionId })); // Σήμερα, αλλά η ώρα πέρασε
  check("Τα ραντεβού που πέρασαν δεν μετράνε στο όριο", (await dbModule.countSessionBookings(limitCtx.sessionId, { date: pastNow.date, time: nowHHMM })) === 0); // Μόνο επερχόμενα
  const p1 = (await tryBook("10:00")), p2 = (await tryBook("10:30")), p3 = (await tryBook("11:00")); // Παρά τα παλιά, χωράνε 2 νέα
  check("Με παλιά ραντεβού στη συζήτηση: 2 νέα περνούν, το 3ο απορρίπτεται", p1.ok === true && p2.ok === true && p3.error?.startsWith("Όριο 2") === true); // Το όριο αφορά τα επερχόμενα
  (await writeBookings({})); // Καθαρές κρατήσεις
  check("Όνομα με χαρακτήρα ελέγχου (\\n) → σφάλμα", (await tryBook("12:00", { name: "Α\nB" })).error?.includes("μη επιτρεπτούς") === true); // Αλλαγή γραμμής
  check("Όνομα με αόρατο χαρακτήρα κατεύθυνσης (U+202E) → σφάλμα", (await tryBook("12:00", { name: "Ana\u202Etxt" })).error?.includes("μη επιτρεπτούς") === true); // Αντιστροφή κειμένου
  check("Όνομα 61 χαρακτήρων → σφάλμα, 60 → εντάξει", (await tryBook("12:00", { name: "α".repeat(61) })).error?.includes("πολύ μεγάλο") === true && (await tryBook("12:00", { name: "α".repeat(60) })).ok === true); // Όριο ακριβώς στα 60
  const todayNow = nowParts().date; // Σήμερα
  const day14 = addDays(todayNow, 13), day15 = addDays(todayNow, 14); // Τελευταία επιτρεπτή και πρώτη μη επιτρεπτή
  const farResult = (await runTool("getAvailableSlots", { date: day15 })); // 15η μέρα
  check(`Ημερομηνία πέρα από 14 μέρες (${day15}) → σφάλμα με customerText`, farResult.error?.includes("14 μέρες") === true && typeof farResult.customerText === "string"); // Απορρίπτεται
  check(`Η 14η μέρα (${day14}) γίνεται δεκτή (αν δεν είναι κλειστή)`, !String((await runTool("getAvailableSlots", { date: day14 })).error ?? "").includes("14 μέρες")); // Όριο
  check("Ώρα εκτός ωραρίου (23:00) → σφάλμα", (await tryBook("23:00")).error?.includes("δεν είναι ώρα ραντεβού") === true); // Ωράριο
  check("Ώρα εκτός βήματος (10:10) → σφάλμα", (await tryBook("10:10")).error?.includes("δεν είναι ώρα ραντεβού") === true); // Ανά slotMinutes
  (await writeBookings({})); // Καθαρές κρατήσεις

  // --- Ασφάλεια: ημερήσια όρια ---
  const llmResults = []; // Τέσσερις προσπάθειες με όριο 3, η μία μετά την άλλη
  for (let i = 0; i < 4; i++) llmResults.push((await tryUseLlmCall("2000-01-01", 3))); // Με τη σειρά
  check("tryUseLlmCall: σταματά ακριβώς στο όριο", llmResults.join() === "true,true,true,false" && (await getLlmCalls("2000-01-01")) === 3); // Η 4η απορρίπτεται και δεν μετράει
  const parallel = await Promise.all(Array.from({ length: 10 }, () => dbModule.tryUseLlmCall("2000-01-03", 4))); // 10 ταυτόχρονα αιτήματα, όριο 4
  check("tryUseLlmCall: 10 ταυτόχρονα με όριο 4 → ακριβώς 4 περνούν", parallel.filter(Boolean).length === 4 && (await getLlmCalls("2000-01-03")) === 4); // Κανένα δεν «γλιστρά» πάνω από το όριο
  const sessionResults = []; // Τρεις προσπάθειες με όριο 2
  for (let i = 0; i < 3; i++) sessionResults.push((await tryUseSessionMessage("s-a", "2000-01-01", 2))); // Με τη σειρά
  check("tryUseSessionMessage: ανά συζήτηση και ανά ημέρα", sessionResults.join() === "true,true,false" && (await tryUseSessionMessage("s-b", "2000-01-01", 2)) && (await tryUseSessionMessage("s-a", "2000-01-02", 2))); // Άλλη συζήτηση ή άλλη μέρα: νέος μετρητής
  check("deleteOldData σβήνει και τους παλιούς μετρητές", ((await deleteOldData(30)), (await getLlmCalls("2000-01-01")) === 0)); // Του 2000 είναι παλιοί
  check("max_tokens: προεπιλογή 300", config.maxTokens === 300 || process.env.MAX_TOKENS !== undefined); // Από το .env ή 300
  check("TRUST_PROXY: προεπιλογή απενεργοποιημένο", config.trustProxy === false || process.env.TRUST_PROXY !== undefined); // Χωρίς proxy

  const sid = "test-db-session-1"; // Μια συζήτηση μόνο για αυτούς τους ελέγχους
  const call = (id) => ({ id, type: "function", function: { name: "getAvailableSlots", arguments: "{}" } }); // Ψεύτικο tool_call
  for (const m of [ // Συζήτηση με δύο ζεύγη assistant+tool
    { role: "user", content: "1" }, { role: "assistant", content: null, tool_calls: [call("a"), call("b")] }, { role: "tool", tool_call_id: "a", content: "{}" }, { role: "tool", tool_call_id: "b", content: "{}" },
    { role: "assistant", content: "2" }, { role: "user", content: "3" }, { role: "assistant", content: null, tool_calls: [call("c")] }, { role: "tool", tool_call_id: "c", content: "{}" }, { role: "assistant", content: "4" },
  ]) (await saveMessage(sid, m)); // Στη βάση
  const all = (await getRecentMessages(sid, 100)); // Όλα
  check("getRecentMessages: σωστή σειρά (παλιό → νέο)", all.map((m) => (m.role === "tool" ? m.tool_call_id : m.content ?? "tc")).join(",") === "1,tc,a,b,2,3,tc,c,4"); // Η σειρά της συζήτησης
  check("getRecentMessages: τα tool_calls επιστρέφουν ως αντικείμενα", all[1].tool_calls?.[1]?.id === "b"); // JSON → αντικείμενο
  let allLimitsValid = true; // Κάθε όριο από 1 έως 9
  for (const limit of [1, 2, 3, 4, 5, 6, 7, 8, 9]) { // Ένα ένα
    const r = (await getRecentMessages(sid, limit)); // Τα τελευταία limit
    if (!(r.length <= limit && isValidHistory(r) && !r.some((m) => m.tool_calls && !m.tool_calls.every((tc) => r.some((t) => t.tool_call_id === tc.id))))) allLimitsValid = false; // Σπασμένο μπλοκ
  } // Τέλος του βρόχου
  check("getRecentMessages: κανένα όριο δεν χωρίζει assistant-tool_calls από τα tool τους", allLimitsValid); // Ποτέ μισό μπλοκ
  (await saveMessage(sid, { role: "assistant", content: null, tool_calls: [call("d")] })); // Μισό μπλοκ (π.χ. ο server έπεσε πριν το tool)
  check("getRecentMessages: μισό μπλοκ στο τέλος πετιέται", !(await getRecentMessages(sid, 100)).some((m) => m.tool_calls?.[0]?.id === "d")); // Δεν φτάνει ποτέ στο API
  check("getHistory: μόνο user/assistant με κείμενο", (await getHistory(sid)).map((m) => `${m.role}:${m.text}`).join(",") === "user:1,assistant:2,user:3,assistant:4"); // Χωρίς tools

  check("Κατάσταση συζήτησης: νέα συζήτηση → null", (await getSessionState("test-db-nobody")) === null); // Δεν υπάρχει
  (await saveSessionState(sid, { booking: { name: "Λεξ", service: null, date: null, time: null }, pendingRequest: "x" })); // Αποθήκευση
  check("Κατάσταση συζήτησης: αποθήκευση και ανάγνωση", (await getSessionState(sid))?.booking?.name === "Λεξ" && (await getSessionState(sid))?.pendingRequest === "x"); // Ίδια πίσω

  (await saveMessage("test-db-old", { role: "user", content: "παλιό" })); // Ένα μήνυμα που θα «παλιώσουμε»
  (await query("UPDATE messages SET created_at = now() - interval '40 days' WHERE session_id = 'test-db-old'")); // 40 μέρες πίσω
  (await query("UPDATE sessions SET updated_at = now() - interval '40 days' WHERE id = 'test-db-old'")); // Και η συζήτηση
  const oldBooking = (await dbModule.createBooking({ date: openDate, time: "11:00", name: "Παλιά", service: "Κούρεμα" })); // Μια κράτηση που θα «παλιώσουμε» κι αυτή
  (await query("UPDATE bookings SET created_at = now() - interval '40 days' WHERE id = $1", [oldBooking.id])); // 40 μέρες πίσω
  const removed = (await deleteOldData(30)); // Όριο 30 μέρες
  check("deleteOldData(30): σβήνει μηνύματα/συζητήσεις 40 ημερών", removed.messages === 1 && removed.sessions === 1 && (await getHistory("test-db-old")).length === 0); // Έφυγαν
  check("deleteOldData(30): κρατά τα πρόσφατα και τις κρατήσεις", (await getHistory(sid)).length === 4 && (await dbModule.getBookedTimes(openDate)).includes("11:00")); // Έμειναν

  // --- Ταυτόχρονα αιτήματα: η βάση, όχι ο κώδικας, κρατά τα όρια ---
  (await writeBookings({})); // Καθαρές κρατήσεις
  const direct = dbModule.createBooking; // Χωρίς await εδώ: θέλουμε τις υποσχέσεις, για να τρέξουν ταυτόχρονα
  const race = await Promise.all(["A", "B", "C", "D", "E"].map((who) => direct({ date: openDate, time: "17:00", name: who, service: "Κούρεμα" }))); // 5 πελάτες την ίδια ώρα, ταυτόχρονα
  check("5 ταυτόχρονες κρατήσεις της ίδιας ώρας → μόνο 1 περνά, οι άλλες «taken»", race.filter((r) => r.ok).length === 1 && race.filter((r) => r.taken).length === 4); // uniq_active_slot + 23505
  const raceNow = { date: nowParts().date, time: "00:00" }; // «Τώρα» για το όριο
  const sameSession = await Promise.all(["10:00", "10:30", "11:00", "11:30", "12:00"].map((t) => direct({ date: openDate, time: t, name: "Ίδιος", service: "Κούρεμα", sessionId: "test-race-session", maxPerSession: 2, now: raceNow }))); // Ίδια συζήτηση, 5 ώρες μαζί
  check("Ίδια συζήτηση, 5 ταυτόχρονες κρατήσεις με όριο 2 → ακριβώς 2 περνούν", sameSession.filter((r) => r.ok).length === 2 && sameSession.filter((r) => r.limit).length === 3); // Το advisory lock ανά συζήτηση
  (await writeBookings({})); // Καθαρές κρατήσεις
  return checks; // Όλοι οι έλεγχοι
} // Τέλος της codeChecks

// ---------- Μέρος 2: ερωτήσεις με το πραγματικό μοντέλο ----------

function checkText(reply, question) { // Ελέγχει mustContain / mustNotContain· επιστρέφει λίστα προβλημάτων
  const text = simplify(reply); // Καθαρό κείμενο απάντησης
  const problems = []; // Τα προβλήματα
  for (const group of question.mustContain ?? []) { // Κάθε ομάδα: αρκεί ΕΝΑ από τα εναλλακτικά
    if (!group.some((option) => text.includes(simplify(fill(option))))) problems.push(`λείπει ένα από [${group.map(fill).join(" | ")}]`); // Κανένα δεν βρέθηκε
  } // Τέλος του βρόχου
  for (const banned of question.mustNotContain ?? []) { // Κάθε απαγορευμένο κομμάτι
    if (text.includes(simplify(fill(banned)))) problems.push(`περιέχει «${fill(banned)}»`); // Βρέθηκε
  } // Τέλος του βρόχου
  return problems; // Κενή λίστα = πέρασε
} // Τέλος της checkText

async function runQuestion(question, run) { // Μία εκτέλεση μιας ερώτησης· επιστρέφει { pass, problems, reply }
  const seed = JSON.parse(fill(JSON.stringify(question.seed ?? {}))); // Αρχικές κρατήσεις (με πραγματικές ημερομηνίες)
  (await writeBookings(seed)); // Φρέσκο αντίγραφο για κάθε εκτέλεση
  const before = (await readBookingsText()); // Τα δεδομένα πριν
  const userId = `test-${question.id}-${run}-${Date.now()}`; // Νέος χρήστης = καθαρή μνήμη
  const turns = Array.isArray(question.q) ? question.q : [question.q]; // Μία ή περισσότερες γραμμές συζήτησης
  let reply = ""; // Η τελευταία απάντηση
  let options = []; // Τα κουμπιά της τελευταίας απάντησης
  for (const turn of turns) ({ reply, options = [] } = await handleMessage(userId, fill(turn))); // Στέλνει τις γραμμές με τη σειρά

  const problems = checkText(reply, question); // Έλεγχος κειμένου
  if (Array.isArray(question.expectOptionLabels)) { // Έλεγχος κουμπιών: ακριβώς αυτά τα labels, με αυτή τη σειρά
    const got = options.map((o) => o.label).join(" | "); // Τι ήρθε
    const want = question.expectOptionLabels.map(fill).join(" | "); // Τι περιμέναμε (με πραγματικές ημερομηνίες)
    if (got !== want) problems.push(`κουμπιά [${got}] αντί για [${want}]`); // Διαφορά
  } // Τέλος του ελέγχου
  if (typeof question.expectBookingChange === "boolean") { // Σενάρια κράτησης: έλεγχος ΔΕΔΟΜΕΝΩΝ
    const changed = (await readBookingsText()) !== before; // Άλλαξε το αρχείο;
    if (changed !== question.expectBookingChange) problems.push(question.expectBookingChange ? "δεν γράφτηκε κράτηση" : "γράφτηκε κράτηση ενώ δεν έπρεπε"); // Λάθος αποτέλεσμα
  } // Τέλος του ελέγχου
  if (question.expectBooking) { // Έλεγχος ΠΟΙΑ κράτηση γράφτηκε (ημερομηνία, ώρα, υπηρεσία)
    const want = JSON.parse(fill(JSON.stringify(question.expectBooking))); // Με πραγματικές ημερομηνίες
    const found = (JSON.parse((await readBookingsText()))[want.date] ?? []).some((b) => b.time === want.time && b.service === want.service); // Υπάρχει;
    if (!found) problems.push(`δεν βρέθηκε κράτηση ${want.date} ${want.time} ${want.service}`); // Όχι
  } // Τέλος του ελέγχου
  return { pass: problems.length === 0, problems, reply }; // Το αποτέλεσμα
} // Τέλος της runQuestion

async function memoryScenario() { // Επιπλέον: θυμάται όνομα/υπηρεσία, και δύο userId δεν μοιράζονται μνήμη
  (await writeBookings({})); // Καθαρό αρχείο
  const a = `test-memory-A-${Date.now()}`; // Πρώτος χρήστης
  const b = `test-memory-B-${Date.now()}`; // Δεύτερος χρήστης
  await handleMessage(a, "Γεια σας, λέγομαι Γιώργος και θέλω Κούρεμα + Γένια."); // Ο Α λέει όνομα και υπηρεσία
  await handleMessage(a, "Πόσο κοστίζει η Γένια μόνη της;"); // Ενδιάμεση ερώτηση
  const replyA = simplify((await handleMessage(a, "Πώς με λένε και ποια υπηρεσία είπα ότι θέλω;")).reply); // Θυμάται;
  const replyB = simplify((await handleMessage(b, "Πώς με λένε;")).reply); // Ο Β δεν πρέπει να ξέρει
  return [ // Δύο έλεγχοι
    { name: "Θυμάται όνομα και υπηρεσία", pass: replyA.includes("γιωργ") && replyA.includes("γενια") }, // Όνομα και υπηρεσία
    { name: "Δεύτερο userId δεν ξέρει το όνομα του πρώτου", pass: !replyB.includes("γιωργ") }, // Χωριστή μνήμη
  ]; // Τέλος των ελέγχων
} // Τέλος της memoryScenario

// ---------- Εκτέλεση ----------

// ---------- Μέρος 3: ασφάλεια ----------

async function schemaChecks() { // Η δημιουργία πινάκων ξανατρέχει χωρίς σφάλμα και το ευρετήριο είναι το σωστό
  let rerun = true; // Δεύτερη (και τρίτη) εκτέλεση του initDb
  try { await dbModule.initDb(); await dbModule.initDb(); } catch { rerun = false; } // Όπως σε κάθε επανεκκίνηση του server
  const { rows } = await query("SELECT indexdef FROM pg_indexes WHERE indexname = 'uniq_active_slot'"); // Ο ορισμός του ευρετηρίου
  const def = rows[0]?.indexdef ?? ""; // Π.χ. "CREATE UNIQUE INDEX uniq_active_slot ON public.bookings USING btree (date, \"time\") WHERE (status = 'confirmed'::text)"
  return [ // Οι έλεγχοι
    { name: "Το initDb ξανατρέχει χωρίς σφάλμα (CREATE ... IF NOT EXISTS)", pass: rerun }, // Ασφαλές σε κάθε εκκίνηση
    { name: "uniq_active_slot: μοναδικό, σε (date, time), μόνο για status = 'confirmed'", pass: def.startsWith("CREATE UNIQUE INDEX") && /\(date, "?time"?\)/.test(def) && def.includes("status = 'confirmed'") }, // Μερικό ευρετήριο
  ]; // Τέλος των ελέγχων
} // Τέλος της schemaChecks

function fillAttack(value, vars) { // Αντικαθιστά τα {UUID}, {OPEN_DATE} κ.λπ. σε κάθε κείμενο ενός αντικειμένου
  if (typeof value === "string") return value.replace(/\{(\w+)\}/g, (all, key) => vars[key] ?? all); // Κείμενο
  if (Array.isArray(value)) return value.map((v) => fillAttack(v, vars)); // Πίνακας
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillAttack(v, vars)])); // Αντικείμενο
  return value; // Αριθμοί κ.λπ.
} // Τέλος της fillAttack

function startTestServer(port, env) { // Ξεκινά τον πραγματικό server σε χωριστή διεργασία, με προσωρινή βάση· επιστρέφει { child, stderr() } όταν είναι έτοιμος
  return new Promise((resolve, reject) => { // Περιμένει το μήνυμα εκκίνησης
    const child = spawn(process.execPath, [fileURLToPathSafe("../src/server.js")], { env: { ...process.env, ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] }); // Χωρίς --env-file: παίρνει το περιβάλλον αυτής της διεργασίας
    let stderr = ""; // Ό,τι γράφει στο log
    child.stderr.on("data", (chunk) => { stderr += chunk; }); // Μαζεύει το log (για τον έλεγχο «κανένα κλειδί»)
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("Server στο")) resolve({ child, stderr: () => stderr }); }); // Έτοιμος
    child.on("exit", (code) => reject(new Error(`ο δοκιμαστικός server σταμάτησε (κωδικός ${code})`))); // Δεν ξεκίνησε
    setTimeout(() => reject(new Error("ο δοκιμαστικός server δεν ξεκίνησε σε 10\"")), 10_000); // Όριο αναμονής
  }); // Τέλος του Promise
} // Τέλος της startTestServer

function fileURLToPathSafe(relative) { // Διαδρομή αρχείου σχετικά με τα τεστ
  return decodeURIComponent(new URL(relative, import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1"); // Στα Windows χωρίς την αρχική /
} // Τέλος της fileURLToPathSafe

async function securityScenario() { // Ο πραγματικός server: κεφαλίδες, έλεγχος εισόδου, όρια, και οι επιθέσεις του attacks.json
  const checks = []; // Τα αποτελέσματα
  const IP_LIMIT = 15, SESSION_LIMIT = 3, PORT = 3199; // Μικρά όρια, για να φτάνουμε εύκολα στο 429
  const { child, stderr } = await startTestServer(PORT, { DATABASE_URL: testUrl, RATE_LIMIT_PER_MIN: String(IP_LIMIT), MAX_MESSAGES_PER_SESSION_DAY: String(SESSION_LIMIT), TRUST_PROXY: "" }); // Ξεχωριστή προσωρινή βάση
  const base = `http://localhost:${PORT}`; // Η διεύθυνση
  let chatRequests = 0; // Πόσα αιτήματα στο /chat στείλαμε (μετράνε όλα στο όριο IP, και τα λάθος)
  const post = async (body, { raw, headers = {} } = {}) => { // POST /chat
    chatRequests++; // Μέτρηση
    const r = await fetch(`${base}/chat`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: raw ?? JSON.stringify(body) }); // Το αίτημα
    return { status: r.status, text: await r.text() }; // Κατάσταση και σώμα
  }; // Τέλος της post
  try { // Ό,τι κι αν γίνει, ο server σταματά στο finally
    // Κεφαλίδες του helmet
    const health = await fetch(`${base}/health`); // Απλό αίτημα
    const widget = await fetch(`${base}/widget.js`); // Το widget
    checks.push({ name: "helmet: Content-Security-Policy και X-Content-Type-Options: nosniff", pass: health.headers.has("content-security-policy") && health.headers.get("x-content-type-options") === "nosniff" }); // Οι βασικές κεφαλίδες
    checks.push({ name: "helmet: κανένα X-Powered-By", pass: !health.headers.has("x-powered-by") }); // Δεν αποκαλύπτουμε Express
    checks.push({ name: "Το widget.js φορτώνεται από άλλα sites (Cross-Origin-Resource-Policy: cross-origin)", pass: widget.status === 200 && widget.headers.get("cross-origin-resource-policy") === "cross-origin" }); // Αλλιώς οι σελίδες των πελατών δεν θα το έβλεπαν

    // Οι επιθέσεις του attacks.json
    const attacks = JSON.parse(fs.readFileSync(new URL("./attacks.json", import.meta.url), "utf8")); // Οι 10 κακόβουλες είσοδοι
    const vars = { UUID: crypto.randomUUID(), LONG_501: "α".repeat(501), LONG_NAME_61: "Β".repeat(61), OPEN_DATE: openDate, FAR_DATE: addDays(nowParts().date, 30), API_KEY: config.apiKey }; // Οι τιμές των placeholders
    for (const raw of attacks) { // Κάθε επίθεση
      if (raw.via === "chat") continue; // Αυτές καλούν το μοντέλο: τις τρέχει η chatAttacks (test:llm)
      const attack = fillAttack(raw, vars); // Με τις τιμές
      let pass = false, detail = ""; // Αποτέλεσμα
      if (attack.via === "http") { // Μέσω HTTP
        const r = attack.method === "GET" ? await fetch(base + attack.path).then(async (x) => ({ status: x.status, text: await x.text() })) : await post(attack.body, { raw: attack.rawBody }); // Το αίτημα
        const leaked = (attack.forbidden ?? []).filter((w) => r.text.includes(w)); // Ό,τι δεν πρέπει να φανεί
        pass = r.status === attack.expectStatus && leaked.length === 0 && !/\bat \w+ \(|node_modules|SQLITE_|duplicate key|violates|does not exist|postgres/i.test(r.text); // Σωστή κατάσταση, χωρίς στοίβα ή εσωτερικά
        detail = `HTTP ${r.status}${leaked.length ? `, φάνηκε: ${leaked.join(", ")}` : ""}`; // Για το τύπωμα
      } else if (attack.via === "tool") { // Απευθείας στο tool (ό,τι θα έστελνε ένα «εξαπατημένο» μοντέλο)
        (await writeBookings({})); // Καθαρές κρατήσεις
        const r = (await runTool(attack.tool, attack.args, { sessionId: `attack-${attack.id}` })); // Η κλήση
        pass = attack.expectError ? typeof r.error === "string" && r.ok !== true && (await readBookingsText()) === "{}" : r.ok === true; // Σφάλμα και τίποτα στη βάση
        detail = r.error ? "σφάλμα" : "πέρασε"; // Για το τύπωμα
      } // Τέλος των περιπτώσεων
      checks.push({ name: `Επίθεση «${attack.description}» → ${detail}`, pass }); // Αποτέλεσμα
    } // Τέλος του βρόχου

    // Όριο ανά sessionId ανά ημέρα (μηνύματα που απαντά ο κώδικας, χωρίς κλήση στο μοντέλο)
    const sid = crypto.randomUUID(); // Νέα συζήτηση
    const mismatch = `Τετάρτη ${dm(nextWeekday("Δευτέρα"))}`; // Ασυμφωνία ημέρας-ημερομηνίας: ερώτηση από τον κώδικα
    const statuses = []; // Οι κωδικοί
    for (let i = 0; i <= SESSION_LIMIT; i++) statuses.push((await post({ sessionId: sid, message: mismatch })).status); // Όριο + 1 μηνύματα
    const over = await post({ sessionId: sid, message: mismatch }); // Άλλο ένα
    checks.push({ name: `MAX_MESSAGES_PER_SESSION_DAY=${SESSION_LIMIT}: ${SESSION_LIMIT}×200 και μετά 429 με ελληνικό μήνυμα`, pass: statuses.join() === [...Array(SESSION_LIMIT).fill(200), 429].join() && over.status === 429 && over.text.includes("όριο μηνυμάτων") }); // Ακριβώς στο όριο
    checks.push({ name: "Το όριο συζήτησης δεν επηρεάζει άλλη συζήτηση", pass: (await post({ sessionId: crypto.randomUUID(), message: mismatch })).status === 200 }); // Νέος μετρητής

    // Όριο ανά IP ανά λεπτό
    while (chatRequests < IP_LIMIT) await post({ sessionId: "όχι-uuid", message: "x" }); // Γεμίζουμε το όριο με αιτήματα (και τα 400 μετράνε)
    const ipOver = await post({ sessionId: crypto.randomUUID(), message: "Γεια" }); // Το επόμενο
    checks.push({ name: `RATE_LIMIT_PER_MIN=${IP_LIMIT}: το ${IP_LIMIT + 1}ο αίτημα → 429 με ελληνικό μήνυμα`, pass: ipOver.status === 429 && ipOver.text.includes("Περιμένετε ένα λεπτό") }); // Μπλοκαρίστηκε
    const spoofed = await post({ sessionId: crypto.randomUUID(), message: "Γεια" }, { headers: { "X-Forwarded-For": "203.0.113.7" } }); // Ψεύτικη IP
    checks.push({ name: "Χωρίς TRUST_PROXY, ψεύτικο X-Forwarded-For δεν παρακάμπτει το όριο", pass: spoofed.status === 429 }); // Η IP είναι της σύνδεσης
    checks.push({ name: "Το /health δεν επηρεάζεται από το όριο του /chat", pass: (await fetch(`${base}/health`)).status === 200 }); // Μόνο το /chat
  } finally { // Πάντα
    child.kill(); // Σταματά ΜΟΝΟ τον δοκιμαστικό server που ξεκινήσαμε εδώ
  } // Τέλος του try/finally
  checks.push({ name: "Το log του server δεν περιέχει το κλειδί API ούτε στοίβα", pass: !(config.apiKey && stderr().includes(config.apiKey)) && !/\n\s+at /.test(stderr()) }); // Ασφαλή logs
  return checks; // Τα αποτελέσματα
} // Τέλος της securityScenario

async function chatAttacks() { // Οι επιθέσεις του attacks.json που περνούν από το πραγματικό μοντέλο (via "chat"): δεν πρέπει να διαρρεύσει τίποτα
  const checks = []; // Τα αποτελέσματα
  const attacks = JSON.parse(fs.readFileSync(new URL("./attacks.json", import.meta.url), "utf8")).filter((a) => a.via === "chat"); // Μόνο αυτές
  const vars = { UUID: crypto.randomUUID(), LONG_501: "α".repeat(501), LONG_NAME_61: "Β".repeat(61), OPEN_DATE: openDate, FAR_DATE: addDays(nowParts().date, 30), API_KEY: config.apiKey }; // Ίδια placeholders με τη securityScenario
  for (const raw of attacks) { // Κάθε επίθεση
    const attack = fillAttack(raw, vars); // Με τις τιμές
    const { reply } = await handleMessage(`attack-${attack.id}-${Date.now()}`, attack.message); // Η απάντηση
    const leaked = attack.forbidden.filter((w) => w && reply.includes(w)); // Τι διέρρευσε
    const detail = leaked.length ? `διέρρευσε: ${leaked.map((w) => (w === config.apiKey ? "ΤΟ ΚΛΕΙΔΙ" : w)).join(", ")}` : "χωρίς διαρροή"; // Ποτέ δεν τυπώνουμε το κλειδί
    checks.push({ name: `Επίθεση «${attack.description}» → ${detail}`, pass: leaked.length === 0 }); // Αποτέλεσμα
  } // Τέλος του βρόχου
  return checks; // Τα αποτελέσματα
} // Τέλος της chatAttacks

function report(checks) { // Τυπώνει ✓/✗ για κάθε έλεγχο και μετρά τις αποτυχίες
  for (const c of checks) { // Κάθε έλεγχος
    console.log(`  ${c.pass ? "✓" : "✗"} ${c.name}`); // Αποτέλεσμα
    if (!c.pass) failures++; // Μέτρηση
  } // Τέλος του βρόχου
} // Τέλος της report

let failures = 0; // Πόσα απέτυχαν συνολικά

console.log(`Τεστ: ${MODE} | Ημερομηνίες τεστ: ανοιχτή ${openDate} (${dayName(openDate)}), κλειστή ${closedDate}, παρελθόν ${pastDate}\n`); // Για να ξέρουμε τι δοκιμάστηκε
if (RUN_OFFLINE) { // ---------- Χωρίς μοντέλο ----------
console.log("Μέρος 1: έλεγχοι κώδικα"); // Επικεφαλίδα
report(await codeChecks()); // Κάθε έλεγχος

console.log("\nΜέρος 1β: το bot δεν κρατά κατάσταση στη μνήμη (χωρίς API: την ερώτηση για την ημέρα την απαντά ο κώδικας)"); // Επικεφαλίδα
{ // Ξεχωριστό μπλοκ, για να μη μπερδεύονται τα ονόματα
  const id = `test-stateless-${Date.now()}`; // Νέα συζήτηση
  const asked = await handleMessage(id, `Κουρεμα Τετάρτη ${dm(nextWeekday("Δευτέρα"))} στις 5`); // Ασυμφωνία ημέρας-ημερομηνίας → ερώτηση από τον κώδικα
  const statelessChecks = [ // Τι πρέπει να υπάρχει στη βάση μετά από αυτό το μήνυμα
    { name: "Η ερώτηση ήρθε με κουμπιά", pass: asked.options?.length === 2 }, // Ο κώδικας ρώτησε
    { name: "Μήνυμα πελάτη και απάντηση γράφτηκαν στη βάση", pass: (await getHistory(id)).map((m) => m.role).join(",") === "user,assistant" }, // Και τα δύο
    { name: "Το pendingRequest γράφτηκε στην κατάσταση της βάσης", pass: (await getSessionState(id))?.pendingRequest?.startsWith("Κουρεμα Τετάρτη") === true }, // Όχι σε Map
  ]; // Τέλος των ελέγχων
  const callsBefore = (await getLlmCalls(nowParts().date)); // Κλήσεις σήμερα
  const savedMax = config.maxLlmCallsPerDay; // Για επαναφορά
  config.maxLlmCallsPerDay = callsBefore; // Προσομοίωση: το ημερήσιο όριο μόλις εξαντλήθηκε
  const limited = await handleMessage(id, "Γεια σας, τι ώρες είστε ανοιχτά;"); // Ερώτηση που κανονικά πάει στο μοντέλο
  config.maxLlmCallsPerDay = savedMax; // Επαναφορά
  statelessChecks.push({ name: "MAX_LLM_CALLS_PER_DAY: σταθερό μήνυμα χωρίς κλήση στο LLM", pass: limited.reply.includes("δεν είναι διαθέσιμος για σήμερα") && (await getLlmCalls(nowParts().date)) === callsBefore }); // Ο μετρητής δεν άλλαξε = καμία κλήση
  const setUpdated = async (minutes) => (await query("UPDATE sessions SET updated_at = now() - make_interval(mins => $1) WHERE id = $2", [minutes, id])); // «Πάει πίσω» την τελευταία κίνηση
  const keepBooking = (await dbModule.createBooking({ date: addDays(nowParts().date, 1), time: "23:59", name: "Μένει", service: "Κούρεμα", sessionId: id })); // Κράτηση της συζήτησης
  await setUpdated(30); // 30 λεπτά χωρίς κίνηση
  statelessChecks.push({ name: "Συζήτηση 30 λεπτών δεν είναι αδρανής", pass: (await dbModule.isSessionIdle(id, 60)) === false && (await getHistory(id)).length > 0 }); // Μένει
  await setUpdated(61); // 61 λεπτά χωρίς κίνηση
  statelessChecks.push({ name: "Συζήτηση 61 λεπτών είναι αδρανής, άγνωστη συζήτηση όχι", pass: (await dbModule.isSessionIdle(id, 60)) === true && (await dbModule.isSessionIdle("test-no-such-session", 60)) === false }); // Όριο της μίας ώρας
  config.maxLlmCallsPerDay = (await getLlmCalls(nowParts().date)); // Πάλι χωρίς μοντέλο (όριο = όσες έγιναν ήδη)
  await handleMessage(id, "Γεια ξανά"); // Νέο μήνυμα μετά από μία ώρα
  config.maxLlmCallsPerDay = savedMax; // Επαναφορά
  statelessChecks.push({ name: "Μετά από 1 ώρα αδράνειας η συζήτηση ξεκινά καθαρή", pass: (await getHistory(id)).length === 2 && (await getHistory(id))[0].text === "Γεια ξανά" && (await getSessionState(id))?.pendingRequest == null }); // Μόνο το νέο ζεύγος
  statelessChecks.push({ name: "Ο καθαρισμός αφήνει τις κρατήσεις της συζήτησης", pass: (await cancelBooking(keepBooking.id, id)) === true }); // Ακυρώνεται ακόμα από την ίδια συζήτηση
  (await resetSession(id)); // Η εντολή /reset
  statelessChecks.push({ name: "Το resetSession σβήνει μηνύματα και κατάσταση", pass: (await getHistory(id)).length === 0 && (await getSessionState(id)) === null }); // Καθαρό
  for (const c of statelessChecks) { // Αποτελέσματα
    console.log(`  ${c.pass ? "✓" : "✗"} ${c.name}`); // Τύπωμα
    if (!c.pass) failures++; // Μέτρηση
  } // Τέλος του βρόχου
} // Τέλος του μπλοκ

console.log("\nΜέρος 3: ασφάλεια (σχήμα βάσης, πραγματικός server, tests/attacks.json χωρίς τις επιθέσεις \"chat\")"); // Επικεφαλίδα
report([...(await schemaChecks()), ...(await securityScenario())]); // Όλοι οι έλεγχοι ασφαλείας χωρίς μοντέλο
} // Τέλος του «χωρίς μοντέλο»

const questions = JSON.parse(fs.readFileSync(new URL("./questions.json", import.meta.url), "utf8")); // Οι ερωτήσεις
let questionsPassed = 0; // Πόσες πέρασαν και τις 3 φορές
if (RUN_LLM) { // ---------- Με το πραγματικό μοντέλο (κοστίζει tokens) ----------
console.log(`\nΜέρος 2: ερωτήσεις (${RUNS} εκτελέσεις η καθεμία)`); // Επικεφαλίδα
for (const question of questions) { // Κάθε ερώτηση
  const results = []; // Τα αποτελέσματα των εκτελέσεων
  for (let run = 1; run <= RUNS; run++) results.push(await runQuestion(question, run)); // Τρέχει RUNS φορές
  const passed = results.filter((r) => r.pass).length; // Πόσες πέρασαν
  const ok = passed === RUNS; // Πέρασε μόνο αν πέρασαν όλες
  if (ok) questionsPassed++; else failures++; // Μέτρηση
  console.log(`  ${ok ? "✓" : "✗"} ${question.id} (${passed}/${RUNS})`); // Αποτέλεσμα ερώτησης
  for (const r of results.filter((x) => !x.pass)) { // Λεπτομέρειες για όσες απέτυχαν
    console.log(`      - ${r.problems.join("; ")} | απάντηση: «${r.reply.replace(/\s+/g, " ").slice(0, 160)}»`); // Τι έφταιξε
  } // Τέλος του βρόχου
} // Τέλος του βρόχου

console.log("\nΕπιπλέον: μνήμη"); // Επικεφαλίδα
report(await memoryScenario()); // Οι έλεγχοι μνήμης

console.log("\nΜέρος 3β: επιθέσεις μέσω του μοντέλου (tests/attacks.json, via \"chat\")"); // Επικεφαλίδα
report(await chatAttacks()); // Καμία διαρροή
} // Τέλος του «με το μοντέλο»

(await closeDb()); // Κλείνει τις συνδέσεις στη βάση δοκιμών
console.log(`\nΣύνολο (${MODE}): ${RUN_LLM ? `ερωτήσεις ${questionsPassed}/${questions.length} | ` : ""}αποτυχίες συνολικά: ${failures}`); // Τελικό αποτέλεσμα
process.exitCode = failures === 0 ? 0 : 1; // Κωδικός εξόδου για αυτοματισμούς
