// tools.js — τα εργαλεία (tools) που μπορεί να καλέσει το μοντέλο, μαζί με όλους τους ελέγχους στον κώδικα

import fs from "node:fs"; // Για ανάγνωση του business.json
import { config } from "./config.js"; // Διαδρομές αρχείων και ζώνη ώρας
import { logError } from "./log.js"; // Ασφαλές log σφαλμάτων
import * as db from "./db.js"; // Οι κρατήσεις στη βάση PostgreSQL (όλες οι συναρτήσεις της είναι async)

const MAX_DAYS_AHEAD = 14; // Κρατήσεις μόνο μέσα στις επόμενες 14 μέρες (σήμερα έως σήμερα + 13)
const MAX_BOOKINGS_PER_SESSION = 2; // Το πολύ 2 επερχόμενα επιβεβαιωμένα ραντεβού ανά συζήτηση (κατά της «δέσμευσης» όλων των ωρών από έναν)
const MAX_NAME_LENGTH = 60; // Μέγιστο μήκος ονόματος
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}]/u; // Χαρακτήρες ελέγχου (\n, \t, \u0000…) και αόρατοι χαρακτήρες μορφοποίησης (π.χ. αντιστροφή κατεύθυνσης κειμένου)

export const DAY_NAMES =["Κυριακή", "Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο"]; // Με τη σειρά του getUTCDay() (0 = Κυριακή)

// ---------- Ορισμοί tools για το API ----------

export const TOOL_DEFINITIONS = [ // Στέλνονται στο πεδίο "tools" του αιτήματος
  { // Πόσες ώρες είναι ελεύθερες
    type: "function", // Είδος: συνάρτηση
    function: { // Περιγραφή
      name: "getAvailableSlots", // Όνομα
      description: "Επιστρέφει τις ελεύθερες ώρες μιας ημερομηνίας. Αν δοθεί και time, το requested.status λέει αν αυτή η ώρα είναι ελεύθερη, κλεισμένη ή εκτός ωραρίου.", // Τι κάνει
      parameters: { // JSON Schema των ορισμάτων
        type: "object", // Τα ορίσματα είναι αντικείμενο
        properties: { // Τα πεδία
          date: { type: "string", description: "Ημερομηνία YYYY-MM-DD" }, // Η ημερομηνία
          time: { type: "string", description: "Προαιρετικό: η ώρα που ζήτησε ο πελάτης, HH:MM" }, // Η ώρα, αν την είπε
        }, // Τέλος των πεδίων
        required: ["date"], // Μόνο η ημερομηνία είναι υποχρεωτική
      }, // Τέλος του schema
    }, // Τέλος της περιγραφής
  }, // Τέλος του tool
  { // Καταχώρηση κράτησης
    type: "function", // Είδος: συνάρτηση
    function: { // Περιγραφή
      name: "createBooking", // Όνομα
      description: "Καταχωρεί ραντεβού, αφού ο πελάτης επιβεβαιώσει υπηρεσία, μέρα και ώρα. Επιστρέφει { ok: true, booking } ή { error }.", // Τι κάνει και πότε
      parameters: { // JSON Schema των ορισμάτων
        type: "object", // Αντικείμενο
        properties: { // Τα πεδία
          name: { type: "string", description: "Όνομα πελάτη" }, // Όνομα
          service: { type: "string", description: "Το επίσημο όνομα της υπηρεσίας από τη λίστα (όχι το alias)" }, // Υπηρεσία
          date: { type: "string", description: "Ημερομηνία YYYY-MM-DD" }, // Ημερομηνία
          time: { type: "string", description: "Η ώρα που ζήτησε ο πελάτης, HH:MM. Ποτέ άλλη ώρα χωρίς να τη διαλέξει ο ίδιος." }, // Ώρα
        }, // Τέλος των πεδίων
        required: ["name", "service", "date", "time"], // Όλα υποχρεωτικά
      }, // Τέλος του schema
    }, // Τέλος της περιγραφής
  }, // Τέλος του tool
  { // Απόκλιση από το brief (εγκρίθηκε): αποθηκεύει στη μνήμη ό,τι είπε ο πελάτης, ώστε να μη χαθεί όταν κοπεί το ιστορικό
    type: "function", // Είδος: συνάρτηση
    function: { // Περιγραφή
      name: "saveBookingDetails", // Όνομα
      description: "Σημειώνει στη μνήμη της συζήτησης στοιχεία που είπε ρητά ο πελάτης. ΔΕΝ κλείνει ραντεβού και δεν το λες στον πελάτη ως κράτηση.", // Τι κάνει
      parameters: { // JSON Schema των ορισμάτων
        type: "object", // Αντικείμενο
        properties: { // Όλα προαιρετικά: στέλνονται μόνο όσα είπε ο πελάτης
          name: { type: "string", description: "Όνομα πελάτη" }, // Όνομα
          service: { type: "string", description: "Υπηρεσία, ακριβώς όπως στη λίστα" }, // Υπηρεσία
          date: { type: "string", description: "Ημερομηνία YYYY-MM-DD" }, // Ημερομηνία
          time: { type: "string", description: "Ώρα HH:MM" }, // Ώρα
        }, // Τέλος των πεδίων
      }, // Τέλος του schema
    }, // Τέλος της περιγραφής
  }, // Τέλος του tool
]; // Τέλος των ορισμών

