const TEXT = {
  en: {
    subtitle: "Episode's AI assistant",
    greeting: "Hi, I'm Cara, Episode's AI assistant in Madrid. Tell me your dates, or ask me about rooms, prices or tours.",
    inputLabel: "Your message",
    placeholder: "Write a message",
    log: "Conversation",
    send: "Send message",
    close: "Close chat",
    notice: "Cara is an AI and can make mistakes. Don't share ID or card details.",
    privacy: "Privacy",
    typing: "Cara is writing…",
    team: "Episode team",
    withTeam: "A colleague will reply here.",
    failed: "Your message could not be sent. Please try again.",
    tooMany: "Too many messages. Please wait a moment and try again.",
    email: "Email",
    sendCode: "Send code",
    code: "6-digit code",
    checkCode: "Confirm",
    otherEmail: "Use another email",
    codeSent: "If the address is correct, the code arrives in a minute. Check spam too.",
    verified: "Email confirmed.",
    invalid_email: "Check the email address.",
    too_many: "Too many tries. Please wait an hour or write to infomadrid@episode.life.",
    unavailable: "This isn't working right now. Please try again later.",
    wrong_code: "That code is not correct.",
    expired: "That code is no longer valid. Ask for a new one.",
  },
  es: {
    subtitle: "La asistente de IA de Episode",
    greeting: "Hola, soy Cara, la asistente de IA de Episode en Madrid. Dime tus fechas o pregúntame por habitaciones, precios o visitas.",
    inputLabel: "Tu mensaje",
    placeholder: "Escribe un mensaje",
    log: "Conversación",
    send: "Enviar mensaje",
    close: "Cerrar el chat",
    notice: "Cara es una IA y puede equivocarse. No compartas tu DNI ni datos de tarjeta.",
    privacy: "Privacidad",
    typing: "Cara está escribiendo…",
    team: "Equipo de Episode",
    withTeam: "Un compañero te responderá aquí.",
    failed: "No se ha podido enviar tu mensaje. Inténtalo de nuevo.",
    tooMany: "Demasiados mensajes. Espera un momento e inténtalo de nuevo.",
    email: "Correo electrónico",
    sendCode: "Enviar código",
    code: "Código de 6 cifras",
    checkCode: "Confirmar",
    otherEmail: "Usar otro correo",
    codeSent: "Si la dirección es correcta, el código llegará en un minuto. Mira también en spam.",
    verified: "Correo confirmado.",
    invalid_email: "Revisa la dirección de correo.",
    too_many: "Demasiados intentos. Espera una hora o escribe a infomadrid@episode.life.",
    unavailable: "Ahora mismo no funciona. Inténtalo más tarde.",
    wrong_code: "El código no es correcto.",
    expired: "El código ya no es válido. Pide uno nuevo.",
  },
};

const POLL_MS = 8000;
const SESSION_KEY = "cara-session";
const query = new URLSearchParams(location.search);
const language = query.get("lang") === "es" ? "es" : "en";
const t = TEXT[language];
const $ = (id) => document.getElementById(id);
const log = $("log");
const input = $("text");
const send = $("send");
const status = $("status");

const shown = new Set();
let memorySession = null;
let busy = false;
let verified = false;

const storage = {
  get() {
    try {
      return sessionStorage.getItem(SESSION_KEY) ?? memorySession;
    } catch {
      return memorySession;
    }
  },
  set(value) {
    memorySession = value;
    try {
      if (value) sessionStorage.setItem(SESSION_KEY, value);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // Some browsers block storage inside an iframe. The chat then lasts until the page changes.
    }
  },
};

class RequestError extends Error {
  constructor(code) {
    super(`Request failed (${code})`);
    this.code = code;
  }
}

