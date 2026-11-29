import type { composeRaw } from "./compose.js";
import { publicAccount, type ResolvedAccount } from "./config.js";
import { MailError, redact } from "./errors.js";
import { decodeId, type MessageRef } from "./ids.js";
import type { Folder, ListFilter, MailboxApi } from "./mailbox.js";
import { formatAddresses, renderMessage, singleLine, type MessageSummary } from "./render.js";
import { buildReply, type ReplyDraft } from "./reply.js";
import type { sendRaw } from "./smtp.js";

/**
 * Tool behaviour, independent of MCP: defaults, clamps, the draft and send flows.
 * The mailbox and SMTP are injected so tests can run without a server.
 */

export interface ToolDeps {
  accounts: ResolvedAccount[];
  open: (a: ResolvedAccount) => MailboxApi;
  send: typeof sendRaw;
  compose: typeof composeRaw;
}

export interface ReplyResult {
  to: string;
  cc: string;
  subject: string;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.trunc(value)));

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DEFAULT_MAX_CHARS = 20000;
const MIN_MAX_CHARS = 1000;
const MAX_MAX_CHARS = 100000;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// nodemailer failures after which the message certainly did not go out: the server
// refused the login, the sender, the recipients or the message, or no connection was
// ever made. Anything else (timeouts, resets) can happen after the server already
// took the message; nodemailer tags those "CONN" at any stage, so they stay unknown.
const NOT_SENT_CODES = new Set(["EAUTH", "EENVELOPE", "EMESSAGE", "EDNS"]);
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

function surelyNotSent(e: unknown): boolean {
  const err = e as { code?: string; originalCode?: string };
  return (
    (err.code !== undefined && (NOT_SENT_CODES.has(err.code) || NEVER_CONNECTED.has(err.code))) ||
    (err.originalCode !== undefined && NEVER_CONNECTED.has(err.originalCode))
  );
}

/** The addresses in a free-text list such as "Anu <anu@x.com>; ravi@x.com", lowercased. */
function addressesIn(list: string): Set<string> {
  return new Set((list.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? []).map((a) => a.toLowerCase()));
}

export function createTools(deps: ToolDeps) {
  const byId = new Map(deps.accounts.map((a) => [a.id, a]));

  function account(id: string): ResolvedAccount {
    const a = byId.get(id);
    if (!a) {
      const known = [...byId.keys()].join(", ") || "(none configured)";
      throw new MailError("BAD_INPUT", `Unknown account '${id}'. Known: ${known}`);
    }
    return a;
  }

  function resolveId(id: string): { ref: MessageRef; acct: ResolvedAccount } {
    const ref = decodeId(id);
    return { ref, acct: account(ref.account) };
  }

  async function prepareReply(ref: MessageRef, acct: ResolvedAccount, body: string, replyAll: boolean) {
    const mailbox = deps.open(acct);
    const original = await mailbox.getMessage(ref);
    const draft = buildReply(original, {
      body,
      replyAll,
      self: acct.displayName ? { name: acct.displayName, address: acct.email } : { address: acct.email },
      signature: acct.signature,
    });
    return { mailbox, draft, raw: await deps.compose(draft) };
  }

  const describe = (d: ReplyDraft): ReplyResult => ({
    to: formatAddresses(d.to),
    cc: formatAddresses(d.cc),
    subject: singleLine(d.subject),
  });

  return {
    listAccounts: () => deps.accounts.map(publicAccount),

    listFolders: (accountId: string): Promise<Folder[]> => deps.open(account(accountId)).listFolders(),

    async listMessages(accountId: string, f: Partial<ListFilter>): Promise<MessageSummary[]> {
      const acct = account(accountId);
      if (f.since !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(f.since) || Number.isNaN(Date.parse(f.since)))) {
        throw new MailError("BAD_INPUT", `since must be a date like 2026-10-24, got '${f.since}'.`);
      }
      const filter: ListFilter = {
        folder: f.folder?.trim() || "INBOX",
        unreadOnly: f.unreadOnly ?? false,
        limit: clamp(f.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT),
      };
      if (f.from) filter.from = f.from;
      if (f.subject) filter.subject = f.subject;
      if (f.since) filter.since = f.since;
      return deps.open(acct).listMessages(filter);
    },

    async getMessage(id: string, maxChars?: number): Promise<string> {
      const { ref, acct } = resolveId(id);
      const message = await deps.open(acct).getMessage(ref);
      return renderMessage(message, clamp(maxChars ?? DEFAULT_MAX_CHARS, MIN_MAX_CHARS, MAX_MAX_CHARS));
    },

    async draftReply(id: string, body: string, replyAll = false): Promise<ReplyResult & { folder: string }> {
      const { ref, acct } = resolveId(id);
      const { mailbox, draft, raw } = await prepareReply(ref, acct, body, replyAll);
      const { folder } = await mailbox.appendDraft(raw);
      return { folder, ...describe(draft) };
    },

    /**
     * `approvedTo` is every recipient the user approved. The server still decides
     * the recipients; this only refuses to send when the two lists differ.
     */
    async sendReply(
      id: string,
      body: string,
      approvedTo: string,
      replyAll = false,
    ): Promise<ReplyResult & { warnings: string[] }> {
      const { ref, acct } = resolveId(id);
      if (!acct.allowSend) {
        throw new MailError(
          "SEND_DISABLED",
          `Sending is off for ${acct.id}. Use draft_reply, or set allowSend: true in accounts.json.`,
        );
      }
      const { mailbox, draft, raw } = await prepareReply(ref, acct, body, replyAll);
      const recipients = [...draft.to, ...draft.cc];
      const actual = new Set(recipients.map((a) => a.address.toLowerCase()));
      const approved = addressesIn(approvedTo);
      if (approved.size !== actual.size || [...actual].some((a) => !approved.has(a))) {
        throw new MailError(
          "BAD_INPUT",
          `Not sent. This reply would go to: ${formatAddresses(recipients)}. Show these recipients to the user and, if they agree, call send_reply again with to set to exactly these addresses.`,
        );
      }

      try {
        await deps.send(acct, { from: acct.email, to: recipients.map((a) => a.address) }, raw);
      } catch (e) {
        if (surelyNotSent(e)) throw e;
        throw new MailError(
          "SEND_UNCERTAIN",
          `The reply to ${formatAddresses(recipients)} may have been sent: the connection to ${acct.smtp.host} failed before the server confirmed it (${redact(errorText(e), acct.password)}). Do not send it again until the user has checked (Gmail files sent mail in Sent by itself; otherwise ask the recipient).`,
        );
      }

      // The mail is out. Anything failing from here is reported, never retried:
      // a retry would send the same reply twice.
      const warnings: string[] = [];
      if (acct.saveToSent) {
        try {
          await mailbox.appendSent(raw);
        } catch (e) {
          warnings.push(`Sent, but saving a copy in the Sent folder failed: ${redact(errorText(e), acct.password)}`);
        }
      }
      try {
        await mailbox.setFlags(ref, ["\\Answered"], []);
      } catch (e) {
        warnings.push(`Sent, but marking the original as answered failed: ${redact(errorText(e), acct.password)}`);
      }
      return { ...describe(draft), warnings };
    },

    async markRead(id: string, read = true): Promise<void> {
      const { ref, acct } = resolveId(id);
      await deps.open(acct).setFlags(ref, read ? ["\\Seen"] : [], read ? [] : ["\\Seen"]);
    },
  };
}

export type Tools = ReturnType<typeof createTools>;
