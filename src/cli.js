// cli.js — το κανάλι του terminal: διαβάζει γραμμές, καλεί το bot.js και τυπώνει την απάντηση

import readline from "node:readline/promises"; // Για ανάγνωση γραμμών με await
import { stdin as input, stdout as output } from "node:process"; // Είσοδος και έξοδος του terminal
import { config } from "./config.js"; // Για να τυπώσουμε τις ρυθμίσεις στην αρχή
import { handleMessage, resetSession, getDebugInfo } from "./bot.js"; // Ο πυρήνας
import { closeDb } from "./db.js"; // Για να κλείσουν οι συνδέσεις στη βάση στο τέλος

const USER_ID = "cli-terminal"; // Στο terminal υπάρχει ένας μόνο χρήστης (8+ χαρακτήρες, όπως και στο web). Η συζήτηση μένει στη βάση και συνεχίζει στην επόμενη εκτέλεση· /reset για νέα

async function main() { // Ο βρόχος της συζήτησης
  const rl = readline.createInterface({ input, output }); // Η διεπαφή του terminal
  console.log(`Μοντέλο: ${config.model} | Ιστορικό: ${config.maxMessages} μηνύματα | Retrieval: ${config.useRetrieval ? "ναι" : "όχι"}`); // Οι ρυθμίσεις
  console.log('Εντολές: "exit" για έξοδο, "/reset" για νέα συζήτηση, "/debug" για την τρέχουσα κράτηση.\n'); // Οδηγίες

  let lastOptions = []; // Οι επιλογές της τελευταίας απάντησης (για να γράψει ο χρήστης «1», «2», ...)
  while (true) { // Μέχρι να γράψει ο χρήστης exit
    let text; // Η γραμμή του χρήστη
    try { // Αν κλείσει η είσοδος (Ctrl+C / Ctrl+D), το question πετάει σφάλμα
      text = (await rl.question("Εσείς: ")).trim(); // Διαβάζει μια γραμμή
    } catch { // Κλειστή είσοδος
      break; // Τέλος
    } // Τέλος του try/catch

    if (text === "") continue; // Κενή γραμμή: ξαναρωτά
    if (text.toLowerCase() === "exit") break; // Έξοδος
    if (text === "/reset") { // Καθαρισμός συζήτησης
      await resetSession(USER_ID); // Ξεχνά ιστορικό και κράτηση
      lastOptions = []; // Και τις παλιές επιλογές
      console.log("[Η συζήτηση καθάρισε]\n"); // Επιβεβαίωση
      continue; // Επόμενη γραμμή
    } // Τέλος του ελέγχου
    if (text === "/debug") { // Πληροφορίες αποσφαλμάτωσης
      const info = await getDebugInfo(USER_ID); // Κράτηση και πλήθος μηνυμάτων
      console.log(`[debug] booking: ${JSON.stringify(info.booking)}`); // Η τρέχουσα κράτηση
      console.log(`[debug] μηνύματα που στέλνονται: ${info.messagesSent} (1 system + ${info.messagesSent - 1} ιστορικό)\n`); // Πόσα στέλνονται
      continue; // Επόμενη γραμμή
    } // Τέλος του ελέγχου

    const choice = /^\d+$/.test(text) ? lastOptions[Number(text) - 1] : undefined; // Αριθμός από τη λίστα επιλογών;
    const message = choice ? choice.value : text; // Αν ναι, στέλνεται το value της επιλογής ως κανονικό μήνυμα
    if (choice) console.log(`(επιλέξατε: ${choice.label})`); // Δείχνει τι διάλεξε

    const { reply, options = [] } = await handleMessage(USER_ID, message); // Ο πυρήνας κάνει όλη τη δουλειά
    console.log(`Bot: ${reply}`); // Τυπώνει την απάντηση
    options.forEach((option, i) => console.log(`  ${i + 1}. ${option.label}`)); // Οι επιλογές ως αριθμημένη λίστα
    if (options.length > 0) console.log("  (γράψτε τον αριθμό ή κάτι δικό σας)"); // Οδηγία
    console.log(""); // Κενή γραμμή
    lastOptions = options; // Ισχύουν μόνο για το επόμενο μήνυμα, όπως τα κουμπιά του widget
  } // Τέλος του βρόχου

  rl.close(); // Κλείνει το terminal
  await closeDb(); // Κλείνει τις συνδέσεις στη βάση (αλλιώς το Node περιμένει μέχρι να λήξουν)
  console.log("Αντίο!"); // Αποχαιρετισμός
} // Τέλος της main

main(); // Ξεκινά
