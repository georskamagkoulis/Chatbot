// options.js — quick replies: κουμπιά που φτιάχνει ο ΚΩΔΙΚΑΣ από τα αποτελέσματα των tools (όχι το μοντέλο).
// Κάθε επιλογή είναι { label, value }: το label φαίνεται στο κουμπί, το value στέλνεται ως κανονικό μήνυμα όταν πατηθεί.

import { toMinutes } from "./tools.js"; // "19:30" → λεπτά, για να βρούμε τις κοντινότερες ώρες

const MAX_TIME_OPTIONS = 6; // Το πολύ 6 κουμπιά με ώρες
const TAKEN_ERROR = "Η ώρα είναι ήδη κλεισμένη"; // Το σφάλμα του createBooking για πιασμένη ώρα

export const MORE_TIMES_LABEL = "Περισσότερες ώρες"; // Το κουμπί για όλες τις ώρες
export const CONFIRM_OPTIONS = [ // Τα κουμπιά της επιβεβαίωσης
  { label: "Ναι, κλείσε το", value: "Ναι, κλείσε το" }, // Το «ναι» στέλνεται ως κανονικό μήνυμα και το μοντέλο καλεί createBooking
  { label: "Άλλη ώρα", value: "Θέλω άλλη ώρα" }, // Το μοντέλο ρωτά ποια ώρα
]; // Τέλος των κουμπιών

function toDayMonth(isoDate) { // "2026-12-16" → "16/12"
  const [, m, d] = String(isoDate).split("-"); // Μήνας και ημέρα
  return `${d}/${m}`; // Ελληνική μορφή
} // Τέλος της toDayMonth

export function nearestSlots(slots, requestedTime, count = MAX_TIME_OPTIONS) { // Οι count ελεύθερες ώρες που απέχουν λιγότερο από τη ζητούμενη, σε χρονική σειρά
  const target = toMinutes(requestedTime); // Η ζητούμενη ώρα σε λεπτά
  if (target === null) return slots.slice(0, count); // Χωρίς έγκυρη ώρα: απλώς οι πρώτες
  const distance = (time) => Math.abs(toMinutes(time) - target); // Πόσα λεπτά απέχει μια ώρα
  return [...slots] // Αντίγραφο, για να μην αλλάξει η αρχική λίστα
    .sort((a, b) => distance(a) - distance(b) || toMinutes(a) - toMinutes(b)) // Οι πιο κοντινές πρώτες· σε ισοπαλία η νωρίτερη
    .slice(0, count) // Οι count πρώτες
    .sort((a, b) => toMinutes(a) - toMinutes(b)); // Ξανά σε χρονική σειρά, για να διαβάζονται εύκολα
} // Τέλος της nearestSlots

export function timeOptions(slots, requestedTime, date) { // Κουμπιά με τις κοντινές ώρες και, αν υπάρχουν κι άλλες, «Περισσότερες ώρες»
  const options = nearestSlots(slots, requestedTime).map((time) => ({ label: time, value: `Στις ${time}` })); // Π.χ. { label: "19:30", value: "Στις 19:30" }
  if (slots.length > options.length) { // Υπάρχουν κι άλλες ελεύθερες ώρες
    options.push({ label: MORE_TIMES_LABEL, value: `Δείξτε μου όλες τις ελεύθερες ώρες για ${toDayMonth(date)}` }); // Το μοντέλο θα καλέσει getAvailableSlots χωρίς ώρα
  } // Τέλος του ελέγχου
  return options; // Τα κουμπιά
} // Τέλος της timeOptions

function isTaken(event) { // Βρέθηκε η ζητούμενη ώρα πιασμένη σε αυτό το tool call;
  if (event.name === "getAvailableSlots") return event.result.requested?.status === "κλεισμένη"; // Από τον έλεγχο διαθεσιμότητας
  if (event.name === "createBooking") return event.result.error === TAKEN_ERROR; // Από την ίδια την κράτηση
  return false; // Τα άλλα tools δεν έχουν σχέση
} // Τέλος της isTaken

export function isConfirmationQuestion(reply) { // Είναι η απάντηση η ερώτηση επιβεβαίωσης του prompt («Να κλείσω … στις ΩΩ:ΛΛ, στο όνομα …;»);
  return /να κλεισω [^;]+ στισ \d{1,2}:\d{2}[^;]*;/s.test(simplify(reply)); // Οπουδήποτε στην απάντηση (μπορεί να προηγείται «Η ώρα είναι ελεύθερη.»), χωρίς τόνους/κεφαλαία
} // Τέλος της isConfirmationQuestion

function simplify(text) { // Πεζά, χωρίς τόνους, ς → σ, χωρίς κενά στις άκρες
  return String(text ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ς/g, "σ").trim(); // «Να κλείσω» → «να κλεισω»
} // Τέλος της simplify

