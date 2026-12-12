// llm.js — η ΜΟΝΗ θέση του προγράμματος που μιλάει με τον πάροχο του μοντέλου (OpenAI-compatible API)

import { config } from "./config.js"; // Οι ρυθμίσεις (κλειδί, endpoint, μοντέλο, θερμοκρασία)

const TIMEOUT_MS = 30_000; // Μετά από 30 δευτερόλεπτα χωρίς απάντηση, εγκαταλείπουμε
const RETRY_WAIT_MS = 1_500; // Πόσο περιμένουμε πριν από τη δεύτερη προσπάθεια
const LOG_LIMIT = 300; // Πόσους χαρακτήρες από το σφάλμα του παρόχου γράφουμε στο log

export class LlmError extends Error {} // Δικός μας τύπος σφάλματος, ώστε το bot.js να ξέρει ότι έφταιξε ο πάροχος

function wait(ms) { // Μια μικρή παύση, που δουλεύει με await
  return new Promise((resolve) => setTimeout(resolve, ms)); // Ολοκληρώνεται μετά από ms χιλιοστά του δευτερολέπτου
} // Τέλος της wait

function hideKey(text) { // Σιγουριά: αν ο πάροχος επιστρέψει το κλειδί μέσα στο σφάλμα, το κρύβουμε
  return text.split(config.apiKey).join("***"); // Αντικαθιστά κάθε εμφάνιση του κλειδιού με ***
} // Τέλος της hideKey

function shouldRetry(status) { // Σε ποια σφάλματα αξίζει δεύτερη προσπάθεια
  return status === 429 || status >= 500; // 429: πολλά αιτήματα, 5xx: προσωρινό πρόβλημα του παρόχου
} // Τέλος της shouldRetry

async function sendOnce(body) { // Στέλνει ένα αίτημα και επιστρέφει την απάντηση του fetch
  try { // Το fetch πετάει σφάλμα σε πρόβλημα δικτύου ή timeout
    return await fetch(`${config.baseUrl}/chat/completions`, { // Το endpoint των chat completions
      method: "POST", // Στέλνουμε δεδομένα
      headers: { // Οι κεφαλίδες
        "Content-Type": "application/json", // Το σώμα είναι JSON
        Authorization: `Bearer ${config.apiKey}`, // Η ταυτοποίηση
      }, // Τέλος των κεφαλίδων
      body: JSON.stringify(body), // Το σώμα του αιτήματος ως κείμενο
      signal: AbortSignal.timeout(TIMEOUT_MS), // Ακυρώνει το αίτημα αν αργήσει πάνω από 30"
    }); // Τέλος του fetch
  } catch (error) { // Δεν φτάσαμε καν στον πάροχο ή αργήσαμε
    const reason = error.name === "TimeoutError" ? `timeout ${TIMEOUT_MS / 1000}"` : hideKey(error.message).slice(0, LOG_LIMIT); // Ποιο ήταν το πρόβλημα (σύντομα, χωρίς κλειδί)
    console.error(`[LLM] Αποτυχία σύνδεσης: ${reason}`); // Στο log
    throw new LlmError(`Αποτυχία σύνδεσης: ${reason}`); // Ελεγχόμενο σφάλμα
  } // Τέλος του try/catch
} // Τέλος της sendOnce

export async function callApi({ messages, tools }) { // Στέλνει τα μηνύματα (και τα tools) και επιστρέφει το μήνυμα του μοντέλου
  const body = { model: config.model, messages, temperature: config.temperature, max_tokens: config.maxTokens }; // Το βασικό σώμα· το max_tokens βάζει ταβάνι στο κόστος κάθε απάντησης
  if (tools && tools.length > 0) body.tools = tools; // Τα tools μπαίνουν μόνο αν υπάρχουν

  for (let attempt = 1; attempt <= 2; attempt++) { // Το πολύ 2 προσπάθειες: η κανονική και ένα retry
    const response = await sendOnce(body); // Στέλνει το αίτημα

    if (response.ok) { // Όλα καλά (κωδικός 2xx)
      const data = await response.json(); // Μετατρέπει την απάντηση σε αντικείμενο
      const message = data.choices?.[0]?.message; // Το μήνυμα του μοντέλου
      if (!message) throw new LlmError("Η απάντηση του παρόχου δεν είχε μήνυμα"); // Σπάνιο, αλλά ελέγχεται
      return message; // Επιστρέφει { role, content, tool_calls? }
    } // Τέλος του ελέγχου

    const errorBody = hideKey(await response.text()).slice(0, LOG_LIMIT); // Το σώμα του σφάλματος χωρίς το κλειδί, κομμένο (μπορεί να περιέχει κομμάτια των μηνυμάτων)
    console.error(`[LLM] Σφάλμα ${response.status} από τον πάροχο: ${errorBody}`); // Στο log μόνο· ο πελάτης βλέπει γενικό μήνυμα

    if (attempt === 1 && shouldRetry(response.status)) { // Προσωρινό σφάλμα στην πρώτη προσπάθεια
      console.error(`[LLM] Νέα προσπάθεια σε ${RETRY_WAIT_MS / 1000}"...`); // Ενημερώνει το log
      await wait(RETRY_WAIT_MS); // Μικρή αναμονή
      continue; // Πάει στη δεύτερη προσπάθεια
    } // Τέλος του ελέγχου
    throw new LlmError(`HTTP ${response.status}`); // Μόνιμο σφάλμα (π.χ. 401 κλειδί, 404 μοντέλο) ή απέτυχε και το retry
  } // Τέλος του βρόχου
} // Τέλος της callApi
