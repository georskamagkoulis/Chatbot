// bot.js — ο πυρήνας: handleMessage(userId, text) → κείμενο απάντησης. Δεν ξέρει από κανάλι (terminal, web, Telegram).

import { config } from "./config.js"; // Για το MAX_MESSAGES
import { callApi } from "./llm.js"; // Η κλήση στον πάροχο
import { buildSystemPrompt } from "./prompt.js"; // Το system prompt
import { TOOL_DEFINITIONS, runTool, parseArguments, loadBusiness, todayString } from "./tools.js"; // Τα tools και βοηθητικά
import { emptyBooking, trimHistory, updateBooking } from "./memory.js"; // Η μνήμη

const MAX_STEPS = 5; // Μέγιστες κλήσεις στο μοντέλο ανά μήνυμα χρήστη
const ERROR_REPLY = "Συγγνώμη, υπάρχει πρόβλημα αυτή τη στιγμή. Δοκιμάστε ξανά σε λίγο ή καλέστε μας."; // Όταν φταίει ο πάροχος ή κάτι άλλο
const TOO_MANY_STEPS_REPLY = "Συγγνώμη, δεν κατάφερα να ολοκληρώσω το αίτημα. Μπορείτε να το ξαναπείτε πιο απλά ή να μας καλέσετε;"; // Όταν ξεπεραστεί το MAX_STEPS

const sessions = new Map(); // userId → { messages, booking }: ξεχωριστή μνήμη για κάθε χρήστη

function getSession(userId) { // Βρίσκει (ή φτιάχνει) τη συζήτηση ενός χρήστη
  if (!sessions.has(userId)) sessions.set(userId, { messages: [], booking: emptyBooking() }); // Νέος χρήστης: άδειο ιστορικό
  return sessions.get(userId); // Η συζήτησή του
} // Τέλος της getSession

export function resetSession(userId) { // Ξεχνά τη συζήτηση ενός χρήστη (εντολή /reset)
  sessions.delete(userId); // Την επόμενη φορά θα ξεκινήσει από την αρχή
} // Τέλος της resetSession

export function getDebugInfo(userId) { // Πληροφορίες για την εντολή /debug
  const session = getSession(userId); // Η συζήτηση
  return { booking: { ...session.booking }, messagesSent: 1 + trimHistory(session.messages).length }; // Η κράτηση και πόσα μηνύματα ιστορικού στέλνονται τώρα (1 system + ιστορικό)
} // Τέλος της getDebugInfo

function applyToolResult(session, name, args, result) { // Ενημερώνει τη δομημένη μνήμη (booking) από το αποτέλεσμα ενός tool
  if (name === "saveBookingDetails" && result.saved) { // Ο πελάτης είπε κάποιο στοιχείο
    updateBooking(session.booking, result.saved); // Το κρατάμε στη μνήμη
  } else if (name === "createBooking" && result.ok) { // Η κράτηση ολοκληρώθηκε
    session.booking = emptyBooking(); // Καθαρίζει για την επόμενη
  } else if (name === "createBooking") { // Η κράτηση απέτυχε
    updateBooking(session.booking, { name: args?.name, service: args?.service }); // Όνομα και υπηρεσία ισχύουν ακόμα
    session.booking.time = null; // Η ώρα πρέπει να ξαναδοθεί
  } // Τέλος του ελέγχου
} // Τέλος της applyToolResult

function messagesToSend(session, business, text, turnStart) { // Τι στέλνεται: system + κομμένο παλιό ιστορικό + ΟΛΟΚΛΗΡΟΣ ο τρέχων γύρος
  const system = { role: "system", content: buildSystemPrompt(business, session.booking, todayString(), text) }; // Φρέσκο prompt, με την τρέχουσα κράτηση
  const currentTurn = session.messages.slice(turnStart); // Το μήνυμα του χρήστη και ό,τι tool έγινε μετά: δεν κόβεται ποτέ
  const room = Math.max(0, config.maxMessages - currentTurn.length); // Πόσος χώρος μένει για παλιότερα μηνύματα
  const earlier = trimHistory(session.messages.slice(0, turnStart), room); // Τα παλιότερα, χωρίς να σπάνε ζεύγη assistant+tool
  return [system, ...earlier, ...currentTurn]; // Όλα μαζί
} // Τέλος της messagesToSend

const TAKEN_ERROR = "Η ώρα είναι ήδη κλεισμένη"; // Το σφάλμα του createBooking όταν η ώρα είναι πιασμένη
const SWITCH_BLOCKED = { error: "Δεν επιτρέπεται να κλείσεις άλλη ώρα χωρίς να τη διαλέξει ο πελάτης. Δείξε του το slotsTable και περίμενε την απάντησή του." }; // Απάντηση όταν μπλοκάρουμε

function runToolCall(call, args, turn) { // Τρέχει ένα tool, αλλά δεν αφήνει το μοντέλο να κλείσει ΑΛΛΗ ώρα αφού η ζητούμενη βρέθηκε κλεισμένη
  const name = call.function.name; // Το όνομα του tool
  if (name === "createBooking" && turn.takenTime !== null && args?.time !== turn.takenTime) { // Στον ίδιο γύρο, μετά από «κλεισμένη», με άλλη ώρα
    console.error(`[tool] ${name}(${JSON.stringify(args)}) → ΜΠΛΟΚΑΡΙΣΤΗΚΕ: ο πελάτης δεν διάλεξε αυτή την ώρα`); // Στο log
    return SWITCH_BLOCKED; // Δεν τρέχει καθόλου το createBooking
  } // Τέλος του ελέγχου
  const result = runTool(name, args); // Κανονική εκτέλεση (τυπώνεται και στο log)
  if (name === "createBooking" && result.error === TAKEN_ERROR) turn.takenTime = args?.time ?? null; // Θυμάται ποια ώρα βρέθηκε κλεισμένη
  return result; // Το αποτέλεσμα
} // Τέλος της runToolCall

