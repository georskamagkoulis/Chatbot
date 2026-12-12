// dates.js — resolveRelativeDates: βρίσκει στο μήνυμα του πελάτη ημέρες («τεταρτη», «τετ», «tetarti»), «αύριο» κ.λπ. και ημερομηνίες (16/12)
// και τις μετατρέπει σε ακριβείς ημερομηνίες με ΚΩΔΙΚΑ, ώστε το μοντέλο να μην υπολογίζει μόνο του (εκεί έκανε λάθη).

import { DAY_NAMES, addDays, dayName, dateLabel, isRealDate, nowParts } from "./tools.js"; // Ημερομηνίες και ετικέτες

// Μορφές κάθε ημέρας ΜΕΤΑ το simplifyWord (πεζά, χωρίς τόνους, ς → σ): πλήρες όνομα, γενική/πληθυντικός, συντομογραφίες, Greeklish.
// Η σειρά είναι αυτή του DAY_NAMES (0 = Κυριακή). Κάθε μορφή ταιριάζει μόνο ως ΟΛΟΚΛΗΡΗ λέξη (π.χ. το «παρα» δεν είναι «παρ»).
const DAY_PATTERNS = [
  /^(κυριακ(η|ησ|εσ)|κυρ|kyriak(h|i|hs|is)|kiriak(h|i|hs|is)|kuriak(h|i|hs|is))$/, // Κυριακή
  /^(δευτερ(α|ασ|εσ)|δευ|δευτ|deuter(a|as|es)|defter(a|as|es)|dheftera|deytera|deut|deu)$/, // Δευτέρα
  /^(τριτ(η|ησ|εσ)|τρι|trit(h|i|hs|is|es))$/, // Τρίτη
  /^(τεταρτ(η|ησ|εσ)|τετ|tetart(h|i|hs|is|es)|tet)$/, // Τετάρτη
  /^(πεμπτ(η|ησ|εσ)|πεμ|πεμπ|pempt(h|i|hs|is|es)|pemt(h|i)|pem)$/, // Πέμπτη
  /^(παρασκευ(η|ησ|εσ)|παρ|παρασκ|paraskev(h|i|hs|is|es)|paraskeu(h|i|hs|is)|paraskey(h|i)|par|parask)$/, // Παρασκευή
  /^(σαβ{1,2}ατ(ο|ου|α)|σαβ|σαββ|sa(v|b){1,2}at(o|ou|a)|sav|sab)$/, // Σάββατο
]; // Τέλος των μορφών

const RELATIVE_WORDS = [ // Λέξεις που σημαίνουν «σήμερα + n μέρες»
  { pattern: /^(σημερα|simera|shmera)$/, offset: 0 }, // σήμερα
  { pattern: /^(αυριο|avrio|aurio|ayrio)$/, offset: 1 }, // αύριο
  { pattern: /^(μεθαυριο|methavrio|methaurio|methayrio)$/, offset: 2 }, // μεθαύριο
  { pattern: /^(παραμεθαυριο|paramethavrio|paramethaurio|paramethayrio)$/, offset: 3 }, // παραμεθαύριο
]; // Τέλος των λέξεων

const NEXT_WEEK = /^(επομεν(ο|η)|αλλ(ο|η)|ερχομεν(ο|η)|epomen(o|h|i)|all(o|h|i)|erxomen(o|h|i))$/; // «το επόμενο Σάββατο», «την άλλη Τετάρτη»

function simplifyWord(text) { // Πεζά, χωρίς τόνους, ς → σ
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ς/g, "σ"); // «Τετάρτης» → «τεταρτησ»
} // Τέλος της simplifyWord

function words(text) { // Το μήνυμα σε λέξεις: { raw: όπως γράφτηκε, key: απλοποιημένη για σύγκριση }
  return text.split(/[^\p{L}\p{M}]+/u).filter(Boolean).map((raw) => ({ raw, key: simplifyWord(raw) })); // «Τετ. 16/12» → [{ raw: "Τετ", key: "τετ" }]
} // Τέλος της words

