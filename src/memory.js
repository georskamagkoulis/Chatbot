// memory.js — η μνήμη της συζήτησης: η κενή κράτηση, το sliding window του ιστορικού και η ενημέρωση της κράτησης

import { config } from "./config.js"; // Για το MAX_MESSAGES

const BOOKING_FIELDS = ["name", "service", "date", "time"]; // Τα πεδία της κράτησης, με τη σειρά που τα ρωτάμε

export function emptyBooking() { // Μια καινούργια κράτηση χωρίς κανένα στοιχείο
  return { name: null, service: null, date: null, time: null }; // Όλα null: ο πελάτης δεν έχει πει τίποτα ακόμα
} // Τέλος της emptyBooking

function groupIntoBlocks(messages) { // Χωρίζει το ιστορικό σε «μπλοκ» που δεν πρέπει να κοπούν στη μέση
  const blocks = []; // Ο πίνακας με τα μπλοκ
  for (const message of messages) { // Περνάει τα μηνύματα με τη σειρά
    const previous = blocks[blocks.length - 1]; // Το τελευταίο μπλοκ μέχρι τώρα
    if (message.role === "tool" && previous) { // Ένα αποτέλεσμα tool ανήκει στο μπλοκ του assistant που το ζήτησε
      previous.push(message); // Το κολλάει στο προηγούμενο μπλοκ
    } else { // Κάθε άλλο μήνυμα ξεκινά νέο μπλοκ
      blocks.push([message]); // Νέο μπλοκ με ένα μήνυμα
    } // Τέλος του ελέγχου
  } // Τέλος του βρόχου
  return blocks; // Π.χ. [[user], [assistant+tool_calls, tool, tool], [assistant]]
} // Τέλος της groupIntoBlocks

export function trimHistory(messages, maxMessages = config.maxMessages) { // Κρατά τα πιο πρόσφατα μηνύματα, έως maxMessages
  const blocks = groupIntoBlocks(messages); // Τα ζεύγη assistant+tool δεν χωρίζονται ποτέ
  const kept = []; // Τα μπλοκ που κρατάμε, από το τέλος προς την αρχή
  let count = 0; // Πόσα μηνύματα έχουμε κρατήσει
  for (let i = blocks.length - 1; i >= 0; i--) { // Ξεκινά από το πιο πρόσφατο μπλοκ
    const block = blocks[i]; // Το τρέχον μπλοκ
    if (count + block.length > maxMessages) break; // Δεν χωράει ολόκληρο: σταματάμε (δεν το κόβουμε στη μέση)
    kept.unshift(block); // Το βάζει μπροστά, ώστε να μείνει η σωστή σειρά
    count += block.length; // Μετράει τα μηνύματά του
  } // Τέλος του βρόχου
  while (kept.length > 1 && kept[0][0].role === "tool") kept.shift(); // Σιγουριά: ποτέ «ορφανό» tool στην αρχή
  return kept.flat(); // Ξανά ένας απλός πίνακας μηνυμάτων
} // Τέλος της trimHistory

export function updateBooking(booking, extracted) { // Ενημερώνει την κράτηση μόνο με τιμές που δεν είναι null
  for (const field of BOOKING_FIELDS) { // Περνάει τα γνωστά πεδία
    const value = extracted?.[field]; // Η νέα τιμή (αν δόθηκε)
    if (value !== null && value !== undefined && String(value).trim() !== "") { // Αγνοεί null, ό,τι λείπει και κενά κείμενα
      booking[field] = String(value).trim(); // Αποθηκεύει τη νέα τιμή, τα άλλα πεδία μένουν ως έχουν
    } // Τέλος του ελέγχου
  } // Τέλος του βρόχου
  return booking; // Επιστρέφει την ίδια κράτηση, για ευκολία
} // Τέλος της updateBooking
