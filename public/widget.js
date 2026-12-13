// widget.js — αυτόνομο widget συνομιλίας για το barbershop chatbot.
// Ενσωμάτωση σε οποιαδήποτε σελίδα με ένα script tag:
//   <script src="https://ο-server-σου/widget.js" data-api="https://ο-server-σου" defer></script>
// Χωρίς data-api, το widget μιλά με τον server από τον οποίο φορτώθηκε το ίδιο το widget.js.
// Προαιρετικά: data-title="..." για τον τίτλο και data-welcome="..." για το μήνυμα καλωσορίσματος.

(function () { // Όλα μέσα σε μια συνάρτηση, ώστε καμία μεταβλητή μας να μη «διαρρέει» στη σελίδα που μας φιλοξενεί
  "use strict"; // Αυστηρή λειτουργία: κάποια λάθη γίνονται σφάλματα αντί να περνούν σιωπηλά

  // ---------- 1) Ρυθμίσεις από το script tag ----------

  const script = document.currentScript || document.querySelector('script[src*="widget.js"]'); // Το δικό μας script tag (το δεύτερο, για σιγουριά)
  if (!script) { // Χωρίς script tag δεν ξέρουμε πού είναι ο server
    console.error("[widget] Δεν βρέθηκε το script tag του widget."); // Μήνυμα για τον προγραμματιστή
    return; // Σταματά χωρίς να χαλάσει τη σελίδα
  } // Τέλος του ελέγχου

  const API_BASE = (script.dataset.api || new URL(script.src, location.href).origin).replace(/\/+$/, ""); // Το data-api, αλλιώς ο server από όπου ήρθε το widget.js
  const TITLE = script.dataset.title || "Κράτηση ραντεβού"; // Ο τίτλος του παραθύρου
  const WELCOME = script.dataset.welcome || "Γεια σας! Είμαι ο ψηφιακός βοηθός του κουρείου. Ρωτήστε με για τιμές και ωράριο, ή κλείστε ραντεβού."; // Το πρώτο μήνυμα
  const ERROR_TEXT = "Συγγνώμη, δεν μπόρεσα να απαντήσω αυτή τη στιγμή. Δοκιμάστε ξανά σε λίγο ή καλέστε μας."; // Σε οποιοδήποτε σφάλμα
  const TIMEOUT_TEXT = "Συγγνώμη, το bot αργεί να απαντήσει αυτή τη στιγμή. Δοκιμάστε ξανά σε λίγο ή καλέστε μας."; // Όταν περάσουν τα 90"
  const TYPING_TEXT = "γράφει..."; // Η κανονική ένδειξη αναμονής
  const SLOW_TEXT = "Το bot ξεκινά, δώσε μου λίγο..."; // Μετά από 3": ο server μάλλον «ξυπνά» (δωρεάν hosting που κοιμάται όταν δεν έχει κίνηση)
  const SLOW_MS = 3_000; // Πότε αλλάζει η ένδειξη
  const STORAGE_KEY = "barbershop-chat-session"; // Το κλειδί στο localStorage
  const MAX_LENGTH = 500; // Ίδιο όριο με τον server
  const IDLE_MINUTES = 60; // Ίδιο με το CONVERSATION_IDLE_MINUTES του server: μετά από τόση αδράνεια η συζήτηση ξεκινά από την αρχή
  const TIMEOUT_MS = 90_000; // Ένας server που «ξυπνά» θέλει έως ~1 λεπτό, και μετά μπορεί να καλέσει το μοντέλο αρκετές φορές· μετά από 90" εγκαταλείπουμε

  // ---------- 2) sessionId: ένα τυχαίο id ανά επισκέπτη ----------

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // Ο server δέχεται μόνο sessionId σε μορφή UUID

  function newId() { // Τυχαίο UUID (έκδοση 4) που δεν μαντεύεται
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID(); // Π.χ. "3f2b…": υπάρχει μόνο σε https ή localhost
    const bytes = crypto.getRandomValues(new Uint8Array(16)); // Εναλλακτικά: 16 τυχαία bytes (δουλεύει και σε απλό http)
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // Τα bits της «έκδοσης 4», όπως ορίζει το πρότυπο
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // Τα bits της «παραλλαγής»
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""); // 32 δεκαεξαδικοί χαρακτήρες
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`; // Με παύλες: 8-4-4-4-12
  } // Τέλος της newId

  function loadSessionId() { // Διαβάζει το id από το localStorage, ή φτιάχνει καινούργιο
    try { // Το localStorage μπορεί να είναι μπλοκαρισμένο (ιδιωτική περιήγηση, ρυθμίσεις cookies, iframe)
      const saved = localStorage.getItem(STORAGE_KEY); // Το αποθηκευμένο id
      if (saved && UUID.test(saved)) return saved; // Έγκυρο UUID: η συζήτηση συνεχίζεται μετά από ανανέωση της σελίδας
      const id = newId(); // Καινούργιο
      localStorage.setItem(STORAGE_KEY, id); // Το αποθηκεύει για την επόμενη φορά
      return id; // Το επιστρέφει
    } catch { // Χωρίς localStorage
      return newId(); // Id μόνο για όσο είναι ανοιχτή η σελίδα
    } // Τέλος του try/catch
  } // Τέλος της loadSessionId

  const SESSION_ID = loadSessionId(); // Μία φορά στην αρχή, ώστε όλα τα μηνύματα να έχουν το ίδιο id

  // ---------- 3) Στυλ (μένουν μέσα στο Shadow DOM: ούτε επηρεάζουν τη σελίδα ούτε επηρεάζονται από αυτήν) ----------

  const STYLES = `
    :host { all: initial; } /* Μηδενίζει ό,τι κληρονομεί από τη σελίδα */
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }

    .root {
      --bg: #141414; --panel: #1b1b1b; --surface: #262626; --line: #333;
      --text: #f2efe9; --muted: #a8a29a; --accent: #c9a24b; --accent-text: #141414; --danger: #ffb4a6;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 15px; line-height: 1.45; color: var(--text);
    }

    .launcher {
      position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;
      width: 60px; height: 60px; border-radius: 50%; border: 0; cursor: pointer;
      background: var(--accent); color: var(--accent-text);
      display: grid; place-items: center; box-shadow: 0 6px 20px rgba(0,0,0,.45);
    }
    .launcher svg { width: 28px; height: 28px; }

    .panel {
      position: fixed; right: 20px; bottom: 92px; z-index: 2147483000;
      width: 370px; height: min(580px, calc(100vh - 120px));
      display: flex; flex-direction: column; overflow: hidden;
      background: var(--panel); border: 1px solid var(--line); border-radius: 14px;
      box-shadow: 0 16px 40px rgba(0,0,0,.55);
    }

    .header {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 14px 16px; background: var(--bg); border-bottom: 2px solid var(--accent);
    }
    .title { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: .02em; }
    .close {
      width: 40px; height: 40px; border: 0; border-radius: 8px; cursor: pointer;
      background: transparent; color: var(--muted); font-size: 24px; line-height: 1;
    }
    .close:hover { color: var(--text); background: var(--surface); }

    .log {
      flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px;
      overscroll-behavior: contain; /* Το scroll μέσα στο παράθυρο δεν κουνάει τη σελίδα */
    }
    .msg {
      max-width: 85%; padding: 10px 13px; border-radius: 12px;
      white-space: pre-wrap; overflow-wrap: anywhere; /* Κρατά τις αλλαγές γραμμής (π.χ. τις ώρες σε 2 στήλες) */
      font-variant-numeric: tabular-nums; /* Τα ψηφία έχουν ίδιο πλάτος, ώστε οι στήλες να στοιχίζονται */
    }
    .bot { align-self: flex-start; background: var(--surface); border-bottom-left-radius: 4px; }
    .user { align-self: flex-end; background: var(--accent); color: var(--accent-text); border-bottom-right-radius: 4px; }
    .error { color: var(--danger); }
    .typing { align-self: flex-start; color: var(--muted); font-style: italic; padding: 2px 4px; }

    .options { display: flex; flex-wrap: wrap; gap: 6px; align-self: flex-start; max-width: 100%; } /* Τα quick replies κάτω από την απάντηση */
    .option {
      padding: 7px 12px; border-radius: 999px; cursor: pointer;
      border: 1px solid var(--accent); background: transparent; color: var(--accent);
      font: inherit; font-size: 14px; font-variant-numeric: tabular-nums;
    }
    .option:hover { background: var(--accent); color: var(--accent-text); }
    .option:disabled { opacity: .5; cursor: not-allowed; }
    .option:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

    .form { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--line); background: var(--bg); }
    .input {
      flex: 1; min-width: 0; padding: 11px 12px; border-radius: 10px;
      border: 1px solid var(--line); background: var(--surface); color: var(--text);
      font: inherit; font-size: 16px; /* 16px: αλλιώς το iPhone κάνει zoom όταν πατάς στο πεδίο */
    }
    .input::placeholder { color: var(--muted); }
    .send {
      padding: 0 16px; border: 0; border-radius: 10px; cursor: pointer;
      background: var(--accent); color: var(--accent-text); font: inherit; font-weight: 600;
    }
    .send:disabled { opacity: .5; cursor: not-allowed; }

    .launcher:focus-visible, .close:focus-visible, .send:focus-visible, .input:focus-visible {
      outline: 2px solid var(--accent); outline-offset: 2px; /* Ορατό περίγραμμα για όσους χρησιμοποιούν πληκτρολόγιο */
    }

    @media (max-width: 480px) { /* Κινητό: το παράθυρο πιάνει όλη την οθόνη */
      .panel { inset: 0; width: 100%; height: 100%; border-radius: 0; border: 0; }
      .launcher { right: 16px; bottom: 16px; }
    }
  `; // Τέλος των στυλ

  // ---------- 4) Κατασκευή του DOM (μόνο createElement/textContent, ποτέ innerHTML) ----------

  function el(tag, attributes, text) { // Φτιάχνει ένα στοιχείο με ιδιότητες και (προαιρετικά) κείμενο
    const node = document.createElement(tag); // Το στοιχείο
    for (const [name, value] of Object.entries(attributes || {})) node.setAttribute(name, value); // Οι ιδιότητες
    if (text !== undefined) node.textContent = text; // Το κείμενο ως σκέτο κείμενο, ποτέ ως HTML
    return node; // Το στοιχείο
  } // Τέλος της el

  function chatIcon() { // Το εικονίδιο του κουμπιού (συννεφάκι συνομιλίας), φτιαγμένο χωρίς innerHTML
    const ns = "http://www.w3.org/2000/svg"; // Τα SVG θέλουν δικό τους namespace
    const svg = document.createElementNS(ns, "svg"); // Το SVG
    svg.setAttribute("viewBox", "0 0 24 24"); // Το σύστημα συντεταγμένων
    svg.setAttribute("aria-hidden", "true"); // Διακοσμητικό: το κουμπί έχει ήδη aria-label
    const path = document.createElementNS(ns, "path"); // Το σχήμα
    path.setAttribute("fill", "currentColor"); // Παίρνει το χρώμα του κειμένου του κουμπιού
    path.setAttribute("d", "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm3 6a1.5 1.5 0 1 0 0 .01zm5 0a1.5 1.5 0 1 0 0 .01zm5 0a1.5 1.5 0 1 0 0 .01z"); // Συννεφάκι με τρεις τελείες
    svg.append(path); // Το σχήμα μέσα στο SVG
    return svg; // Το εικονίδιο
  } // Τέλος της chatIcon

  const host = el("div", { id: "barbershop-chat-widget" }); // Το μόνο στοιχείο που προσθέτουμε στη σελίδα
  const shadow = host.attachShadow({ mode: "open" }); // Το Shadow DOM: απομονωμένο κομμάτι με δικά του στυλ

  const root = el("div", { class: "root" }); // Περιέχει όλα τα υπόλοιπα
  const launcher = el("button", { class: "launcher", type: "button", "aria-label": "Άνοιγμα συνομιλίας", "aria-expanded": "false", "aria-controls": "chat-panel" }); // Το στρογγυλό κουμπί
  launcher.append(chatIcon()); // Το εικονίδιο μέσα στο κουμπί

  const panel = el("section", { class: "panel", id: "chat-panel", role: "dialog", "aria-label": TITLE, hidden: "" }); // Το παράθυρο, κρυφό στην αρχή
  const header = el("div", { class: "header" }); // Η πάνω μπάρα
  const title = el("h2", { class: "title" }, TITLE); // Ο τίτλος
  const closeButton = el("button", { class: "close", type: "button", "aria-label": "Κλείσιμο συνομιλίας" }, "×"); // Το κουμπί κλεισίματος
  header.append(title, closeButton); // Στη μπάρα

  const log = el("div", { class: "log", role: "log", "aria-live": "polite", "aria-label": "Μηνύματα συνομιλίας" }); // Τα μηνύματα· οι αναγνώστες οθόνης διαβάζουν όσα προστίθενται
  const typing = el("div", { class: "typing", hidden: "" }, TYPING_TEXT); // Η ένδειξη αναμονής

  const form = el("form", { class: "form" }); // Η φόρμα αποστολής (το Enter την υποβάλλει μόνο του)
  const input = el("input", { class: "input", type: "text", maxlength: String(MAX_LENGTH), placeholder: "Γράψτε το μήνυμά σας…", "aria-label": "Το μήνυμά σας", autocomplete: "off", enterkeyhint: "send" }); // Το πεδίο κειμένου
  const sendButton = el("button", { class: "send", type: "submit" }, "Αποστολή"); // Το κουμπί αποστολής
  form.append(input, sendButton); // Στη φόρμα

  panel.append(header, log, form); // Το παράθυρο ολόκληρο
  root.append(launcher, panel); // Κουμπί και παράθυρο
  shadow.append(el("style", {}, STYLES), root); // Τα στυλ και το περιεχόμενο μέσα στο Shadow DOM

  // ---------- 5) Μηνύματα ----------

  function scrollToBottom() { // Δείχνει πάντα το πιο πρόσφατο μήνυμα
    log.scrollTop = log.scrollHeight; // Τέρμα κάτω
  } // Τέλος της scrollToBottom

  function addMessage(text, who, isError) { // Προσθέτει ένα μήνυμα ("bot" ή "user")
    const bubble = el("div", { class: `msg ${who}${isError ? " error" : ""}` }, text); // textContent: ό,τι κι αν γράψει κάποιος, εμφανίζεται ως κείμενο, δεν εκτελείται
    log.insertBefore(bubble, typing.parentNode === log ? typing : null); // Πάντα πάνω από το «γράφει...» (αν έχει μπει στη λίστα)
    scrollToBottom(); // Στο νέο μήνυμα
  } // Τέλος της addMessage

  function removeOptions() { // Σβήνει όποια κουμπιά επιλογών υπάρχουν (ισχύουν μόνο για την τελευταία απάντηση)
    log.querySelectorAll(".options").forEach((group) => group.remove()); // Όλες οι ομάδες κουμπιών
  } // Τέλος της removeOptions

  function addOptions(options) { // Δείχνει τα quick replies ως κουμπιά κάτω από την απάντηση
    const valid = Array.isArray(options) ? options.filter((o) => o && typeof o.label === "string" && typeof o.value === "string") : []; // Μόνο σωστά { label, value }
    if (valid.length === 0) return; // Τίποτα να δείξουμε
    const group = el("div", { class: "options", role: "group", "aria-label": "Γρήγορες απαντήσεις" }); // Η ομάδα κουμπιών
    for (const option of valid) { // Κάθε επιλογή
      const button = el("button", { class: "option", type: "button" }, option.label); // Το label με textContent, όπως και τα μηνύματα
      button.addEventListener("click", () => sendText(option.value)); // Στέλνει το value ως κανονικό μήνυμα
      group.append(button); // Στην ομάδα
    } // Τέλος του βρόχου
    log.insertBefore(group, typing.parentNode === log ? typing : null); // Πάνω από το «γράφει...»
    scrollToBottom(); // Να φαίνονται
  } // Τέλος της addOptions

  let slowTimer = null; // Ο χρονομετρητής των 3"

  function setWaiting(waiting) { // Αλλάζει την κατάσταση «περιμένουμε απάντηση»
    clearTimeout(slowTimer); // Σταματά τον προηγούμενο χρονομετρητή (αν υπάρχει)
    typing.textContent = TYPING_TEXT; // Πάντα ξεκινά από το «γράφει...»
    if (waiting) slowTimer = setTimeout(() => { typing.textContent = SLOW_TEXT; }, SLOW_MS); // Αν αργήσει πάνω από 3", εξηγεί γιατί
    typing.hidden = !waiting; // Δείχνει ή κρύβει το «γράφει...»
    sendButton.disabled = waiting; // Δεν αφήνει δεύτερη αποστολή μέχρι να έρθει απάντηση
    log.setAttribute("aria-busy", String(waiting)); // Ενημερώνει τους αναγνώστες οθόνης
    if (waiting) log.append(typing); // Το «γράφει...» πάντα στο τέλος
    scrollToBottom(); // Να φαίνεται
  } // Τέλος της setWaiting

  // ---------- 6) Αποστολή στον server ----------

  let waiting = false; // Αν περιμένουμε απάντηση (μπλοκάρει και το Enter, όχι μόνο το κουμπί)

  async function askServer(message) { // Στέλνει το μήνυμα και επιστρέφει { reply, options } (ή πετάει σφάλμα)
    const response = await fetch(`${API_BASE}/chat`, { // POST /chat
      method: "POST", // Στέλνουμε δεδομένα
      headers: { "Content-Type": "application/json" }, // Σώμα JSON
      body: JSON.stringify({ sessionId: SESSION_ID, message }), // Η μορφή που περιμένει ο server
      signal: AbortSignal.timeout(TIMEOUT_MS), // Δεν περιμένουμε για πάντα
    }); // Τέλος του fetch
    const data = await response.json().catch(() => ({})); // Το σώμα ως JSON (κενό αντικείμενο αν δεν είναι JSON)
    if (response.status === 429 && typeof data.error === "string") return { reply: data.error, limited: true }; // Όριο μηνυμάτων: δείχνουμε το ελληνικό μήνυμα του server
    if (!response.ok || typeof data.reply !== "string") throw new Error(`HTTP ${response.status}: ${data.error ?? "χωρίς reply"}`); // Οτιδήποτε απρόσμενο
    return { reply: data.reply, options: data.options }; // Η απάντηση του bot και (ίσως) οι επιλογές
  } // Τέλος της askServer

  function send(event) { // Τρέχει όταν υποβάλλεται η φόρμα (κουμπί ή Enter)
    event.preventDefault(); // Η φόρμα να μην ανανεώσει τη σελίδα
    if (sendText(input.value)) input.value = ""; // Άδειο πεδίο, μόνο αν το μήνυμα όντως στάλθηκε
  } // Τέλος της send

  function sendText(text) { // Στέλνει ένα μήνυμα (από το πεδίο ή από κουμπί επιλογής)· επιστρέφει true αν ξεκίνησε η αποστολή
    const message = String(text).trim().slice(0, MAX_LENGTH); // Χωρίς κενά στις άκρες, έως 500 χαρακτήρες
    if (message === "" || waiting) return false; // Κενό, ή περιμένουμε ήδη απάντηση
    talk(message); // Η αποστολή τρέχει ασύγχρονα
    return true; // Ξεκίνησε
  } // Τέλος της sendText

  // ---------- 6α) Αδράνεια: μετά από IDLE_MINUTES χωρίς μήνυμα, καθαρή οθόνη ----------
  // Για σελίδα που έμεινε ανοιχτή. Σε νέα επίσκεψη το /history επιστρέφει ήδη κενό, και ο server σβήνει την παλιά συζήτηση στο επόμενο μήνυμα.

  let lastActivity = Date.now(); // Η τελευταία φορά που στάλθηκε ή ήρθε μήνυμα

  function clearIfIdle() { // Αν πέρασε η ώρα, σβήνει τα μηνύματα από την οθόνη και ξαναδείχνει το καλωσόρισμα
    if (!historyRequested || Date.now() - lastActivity < IDLE_MINUTES * 60_000) return; // Δεν έχει ανοίξει ακόμα, ή η συζήτηση είναι πρόσφατη
    log.replaceChildren(); // Όλα τα παλιά μηνύματα και κουμπιά (το «γράφει...» ξαναμπαίνει όταν χρειαστεί)
    addMessage(WELCOME, "bot"); // Από την αρχή
    lastActivity = Date.now(); // Νέα συζήτηση
  } // Τέλος της clearIfIdle

  async function talk(message) { // Η πραγματική αποστολή και η εμφάνιση της απάντησης
    clearIfIdle(); // Αν το παράθυρο έμεινε ανοιχτό πάνω από μία ώρα, το νέο μήνυμα ξεκινά καθαρή συζήτηση (όπως και στον server)
    lastActivity = Date.now(); // Κίνηση
    waiting = true; // Από εδώ και πέρα δεν δεχόμαστε δεύτερη αποστολή
    removeOptions(); // Τα κουμπιά της προηγούμενης απάντησης εξαφανίζονται (είτε πατήθηκαν είτε γράφτηκε κάτι άλλο)
    addMessage(message, "user"); // Το μήνυμα του χρήστη στην οθόνη
    setWaiting(true); // «γράφει...» και απενεργοποιημένο κουμπί
    try { // Η κλήση μπορεί να αποτύχει (δίκτυο, server, timeout)
      const { reply, options, limited } = await askServer(message); // Η απάντηση
      addMessage(reply, "bot", limited === true); // Στην οθόνη (το μήνυμα ορίου με το στυλ του σφάλματος)
      addOptions(options); // Και τα κουμπιά, αν υπάρχουν
    } catch (error) { // Οποιοδήποτε σφάλμα
      console.error("[widget]", error); // Οι λεπτομέρειες μόνο στην κονσόλα του προγραμματιστή
      addMessage(error?.name === "TimeoutError" ? TIMEOUT_TEXT : ERROR_TEXT, "bot", true); // Ευγενικό μήνυμα για τον πελάτη (ξεχωριστό όταν πέρασαν τα 90")
    } finally { // Σε κάθε περίπτωση
      lastActivity = Date.now(); // Η απάντηση ήρθε τώρα
      waiting = false; // Ξανά διαθέσιμο
      setWaiting(false); // Κρύβει το «γράφει...» και ενεργοποιεί το κουμπί
      input.focus(); // Ο κέρσορας πίσω στο πεδίο
    } // Τέλος του try/catch/finally
  } // Τέλος της talk

  // ---------- 6β) Ιστορικό: η προηγούμενη συζήτηση, όταν ανοίγει το παράθυρο ----------

  let historyRequested = false; // Ζητείται μόνο μία φορά ανά φόρτωση της σελίδας

  async function fetchHistory() { // GET /history· επιστρέφει πίνακα { role, text } (κενό σε οποιοδήποτε πρόβλημα)
    try { // Το ιστορικό είναι «καλό να υπάρχει»: αν αποτύχει, απλώς ξεκινάμε χωρίς αυτό
      const url = `${API_BASE}/history?sessionId=${encodeURIComponent(SESSION_ID)}`; // Το sessionId κωδικοποιημένο για URL
      const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }); // Με όριο χρόνου
      const data = await response.json().catch(() => ({})); // JSON ή κενό αντικείμενο
      return response.ok && Array.isArray(data.messages) ? data.messages : []; // Μόνο σωστή απάντηση
    } catch (error) { // Δίκτυο, timeout κ.λπ.
      console.error("[widget] Ιστορικό:", error); // Μόνο για τον προγραμματιστή
      return []; // Χωρίς ιστορικό
    } // Τέλος του try/catch
  } // Τέλος της fetchHistory

  async function loadHistory() { // Δείχνει καλωσόρισμα και, από κάτω, τα μηνύματα της προηγούμενης επίσκεψης
    historyRequested = true; // Όχι δεύτερη φορά
    waiting = true; // Όσο φορτώνει, δεν στέλνεται μήνυμα (θα έμπαινε σε λάθος σειρά)
    setWaiting(true); // «γράφει...» και απενεργοποιημένο κουμπί
    const messages = await fetchHistory(); // Από τον server (κενό αν η συζήτηση έμεινε αδρανής πάνω από μία ώρα)
    lastActivity = Date.now(); // Μετράμε από τώρα
    addMessage(WELCOME, "bot"); // Πάντα πρώτο το καλωσόρισμα
    for (const m of messages) { // Κάθε παλιό μήνυμα
      if (typeof m?.text === "string" && (m.role === "user" || m.role === "assistant")) addMessage(m.text, m.role === "user" ? "user" : "bot"); // Με textContent, όπως όλα
    } // Τέλος του βρόχου
    waiting = false; // Ξανά διαθέσιμο
    setWaiting(false); // Κρύβει το «γράφει...»
    input.focus(); // Έτοιμο για γράψιμο
  } // Τέλος της loadHistory

  // ---------- 7) Άνοιγμα, κλείσιμο, πληκτρολόγιο ----------

  function open() { // Ανοίγει το παράθυρο
    panel.hidden = false; // Το δείχνει
    launcher.setAttribute("aria-expanded", "true"); // Για αναγνώστες οθόνης
    launcher.setAttribute("aria-label", "Κλείσιμο συνομιλίας"); // Το κουμπί τώρα κλείνει
    if (!historyRequested) loadHistory(); // Την πρώτη φορά: καλωσόρισμα και η προηγούμενη συζήτηση από τον server
    else if (!waiting) clearIfIdle(); // Αργότερα: αν πέρασε μία ώρα χωρίς μήνυμα, καθαρή οθόνη
    input.focus(); // Έτοιμο για γράψιμο
  } // Τέλος της open

  function close() { // Κλείνει το παράθυρο
    panel.hidden = true; // Το κρύβει (η συζήτηση μένει όπως ήταν)
    launcher.setAttribute("aria-expanded", "false"); // Για αναγνώστες οθόνης
    launcher.setAttribute("aria-label", "Άνοιγμα συνομιλίας"); // Το κουμπί τώρα ανοίγει
    launcher.focus(); // Η εστίαση επιστρέφει στο κουμπί, ώστε ο χρήστης πληκτρολογίου να μη «χαθεί»
  } // Τέλος της close

  launcher.addEventListener("click", () => (panel.hidden ? open() : close())); // Το κουμπί ανοιγοκλείνει
  closeButton.addEventListener("click", close); // Το × κλείνει
  form.addEventListener("submit", send); // Κουμπί «Αποστολή» ή Enter στο πεδίο
  panel.addEventListener("keydown", (event) => { // Πλήκτρα μέσα στο παράθυρο
    if (event.key === "Escape") close(); // Escape: κλείσιμο
  }); // Τέλος του keydown

  // ---------- 8) Εκκίνηση ----------

  function mount() { // Βάζει το widget στη σελίδα
    document.body.append(host); // Στο τέλος του body
  } // Τέλος της mount

  function warmUp() { // GET /health μόλις φορτώσει η σελίδα: αν ο server «κοιμάται», ξυπνά όσο ο επισκέπτης διαβάζει τη σελίδα
    fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => {}); // Η απάντηση δεν μας ενδιαφέρει· ούτε το σφάλμα (θα φανεί, αν χρειαστεί, στο πρώτο μήνυμα)
  } // Τέλος της warmUp

  warmUp(); // Αμέσως, πριν καν ανοίξει το παράθυρο
  if (document.body) mount(); // Η σελίδα έχει ήδη body (π.χ. script με defer ή στο τέλος του body)
  else document.addEventListener("DOMContentLoaded", mount); // Αλλιώς περιμένει να φορτώσει η σελίδα
})(); // Τρέχει αμέσως