// ---------- Ημερομηνίες και ώρες στη ζώνη ώρας του .env ----------

function pad(n) { // 5 → "05"
  return String(n).padStart(2, "0"); // Πάντα δύο ψηφία
} // Τέλος της pad

export function nowParts() { // Η τρέχουσα ημερομηνία και ώρα στη ζώνη ώρας του .env (όχι του υπολογιστή)
  const parts = new Intl.DateTimeFormat("en-CA", { // Μορφοποιητής που δίνει τα κομμάτια χωριστά
    timeZone: config.timezone, // Π.χ. Europe/Athens
    year: "numeric", month: "2-digit", day: "2-digit", // Η ημερομηνία
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", // Η ώρα σε 24ωρη μορφή
  }).formatToParts(new Date()); // Σπάει την τωρινή στιγμή σε κομμάτια
  const get = (type) => parts.find((p) => p.type === type).value; // Βρίσκει ένα κομμάτι με το όνομά του
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) }; // "YYYY-MM-DD" και λεπτά από τα μεσάνυχτα
} // Τέλος της nowParts

export function dayName(dateText) { // Η μέρα της εβδομάδας για μια ημερομηνία "YYYY-MM-DD"
  const [y, m, d] = dateText.split("-").map(Number); // Έτος, μήνας, ημέρα
  return DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; // Σε UTC, ώστε να μην επηρεάζει η ζώνη ώρας του υπολογιστή
} // Τέλος της dayName

export function todayString() { // Η σημερινή μέρα για το prompt, π.χ. "Σάββατο 12/12/2026 (2026-12-12), ώρα 14:05"
  const now = nowParts(); // Η τρέχουσα στιγμή
  const [y, m, d] = now.date.split("-"); // Τα κομμάτια της ημερομηνίας
  return `${dayName(now.date)} ${d}/${m}/${y} (${now.date}), ώρα ${toTimeText(now.minutes)}`; // Ημέρα, ημερομηνία με δύο μορφές και ώρα
} // Τέλος της todayString

export function addDays(isoDate, days) { // "2026-12-12" + 3 → "2026-12-15"
  const [y, m, d] = isoDate.split("-").map(Number); // Κομμάτια
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10); // Σε UTC, ώστε να μη μπλέκει η ζώνη ώρας
} // Τέλος της addDays

// ---------- Ετικέτες ημερομηνιών για τον πελάτη: τις φτιάχνει ΜΟΝΟ ο κώδικας ----------

