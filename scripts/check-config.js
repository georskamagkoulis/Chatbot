// check-config.js — ελέγχει το data/business.json πριν το δει ο server (ή ένα αρχείο νέου πελάτη)
// Εκτέλεση: npm run check-config                         → ελέγχει το data/business.json
//           npm run check-config -- clients/νέος.json   → ελέγχει άλλο αρχείο
// Δεν χρειάζεται .env ούτε βάση: διαβάζει μόνο το JSON. Τυπώνει ΟΛΑ τα προβλήματα μαζί και βγαίνει με κωδικό 1 αν υπάρχει έστω ένα.

import fs from "node:fs"; // Ανάγνωση αρχείου
import path from "node:path"; // Διαδρομές
import { fileURLToPath } from "node:url"; // Για τη θέση αυτού του αρχείου

// Οι ημέρες όπως τις γράφει ο κώδικας (ίδιες με το DAY_NAMES του src/tools.js)
const DAY_NAMES = ["Κυριακή", "Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο"]; // Με τόνους, κεφαλαίο το πρώτο γράμμα
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/; // ΩΩ:ΛΛ με δύο ψηφία, 00:00 έως 23:59

const here = path.dirname(fileURLToPath(import.meta.url)); // Ο φάκελος scripts/
const file = path.resolve(process.argv[2] ?? path.join(here, "..", "data", "business.json")); // Το αρχείο που ελέγχουμε
const errors = []; // Όλα τα προβλήματα που βρέθηκαν
const err = (where, message) => errors.push(`${where}: ${message}`); // Καταγραφή με το πεδίο μπροστά

function simplify(text) { // Ίδια σύγκριση με το simplifyName του src/tools.js: πεζά, χωρίς τόνους, ς → σ, ένα κενό
  return String(text ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ς/g, "σ").replace(/\s+/g, " ").trim(); // «Ανδρικό  Κούρεμα» → «ανδρικο κουρεμα»
} // Τέλος της simplify

const isText = (v) => typeof v === "string" && v.trim() !== ""; // Μη κενό κείμενο
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); // "10:30" → 630

// ---------- 1) Ανάγνωση ----------
let business; // Το περιεχόμενο
try { // Το αρχείο υπάρχει και είναι έγκυρο JSON;
  business = JSON.parse(fs.readFileSync(file, "utf8")); // Κείμενο → αντικείμενο
} catch (error) { // Λείπει ή είναι χαλασμένο
  console.error(`✗ ${file}\n  Δεν διαβάζεται: ${error.code === "ENOENT" ? "το αρχείο δεν υπάρχει" : `δεν είναι έγκυρο JSON (${error.message})`}`); // Σαφές μήνυμα
  process.exit(1); // Δεν έχει νόημα να συνεχίσουμε
} // Τέλος του try
if (business === null || typeof business !== "object" || Array.isArray(business)) { // Π.χ. το αρχείο είναι σκέτος πίνακας
  console.error(`✗ ${file}\n  Το αρχείο πρέπει να είναι ένα αντικείμενο JSON { ... }.`); // Σαφές μήνυμα
  process.exit(1); // Τέλος
} // Τέλος του ελέγχου

// ---------- 2) Στοιχεία επιχείρησης ----------
for (const field of ["name", "address", "phone"]) { // Μπαίνουν στις απαντήσεις του bot
  if (!isText(business[field])) err(field, "υποχρεωτικό κείμενο, λείπει ή είναι κενό"); // Π.χ. "phone": ""
} // Τέλος του βρόχου

// ---------- 3) Ωράριο ----------
const hours = business.hours; // { open, close, closedDays }
if (hours === null || typeof hours !== "object") { // Λείπει όλο το ωράριο
  err("hours", 'υποχρεωτικό αντικείμενο, π.χ. { "open": "10:00", "close": "21:00", "closedDays": ["Κυριακή"] }'); // Παράδειγμα
} else { // Υπάρχει: ελέγχουμε τα μέρη του
  for (const field of ["open", "close"]) { // Άνοιγμα και κλείσιμο
    if (typeof hours[field] !== "string" || !TIME_RE.test(hours[field])) err(`hours.${field}`, `πρέπει να είναι ώρα ΩΩ:ΛΛ (π.χ. "09:00"), βρέθηκε ${JSON.stringify(hours[field])}`); // Π.χ. "9:00" ή "21.00"
  } // Τέλος του βρόχου
  if (TIME_RE.test(hours.open ?? "") && TIME_RE.test(hours.close ?? "") && toMinutes(hours.open) >= toMinutes(hours.close)) { // Και τα δύο σωστά, αλλά ανάποδα
    err("hours", `το άνοιγμα (${hours.open}) πρέπει να είναι πριν το κλείσιμο (${hours.close})`); // Π.χ. ωράριο μετά τα μεσάνυχτα δεν υποστηρίζεται
  } // Τέλος του ελέγχου
  if (!Array.isArray(hours.closedDays)) { // Πρέπει να υπάρχει, έστω κενός
    err("hours.closedDays", 'υποχρεωτικός πίνακας ημερών (κενός [] αν δεν κλείνει ποτέ), π.χ. ["Κυριακή", "Δευτέρα"]'); // Παράδειγμα
  } else { // Υπάρχει
    const seen = new Set(); // Για τις διπλές
    for (const day of hours.closedDays) { // Κάθε κλειστή ημέρα
      if (!DAY_NAMES.includes(day)) err("hours.closedDays", `άγνωστη ημέρα ${JSON.stringify(day)}· επιτρέπονται ακριβώς: ${DAY_NAMES.join(", ")}`); // Π.χ. "κυριακη" ή "Κυριακη"
      else if (seen.has(day)) err("hours.closedDays", `η ${day} υπάρχει δύο φορές`); // Διπλή
      seen.add(day); // Την κρατάμε
    } // Τέλος του βρόχου
    if (seen.size === DAY_NAMES.length) err("hours.closedDays", "όλες οι ημέρες είναι κλειστές: το bot δεν θα μπορεί να κλείσει κανένα ραντεβού"); // Λογικό λάθος
  } // Τέλος του ελέγχου
} // Τέλος του ωραρίου

