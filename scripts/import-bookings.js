// import-bookings.js — εφάπαξ μεταφορά των κρατήσεων από το παλιό data/bookings.json στη βάση SQLite
// Εκτέλεση: npm run import-bookings            (διαβάζει το data/bookings.json)
//      ή:   npm run import-bookings -- άλλο.json (διαβάζει άλλο αρχείο)
// Μπορεί να τρέξει ξανά χωρίς πρόβλημα: όσες υπάρχουν ήδη (ίδια ημερομηνία και ώρα) απορρίπτονται από το uniq_active_slot.
// Το bookings.json ΔΕΝ αλλάζει και δεν σβήνεται· όταν βεβαιωθείς ότι όλα πέρασαν, μπορείς να το σβήσεις μόνος σου.

import fs from "node:fs"; // Για ανάγνωση του JSON
import { db, createBooking, closeDb } from "../src/db.js"; // Η βάση (ανοίγει το DB_PATH του .env)

const file = process.argv[2] ?? new URL("../data/bookings.json", import.meta.url); // Ποιο αρχείο διαβάζουμε
if (!fs.existsSync(file)) { // Τίποτα να εισαχθεί
  console.log(`Δεν βρέθηκε το ${file}. Δεν υπάρχει κάτι να εισαχθεί.`); // Μήνυμα
  process.exit(0); // Δεν είναι σφάλμα
} // Τέλος του ελέγχου

const data = JSON.parse(fs.readFileSync(file, "utf8")); // Μορφή: { "YYYY-MM-DD": [ { time, name, service } ] }
const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text); // "2026-12-15"
const isTime = (text) => /^\d{2}:\d{2}$/.test(text); // "10:00"

const importAll = db.transaction(() => { // Όλα σε μία συναλλαγή: γρήγορο, και αν κάτι σκάσει απροσδόκητα, δεν μένει μισή εισαγωγή
  const counts = { imported: 0, alreadyThere: 0, invalid: 0 }; // Μετρητές
  for (const [date, bookings] of Object.entries(data)) { // Κάθε μέρα
    for (const b of Array.isArray(bookings) ? bookings : []) { // Κάθε κράτηση της μέρας
      if (!isDate(date) || !isTime(b?.time) || !b?.name || !b?.service) { // Χαλασμένη εγγραφή
        console.log(`  ✗ Παράλειψη (λάθος μορφή): ${date} ${JSON.stringify(b)}`); // Τη δείχνουμε, δεν τη μαντεύουμε
        counts.invalid++; // Μέτρηση
        continue; // Επόμενη
      } // Τέλος του ελέγχου
      const result = createBooking({ date, time: b.time, name: String(b.name), service: String(b.service) }); // INSERT (session_id = NULL)
      if (result.ok) { counts.imported++; console.log(`  ✓ ${date} ${b.time} ${b.name} (${b.service}) → κράτηση #${result.id}`); } // Μπήκε
      else { counts.alreadyThere++; console.log(`  – ${date} ${b.time}: υπάρχει ήδη ενεργή κράτηση, παράλειψη`); } // Ίδια ώρα ήδη στη βάση
    } // Τέλος του βρόχου κρατήσεων
  } // Τέλος του βρόχου ημερών
  return counts; // Τα αποτελέσματα
}); // Τέλος της συναλλαγής

const counts = importAll(); // Εκτέλεση
closeDb(); // Κλείνει σωστά τη βάση
console.log(`\nΕισήχθησαν ${counts.imported}, υπήρχαν ήδη ${counts.alreadyThere}, λάθος μορφή ${counts.invalid}.`); // Σύνοψη