async function request(path, body, method = "POST") {
  const response = await fetch(`/api/chat${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(storage.get() ? { "X-Chat-Session": storage.get() } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new RequestError(response.status);
  return response.json();
}

async function ensureSession() {
  if (storage.get()) return;
  const details = Object.fromEntries(
    ["page", "checkIn", "checkOut", "people", "room"].map((key) => [key, query.get(key)]).filter(([, value]) => value)
  );
  const { session } = await request("/session", { language, ...details });
  storage.set(session);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function link(url, text, className) {
  const node = element("a", className, text);
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

/** Bold and links only. Everything is added as text, so a message can never run code. */
function addInline(parent, text) {
  const pattern = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s)<>"]+)/g;
  let position = 0;
  for (const match of text.matchAll(pattern)) {
    parent.append(text.slice(position, match.index));
    if (match[1]) parent.append(element("strong", "", match[1]));
    else if (match[3]) parent.append(link(match[3], match[2]));
    else {
      const url = match[4].replace(/[.,;:!?]+$/, "");
      parent.append(link(url, url.replace("https://", "")), match[4].slice(url.length));
    }
    position = match.index + match[0].length;
  }
  parent.append(text.slice(position));
}

function addText(parent, text) {
  let list = null;
  for (const line of text.split("\n")) {
    const item = /^\s*[-*•]\s+(.+)/.exec(line);
    if (item) {
      if (!list) {
        list = element("ul");
        parent.append(list);
      }
      const row = element("li");
      addInline(row, item[1]);
      list.append(row);
      continue;
    }
    list = null;
    if (!line.trim()) continue;
    const paragraph = element("p");
    addInline(paragraph, line.replace(/^#+\s*/, ""));
    parent.append(paragraph);
  }
}

function verifyCard(card) {
  const box = element("form", "card");
  box.noValidate = true;
  box.append(element("p", "", card.text));
  const label = element("label", "", t.email);
  const field = element("input");
  const button = element("button", "action", t.sendCode);
  const back = element("button", "plain", t.otherEmail);
  const note = element("p", "note");
  const id = `verify-${shown.size}`;
  label.htmlFor = field.id = id;
  note.id = `${id}-note`;
  note.setAttribute("role", "status");
  field.setAttribute("aria-describedby", note.id);
  back.type = "button";
  let step;

  const show = (text, isError = false) => {
    note.textContent = text;
    note.classList.toggle("error", isError);
    if (text) box.scrollIntoView({ block: "nearest" });
  };
  const setStep = (next) => {
    step = next;
    const forCode = step === "code";
    label.textContent = forCode ? t.code : t.email;
    button.textContent = forCode ? t.checkCode : t.sendCode;
    field.value = "";
    field.type = forCode ? "text" : "email";
    field.inputMode = forCode ? "numeric" : "email";
    field.autocomplete = forCode ? "one-time-code" : "email";
    back.hidden = !forCode;
  };
  const finish = () => {
    box.replaceChildren(element("p", "", t.verified));
  };

  back.addEventListener("click", () => {
    setStep("email");
    show("");
    field.focus();
  });
  box.addEventListener("submit", async (event) => {
    event.preventDefault();
    const value = field.value.trim();
    if (step === "email" && !/^\S+@\S+\.\S+$/.test(value)) return show(t.invalid_email, true);
    if (step === "code" && value.replace(/\D/g, "").length !== 6) return show(t.wrong_code, true);
    button.disabled = true;
    try {
      if (step === "email") {
        const result = await request("/verify/start", { email: value });
        if (result.status !== "sent") return show(t[result.status] ?? t.unavailable, true);
        setStep("code");
        show(t.codeSent);
        field.focus();
      } else {
        setStatus(t.typing);
        const result = await request("/verify/confirm", { code: value });
        if (result.status !== "verified") return show(t[result.status] ?? t.unavailable, true);
        finish();
        await refresh();
        input.focus();
      }
    } catch (error) {
      show(error.code === 429 ? t.too_many : t.unavailable, true);
    } finally {
      button.disabled = false;
      if (status.textContent === t.typing) setStatus("");
    }
  });

  setStep("email");
  if (verified) finish();
  else box.append(label, field, note, button, back);
  return box;
}

function render(message) {
  if (shown.has(message.id)) return;
  shown.add(message.id);
  if (message.card?.type === "verify_email") {
    log.append(verifyCard(message.card));
  } else if (message.card) {
    const box = element("div", "card");
    box.append(element("p", "", message.card.text), link(message.card.url, message.card.label, "action"));
    log.append(box);
  } else {
    const bubble = element("div", `message ${message.role}`);
    if (message.role === "team") bubble.append(element("span", "sender", t.team));
    addText(bubble, message.text);
    log.append(bubble);
  }
  log.scrollTop = log.scrollHeight;
}

function setStatus(text, isError = false) {
  status.textContent = text;
  status.classList.toggle("error", isError);
}

function apply(data) {
  verified = data.verified;
  document.querySelectorAll(".draft").forEach((node) => node.remove());
  data.messages.forEach(render);
  setStatus(data.withTeam ? t.withTeam : "");
}

async function refresh() {
  apply(await request("/messages", undefined, "GET"));
}

async function sendMessage(text, retry = true) {
  try {
    await ensureSession();
    apply(await request("/messages", { text }));
  } catch (error) {
    if (error.code === 401 && retry) {
      storage.set(null);
      return sendMessage(text, false);
    }
    throw error;
  }
}

$("composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  busy = true;
  send.disabled = true;
  input.value = "";
  resize();
  const draft = element("div", "message guest draft");
  addText(draft, text);
  log.append(draft);
  log.scrollTop = log.scrollHeight;
  setStatus(t.typing);
  try {
    await sendMessage(text);
  } catch (error) {
    draft.remove();
    if (!input.value) input.value = text;
    setStatus(error.code === 429 ? t.tooMany : t.failed, true);
  } finally {
    busy = false;
    send.disabled = false;
    resize();
    input.focus();
  }
});

function resize() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight + 2, 120)}px`;
}

input.addEventListener("input", resize);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("composer").requestSubmit();
  }
});

const closeChat = () => window.parent.postMessage({ type: "cara:close" }, "*");
$("close").addEventListener("click", closeChat);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeChat();
});
window.addEventListener("message", (event) => {
  if (event.source === window.parent && event.data?.type === "cara:opened") input.focus();
});

document.documentElement.lang = language;
document.querySelectorAll("[data-text]").forEach((node) => (node.textContent = t[node.dataset.text]));
document.querySelectorAll("[data-label]").forEach((node) => node.setAttribute("aria-label", t[node.dataset.label]));
input.placeholder = t.placeholder;
render({ id: "greeting", role: "assistant", text: t.greeting });
input.focus();

if (storage.get()) {
  refresh().catch((error) => {
    if (error.code === 401) storage.set(null);
  });
}

// Shows replies written by a colleague.
setInterval(() => {
  if (!busy && storage.get() && document.visibilityState === "visible") refresh().catch(() => undefined);
}, POLL_MS);