const BOOKING_WORDS = /(ραντεβου|κρατηση|κλεισω|κλεισε|κλεισετε|κλεισουμε|rantevou|rantevu|kratisi|kleisw|kleiso|kleise)/; // Ο πελάτης θέλει να κλείσει ραντεβού (όχι «κλειστά»)

export function serviceOptions(business) { // Ένα κουμπί ανά υπηρεσία: «Κούρεμα · 12€» → στέλνει «Κούρεμα»
  return business.services.map((s) => ({ label: `${s.name} · ${s.price}€`, value: s.name })); // Από το business.json
} // Τέλος της serviceOptions

function mentionsService(text, business) { // Ανέφερε ο πελάτης κάποια υπηρεσία (όνομα ή alias) σε αυτό το μήνυμα;
  const said = ` ${simplify(text).replace(/[^\p{L}\p{N}+ ]+/gu, " ")} `; // Καθαρό κείμενο με κενά στις άκρες, για σύγκριση ολόκληρων λέξεων
  return business.services.some((s) => [s.name, ...(s.aliases ?? [])].some((name) => said.includes(` ${simplify(name)} `))); // Π.χ. « κουρεμα »
} // Τέλος της mentionsService

function needsService(booking, reply, context) { // Λείπει η υπηρεσία και τη χρειαζόμαστε τώρα;
  if (!context.business || booking.service) return false; // Χωρίς στοιχεία επιχείρησης ή με γνωστή υπηρεσία: όχι
  if (mentionsService(context.userText ?? "", context.business)) return false; // Μόλις την είπε (ίσως το μοντέλο δεν πρόλαβε να τη σημειώσει)
  const asksService = simplify(reply).includes("υπηρεσι"); // Το bot ρωτά «ποια υπηρεσία»
  const wantsBooking = BOOKING_WORDS.test(simplify(context.userText ?? "")); // Ο πελάτης ζήτησε ραντεβού
  return asksService || wantsBooking; // Σε κάθε περίπτωση, τα κουμπιά βοηθούν να διαλέξει
} // Τέλος της needsService

export function buildOptions(events, booking, reply = "", context = {}) { // events: [{ name, args, result }] του γύρου· booking: η μνήμη· reply: η απάντηση· context: { business, userText }
  if (events.some((e) => e.name === "createBooking" && e.result.ok)) return []; // Η κράτηση έγινε: κανένα κουμπί
  const timeOrConfirm = buildTimeOrConfirmOptions(events, booking, reply); // Ώρες ή επιβεβαίωση, αν ταιριάζουν
  if (timeOrConfirm.length > 0) return timeOrConfirm; // Αυτά έχουν προτεραιότητα
  if (events.some((e) => e.name === "getAvailableSlots" && !e.result.error && !e.result.requested)) return []; // Η απάντηση είναι η λίστα ωρών: ο πελάτης διαλέγει ώρα, όχι υπηρεσία
  return needsService(booking, reply, context) ? serviceOptions(context.business) : []; // Αλλιώς, αν λείπει η υπηρεσία, κουμπιά υπηρεσιών
} // Τέλος της buildOptions

function buildTimeOrConfirmOptions(events, booking, reply) { // Κουμπιά ωρών (κλεισμένη ώρα) ή επιβεβαίωσης

  for (let i = events.length - 1; i >= 0; i--) { // Από το τελευταίο tool προς τα πίσω: μετράει η πιο πρόσφατη κατάσταση
    const { name, args, result } = events[i]; // Το tool call

    if (isTaken(events[i])) { // Η ώρα είναι πιασμένη: κουμπιά με κοντινές ελεύθερες ώρες
      const slots = name === "getAvailableSlots" ? result.slots : result.availableSlots; // Οι ελεύθερες ώρες της μέρας
      const requested = result.requested?.time ?? args?.time; // Η ώρα που ζήτησε ο πελάτης
      return timeOptions(slots ?? [], requested, result.date ?? args?.date); // Έως 6 + «Περισσότερες ώρες»
    } // Τέλος του ελέγχου

    if (name === "getAvailableSlots" && result.requested?.status === "ελεύθερη") { // Η ώρα είναι ελεύθερη: είμαστε στην επιβεβαίωση
      const ready = booking.name && booking.service && booking.date; // Η ώρα έρχεται από το requested· τα υπόλοιπα πρέπει να είναι γνωστά
      return ready || isConfirmationQuestion(reply) ? CONFIRM_OPTIONS : []; // Αν λείπει κάτι, το μοντέλο θα ρωτήσει αυτό, όχι επιβεβαίωση
    } // Τέλος του ελέγχου
  } // Τέλος του βρόχου
  return isConfirmationQuestion(reply) ? CONFIRM_OPTIONS : []; // Επιβεβαίωση χωρίς νέο έλεγχο σε αυτόν τον γύρο (π.χ. μετά από «Στις 19:30»)
} // Τέλος της buildTimeOrConfirmOptions
