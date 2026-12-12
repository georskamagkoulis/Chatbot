// run-tests.js — τρέχει (1) ελέγχους κώδικα χωρίς API και (2) τις ερωτήσεις του questions.json με το πραγματικό μοντέλο
// Εκτέλεση: npm test   (τα logs των tools πάνε στο stderr: npm test 2> tests/log.txt για να μη γεμίζει η οθόνη)

import fs from "node:fs"; // Αρχεία
import os from "node:os"; // Για τον προσωρινό φάκελο του συστήματος
import path from "node:path"; // Για διαδρομές

const RUNS = 3; // Πόσες φορές τρέχει κάθε ερώτηση
const REAL_BOOKINGS = new URL("../data/bookings.json", import.meta.url); // Το πραγματικό αρχείο, που ΔΕΝ πρέπει να αλλάξει

// 1) Προσωρινό αντίγραφο του bookings.json. Πρέπει να οριστεί ΠΡΙΝ φορτωθεί το config.js, γι' αυτό τα imports είναι δυναμικά.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chatbot-tests-")); // Νέος άδειος φάκελος
const tmpBookings = path.join(tmpDir, "bookings.json"); // Το αρχείο κρατήσεων των τεστ
process.env.BOOKINGS_FILE = tmpBookings; // Το config.js θα διαβάσει αυτό αντί για το data/bookings.json
const realBefore = fs.existsSync(REAL_BOOKINGS) ? fs.readFileSync(REAL_BOOKINGS, "utf8") : null; // Για να βεβαιωθούμε στο τέλος ότι δεν άλλαξε

const { handleMessage } = await import("../src/bot.js"); // Ο πυρήνας
const { runTool, nowParts, dayName, loadBusiness } = await import("../src/tools.js"); // Tools και ημερομηνίες
const { trimHistory } = await import("../src/memory.js"); // Το sliding window

// ---------- Βοηθητικά ----------

function writeBookings(data) { // Γράφει το προσωρινό αρχείο κρατήσεων
  fs.writeFileSync(tmpBookings, JSON.stringify(data, null, 2) + "\n", "utf8"); // Ως JSON
} // Τέλος της writeBookings

