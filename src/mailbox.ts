import {
  ImapFlow,
  type FetchMessageObject,
  type ListResponse,
  type MessageAddressObject,
  type MessageStructureObject,
  type SearchObject,
} from "imapflow";
import { simpleParser, type AddressObject, type EmailAddress } from "mailparser";
import type { ResolvedAccount } from "./config.js";
import { MailError } from "./errors.js";
import { encodeId, type MessageRef } from "./ids.js";
import {
  bodyToText,
  formatAddresses,
  isAutomated,
  NO_TEXT_BODY,
  singleLine,
  type FullMessage,
  type MessageSummary,
} from "./render.js";
import type { Address } from "./reply.js";

/**
 * IMAP access for one account. Every method opens its own connection and logs
 * out when done. Listing and reading open the folder read-only (EXAMINE), so
 * reading through Claude never marks mail as read.
 */

export interface ListFilter {
  folder: string;
  unreadOnly: boolean;
  from?: string;
  subject?: string;
  /** YYYY-MM-DD */
  since?: string;
  limit: number;
}

export type FolderRole = "inbox" | "drafts" | "sent" | "trash" | "junk" | "archive" | "all";

export interface Folder {
  path: string;
  role?: FolderRole;
}

export interface MailboxApi {
  listFolders(): Promise<Folder[]>;
  /** Newest (highest UID) first. */
  listMessages(f: ListFilter): Promise<MessageSummary[]>;
  getMessage(ref: MessageRef): Promise<FullMessage>;
  appendDraft(raw: Buffer): Promise<{ folder: string }>;
  appendSent(raw: Buffer): Promise<{ folder: string }>;
  setFlags(ref: MessageRef, add: string[], remove: string[]): Promise<void>;
}

const TIMEOUT_MS = 30000;
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const AUTOMATION_HEADERS = ["auto-submitted", "precedence", "list-unsubscribe"];

const SPECIAL_USE: Record<string, FolderRole> = {
  "\\Inbox": "inbox",
  "\\Drafts": "drafts",
  "\\Sent": "sent",
  "\\Trash": "trash",
  "\\Junk": "junk",
  "\\Archive": "archive",
  "\\All": "all",
};

// Used only when the server marks no special-use folder.
const NAME_FALLBACK: Partial<Record<FolderRole, string[]>> = {
  drafts: ["drafts", "draft", "[gmail]/drafts"],
  sent: ["sent", "sent mail", "sent items", "sent messages", "[gmail]/sent mail"],
};

async function withClient<T>(account: ResolvedAccount, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: account.imap.host,
    port: account.imap.port,
    secure: account.imap.secure,
    auth: { user: account.user, pass: account.password },
    logger: false,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });
  // An unhandled 'error' event would crash the whole server.
  client.on("error", (err: Error) => console.error(`[mail-reply] IMAP ${account.id}: ${err.message}`));
  try {
    await client.connect();
  } catch (e) {
    client.close();
    throw e;
  }
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function openFolder(client: ImapFlow, account: ResolvedAccount, folder: string, readOnly: boolean) {
  try {
    return await client.getMailboxLock(folder, { readOnly });
  } catch (e) {
    const err = e as { serverResponseCode?: string; responseText?: string; message?: string };
    const text = `${err.responseText ?? ""} ${err.message ?? ""}`;
    if (err.serverResponseCode === "NONEXISTENT" || /not exist|no such|unknown mailbox|not found/i.test(text)) {
      throw new MailError(
        "NOT_FOUND",
        `Folder '${folder}' was not found in ${account.id}. Use list_folders to see the folder names.`,
      );
    }
    throw e;
  }
}

function currentUidValidity(client: ImapFlow): string {
  if (!client.mailbox) throw new Error("No folder is open.");
  return String(client.mailbox.uidValidity);
}

function checkUidValidity(client: ImapFlow, ref: MessageRef): void {
  if (currentUidValidity(client) !== ref.uidValidity) {
    throw new MailError("STALE_ID", "This folder changed since it was listed. List the messages again.");
  }
}

const notFound = (ref: MessageRef) =>
  new MailError("NOT_FOUND", `That message is no longer in ${ref.folder}. List the messages again.`);

function envelopeAddresses(list: MessageAddressObject[] | undefined): Address[] {
  return (list ?? [])
    .filter((a) => a.address)
    .map((a) => (a.name ? { name: a.name, address: a.address! } : { address: a.address! }));
}

