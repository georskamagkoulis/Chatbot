// bot.js — ο πυρήνας: handleMessage(userId, text) → { reply, options? }. Δεν ξέρει από κανάλι (terminal, web, Telegram).
// Δεν κρατά ΤΙΠΟΤΑ στη μνήμη ανάμεσα στα μηνύματα: κάθε μήνυμα φορτώνει κατάσταση και ιστορικό από τη βάση και τα αποθηκεύει πίσω.
// Έτσι μια επανεκκίνηση του server δεν χάνει συζητήσεις, και θα μπορούσαν να τρέχουν και δύο server πάνω στην ίδια βάση.

import { config } from "./config.js"; // Για το MAX_MESSAGES
import { callApi } from "./llm.js"; // Η κλήση στον πάροχο
import { buildSystemPrompt } from "./prompt.js"; // Το system prompt
import { TOOL_DEFINITIONS, runTool, parseArguments, loadBusiness, todayString, nowParts } from "./tools.js"; // Τα tools και βοηθητικά
import { emptyBooking, trimHistory, updateBooking } from "./memory.js"; // Η κράτηση και το sliding window
import { buildOptions, isConfirmationQuestion } from "./options.js"; // Τα quick replies, από τα αποτελέσματα των tools
import { resolveRelativeDates } from "./dates.js"; // «τεταρτη», «αύριο», «16/12» → ακριβής ημερομηνία, από τον κώδικα
import * as db from "./db.js"; // Μηνύματα και κατάσταση συζητήσεων
import { logError } from "./log.js"; // Ασφαλές log σφαλμάτων

const MAX_STEPS = 5; // Μέγιστες κλήσεις στο μοντέλο ανά μήνυμα χρήστη
const ERROR_REPLY = "Συγγνώμη, υπάρχει πρόβλημα αυτή τη στιγμή. Δοκιμάστε ξανά σε λίγο ή καλέστε μας."; // Όταν φταίει ο πάροχος ή κάτι άλλο
const DAILY_LIMIT_REPLY = "Ο ψηφιακός βοηθός δεν είναι διαθέσιμος για σήμερα. Για ραντεβού ή πληροφορίες καλέστε μας στο τηλέφωνο του καταστήματος."; // Όταν τελειώσει το ημερήσιο όριο κλήσεων
const TOO_MANY_STEPS_REPLY ="Συγγνώμη, δεν κατάφερα να ολοκληρώσω το αίτημα. Μπορείτε να το ξαναπείτε πιο απλά ή να μας καλέσετε;"; // Όταν ξεπεραστεί το MAX_STEPS

async function loadSession(userId) { // Φτιάχνει την εικόνα της συζήτησης για ΑΥΤΟ το μήνυμα, από τη βάση
  const state = await db.getSessionState(userId); // { booking, pendingRequest } ή null για νέα συζήτηση
  return { // Ζει μόνο όσο τρέχει η handleMessage
    id: userId, // Το sessionId
    booking: state?.booking ?? emptyBooking(), // Ό,τι έχει πει ο πελάτης για την κράτηση
    pendingRequest: state?.pendingRequest ?? null, // Αίτημα που περιμένει απάντηση για την ημέρα
    earlier: await db.getRecentMessages(userId, config.maxMessages), // Τα προηγούμενα μηνύματα (ολόκληρα ζεύγη assistant+tool)
    turn: [], // Τα μηνύματα του τρέχοντος γύρου, όπως στέλνονται στο μοντέλο
  }; // Τέλος της εικόνας
} // Τέλος της loadSession

async function record(session, message) { // Νέο μήνυμα του γύρου: στη λίστα προς το μοντέλο ΚΑΙ αμέσως στη βάση
  session.turn.push(message); // Για τις επόμενες κλήσεις του ίδιου γύρου
  await db.saveMessage(session.id, message); // Αμέσως, ώστε να μη χαθεί τίποτα αν πέσει ο server στη μέση
} // Τέλος της record

async function saveSession(session) { // Γράφει την κατάσταση πίσω στη βάση
  await db.saveSessionState(session.id, { booking: session.booking, pendingRequest: session.pendingRequest }); // Ως JSON
} // Τέλος της saveSession

export async function resetSession(userId) { // Ξεχνά τη συζήτηση ενός χρήστη (εντολή /reset)
  await db.deleteSession(userId); // Σβήνει μηνύματα και κατάσταση από τη βάση
} // Τέλος της resetSession

