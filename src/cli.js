// cli.js — το κανάλι του terminal: διαβάζει γραμμές, καλεί το bot.js και τυπώνει την απάντηση

import readline from "node:readline/promises"; // Για ανάγνωση γραμμών με await
import { stdin as input, stdout as output } from "node:process"; // Είσοδος και έξοδος του terminal
import { config } from "./config.js"; // Για να τυπώσουμε τις ρυθμίσεις στην αρχή
import { handleMessage, resetSession, getDebugInfo } from "./bot.js"; // Ο πυρήνας

const USER_ID = "cli"; // Στο terminal υπάρχει ένας μόνο χρήστης

async function main() { // Ο βρόχος της συζήτησης
  const rl = readline.createInterface({ input, output }); // Η διεπαφή του terminal
  console.log(`Μοντέλο: ${config.model} | Ιστορικό: ${config.maxMessages} μηνύματα | Retrieval: ${config.useRetrieval ? "ναι" : "όχι"}`); // Οι ρυθμίσεις
  console.log('Εντολές: "exit" για έξοδο, "/reset" για νέα συζήτηση, "/debug" για την τρέχουσα κράτηση.\n'); // Οδηγίες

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
      resetSession(USER_ID); // Ξεχνά ιστορικό και κράτηση
      console.log("[Η συζήτηση καθάρισε]\n"); // Επιβεβαίωση
      continue; // Επόμενη γραμμή
    } // Τέλος του ελέγχου
    if (text === "/debug") { // Πληροφορίες αποσφαλμάτωσης
      const info = getDebugInfo(USER_ID); // Κράτηση και πλήθος μηνυμάτων
      console.log(`[debug] booking: ${JSON.stringify(info.booking)}`); // Η τρέχουσα κράτηση
      console.log(`[debug] μηνύματα που στέλνονται: ${info.messagesSent} (1 system + ${info.messagesSent - 1} ιστορικό)\n`); // Πόσα στέλνονται
      continue; // Επόμενη γραμμή
    } // Τέλος του ελέγχου

    const reply = await handleMessage(USER_ID, text); // Ο πυρήνας κάνει όλη τη δουλειά
    console.log(`Bot: ${reply}\n`); // Τυπώνει την απάντηση
  } // Τέλος του βρόχου

  rl.close(); // Κλείνει το terminal
  console.log("Αντίο!"); // Αποχαιρετισμός
} // Τέλος της main

main(); // Ξεκινά