// ---------- 4) Διάρκεια ραντεβού ----------
const slot = business.slotMinutes; // Π.χ. 30
if (!Number.isInteger(slot) || slot < 5 || slot > 240) { // Λογικά όρια
  err("slotMinutes", `πρέπει να είναι ακέραιος από 5 έως 240 (λεπτά), βρέθηκε ${JSON.stringify(slot)}`); // Π.χ. "30" ως κείμενο
} else if (hours && TIME_RE.test(hours.open ?? "") && TIME_RE.test(hours.close ?? "") && toMinutes(hours.open) + slot > toMinutes(hours.close)) { // Δεν χωράει ούτε ένα ραντεβού
  err("slotMinutes", `ούτε ένα ραντεβού ${slot} λεπτών δεν χωράει από ${hours.open} έως ${hours.close}`); // Λογικό λάθος
} // Τέλος του ελέγχου

// ---------- 5) Υπηρεσίες ----------
if (!Array.isArray(business.services) || business.services.length === 0) { // Χωρίς υπηρεσίες δεν γίνεται κράτηση
  err("services", "υποχρεωτικός, μη κενός πίνακας υπηρεσιών"); // Σαφές
} else { // Υπάρχουν
  const owner = new Map(); // απλοποιημένο όνομα ή alias → ποια υπηρεσία το έχει
  business.services.forEach((service, i) => { // Κάθε υπηρεσία
    const where = `services[${i}]${isText(service?.name) ? ` («${service.name}»)` : ""}`; // Π.χ. services[0] («Κούρεμα»)
    if (service === null || typeof service !== "object") return err(where, "πρέπει να είναι αντικείμενο { name, price, aliases }"); // Λάθος τύπος
    if (!isText(service.name)) err(`${where}.name`, "υποχρεωτικό κείμενο"); // Χωρίς όνομα
    if (typeof service.price !== "number" || !Number.isFinite(service.price) || service.price < 0) err(`${where}.price`, `πρέπει να είναι αριθμός ≥ 0 (χωρίς «€» και χωρίς εισαγωγικά), βρέθηκε ${JSON.stringify(service.price)}`); // Π.χ. "12€"
    if (service.aliases !== undefined && (!Array.isArray(service.aliases) || !service.aliases.every(isText))) err(`${where}.aliases`, "αν υπάρχει, πρέπει να είναι πίνακας με μη κενά κείμενα"); // Προαιρετικό
    const names = [service.name, ...(Array.isArray(service.aliases) ? service.aliases : [])].filter(isText); // Όνομα και aliases
    for (const name of names) { // Κάθε τρόπος που μπορεί να την πει ο πελάτης
      const key = simplify(name); // Όπως το συγκρίνει το bot
      const previous = owner.get(key); // Το έχει ήδη άλλη υπηρεσία ή η ίδια;
      if (previous === undefined) owner.set(key, service.name); // Πρώτη φορά
      else if (previous === service.name) err(`${where}.aliases`, `το «${name}» υπάρχει δύο φορές στην ίδια υπηρεσία (ή είναι ίδιο με το όνομά της)`); // Διπλό
      else err(`${where}.aliases`, `το «${name}» ανήκει ήδη στην υπηρεσία «${previous}»: το bot δεν θα ξέρει ποια εννοεί ο πελάτης`); // Το βασικό πρόβλημα
    } // Τέλος του βρόχου
  }); // Τέλος των υπηρεσιών
} // Τέλος του ελέγχου

// ---------- 6) Συχνές ερωτήσεις ----------
if (!Array.isArray(business.faq)) { // Το prompt τις διαβάζει πάντα
  err("faq", 'υποχρεωτικός πίνακας (κενός [] αν δεν υπάρχουν), π.χ. [{ "q": "Ερώτηση;", "a": "Απάντηση." }]'); // Παράδειγμα
} else { // Υπάρχει
  business.faq.forEach((entry, i) => { // Κάθε εγγραφή
    if (!isText(entry?.q) || !isText(entry?.a)) err(`faq[${i}]`, "χρειάζεται μη κενά «q» (ερώτηση) και «a» (απάντηση)"); // Μισή εγγραφή
  }); // Τέλος του βρόχου
} // Τέλος του ελέγχου

// ---------- 7) Αποτέλεσμα ----------
if (errors.length > 0) { // Βρέθηκαν προβλήματα
  console.error(`✗ ${file}\n  ${errors.length} ${errors.length === 1 ? "πρόβλημα" : "προβλήματα"}:`); // Επικεφαλίδα
  for (const e of errors) console.error(`  - ${e}`); // Ένα ανά γραμμή
  console.error("\nΔιόρθωσε το αρχείο και ξανατρέξε: npm run check-config"); // Τι να κάνει
  process.exit(1); // Αποτυχία (σταματά και το CI)
} // Τέλος του ελέγχου
const serviceCount = business.services.length; // Για τη σύνοψη
console.log(`✓ ${file}\n  ${business.name} | ${business.hours.open}–${business.hours.close}, κλειστά: ${business.hours.closedDays.join(", ") || "καμία"} | ${serviceCount} υπηρεσίες | ${business.faq.length} FAQ`); // Όλα καλά
