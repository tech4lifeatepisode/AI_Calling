import type { Deps } from "../deps.js";
import type { Message } from "../store/types.js";

const MAX_LENGTH = 120;

const YES =
  /\b(yes|yep|yeah|yup|sure|ok|okay|confirm|confirmed|correct|right|perfect|great|go ahead|send it|do it|please do|si|vale|claro|perfecto|genial|adelante|de acuerdo|confirmo|confirmado|correcto|envialo|enviamelo|mandalo|mandamelo|dale|por supuesto)\b/;
const NOT_A_YES =
  /\b(no|not|dont|wont|cant|never|wait|hold on|stop|cancel|change|different|instead|but|later|wrong|if|unless|nope|espera|esperar|cancela|cancelar|cambia|cambiar|cambio|otra|otro|pero|luego|despues|mejor|todavia|aun|nunca|tampoco|mal)\b/;

/** Accents are removed first, because \b does not work next to accented letters. */
function clean(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .toLowerCase()
    .trim();
}

/** A clear yes only. Questions, conditions and changes are not a yes, so Cara asks again. */
export function isClearYes(text: string): boolean {
  const cleaned = clean(text);
  if (!cleaned || cleaned.length > MAX_LENGTH || /[?¿]/.test(cleaned)) return false;
  if (/^(👍|✅|👌)[\u{1F3FB}-\u{1F3FF}]?$/u.test(cleaned)) return true;
  return YES.test(cleaned) && !NOT_A_YES.test(cleaned);
}

/**
 * True when Cara replied after `since` and everything the guest wrote after that reply amounts to
 * a clear yes. A "yes" written before the summary was shown does not count.
 */
export function confirmedSince(messages: Message[], since: string): boolean {
  const lastReply = messages.findLastIndex((message) => message.role === "assistant");
  if (lastReply < 0 || messages[lastReply].createdAt < since) return false;
  const answers = messages.slice(lastReply + 1).filter((message) => message.role === "guest");
  const last = answers.at(-1);
  if (!last || !isClearYes(last.text)) return false;
  return answers.every((message) => !NOT_A_YES.test(clean(message.text)));
}

export async function guestConfirmed(deps: Deps, conversationId: string, since: string): Promise<boolean> {
  return confirmedSince(await deps.store.listMessages(conversationId, 50), since);
}
