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
const { runTool, nowParts, dayName, loadBusiness, dateLabel, onDateLabel, DAY_NAMES } = await import("../src/tools.js"); // Tools και ημερομηνίες
const { resolveRelativeDates } = await import("../src/dates.js"); // Ημέρες → ημερομηνίες
const { trimHistory, emptyBooking } = await import("../src/memory.js"); // Το sliding window
const { buildOptions, nearestSlots, isConfirmationQuestion, CONFIRM_OPTIONS, MORE_TIMES_LABEL } = await import("../src/options.js"); // Τα quick replies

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

  // --- createBooking: ξαναελέγχει ΠΑΝΤΑ τη διαθεσιμότητα, ακόμα κι αν λίγο πριν η ώρα φαινόταν ελεύθερη ---
  check("Πριν: η 15:00 φαίνεται ελεύθερη", status("15:00") === "ελεύθερη"); // Ο πελάτης βλέπει «ελεύθερη»
  const sneaky = JSON.parse(readBookingsText()); // Στο μεταξύ, κάποιος άλλος (π.χ. άλλο κανάλι) γράφει την ίδια ώρα κατευθείαν στο αρχείο
  sneaky[openDate].push({ time: "15:00", name: "Βιαστικός", service: "Γένια" }); // Η ώρα πιάνεται
  writeBookings(sneaky); // Στον δίσκο
  check("Το createBooking βλέπει την αλλαγή και απορρίπτει", book({ time: "15:00" }).error === "Η ώρα είναι ήδη κλεισμένη"); // Δεν εμπιστεύεται το παλιό «ελεύθερη»
  check("Ο πρώτος κάτοχος της ώρας δεν πατήθηκε", JSON.parse(readBookingsText())[openDate].filter((b) => b.time === "15:00").length === 1); // Μία μόνο κράτηση στις 15:00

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
  const list = runTool("getAvailableSlots", { date: openDate }); // Ζητά ελεύθερες ώρες χωρίς συγκεκριμένη ώρα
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
  const wrongDay = runTool("getAvailableSlots", { date: notWed, time: "16:30" }, wedHints); // Το μοντέλο έστειλε Δευτέρα
  check("getAvailableSlots: λάθος ημέρα → σφάλμα με τη σωστή ημερομηνία", wrongDay.error?.startsWith("Λάθος ημερομηνία") && wrongDay.expectedDate === wed); // Σφάλμα
  writeBookings({}); // Καθαρό αρχείο για την επόμενη κράτηση
  check("createBooking: λάθος ημέρα → σφάλμα και τίποτα στο αρχείο", runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: addDays(wed, 1), time: "16:30" }, wedHints).expectedDate === wed && readBookingsText().trim() === "{}"); // Πέμπτη αντί για Τετάρτη
  check("saveBookingDetails: λάθος ημέρα → δεν μπαίνει στη μνήμη", runTool("saveBookingDetails", { date: notWed }, wedHints).saved === undefined); // Τίποτα δεν σώθηκε
  check("Σωστή ημέρα → κανονικό αποτέλεσμα με dateLabel", runTool("getAvailableSlots", { date: wed, time: "16:30" }, wedHints).dateLabel === dateLabel(wed)); // Π.χ. "Τετάρτη 16/12"
  const closedResult = runTool("getAvailableSlots", { date: closedDate }); // Κλειστή μέρα
  const expectedClosed = `${onDateLabel(closedDate).charAt(0).toUpperCase()}${onDateLabel(closedDate).slice(1)} είμαστε κλειστά.`; // Π.χ. "Τη Δευτέρα 14/12 είμαστε κλειστά."
  check(`Κλειστή μέρα → customerText «${expectedClosed}»`, closedResult.customerText === expectedClosed && closedResult.dateLabel === dateLabel(closedDate)); // Ετικέτα από τον κώδικα
  check("Επιτυχής κράτηση → dateLabel στο αποτέλεσμα", runTool("createBooking", { name: "Τεστ", service: "Κούρεμα", date: wed, time: "16:30" }, wedHints).dateLabel === dateLabel(wed)); // Π.χ. "Τετάρτη 16/12"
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
  let options = []; // Τα κουμπιά της τελευταίας απάντησης
  for (const turn of turns) ({ reply, options = [] } = await handleMessage(userId, fill(turn))); // Στέλνει τις γραμμές με τη σειρά

  const problems = checkText(reply, question); // Έλεγχος κειμένου
  if (Array.isArray(question.expectOptionLabels)) { // Έλεγχος κουμπιών: ακριβώς αυτά τα labels, με αυτή τη σειρά
    const got = options.map((o) => o.label).join(" | "); // Τι ήρθε
    const want = question.expectOptionLabels.map(fill).join(" | "); // Τι περιμέναμε (με πραγματικές ημερομηνίες)
    if (got !== want) problems.push(`κουμπιά [${got}] αντί για [${want}]`); // Διαφορά
  } // Τέλος του ελέγχου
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
  const replyA = simplify((await handleMessage(a, "Πώς με λένε και ποια υπηρεσία είπα ότι θέλω;")).reply); // Θυμάται;
  const replyB = simplify((await handleMessage(b, "Πώς με λένε;")).reply); // Ο Β δεν πρέπει να ξέρει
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