export function dateLabel(isoDate) { // "2026-12-16" → "Τετάρτη 16/12" (με έτος μόνο αν δεν είναι το φετινό)
  const [y, m, d] = isoDate.split("-"); // Κομμάτια
  const year = y === nowParts().date.slice(0, 4) ? "" : `/${y}`; // Π.χ. "Πέμπτη 09/12/2027"
  return `${dayName(isoDate)} ${d}/${m}${year}`; // Η ετικέτα
} // Τέλος της dateLabel

export function onDateLabel(isoDate) { // "2026-12-14" → "τη Δευτέρα 14/12" (με το σωστό άρθρο, για μέσα σε πρόταση)
  const day = dayName(isoDate); // Η μέρα
  const article = day === "Σάββατο" ? "το" : day === "Δευτέρα" ? "τη" : "την"; // Το Σάββατο· τη Δευτέρα (δ)· την Τρίτη, την Τετάρτη κ.λπ.
  return `${article} ${dateLabel(isoDate)}`; // Π.χ. "την Τετάρτη 16/12"
} // Τέλος της onDateLabel

function capitalize(text) { // "τη Δευτέρα" → "Τη Δευτέρα"
  return text.charAt(0).toUpperCase() + text.slice(1); // Κεφαλαίο το πρώτο γράμμα
} // Τέλος της capitalize

export function upcomingDays(business, count = 14) { // Έτοιμο ημερολόγιο για το prompt, ώστε το μοντέλο να ΜΗΝ υπολογίζει μόνο του ημερομηνίες
  const today = nowParts().date; // Σήμερα στη ζώνη ώρας του .env
  const lines = []; // Μία γραμμή ανά μέρα
  for (let i = 0; i < count; i++) { // Από σήμερα και για count μέρες
    const date = addDays(today, i); // Η ημερομηνία
    const day = dayName(date); // Η μέρα της εβδομάδας
    const [, m, d] = date.split("-"); // Μήνας και ημέρα για την ανθρώπινη μορφή
    const label = ["σήμερα", "αύριο", "μεθαύριο", "παραμεθαύριο"][i] ?? null; // Ετικέτα για τις 4 πρώτες μέρες, ώστε το μοντέλο να μη μετράει μόνο του
    const status = business.hours.closedDays.includes(day) ? "ΚΛΕΙΣΤΑ" : "ανοιχτά"; // Ανοιχτά ή κλειστά
    lines.push(`- ${day} ${d}/${m} = ${date}${label ? ` (${label})` : ""}, ${status}`); // Π.χ. "- Τρίτη 15/12 = 2026-12-15, ανοιχτά"
  } // Τέλος του βρόχου
  return lines.join("\n"); // Όλες οι γραμμές μαζί
} // Τέλος της upcomingDays

export function toMinutes(text) { // "HH:MM" → λεπτά από τα μεσάνυχτα, ή null αν δεν είναι έγκυρη ώρα
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? "").trim()); // Δέχεται και "9:30"
  if (!match) return null; // Λάθος μορφή
  const hours = Number(match[1]); // Ώρες
  const minutes = Number(match[2]); // Λεπτά
  if (hours > 23 || minutes > 59) return null; // Π.χ. 25:00
  return hours * 60 + minutes; // Σύνολο λεπτών
} // Τέλος της toMinutes