function dayMonth(isoDate) { // "2026-12-16" → "16/12" (το κομμάτι που γράφει συνήθως ένας πελάτης)
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`; // Ημέρα/μήνας
} // Τέλος της dayMonth

function findExplicitDates(text, today) { // Ημερομηνίες γραμμένες με αριθμούς: 16/12, 16-12, 16/12/2026, 16.12.2026
  const found = []; // Οι ημερομηνίες σε "YYYY-MM-DD"
  const regex = /(?<!\d)(\d{1,2})(?:([/-])(\d{1,2})(?:\2(\d{2,4}))?|\.(\d{1,2})\.(\d{2,4}))(?!\d)/g; // Με «.» μόνο αν έχει και έτος, ώστε το «4.30» (ώρα) να μη θεωρηθεί ημερομηνία
  for (const match of text.matchAll(regex)) { // Κάθε υποψήφια
    const day = Number(match[1]); // Ημέρα
    const month = Number(match[3] ?? match[5]); // Μήνας
    const yearText = match[4] ?? match[6]; // Έτος, αν γράφτηκε
    let year = yearText ? Number(yearText.length === 2 ? `20${yearText}` : yearText) : Number(today.slice(0, 4)); // Χωρίς έτος: φέτος
    const pad = (n) => String(n).padStart(2, "0"); // 5 → "05"
    let iso = `${year}-${pad(month)}-${pad(day)}`; // Σε μορφή YYYY-MM-DD
    if (!yearText && iso < today) iso = `${++year}-${pad(month)}-${pad(day)}`; // Χωρίς έτος και πέρασε: εννοεί του χρόνου
    if (isRealDate(iso)) found.push(iso); // Μόνο υπαρκτές (όχι 31/02)
  } // Τέλος του βρόχου
  return found; // Η λίστα
} // Τέλος της findExplicitDates

function nextDate(weekday, today, minDays) { // Η πρώτη ημερομηνία με αυτή την ημέρα, τουλάχιστον minDays από σήμερα
  for (let i = minDays; i < minDays + 7; i++) { // Μέσα σε μία εβδομάδα σίγουρα υπάρχει
    const date = addDays(today, i); // Υποψήφια
    if (dayName(date) === DAY_NAMES[weekday]) return date; // Βρέθηκε
  } // Τέλος του βρόχου
  return null; // Δεν φτάνει ποτέ εδώ
} // Τέλος της nextDate

function option(text) { // Κουμπί που στέλνει το ίδιο κείμενο που γράφει
  return { label: text, value: text }; // Π.χ. "Τετάρτη 16/12"
} // Τέλος της option

// Επιστρέφει:
//   mentions: [{ word, date, day }]   ό,τι βρέθηκε (ημέρες, «αύριο», αριθμητικές ημερομηνίες), με την ακριβή ημερομηνία
//   ask:      { reply, options } ή null   ερώτηση προς τον πελάτη, όταν δεν είναι σαφές τι εννοεί (την απαντά ο κώδικας, όχι το μοντέλο)
//   note:     κείμενο ή null              σημείωση που μπαίνει στο τέλος του μηνύματος προς το μοντέλο
export function resolveRelativeDates(text, today = nowParts().date) {
  const list = words(String(text ?? "")); // Οι λέξεις του μηνύματος
  const explicit = findExplicitDates(String(text ?? ""), today); // Οι αριθμητικές ημερομηνίες
  const mentions = []; // Τα ευρήματα
  const todayLabel = dateLabel(today); // Π.χ. "Σάββατο 12/12"

  for (let i = 0; i < list.length; i++) { // Κάθε λέξη
    const word = list[i].raw; // Η λέξη όπως την έγραψε ο πελάτης (για τη σημείωση)
    const key = list[i].key; // Η απλοποιημένη μορφή (για σύγκριση)

    const relative = RELATIVE_WORDS.find((r) => r.pattern.test(key)); // «σήμερα», «αύριο», ...
    if (relative) { // Βρέθηκε
      const date = addDays(today, relative.offset); // Η ημερομηνία
      mentions.push({ word, date, day: dayName(date), relative: true }); // Καταγραφή
      continue; // Επόμενη λέξη
    } // Τέλος του ελέγχου

    const weekday = DAY_PATTERNS.findIndex((p) => p.test(key)); // Όνομα ημέρας;
    if (weekday === -1) continue; // Όχι
    const sameWeekday = explicit.find((d) => dayName(d) === DAY_NAMES[weekday]); // Υπάρχει στο μήνυμα ημερομηνία που πέφτει σε αυτή την ημέρα;
    if (sameWeekday) { // Π.χ. «Τετάρτη 23/12»: ισχύει η ημερομηνία που έγραψε
      mentions.push({ word, date: sameWeekday, day: DAY_NAMES[weekday] }); // Καταγραφή
    } else if (DAY_NAMES[weekday] === dayName(today)) { // Π.χ. «Σάββατο» ενώ σήμερα είναι Σάββατο: σήμερα ή σε μια εβδομάδα;
      const saysToday = list.some((w) => RELATIVE_WORDS[0].pattern.test(w.key)); // Είπε και «σήμερα»
      const saysNext = i > 0 && NEXT_WEEK.test(list[i - 1].key); // «το επόμενο Σάββατο»
      if (saysToday) mentions.push({ word, date: today, day: DAY_NAMES[weekday] }); // Σήμερα
      else if (saysNext) mentions.push({ word, date: addDays(today, 7), day: DAY_NAMES[weekday] }); // Σε μια εβδομάδα
      else mentions.push({ word, date: null, day: DAY_NAMES[weekday], ambiguous: true }); // Δεν ξέρουμε: θα ρωτήσουμε
    } else { // Οποιαδήποτε άλλη ημέρα: η πιο κοντινή μελλοντική
      mentions.push({ word, date: nextDate(weekday, today, 1), day: DAY_NAMES[weekday] }); // Μέσα στις επόμενες 6 μέρες
    } // Τέλος του ελέγχου
  } // Τέλος του βρόχου

  // 1) Ασυμφωνία: ημέρα (ή «αύριο» κ.λπ.) που δεν ταιριάζει με την ημερομηνία που γράφτηκε, π.χ. «Τετάρτη 14/12»
  if (explicit.length > 0) { // Μόνο αν γράφτηκε ημερομηνία
    const wrong = mentions.find((m) => !m.ambiguous && !explicit.includes(m.date)); // Ημέρα χωρίς αντίστοιχη ημερομηνία
    const wrongAmbiguous = mentions.find((m) => m.ambiguous); // Η σημερινή ημέρα, χωρίς να ταιριάζει με την ημερομηνία
    const bad = wrong ?? wrongAmbiguous; // Η πρώτη ασυμφωνία
    if (bad) { // Βρέθηκε
      const written = explicit[0]; // Η ημερομηνία που έγραψε
      const meant = bad.date ?? nextDate(DAY_NAMES.indexOf(bad.day), today, 1); // Η ημέρα που είπε (η πιο κοντινή)
      const reply = bad.relative // Το κείμενο της ερώτησης, με ετικέτες από τον κώδικα
        ? `Η ${dayMonth(written)} είναι ${dayName(written)}, ενώ ${relativeInGreek(simplifyWord(bad.word))} είναι ${dateLabel(meant)}. Ποια μέρα εννοείτε;` // «αύριο 16/12»
        : `Η ${dayMonth(written)} είναι ${dayName(written)}, όχι ${bad.day}. Ποια μέρα εννοείτε;`; // «Τετάρτη 14/12»
      return { mentions, ask: { reply, options: [option(dateLabel(written)), option(dateLabel(meant))] }, note: null }; // Ρωτάμε
    } // Τέλος του ελέγχου
  } // Τέλος της ασυμφωνίας

  // 2) Η σημερινή ημέρα χωρίς άλλη ένδειξη: ρωτάμε αν εννοεί σήμερα ή την ίδια μέρα της επόμενης εβδομάδας
  const ambiguous = mentions.find((m) => m.ambiguous); // Π.χ. «Σάββατο» ενώ σήμερα είναι Σάββατο
  if (ambiguous) { // Βρέθηκε
    const nextWeek = addDays(today, 7); // Σε μία εβδομάδα
    const reply = `Σήμερα είναι ${todayLabel}. Εννοείτε σήμερα ή ${ambiguous.day === "Σάββατο" ? "το επόμενο" : "την επόμενη"} ${dateLabel(nextWeek)};`; // Ετικέτες από τον κώδικα
    return { mentions, ask: { reply, options: [option(`Σήμερα, ${todayLabel}`), option(dateLabel(nextWeek))] }, note: null }; // Ρωτάμε
  } // Τέλος του ελέγχου

  // 3) Όλα σαφή: σημείωση για το μοντέλο με κάθε ημερομηνία (και τις αριθμητικές, για να έχει τη σωστή ημέρα εβδομάδας)
  for (const date of explicit) { // Αριθμητικές ημερομηνίες που δεν καλύφθηκαν ήδη από κάποια ημέρα
    if (!mentions.some((m) => m.date === date)) mentions.push({ word: dayMonth(date), date, day: dayName(date) }); // Καταγραφή
  } // Τέλος του βρόχου
  if (mentions.length === 0) return { mentions, ask: null, note: null }; // Καμία ημερομηνία στο μήνυμα

  const unique = mentions.filter((m, i) => mentions.findIndex((x) => x.word === m.word && x.date === m.date) === i); // Χωρίς διπλά
  const lines = unique.map((m) => `«${m.word}» = ${fullLabel(m.date, today)}`); // Μία γραμμή ανά εύρημα
  const note = `[Σημείωση κώδικα (όχι από τον πελάτη): ${lines.join("· ")}. Χρησιμοποίησε ΑΥΤΗ την ημερομηνία, μην την υπολογίσεις μόνος σου.]`; // Η σημείωση
  return { mentions: unique, ask: null, note }; // Αποτέλεσμα
} // Τέλος της resolveRelativeDates

export function fullLabel(isoDate, today = nowParts().date) { // "Τετάρτη 16/12/2026 (2026-12-16)" και, αν είναι κοντά, "(μεθαύριο)"
  const [y, m, d] = isoDate.split("-"); // Κομμάτια
  const offset = Math.round((Date.parse(isoDate) - Date.parse(today)) / 86400000); // Πόσες μέρες από σήμερα
  const relative = ["σήμερα", "αύριο", "μεθαύριο", "παραμεθαύριο"][offset]; // Ετικέτα για τις 4 πρώτες μέρες
  return `${dayName(isoDate)} ${d}/${m}/${y} (${isoDate})${relative ? `, ${relative}` : ""}`; // Π.χ. "Δευτέρα 14/12/2026 (2026-12-14), μεθαύριο"
} // Τέλος της fullLabel

function relativeInGreek(word) { // Η ελληνική μορφή μιας σχετικής λέξης, με τόνους (ο πελάτης μπορεί να έγραψε «avrio»)
  const index = RELATIVE_WORDS.findIndex((r) => r.pattern.test(word)); // Ποια λέξη είναι
  return ["σήμερα", "αύριο", "μεθαύριο", "παραμεθαύριο"][index] ?? word; // Με τόνους
} // Τέλος της relativeInGreek
