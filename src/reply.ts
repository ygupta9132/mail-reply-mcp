import { MailError } from "./errors.js";

/**
 * Builds a reply from the original message. Pure: no I/O.
 *
 * Recipients, subject and threading headers come only from the original email,
 * never from the caller, so text inside an email cannot redirect a reply.
 */

export interface Address {
  name?: string;
  address: string;
}

export interface OriginalMessage {
  messageId?: string;
  references: string[];
  subject: string;
  date: Date;
  from: Address[];
  to: Address[];
  cc: Address[];
  replyTo: Address[];
  /** Plain-text body; "" when the email has no text body. */
  text: string;
}

export interface ReplyOptions {
  body: string;
  replyAll: boolean;
  self: Address;
  signature?: string;
}

export interface ReplyDraft {
  from: Address;
  to: Address[];
  cc: Address[];
  subject: string;
  inReplyTo?: string;
  references: string[];
  text: string;
}

/** Time zone of the "On <date> at <time>, <sender> wrote:" line. */
export const QUOTE_TIMEZONE = "Asia/Kolkata";

const MAX_BODY_CHARS = 20000;
const MAX_REFERENCES = 20;
const MAX_QUOTE_LINES = 200;

export function replySubject(subject: string): string {
  const s = subject.trim();
  if (!s) return "Re:";
  return /^\s*re\s*:/i.test(s) ? s : `Re: ${s}`;
}

const key = (a: Address) => a.address.trim().toLowerCase();

/** Drop empty addresses and anything in `exclude`, dedupe case-insensitively, keep first-seen order. */
function cleanList(list: Address[], exclude: Set<string>): Address[] {
  const out: Address[] = [];
  const seen = new Set(exclude);
  for (const a of list) {
    const k = key(a);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(a);
  }
  return out;
}

/** Original references plus the parent id, deduped (last occurrence wins), last 20 kept. */
function threadReferences(original: OriginalMessage): string[] {
  const all = original.messageId ? [...original.references, original.messageId] : [...original.references];
  const seen = new Set<string>();
  const reversed: string[] = [];
  for (let i = all.length - 1; i >= 0; i--) {
    if (seen.has(all[i])) continue;
    seen.add(all[i]);
    reversed.push(all[i]);
  }
  return reversed.reverse().slice(-MAX_REFERENCES);
}

function formatQuoteDate(date: Date): string | null {
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: QUOTE_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")} at ${part("hour")}:${part("minute")}`;
}

function attribution(original: OriginalMessage): string {
  const sender = original.from[0];
  const who = sender
    ? sender.name
      ? `${sender.name} <${sender.address}>`
      : sender.address
    : "the sender";
  const when = formatQuoteDate(original.date);
  return when ? `On ${when}, ${who} wrote:` : `${who} wrote:`;
}

function quote(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  if (!normalized) return "";
  let lines = normalized.split("\n").map((l) => l.trimEnd());
  if (lines.length > MAX_QUOTE_LINES) lines = [...lines.slice(0, MAX_QUOTE_LINES), "[...]"];
  return lines.map((l) => (l ? `> ${l}` : ">")).join("\n");
}

export function buildReply(original: OriginalMessage, opts: ReplyOptions): ReplyDraft {
  const body = opts.body.trim();
  if (!body) throw new MailError("BAD_INPUT", "Reply text is empty.");
  if (body.length > MAX_BODY_CHARS) {
    throw new MailError("BAD_INPUT", `Reply text is longer than ${MAX_BODY_CHARS} characters.`);
  }

  const self = new Set([key(opts.self)]);
  // Our own message only when there is a From and all of it is us. An email whose
  // From has no usable address is not ours, so its other recipients are never used.
  const mine = original.from.length > 0 && original.from.every((a) => self.has(key(a)));
  let to: Address[];
  if (mine) {
    to = cleanList(original.to, self);
  } else {
    to = cleanList(original.replyTo, self);
    if (to.length === 0) to = cleanList(original.from, self);
  }
  if (to.length === 0) throw new MailError("BAD_INPUT", "Nobody to reply to.");

  const cc = opts.replyAll
    ? cleanList([...original.to, ...original.cc], new Set([...self, ...to.map(key)]))
    : [];

  const sections = [body];
  if (opts.signature?.trim()) sections.push(opts.signature.trimEnd());
  const quoted = quote(original.text);
  const text = `${sections.join("\n\n")}\n\n${attribution(original)}${quoted ? `\n${quoted}` : ""}`;

  return {
    from: opts.self,
    to,
    cc,
    subject: replySubject(original.subject),
    inReplyTo: original.messageId,
    references: threadReferences(original),
    text,
  };
}