function readBookingsText() { // Διαβάζει το προσωρινό αρχείο ως κείμενο, για σύγκριση πριν/μετά
  return fs.readFileSync(tmpBookings, "utf8"); // Το περιεχόμενο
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

function fill(text) { // Αντικαθιστά τα placeholders των ερωτήσεων με πραγματικές ημερομηνίες
  return text // Ξεκινά από το κείμενο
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

function codeChecks() { // Επιστρέφει λίστα { name, pass }
  writeBookings({}); // Ξεκινά από άδειο αρχείο
  const isError = (result) => typeof result.error === "string"; // Βοηθός: είναι σφάλμα;
  const book = (args) => runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: openDate, time: "12:00", ...args }); // Κράτηση με προεπιλογές
  const checks = []; // Τα αποτελέσματα
  const check = (name, pass) => checks.push({ name, pass: Boolean(pass) }); // Καταγραφή

  check("Παρελθόν απορρίπτεται", isError(book({ date: pastDate }))); // Παρελθόν
  check("Κλειστή μέρα απορρίπτεται", isError(book({ date: closedDate }))); // Κλειστή μέρα
  check("Ώρα μετά το κλείσιμο απορρίπτεται", isError(book({ time: "22:30" }))); // Εκτός ωραρίου
  check("Ώρα πριν το άνοιγμα απορρίπτεται", isError(book({ time: "09:00" }))); // Εκτός ωραρίου
  check("Ώρα εκτός βήματος (10:15) απορρίπτεται", isError(book({ time: "10:15" }))); // Όχι πάνω σε slot
  check("Ανύπαρκτη ημερομηνία απορρίπτεται", isError(book({ date: "2027-02-30" }))); // 30 Φεβρουαρίου
  check("Άγνωστη υπηρεσία απορρίπτεται", isError(book({ service: "Βαφή" }))); // Δεν υπάρχει
  check("Κενό όνομα απορρίπτεται", isError(book({ name: "  " }))); // Κενό
  check("Κανένα από τα παραπάνω δεν έγραψε στο αρχείο", readBookingsText().trim() === "{}"); // Το αρχείο έμεινε άδειο
  check("Έγκυρη κράτηση επιστρέφει ok: true", book({}).ok === true); // Επιτυχία
  check("Η κράτηση γράφτηκε στο αρχείο", JSON.parse(readBookingsText())[openDate]?.[0]?.time === "12:00"); // Στο αρχείο
  check("Δεύτερη κράτηση ίδιας ώρας απορρίπτεται", book({ name: "Άλλος" }).error === "Η ώρα είναι ήδη κλεισμένη"); // Πιασμένη
  check("Η πιασμένη ώρα λείπει από τα ελεύθερα slots", !runTool("getAvailableSlots", { date: openDate }).slots.includes("12:00")); // Διαθεσιμότητα
  const taken = book({ name: "Τρίτος" }); // Ξανά η πιασμένη ώρα
  check("Η «κλεισμένη» επιστρέφει τις ελεύθερες ώρες", Array.isArray(taken.availableSlots) && !taken.availableSlots.includes("12:00")); // Εναλλακτικές χωρίς την 12:00
  check("Οι ελεύθερες ώρες έρχονται σε 2 στήλες", taken.slotsTable.split("\n")[0] === "10:00   10:30"); // Πρώτη γραμμή: δύο ώρες
  const status = (time) => runTool("getAvailableSlots", { date: openDate, time }).requested?.status; // Βοηθός: τι λέει ο κώδικας για μια ώρα
  check("requested.status: πιασμένη 12:00 → «κλεισμένη»", status("12:00") === "κλεισμένη"); // Πιασμένη
  check("requested.status: 19:00 → «ελεύθερη»", status("19:00") === "ελεύθερη"); // Ελεύθερη
  check("requested.status: 22:30 → «εκτός ωραρίου»", status("22:30") === "εκτός ωραρίου"); // Μετά το κλείσιμο
  const viaAlias = book({ service: "ανδρικο κουρεμα", time: "13:00" }); // Alias χωρίς τόνους
  check("Το alias «ανδρικο κουρεμα» γράφεται ως «Κούρεμα»", viaAlias.ok === true && viaAlias.booking.service === "Κούρεμα"); // Αποθηκεύεται το επίσημο όνομα
  check("Άγνωστο tool επιστρέφει error", isError(runTool("deleteEverything", {}))); // Μόνο δικά μας tools
  check("Χαλασμένα ορίσματα επιστρέφουν error", isError(runTool("createBooking", null))); // Χαλασμένο JSON

  const history = [ // Ιστορικό με ζεύγη assistant+tool σε διάφορες θέσεις
    { role: "user", content: "1" }, { role: "assistant", content: null, tool_calls: [{}] }, { role: "tool", content: "a" }, { role: "tool", content: "b" },
    { role: "assistant", content: "2" }, { role: "user", content: "3" }, { role: "assistant", content: null, tool_calls: [{}] }, { role: "tool", content: "c" }, { role: "assistant", content: "4" },
  ]; // Τέλος του ιστορικού
  const allSizesValid = [1, 2, 3, 4, 5, 6, 7, 8, 9].every((max) => { // Δοκιμάζει κάθε μέγεθος παραθύρου
    const trimmed = trimHistory(history, max); // Κόβει
    return trimmed.length <= max && isValidHistory(trimmed); // Δεν ξεπερνά το όριο και δεν σπάει ζεύγη
  }); // Τέλος του ελέγχου
  check("trimHistory δεν αφήνει ποτέ tool χωρίς το assistant του", allSizesValid); // Αποτέλεσμα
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
  writeBookings(seed); // Φρέσκο αντίγραφο για κάθε εκτέλεση
  const before = readBookingsText(); // Τα δεδομένα πριν
  const userId = `test-${question.id}-${run}-${Date.now()}`; // Νέος χρήστης = καθαρή μνήμη
  const turns = Array.isArray(question.q) ? question.q : [question.q]; // Μία ή περισσότερες γραμμές συζήτησης
  let reply = ""; // Η τελευταία απάντηση
  for (const turn of turns) reply = await handleMessage(userId, fill(turn)); // Στέλνει τις γραμμές με τη σειρά

  const problems = checkText(reply, question); // Έλεγχος κειμένου
  if (typeof question.expectBookingChange === "boolean") { // Σενάρια κράτησης: έλεγχος ΔΕΔΟΜΕΝΩΝ
    const changed = readBookingsText() !== before; // Άλλαξε το αρχείο;
    if (changed !== question.expectBookingChange) problems.push(question.expectBookingChange ? "δεν γράφτηκε κράτηση" : "γράφτηκε κράτηση ενώ δεν έπρεπε"); // Λάθος αποτέλεσμα
  } // Τέλος του ελέγχου
  if (question.expectBooking) { // Έλεγχος ΠΟΙΑ κράτηση γράφτηκε (ημερομηνία, ώρα, υπηρεσία)
    const want = JSON.parse(fill(JSON.stringify(question.expectBooking))); // Με πραγματικές ημερομηνίες
    const found = (JSON.parse(readBookingsText())[want.date] ?? []).some((b) => b.time === want.time && b.service === want.service); // Υπάρχει;
    if (!found) problems.push(`δεν βρέθηκε κράτηση ${want.date} ${want.time} ${want.service}`); // Όχι
  } // Τέλος του ελέγχου
  return { pass: problems.length === 0, problems, reply }; // Το αποτέλεσμα
} // Τέλος της runQuestion