async function runConversationLoop(session, business, text) { // Ο βρόχος tools: ρωτά το μοντέλο μέχρι να δώσει τελική απάντηση
  const turnStart = session.messages.length - 1; // Η θέση του μηνύματος του χρήστη σε αυτόν τον γύρο
  const turn = { takenTime: null }; // Κατάσταση ΜΟΝΟ αυτού του γύρου: ποια ζητούμενη ώρα βρέθηκε κλεισμένη
  for (let step = 1; step <= MAX_STEPS; step++) { // Το πολύ MAX_STEPS κλήσεις
    const messages = messagesToSend(session, business, text, turnStart); // Τα μηνύματα αυτής της κλήσης
    const reply = await callApi({ messages, tools: TOOL_DEFINITIONS }); // Κλήση στο μοντέλο
    const toolCalls = reply.tool_calls ?? []; // Τα tools που ζήτησε (αν ζήτησε)

    if (toolCalls.length === 0) { // Καμία κλήση tool: αυτή είναι η τελική απάντηση
      const answer = (reply.content ?? "").trim(); // Το κείμενο
      session.messages.push({ role: "assistant", content: answer }); // Στο ιστορικό
      return answer || ERROR_REPLY; // Αν ήρθε κενό, κάτι πήγε στραβά
    } // Τέλος του ελέγχου

    session.messages.push({ role: "assistant", content: reply.content ?? null, tool_calls: toolCalls }); // Το αίτημα του μοντέλου. content: null, ποτέ undefined
    let fixedReply = null; // Έτοιμη απάντηση από κάποιο tool (π.χ. «Η ώρα είναι κλεισμένη»)
    for (const call of toolCalls) { // Κάθε tool που ζητήθηκε
      const args = parseArguments(call.function.arguments); // Κείμενο JSON → αντικείμενο (ή null)
      const result = runToolCall(call, args, turn); // Το τρέχει (και το τυπώνει στο log), με τον έλεγχο «όχι άλλη ώρα»
      applyToolResult(session, call.function.name, args, result); // Ενημερώνει τη μνήμη
      session.messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) }); // Το αποτέλεσμα πίσω στο μοντέλο
      if (typeof result.replyToCustomer === "string") fixedReply = result.replyToCustomer; // Το κρατά για μετά: πρώτα πρέπει να απαντηθούν ΟΛΑ τα tool_calls
    } // Τέλος του βρόχου των tools

    if (fixedReply !== null) { // Ο κώδικας έχει ήδη την ακριβή απάντηση: δεν τη δίνουμε στο μοντέλο να την ξαναγράψει
      session.messages.push({ role: "assistant", content: fixedReply }); // Στο ιστορικό, ώστε το μοντέλο να ξέρει τι είδε ο πελάτης
      return fixedReply; // Ο γύρος τελειώνει εδώ: καμία άλλη ώρα δεν μπορεί να κλειστεί πριν διαλέξει ο πελάτης
    } // Τέλος του ελέγχου
  } // Τέλος του βρόχου των βημάτων

  console.error(`[bot] Ξεπεράστηκε το MAX_STEPS = ${MAX_STEPS}`); // Στο log
  session.messages.push({ role: "assistant", content: TOO_MANY_STEPS_REPLY }); // Κλείνει σωστά το ιστορικό μετά τα tool
  return TOO_MANY_STEPS_REPLY; // Ευγενικό μήνυμα
} // Τέλος της runConversationLoop

export async function handleMessage(userId, text) { // Η μόνη συνάρτηση που χρειάζεται ένα κανάλι
  const session = getSession(userId); // Η συζήτηση του χρήστη
  session.messages.push({ role: "user", content: text }); // Το νέο μήνυμα στο ιστορικό
  try { // Κανένα σφάλμα δεν ρίχνει το πρόγραμμα
    const business = loadBusiness(); // Φρέσκα στοιχεία από το business.json
    return await runConversationLoop(session, business, text); // Ο βρόχος tools
  } catch (error) { // Σφάλμα παρόχου, χαλασμένο business.json κ.λπ.
    console.error(`[bot] Σφάλμα: ${error.message}`); // Στο log (το πλήρες σφάλμα του παρόχου το έχει ήδη τυπώσει το llm.js)
    session.messages.push({ role: "assistant", content: ERROR_REPLY }); // Μένει στο ιστορικό, ώστε το μοντέλο να ξέρει τι έγινε (π.χ. αν η κράτηση είχε ήδη γραφτεί)
    return ERROR_REPLY; // Ευγενικό μήνυμα
  } finally { // Σε κάθε περίπτωση
    session.messages = trimHistory(session.messages); // Το ιστορικό στη μνήμη δεν μεγαλώνει χωρίς όριο
  } // Τέλος του try/catch/finally
} // Τέλος της handleMessage