function toTimeText(minutes) { // 630 → "10:30"
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`; // Ώρες και λεπτά με δύο ψηφία
} // Τέλος της toTimeText

export function isRealDate(text) { // Ελέγχει μορφή YYYY-MM-DD και ότι η μέρα υπάρχει (όχι 2026-02-30)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false; // Λάθος μορφή
  const [y, m, d] = text.split("-").map(Number); // Τα κομμάτια
  const date = new Date(Date.UTC(y, m - 1, d)); // Αν η μέρα δεν υπάρχει, «γλιστράει» στον επόμενο μήνα
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d; // Ίδια κομμάτια = υπαρκτή μέρα
} // Τέλος της isRealDate

export function slotTimes(business) { // Όλες οι ώρες έναρξης ραντεβού, από το ωράριο και το slotMinutes
  const open = toMinutes(business.hours.open); // Άνοιγμα σε λεπτά
  const close = toMinutes(business.hours.close); // Κλείσιμο σε λεπτά
  const times = []; // Οι ώρες
  for (let t = open; t + business.slotMinutes <= close; t += business.slotMinutes) { // Κάθε slot που τελειώνει μέχρι το κλείσιμο
    times.push(toTimeText(t)); // Π.χ. "10:00", "10:30", ..., "20:30"
  } // Τέλος του βρόχου
  return times; // Ο πίνακας με τις ώρες
} // Τέλος της slotTimes

// ---------- Αρχεία ----------

export function loadBusiness() { // Διαβάζει το business.json κάθε φορά, ώστε μια αλλαγή εκεί να ισχύει χωρίς αλλαγή κώδικα
  return JSON.parse(fs.readFileSync(config.businessFile, "utf8")); // Κείμενο → αντικείμενο
} // Τέλος της loadBusiness

// ---------- Κοινοί έλεγχοι ----------

function checkDate(date, business, context) { // Έγκυρη, ίδια μέρα με αυτή που είπε ο πελάτης, όχι παρελθόν, όχι κλειστή· επιστρέφει αντικείμενο σφάλματος ή null
  if (typeof date !== "string" || !isRealDate(date.trim())) return { error: `Μη έγκυρη ημερομηνία "${date}". Χρειάζεται μορφή YYYY-MM-DD.` }; // Μορφή και ύπαρξη
  const dayError = checkMentionedDay(date, context); // Ταιριάζει με την ημέρα που ανέφερε ο πελάτης σε αυτό το μήνυμα;
  if (dayError) return dayError; // Όχι: το μοντέλο έκανε λάθος υπολογισμό
  const label = dateLabel(date); // Η ετικέτα για τον πελάτη, π.χ. "Δευτέρα 14/12"
  if (date < nowParts().date) return { error: `Η ημερομηνία ${date} έχει περάσει.`, date, dateLabel: label, customerText: `Η ${label} έχει περάσει.` }; // Οι "YYYY-MM-DD" συγκρίνονται σωστά ως κείμενο
  const lastDay = addDays(nowParts().date, MAX_DAYS_AHEAD - 1); // Η τελευταία μέρα που δεχόμαστε (σήμερα + 13 = οι 14 μέρες του ημερολογίου)
  if (date > lastDay) { // Πολύ μακριά
    return { error: `Η ${date} είναι πέρα από τις ${MAX_DAYS_AHEAD} μέρες.`, date, dateLabel: label, customerText: `Ραντεβού κλείνουμε έως ${MAX_DAYS_AHEAD} μέρες μπροστά, δηλαδή έως ${onDateLabel(lastDay)}.` }; // Με ετικέτα από τον κώδικα
  } // Τέλος του ελέγχου
  if (business.hours.closedDays.includes(dayName(date))) { // Κλειστή μέρα
    return { error: `Είμαστε κλειστά ${onDateLabel(date)} (${date}).`, date, dateLabel: label, customerText: `${capitalize(onDateLabel(date))} είμαστε κλειστά.` }; // Π.χ. "Τη Δευτέρα 14/12 είμαστε κλειστά."
  } // Τέλος του ελέγχου
  return null; // Όλα καλά
} // Τέλος της checkDate

function checkMentionedDay(date, context) { // Αν ο πελάτης ανέφερε ημέρα (π.χ. «τεταρτη»), η ημερομηνία του μοντέλου πρέπει να πέφτει σε αυτή την ημέρα
  const hints = context?.dateHints ?? []; // Τι βρήκε η resolveRelativeDates στο μήνυμα του πελάτη (κενό = καμία δέσμευση)
  if (hints.length === 0 || hints.some((h) => h.day === dayName(date))) return null; // Καμία ημέρα ή ταιριάζει
  const said = hints.map((h) => `«${h.word}» = ${dateLabel(h.date)} (${h.date})`).join(", "); // Τι είπε ο πελάτης και τι σημαίνει
  return { // Σφάλμα: το μοντέλο ξαναδοκιμάζει με τη σωστή ημερομηνία
    error: `Λάθος ημερομηνία: η ${date} είναι ${dateLabel(date)}, αλλά ο πελάτης είπε ${said}. Ξανακάλεσε το εργαλείο με date ${hints[0].date}.`, // Εξήγηση
    expectedDate: hints[0].date, // Η σωστή ημερομηνία
    expectedDateLabel: dateLabel(hints[0].date), // Και η ετικέτα της
  }; // Τέλος του σφάλματος
} // Τέλος της checkMentionedDay

function simplifyName(text) { // Για σύγκριση ονομάτων: πεζά, χωρίς τόνους, ς → σ, ένα κενό ανάμεσα στις λέξεις
  return String(text ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ς/g, "σ").replace(/\s+/g, " ").trim(); // «Ανδρικό  Κούρεμα» → «ανδρικο κουρεμα»
} // Τέλος της simplifyName

function findService(service, business) { // Βρίσκει την υπηρεσία από το όνομά της ή από κάποιο alias της
  const wanted = simplifyName(service); // Αυτό που έστειλε το μοντέλο, καθαρισμένο
  return business.services.find((s) => // Ψάχνει την πρώτη υπηρεσία που ταιριάζει
    [s.name, ...(s.aliases ?? [])].some((name) => simplifyName(name) === wanted) // Το επίσημο όνομα ή κάποιο alias
  ) ?? null; // Η υπηρεσία ή null
} // Τέλος της findService

async function freeSlots(date, business) { // Οι ελεύθερες ώρες μιας μέρας (χωρίς τις πιασμένες και όσες πέρασαν σήμερα)
  const taken = await db.getBookedTimes(date); // Οι πιασμένες ώρες, φρέσκες από τη βάση
  const now = nowParts(); // Η τρέχουσα στιγμή
  return slotTimes(business) // Όλες οι ώρες του ωραρίου
    .filter((time) => !taken.includes(time)) // Χωρίς τις πιασμένες
    .filter((time) => date !== now.date || toMinutes(time) > now.minutes); // Σήμερα: μόνο όσες δεν έχουν περάσει
} // Τέλος της freeSlots

const TAKEN_MESSAGE = "Η ώρα είναι κλεισμένη. Διαλέξτε άλλη:"; // Το ακριβές κείμενο προς τον πελάτη όταν η ώρα είναι πιασμένη

function takenReply(slots) { // Το έτοιμο μήνυμα για τον πελάτη: το κείμενο και από κάτω οι ελεύθερες ώρες σε 2 στήλες
  return `${TAKEN_MESSAGE}\n${twoColumns(slots)}`; // Το φτιάχνει ο κώδικας, ώστε να βγαίνει πάντα ίδιο
} // Τέλος της takenReply

function slotsReply(date, slots) { // Το έτοιμο μήνυμα όταν ο πελάτης ζητά τις ελεύθερες ώρες μιας μέρας
  if (slots.length === 0) return `Δεν υπάρχουν ελεύθερες ώρες ${onDateLabel(date)}. Θέλετε να δούμε άλλη μέρα;`; // Γεμάτη μέρα
  return `Ελεύθερες ώρες ${onDateLabel(date)}:\n${twoColumns(slots)}\nΠοια ώρα σας βολεύει;`; // Π.χ. «Ελεύθερες ώρες την Τετάρτη 16/12:» και οι ώρες σε 2 στήλες
} // Τέλος της slotsReply

export function twoColumns(slots) { // Οι ώρες σε 2 στήλες, έτοιμες για τον πελάτη: "10:00   10:30\n11:00   11:30"
  const rows = []; // Οι γραμμές
  for (let i = 0; i < slots.length; i += 2) { // Δύο ώρες ανά γραμμή
    rows.push(slots[i + 1] ? `${slots[i]}   ${slots[i + 1]}` : slots[i]); // Αν περισσεύει μία, μπαίνει μόνη της
  } // Τέλος του βρόχου
  return rows.join("\n"); // Οι γραμμές χωρισμένες με αλλαγή γραμμής
} // Τέλος της twoColumns

// ---------- Τα tools ----------

function requestedStatus(time, slots, business) { // Η κατάσταση της ώρας που ζήτησε ο πελάτης: την αποφασίζει ο ΚΩΔΙΚΑΣ, όχι το μοντέλο
  const minutes = toMinutes(time); // Η ώρα σε λεπτά
  if (minutes === null) return { time, status: "μη έγκυρη ώρα" }; // Π.χ. "25:00"
  const timeText = toTimeText(minutes); // Κανονική μορφή ("9:30" → "09:30")
  if (!slotTimes(business).includes(timeText)) return { time: timeText, status: "εκτός ωραρίου" }; // Όχι ώρα ραντεβού
  return { time: timeText, status: slots.includes(timeText) ? "ελεύθερη" : "κλεισμένη" }; // Ώρα του ωραρίου: ελεύθερη ή πιασμένη (ή πέρασε σήμερα)
} // Τέλος της requestedStatus

async function getAvailableSlots({ date, time }, context) { // Οι ελεύθερες ώρες μιας μέρας (και, προαιρετικά, η κατάσταση μιας ώρας)
  const business = loadBusiness(); // Φρέσκα στοιχεία επιχείρησης
  const dateError = checkDate(date, business, context); // Έλεγχος ημερομηνίας
  if (dateError) return dateError; // Σφάλμα ως αποτέλεσμα (με έτοιμο customerText, αν αφορά τον πελάτη)
  const slots = await freeSlots(date, business); // Οι ελεύθερες ώρες, με φρέσκα δεδομένα
  const result = { date, day: dayName(date), dateLabel: dateLabel(date), slots, slotsTable: twoColumns(slots) }; // Η μέρα, η ετικέτα για τον πελάτη, οι ώρες, και οι ίδιες σε 2 στήλες
  if (time !== undefined && time !== null && String(time).trim() !== "") result.requested = requestedStatus(time, slots, business); // Μόνο αν δόθηκε ώρα
  if (result.requested?.status === "κλεισμένη") result.replyToCustomer = takenReply(slots); // Έτοιμη απάντηση για τον πελάτη
  if (!result.requested) result.replyToCustomer = slotsReply(date, slots); // Ζήτησε ελεύθερες ώρες: η λίστα σε 2 στήλες, από τον κώδικα
  return result; // Το αποτέλεσμα
} // Τέλος της getAvailableSlots

function checkName(name) { // Όνομα πελάτη: μη κενό, έως 60 χαρακτήρες, χωρίς χαρακτήρες ελέγχου· μήνυμα σφάλματος ή null
  if (typeof name !== "string" || name.trim() === "") return "Λείπει το όνομα του πελάτη."; // Κενό
  if (INVISIBLE_CHARS.test(name)) return "Το όνομα περιέχει μη επιτρεπτούς χαρακτήρες. Ζήτησε από τον πελάτη να το γράψει ξανά με απλά γράμματα."; // Π.χ. \n, \u0000, αόρατοι χαρακτήρες κατεύθυνσης
  if ([...name.trim()].length > MAX_NAME_LENGTH) return `Το όνομα είναι πολύ μεγάλο (έως ${MAX_NAME_LENGTH} χαρακτήρες). Ζήτησε από τον πελάτη ένα πιο σύντομο.`; // Μετράμε χαρακτήρες, όχι bytes
  return null; // Όλα καλά
} // Τέλος της checkName

async function createBooking({ name, service, date, time }, context) { // Ελέγχει και καταχωρεί μια κράτηση
  const business = loadBusiness(); // Φρέσκα στοιχεία επιχείρησης
  const nameError = checkName(name); // Όνομα
  if (nameError) return { error: nameError }; // Σφάλμα ως αποτέλεσμα

  const found = findService(service, business); // Η υπηρεσία υπάρχει;
  if (!found) return { error: `Άγνωστη υπηρεσία "${service}". Υπάρχουν: ${business.services.map((s) => s.name).join(", ")}.` }; // Όχι

  const dateError = checkDate(date, business, context); // Έγκυρη, σωστή ημέρα, όχι παρελθόν, όχι κλειστή μέρα
  if (dateError) return dateError; // Σφάλμα ως αποτέλεσμα

  const minutes = toMinutes(time); // Η ώρα σε λεπτά
  if (minutes === null) return { error: `Μη έγκυρη ώρα "${time}". Χρειάζεται μορφή HH:MM.` }; // Λάθος μορφή
  const timeText = toTimeText(minutes); // Κανονική μορφή ("9:30" → "09:30")
  if (!slotTimes(business).includes(timeText)) { // Η ώρα πρέπει να είναι μία από τις ώρες του ωραρίου
    return { error: `Η ώρα ${timeText} δεν είναι ώρα ραντεβού. Ωράριο ${business.hours.open}–${business.hours.close}, ανά ${business.slotMinutes} λεπτά.` }; // Εκτός ωραρίου ή εκτός βήματος
  } // Τέλος του ελέγχου
  const now = nowParts(); // Η τρέχουσα στιγμή
  if (date === now.date && minutes <= now.minutes) return { error: `Η ώρα ${timeText} σήμερα έχει ήδη περάσει.` }; // Παρελθόν μέσα στη σημερινή μέρα

  // Καμία προηγούμενη ανάγνωση «είναι ελεύθερη;»: δοκιμάζουμε απευθείας την εγγραφή και η βάση αρνείται αν η ώρα έχει ενεργή κράτηση
  // (ευρετήριο uniq_active_slot). Έτσι η διαθεσιμότητα ελέγχεται ΠΑΝΤΑ τη στιγμή της εγγραφής, ακόμα και αν γράφουν δύο προγράμματα μαζί.
  const booking = { time: timeText, name: name.trim(), service: found.name }; // Η νέα κράτηση
  const nowTime = `${String(Math.floor(now.minutes / 60)).padStart(2, "0")}:${String(now.minutes % 60).padStart(2, "0")}`; // Π.χ. "09:05"
  const saved = await db.createBooking({ date, ...booking, sessionId: context?.sessionId ?? null, maxPerSession: MAX_BOOKINGS_PER_SESSION, now: { date: now.date, time: nowTime } }); // Όριο και INSERT σε μία συναλλαγή
  if (saved.limit) { // Η συζήτηση έχει ήδη 2 επερχόμενα ραντεβού (όσα πέρασαν δεν μετράνε)
    return { error: `Όριο ${MAX_BOOKINGS_PER_SESSION} ενεργών κρατήσεων ανά συζήτηση.`, customerText: `Από εδώ μπορείτε να έχετε έως ${MAX_BOOKINGS_PER_SESSION} ενεργά ραντεβού. Για περισσότερα, καλέστε μας στο ${business.phone}.` }; // Έτοιμο κείμενο για τον πελάτη
  } // Τέλος του ελέγχου
  if (saved.taken) { // Πιασμένη: ΔΕΝ κλείνουμε άλλη ώρα, δίνουμε τις ελεύθερες για να διαλέξει ο πελάτης
    const slots = await freeSlots(date, business); // Οι ελεύθερες ώρες της ίδιας μέρας
    return { error: "Η ώρα είναι ήδη κλεισμένη", availableSlots: slots, slotsTable: twoColumns(slots), replyToCustomer: takenReply(slots) }; // Το σφάλμα, οι εναλλακτικές και η έτοιμη απάντηση
  } // Τέλος του ελέγχου
  return { ok: true, booking: { id: saved.id, date, ...booking }, dateLabel: dateLabel(date) }; // Επιτυχία, με τον αριθμό κράτησης και την ετικέτα για τον πελάτη
} // Τέλος της createBooking

function saveBookingDetails(args, context) { // Δεν γράφει τίποτα στον δίσκο: το bot.js περνάει τα στοιχεία στη μνήμη της συζήτησης
  if (typeof args.date === "string" && isRealDate(args.date.trim())) { // Αν σημειώνει ημερομηνία, να είναι η σωστή ημέρα
    const dayError = checkMentionedDay(args.date.trim(), context); // Ίδιος έλεγχος με τα άλλα tools
    if (dayError) return dayError; // Λάθος ημερομηνία δεν μπαίνει στη μνήμη
  } // Τέλος του ελέγχου
  const saved = {}; // Ό,τι αποθηκεύτηκε
  for (const field of ["name", "service", "date", "time"]) { // Τα γνωστά πεδία
    if (typeof args[field] === "string" && args[field].trim() !== "") saved[field] = args[field].trim(); // Μόνο μη κενά κείμενα
  } // Τέλος του βρόχου
  return { // Χωρίς "ok: true", για να μη μπερδεύεται το μοντέλο με την επιτυχία του createBooking
    saved, // Τι κρατήθηκε στη μνήμη
    bookingCreated: false, // Ρητά: δεν έγινε κράτηση
    note: "Τα στοιχεία σημειώθηκαν. ΔΕΝ έγινε κράτηση. Ραντεβού κλείνει μόνο το createBooking.", // Υπενθύμιση για το μοντέλο
  }; // Τέλος του αποτελέσματος
} // Τέλος της saveBookingDetails

const TOOLS = { getAvailableSlots, createBooking, saveBookingDetails }; // Η ΜΟΝΗ λίστα συναρτήσεων που μπορούν να τρέξουν

export function parseArguments(rawArgs) { // Τα ορίσματα έρχονται από το API ως κείμενο JSON· επιστρέφει αντικείμενο ή null
  try { // Το JSON μπορεί να είναι χαλασμένο
    const args = JSON.parse(rawArgs || "{}"); // Κείμενο → αντικείμενο (κενό → {})
    return args && typeof args === "object" && !Array.isArray(args) ? args : null; // Δεχόμαστε μόνο αντικείμενο
  } catch { // Χαλασμένο JSON
    return null; // Το runTool θα επιστρέψει σφάλμα
  } // Τέλος του try/catch
} // Τέλος της parseArguments

export async function runTool(name, args, context = {}) { // Τρέχει ένα tool από τη λίστα μας και επιστρέφει πάντα αντικείμενο· context.dateHints = οι ημέρες που ανέφερε ο πελάτης
  let result; // Το αποτέλεσμα
  if (!Object.hasOwn(TOOLS, name)) { // Μόνο δικά μας ονόματα (ποτέ eval, ποτέ π.χ. "constructor")
    result = { error: `Άγνωστο εργαλείο "${name}".` }; // Άγνωστο
  } else if (args === null) { // Τα ορίσματα δεν ήταν έγκυρο JSON
    result = { error: "Τα ορίσματα δεν ήταν έγκυρο JSON αντικείμενο." }; // Το μοντέλο θα ξαναπροσπαθήσει
  } else { // Όλα καλά: τρέχει το tool
    try { // Κανένα σφάλμα δεν ρίχνει το πρόγραμμα
      result = await TOOLS[name](args, context); // Η κλήση (με await: τα tools διαβάζουν και γράφουν στη βάση)
    } catch (error) { // Π.χ. πρόβλημα στη βάση
      logError(`tool ${name}`, error); // Οι λεπτομέρειες ΜΟΝΟ στο log, σύντομες και χωρίς κλειδιά
      result = { error: "Εσωτερικό σφάλμα. Πες στον πελάτη να δοκιμάσει σε λίγο ή να μας τηλεφωνήσει." }; // Στο μοντέλο (και άρα στον πελάτη) τίποτα από τα εσωτερικά του κώδικα
    } // Τέλος του try/catch
  } // Τέλος του ελέγχου
  console.error(`[tool] ${name}(${JSON.stringify(args)}) → ${JSON.stringify(result)}`); // Στο log: όνομα, ορίσματα, αποτέλεσμα
  return result; // Επιστρέφει το αποτέλεσμα
} // Τέλος της runTool