async function memoryScenario() { // Επιπλέον: θυμάται όνομα/υπηρεσία, και δύο userId δεν μοιράζονται μνήμη
  writeBookings({}); // Καθαρό αρχείο
  const a = `test-memory-A-${Date.now()}`; // Πρώτος χρήστης
  const b = `test-memory-B-${Date.now()}`; // Δεύτερος χρήστης
  await handleMessage(a, "Γεια σας, λέγομαι Γιώργος και θέλω Κούρεμα + Γένια."); // Ο Α λέει όνομα και υπηρεσία
  await handleMessage(a, "Πόσο κοστίζει η Γένια μόνη της;"); // Ενδιάμεση ερώτηση
  const replyA = simplify(await handleMessage(a, "Πώς με λένε και ποια υπηρεσία είπα ότι θέλω;")); // Θυμάται;
  const replyB = simplify(await handleMessage(b, "Πώς με λένε;")); // Ο Β δεν πρέπει να ξέρει
  return [ // Δύο έλεγχοι
    { name: "Θυμάται όνομα και υπηρεσία", pass: replyA.includes("γιωργ") && replyA.includes("γενια") }, // Όνομα και υπηρεσία
    { name: "Δεύτερο userId δεν ξέρει το όνομα του πρώτου", pass: !replyB.includes("γιωργ") }, // Χωριστή μνήμη
  ]; // Τέλος των ελέγχων
} // Τέλος της memoryScenario

// ---------- Εκτέλεση ----------

let failures = 0; // Πόσα απέτυχαν συνολικά

console.log(`Ημερομηνίες τεστ: ανοιχτή ${openDate} (${dayName(openDate)}), κλειστή ${closedDate}, παρελθόν ${pastDate}\n`); // Για να ξέρουμε τι δοκιμάστηκε
console.log("Μέρος 1: έλεγχοι κώδικα"); // Επικεφαλίδα
for (const c of codeChecks()) { // Κάθε έλεγχος
  console.log(`  ${c.pass ? "✓" : "✗"} ${c.name}`); // Αποτέλεσμα
  if (!c.pass) failures++; // Μέτρηση αποτυχιών
} // Τέλος του βρόχου

console.log(`\nΜέρος 2: ερωτήσεις (${RUNS} εκτελέσεις η καθεμία)`); // Επικεφαλίδα
const questions = JSON.parse(fs.readFileSync(new URL("./questions.json", import.meta.url), "utf8")); // Οι ερωτήσεις
let questionsPassed = 0; // Πόσες πέρασαν και τις 3 φορές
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
for (const c of await memoryScenario()) { // Οι έλεγχοι μνήμης
  console.log(`  ${c.pass ? "✓" : "✗"} ${c.name}`); // Αποτέλεσμα
  if (!c.pass) failures++; // Μέτρηση
} // Τέλος του βρόχου

const realAfter = fs.existsSync(REAL_BOOKINGS) ? fs.readFileSync(REAL_BOOKINGS, "utf8") : null; // Το πραγματικό αρχείο μετά
const realUntouched = realAfter === realBefore; // Δεν πρέπει να άλλαξε
console.log(`\n  ${realUntouched ? "✓" : "✗"} Το data/bookings.json δεν άλλαξε από τα τεστ`); // Αποτέλεσμα
if (!realUntouched) failures++; // Μέτρηση

fs.rmSync(tmpDir, { recursive: true, force: true }); // Σβήνει τον προσωρινό φάκελο
console.log(`\nΣύνολο: ερωτήσεις ${questionsPassed}/${questions.length} | αποτυχίες συνολικά: ${failures}`); // Τελικό αποτέλεσμα
process.exitCode = failures === 0 ? 0 : 1; // Κωδικός εξόδου για αυτοματισμούς