export async function getDebugInfo(userId) { // Πληροφορίες για την εντολή /debug
  const session = await loadSession(userId); // Από τη βάση
  return { booking: { ...session.booking }, messagesSent: 1 + trimHistory(session.earlier).length }; // Η κράτηση και πόσα μηνύματα στέλνονται τώρα (1 system + ιστορικό)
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

function messagesToSend(session, business, text) { // Τι στέλνεται: system + κομμένο παλιό ιστορικό + ΟΛΟΚΛΗΡΟΣ ο τρέχων γύρος
  const system = { role: "system", content: buildSystemPrompt(business, session.booking, todayString(), text) }; // Φρέσκο prompt, με την τρέχουσα κράτηση
  const room = Math.max(0, config.maxMessages - session.turn.length); // Πόσος χώρος μένει για παλιότερα μηνύματα
  const earlier = trimHistory(session.earlier, room); // Τα παλιότερα, χωρίς να σπάνε ζεύγη assistant+tool
  return [system, ...earlier, ...session.turn]; // Ο τρέχων γύρος (μήνυμα χρήστη + tools) δεν κόβεται ποτέ
} // Τέλος της messagesToSend

const TAKEN_ERROR = "Η ώρα είναι ήδη κλεισμένη"; // Το σφάλμα του createBooking όταν η ώρα είναι πιασμένη
const SWITCH_BLOCKED = { error: "Δεν επιτρέπεται να κλείσεις άλλη ώρα χωρίς να τη διαλέξει ο πελάτης. Δείξε του το slotsTable και περίμενε την απάντησή του." }; // Απάντηση όταν μπλοκάρουμε
const NOT_CONFIRMED = { error: "Δεν επιτρέπεται createBooking πριν ο πελάτης απαντήσει στην ερώτηση επιβεβαίωσης. Ρώτα τον τώρα με το πρότυπο της ΕΠΙΒΕΒΑΙΩΣΗΣ και περίμενε την απάντησή του.", bookingCreated: false }; // Όταν δεν έχει ρωτηθεί ο πελάτης

async function runToolCall(call, args, turn) { // Τρέχει ένα tool, με δύο φυλάξεις του κώδικα πριν από κάθε createBooking
  const name = call.function.name; // Το όνομα του tool
  if (name === "createBooking" && turn.takenTime !== null && args?.time !== turn.takenTime) { // Στον ίδιο γύρο, μετά από «κλεισμένη», με άλλη ώρα
    console.error(`[tool] ${name}(${JSON.stringify(args)}) → ΜΠΛΟΚΑΡΙΣΤΗΚΕ: ο πελάτης δεν διάλεξε αυτή την ώρα`); // Στο log
    return SWITCH_BLOCKED; // Δεν τρέχει καθόλου το createBooking
  } // Τέλος του ελέγχου
  if (name === "createBooking" && !turn.confirmationAsked) { // Το προηγούμενο μήνυμα του bot ΔΕΝ ήταν η ερώτηση «Να κλείσω …;»
    console.error(`[tool] ${name}(${JSON.stringify(args)}) → ΜΠΛΟΚΑΡΙΣΤΗΚΕ: δεν έγινε ερώτηση επιβεβαίωσης`); // Στο log
    return NOT_CONFIRMED; // Δεν τρέχει καθόλου το createBooking
  } // Τέλος του ελέγχου
  const result = await runTool(name, args, { dateHints: turn.dateHints, sessionId: turn.sessionId }); // Κανονική εκτέλεση (τυπώνεται και στο log)· τα tools ελέγχουν ότι η ημερομηνία ταιριάζει με την ημέρα που είπε ο πελάτης
  if (name === "createBooking" && result.error === TAKEN_ERROR) turn.takenTime = args?.time ?? null; // Θυμάται ποια ώρα βρέθηκε κλεισμένη
  return result; // Το αποτέλεσμα
} // Τέλος της runToolCall

function result(reply, options = []) { // Η μορφή που επιστρέφει η handleMessage: το options μπαίνει μόνο αν υπάρχουν επιλογές
  return options.length > 0 ? { reply, options } : { reply }; // Π.χ. { reply: "...", options: [{ label, value }] }
} // Τέλος της result

async function runConversationLoop(session, business, text, dateHints) { // Ο βρόχος tools: ρωτά το μοντέλο μέχρι να δώσει τελική απάντηση
  const previousBotMessage = session.earlier.findLast((m) => m.role === "assistant" && typeof m.content === "string" && m.content !== ""); // Τι είδε τελευταίο ο πελάτης
  const turn = { // Κατάσταση ΜΟΝΟ αυτού του γύρου
    sessionId: session.id, // Για να σημειωθεί στην κράτηση ποια συζήτηση την έκλεισε
    takenTime: null, // Ποια ζητούμενη ώρα βρέθηκε κλεισμένη
    dateHints, // Ποιες ημέρες είπε ο πελάτης
    confirmationAsked: isConfirmationQuestion(previousBotMessage?.content), // Ρωτήθηκε «Να κλείσω …;» ακριβώς πριν; Μόνο τότε επιτρέπεται createBooking
  }; // Τέλος της κατάστασης
  const events = []; // Όλα τα tool calls του γύρου ({ name, args, result }), για να φτιαχτούν τα κουμπιά
  for (let step = 1; step <= MAX_STEPS; step++) { // Το πολύ MAX_STEPS κλήσεις
    if (!(await db.tryUseLlmCall(nowParts().date, config.maxLlmCallsPerDay))) { // Ημερήσιο όριο κλήσεων (όλοι οι χρήστες μαζί): μετράει ΠΡΙΝ την κλήση
      console.error(`[bot] Ξεπεράστηκε το MAX_LLM_CALLS_PER_DAY = ${config.maxLlmCallsPerDay}· απάντηση χωρίς μοντέλο`); // Στο log
      await record(session, { role: "assistant", content: DAILY_LIMIT_REPLY }); // Στο ιστορικό
      return result(DAILY_LIMIT_REPLY); // Σταθερό μήνυμα, καμία κλήση στο LLM
    } // Τέλος του ελέγχου
    const messages = messagesToSend(session, business, text); // Τα μηνύματα αυτής της κλήσης
    const reply = await callApi({ messages, tools: TOOL_DEFINITIONS }); // Κλήση στο μοντέλο
    const toolCalls = reply.tool_calls ?? []; // Τα tools που ζήτησε (αν ζήτησε)

    if (toolCalls.length === 0) { // Καμία κλήση tool: αυτή είναι η τελική απάντηση
      const answer = (reply.content ?? "").trim(); // Το κείμενο
      await record(session, { role: "assistant", content: answer }); // Στο ιστορικό
      if (!answer) return result(ERROR_REPLY); // Αν ήρθε κενό, κάτι πήγε στραβά
      return result(answer, buildOptions(events, session.booking, answer, { business, userText: text })); // Η απάντηση και τα κουμπιά που προκύπτουν από τα tools
    } // Τέλος του ελέγχου

    await record(session, { role: "assistant", content: reply.content ?? null, tool_calls: toolCalls }); // Το αίτημα του μοντέλου. content: null, ποτέ undefined
    let fixedReply = null; // Έτοιμη απάντηση από κάποιο tool (π.χ. «Η ώρα είναι κλεισμένη»)
    for (const call of toolCalls) { // Κάθε tool που ζητήθηκε
      const args = parseArguments(call.function.arguments); // Κείμενο JSON → αντικείμενο (ή null)
      const toolResult = await runToolCall(call, args, turn); // Το τρέχει (και το τυπώνει στο log), με τον έλεγχο «όχι άλλη ώρα»
      applyToolResult(session, call.function.name, args, toolResult); // Ενημερώνει τη μνήμη
      events.push({ name: call.function.name, args, result: toolResult }); // Το κρατά για τα κουμπιά
      await record(session, { role: "tool", tool_call_id: call.id, content: JSON.stringify(toolResult) }); // Το αποτέλεσμα πίσω στο μοντέλο
      if (typeof toolResult.replyToCustomer === "string") fixedReply = toolResult.replyToCustomer; // Το κρατά για μετά: πρώτα πρέπει να απαντηθούν ΟΛΑ τα tool_calls
    } // Τέλος του βρόχου των tools

    if (fixedReply !== null) { // Ο κώδικας έχει ήδη την ακριβή απάντηση: δεν τη δίνουμε στο μοντέλο να την ξαναγράψει
      await record(session, { role: "assistant", content: fixedReply }); // Στο ιστορικό, ώστε το μοντέλο να ξέρει τι είδε ο πελάτης
      return result(fixedReply, buildOptions(events, session.booking, fixedReply, { business, userText: text })); // Ο γύρος τελειώνει εδώ, με κουμπιά για τις κοντινές ελεύθερες ώρες
    } // Τέλος του ελέγχου
  } // Τέλος του βρόχου των βημάτων

  console.error(`[bot] Ξεπεράστηκε το MAX_STEPS = ${MAX_STEPS}`); // Στο log
  await record(session, { role: "assistant", content: TOO_MANY_STEPS_REPLY }); // Κλείνει σωστά το ιστορικό μετά τα tool
  return result(TOO_MANY_STEPS_REPLY); // Ευγενικό μήνυμα, χωρίς κουμπιά
} // Τέλος της runConversationLoop

export async function handleMessage(userId, text) { // Η μόνη συνάρτηση που χρειάζεται ένα κανάλι
  if (await db.isSessionIdle(userId, config.conversationIdleMinutes)) await db.deleteSession(userId); // Πάνω από μία ώρα (προεπιλογή) χωρίς κίνηση: νέα συζήτηση. Οι κρατήσεις μένουν
  const session = await loadSession(userId); // Κατάσταση και ιστορικό από τη βάση
  const userMessage = { role: "user", content: text }; // Το νέο μήνυμα
  await record(session, userMessage); // Στη βάση αποθηκεύεται ΑΥΤΟ που έγραψε ο πελάτης (χωρίς τις σημειώσεις του κώδικα)
  try { // Κανένα σφάλμα δεν ρίχνει το πρόγραμμα
    const dates = resolveRelativeDates(text); // Ημέρες και ημερομηνίες του μηνύματος, υπολογισμένες από τον κώδικα
    if (dates.ask) { // Δεν είναι σαφές ποια μέρα εννοεί (π.χ. «Τετάρτη 14/12»): ρωτά ο κώδικας, με κουμπιά
      await record(session, { role: "assistant", content: dates.ask.reply }); // Στο ιστορικό, ώστε το μοντέλο να ξέρει τι ρωτήθηκε
      session.pendingRequest ??= text; // Θυμάται το αρχικό αίτημα (με την ώρα, το όνομα κ.λπ.) για όταν διαλέξει μέρα
      return result(dates.ask.reply, dates.ask.options); // Χωρίς κλήση στο μοντέλο
    } // Τέλος του ελέγχου
    const notes = []; // Σημειώσεις του κώδικα για το μοντέλο
    if (dates.note) notes.push(dates.note); // Οι σωστές ημερομηνίες
    if (session.pendingRequest && dates.mentions.length > 0) { // Ο πελάτης μόλις απάντησε στην ερώτηση για την ημέρα
      notes.push(`[Σημείωση κώδικα (όχι από τον πελάτη): αυτή είναι η απάντηση στην ερώτηση για την ημέρα. Συνέχισε το αρχικό αίτημα του πελάτη «${session.pendingRequest}» με την ημερομηνία που διάλεξε τώρα.]`); // Για να μη χαθούν ώρα και όνομα
    } // Τέλος του ελέγχου
    session.pendingRequest = null; // Ισχύει μόνο για το αμέσως επόμενο μήνυμα
    if (notes.length > 0) userMessage.content = `${text}\n\n${notes.join("\n")}`; // Οι σημειώσεις μόνο στο μήνυμα προς το μοντέλο αυτού του γύρου (η βάση έχει ήδη το καθαρό κείμενο)
    const business = loadBusiness(); // Φρέσκα στοιχεία από το business.json
    const dateHints = dates.mentions.filter((m) => m.date); // Οι ημέρες που είπε ο πελάτης, για τον έλεγχο στα tools
    return await runConversationLoop(session, business, text, dateHints); // Ο βρόχος tools
  } catch (error) { // Σφάλμα παρόχου, χαλασμένο business.json κ.λπ.
    logError("bot", error); // Στο log, σύντομα (ο πελάτης παίρνει μόνο το γενικό ERROR_REPLY)
    await record(session, { role: "assistant", content: ERROR_REPLY }); // Μένει στο ιστορικό, ώστε το μοντέλο να ξέρει τι έγινε (π.χ. αν η κράτηση είχε ήδη γραφτεί)
    return result(ERROR_REPLY); // Ευγενικό μήνυμα, χωρίς κουμπιά
  } finally { // Σε κάθε περίπτωση
    await saveSession(session); // Η κατάσταση (κράτηση, pendingRequest) πίσω στη βάση· στη μνήμη δεν μένει τίποτα
  } // Τέλος του try/catch/finally
} // Τέλος της handleMessage