function parsedAddresses(field: AddressObject | AddressObject[] | undefined): Address[] {
  const out: Address[] = [];
  const add = (e: EmailAddress) => {
    if (e.group) e.group.forEach(add);
    else if (e.address) out.push(e.name ? { name: e.name, address: e.address } : { address: e.address });
  };
  for (const obj of field === undefined ? [] : Array.isArray(field) ? field : [field]) obj.value.forEach(add);
  return out;
}

/** "Name: value" lines to a lowercase-keyed record; first occurrence wins. */
function parseHeaderBlock(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!(name in out)) out[name] = line.slice(colon + 1).trim();
  }
  return out;
}

function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.disposition === "attachment") return true;
  return (node.childNodes ?? []).some(hasAttachment);
}

function isoDate(...candidates: (Date | string | undefined)[]): string {
  for (const c of candidates) {
    if (!c) continue;
    const d = c instanceof Date ? c : new Date(c);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return "";
}

function summarize(account: ResolvedAccount, folder: string, uidValidity: string, msg: FetchMessageObject): MessageSummary {
  const env = msg.envelope;
  const from = envelopeAddresses(env?.from);
  const flags = msg.flags ?? new Set<string>();
  return {
    id: encodeId({ account: account.id, folder, uidValidity, uid: msg.uid }),
    from: formatAddresses(from),
    to: formatAddresses(envelopeAddresses(env?.to)),
    subject: singleLine(env?.subject ?? ""),
    date: isoDate(env?.date, msg.internalDate),
    unread: !flags.has("\\Seen"),
    answered: flags.has("\\Answered"),
    hasAttachments: hasAttachment(msg.bodyStructure),
    automated: isAutomated(parseHeaderBlock(msg.headers?.toString("utf8") ?? ""), from),
  };
}

async function toFullMessage(ref: MessageRef, meta: FetchMessageObject, source: Buffer): Promise<FullMessage> {
  // skipHtmlToText: mailparser would otherwise turn HTML-only mail into wrapped text
  // with image links, and bodyToText's own conversion would never run.
  const parsed = await simpleParser(source, {
    skipHtmlToText: true,
    skipImageLinks: true,
    skipTextToHtml: true,
    skipTextLinks: true,
  });
  let headerEnd = source.indexOf("\r\n\r\n");
  if (headerEnd < 0) headerEnd = source.indexOf("\n\n");
  const headers = parseHeaderBlock(source.subarray(0, headerEnd < 0 ? source.length : headerEnd).toString("utf8"));
  const from = parsedAddresses(parsed.from);
  const body = bodyToText({ text: parsed.text, html: parsed.html });
  const internal = meta.internalDate ? new Date(meta.internalDate) : undefined;
  const references = parsed.references === undefined ? [] : [parsed.references].flat();
  return {
    id: encodeId(ref),
    unread: !(meta.flags ?? new Set<string>()).has("\\Seen"),
    automated: isAutomated(headers, from),
    // Inline images (signature logos and the like) are not attachments to the reader.
    attachments: parsed.attachments
      .filter((a) => !a.related)
      .map((a) => ({ filename: a.filename ?? "(unnamed)", size: a.size, contentType: a.contentType })),
    messageId: parsed.messageId,
    references,
    subject: parsed.subject ?? "",
    date: parsed.date ?? internal ?? new Date(Number.NaN),
    from,
    to: parsedAddresses(parsed.to),
    cc: parsedAddresses(parsed.cc),
    replyTo: parsedAddresses(parsed.replyTo),
    // An email with no text body gives "" so a reply quotes nothing.
    text: body === NO_TEXT_BODY ? "" : body,
  };
}

export function openMailbox(account: ResolvedAccount): MailboxApi {
  function roleOf(f: ListResponse): FolderRole | undefined {
    if (account.draftsFolder === f.path) return "drafts";
    if (account.sentFolder === f.path) return "sent";
    if (f.specialUse && SPECIAL_USE[f.specialUse]) return SPECIAL_USE[f.specialUse];
    if (f.path.toUpperCase() === "INBOX") return "inbox";
    const lower = f.path.toLowerCase();
    for (const [role, names] of Object.entries(NAME_FALLBACK)) {
      if (names?.includes(lower)) return role as FolderRole;
    }
    return undefined;
  }

  async function folderFor(client: ImapFlow, role: "drafts" | "sent"): Promise<string> {
    const configured = role === "drafts" ? account.draftsFolder : account.sentFolder;
    if (configured) return configured;
    const folders = await client.list();
    const special = folders.find((f) => f.specialUse && SPECIAL_USE[f.specialUse] === role);
    const found = special ?? folders.find((f) => roleOf(f) === role);
    if (!found) {
      const label = role === "drafts" ? "Drafts" : "Sent";
      throw new MailError(
        "CONFIG",
        `No ${label} folder found for ${account.id}; set ${role === "drafts" ? "draftsFolder" : "sentFolder"} in accounts.json.`,
      );
    }
    return found.path;
  }

  async function append(role: "drafts" | "sent", raw: Buffer, flags: string[]): Promise<{ folder: string }> {
    return withClient(account, async (client) => {
      const folder = await folderFor(client, role);
      const res = await client.append(folder, raw, flags);
      if (!res) throw new Error(`The server refused to save the message in ${folder}.`);
      return { folder };
    });
  }

  return {
    listFolders: () =>
      withClient(account, async (client) => (await client.list()).map((f) => ({ path: f.path, role: roleOf(f) }))),

    listMessages: (f) =>
      withClient(account, async (client) => {
        const lock = await openFolder(client, account, f.folder, true);
        try {
          const folder = client.mailbox ? client.mailbox.path : f.folder;
          const uidValidity = currentUidValidity(client);
          const query: SearchObject = {};
          if (f.unreadOnly) query.seen = false;
          if (f.from) query.from = f.from;
          if (f.subject) query.subject = f.subject;
          // imapflow sends SINCE as the UTC calendar day of this Date.
          if (f.since) query.since = new Date(`${f.since}T00:00:00Z`);
          // imapflow returns false, not an error, when the server refuses the search
          // or the connection drops; that must not read as an empty folder.
          const uids = await client.search(Object.keys(query).length ? query : { all: true }, { uid: true });
          if (!Array.isArray(uids)) throw new Error(`Search failed in ${folder} for ${account.id}; try again.`);
          const picked = [...uids].sort((a, b) => b - a).slice(0, f.limit);
          if (!picked.length) return [];
          const rows: { uid: number; row: MessageSummary }[] = [];
          for await (const msg of client.fetch(
            picked,
            { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true, headers: AUTOMATION_HEADERS },
            { uid: true },
          )) {
            rows.push({ uid: msg.uid, row: summarize(account, folder, uidValidity, msg) });
          }
          return rows.sort((a, b) => b.uid - a.uid).map((r) => r.row);
        } finally {
          lock.release();
        }
      }),

    getMessage: (ref) =>
      withClient(account, async (client) => {
        const lock = await openFolder(client, account, ref.folder, true);
        try {
          checkUidValidity(client, ref);
          const meta = await client.fetchOne(
            String(ref.uid),
            { uid: true, size: true, flags: true, internalDate: true },
            { uid: true },
          );
          if (!meta) throw notFound(ref);
          if ((meta.size ?? 0) > MAX_MESSAGE_BYTES) {
            throw new MailError("BAD_INPUT", "Message is larger than 25 MB; open it in the mail app.");
          }
          const msg = await client.fetchOne(String(ref.uid), { uid: true, source: true }, { uid: true });
          if (!msg || !msg.source) throw notFound(ref);
          return await toFullMessage(ref, meta, msg.source);
        } finally {
          lock.release();
        }
      }),

    appendDraft: (raw) => append("drafts", raw, ["\\Draft", "\\Seen"]),

    appendSent: (raw) => append("sent", raw, ["\\Seen"]),

    setFlags: (ref, add, remove) =>
      withClient(account, async (client) => {
        const lock = await openFolder(client, account, ref.folder, false);
        try {
          checkUidValidity(client, ref);
          const exists = await client.fetchOne(String(ref.uid), { uid: true }, { uid: true });
          if (!exists) throw notFound(ref);
          // Like search, STORE reports a refusal by returning false.
          if (add.length && !(await client.messageFlagsAdd(String(ref.uid), add, { uid: true }))) {
            throw new Error(`Could not set ${add.join(" ")} on the message in ${ref.folder}.`);
          }
          if (remove.length && !(await client.messageFlagsRemove(String(ref.uid), remove, { uid: true }))) {
            throw new Error(`Could not clear ${remove.join(" ")} on the message in ${ref.folder}.`);
          }
        } finally {
          lock.release();
        }
      }),
  };
}
