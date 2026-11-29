import { randomUUID } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import nodemailer from "nodemailer";
import { resolveAccounts, type ResolvedAccount } from "../../src/config.js";
import { encodeId, type MessageRef } from "../../src/ids.js";

/**
 * Throwaway local mail server for the end-to-end tests (GreenMail: real IMAP and
 * SMTP, mail kept in memory). Start it once before `npm run test:e2e`:
 *
 *   (the DOCKER_RUN command below)
 *
 * Remove it with `docker rm -f mailreply-greenmail`. Never `docker volume prune`.
 * Tests do not assume empty mailboxes: they find their own messages by Message-ID.
 */
export const DOCKER_RUN =
  'docker run -d --name mailreply-greenmail -p 127.0.0.1:3025:3025 -p 127.0.0.1:3143:3143 -e GREENMAIL_OPTS="-Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=me:pw@example.test,ravi:pw@example.test -Dgreenmail.users.login=email" greenmail/standalone:2.1.8';

export const HOST = "127.0.0.1";
export const IMAP_PORT = 3143;
export const SMTP_PORT = 3025;
export const PASSWORD = "pw";
export const ME = "me@example.test";
export const RAVI = "ravi@example.test";

const accountJson = (allowSend: boolean) => ({
  accounts: [
    {
      id: "me",
      provider: "imap",
      email: ME,
      passwordEnv: "E2E_PW",
      displayName: "Me Tester",
      imap: { host: HOST, port: IMAP_PORT, secure: false },
      smtp: { host: HOST, port: SMTP_PORT, secure: false },
      draftsFolder: "Drafts",
      sentFolder: "Sent",
      saveToSent: true,
      allowSend,
    },
  ],
});

export const meAccount: ResolvedAccount = resolveAccounts(accountJson(true), { E2E_PW: PASSWORD })[0];

export async function withImap<T>(user: string, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: HOST,
    port: IMAP_PORT,
    secure: false,
    auth: { user, pass: PASSWORD },
    logger: false,
  });
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function ensureFolders(user = ME): Promise<void> {
  await withImap(user, async (client) => {
    const existing = new Set((await client.list()).map((f) => f.path));
    for (const path of ["Drafts", "Sent"]) {
      if (!existing.has(path)) await client.mailboxCreate(path);
    }
  });
}

/** UID and UIDVALIDITY of the newest message whose `header` (default Message-ID) contains `value`, or null. */
export async function locate(
  user: string,
  folder: string,
  value: string,
  header = "message-id",
): Promise<{ uid: number; uidValidity: string } | null> {
  return withImap(user, async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const uids = (await client.search({ header: { [header]: value } }, { uid: true })) || [];
      if (!uids.length || !client.mailbox) return null;
      return { uid: Math.max(...uids), uidValidity: String(client.mailbox.uidValidity) };
    } finally {
      lock.release();
    }
  });
}

export async function waitFor(user: string, folder: string, value: string, header = "message-id", timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await locate(user, folder, value, header);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`${header} ${value} never arrived in ${user} ${folder}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

export interface Seeded {
  messageId: string;
  ref: MessageRef;
  id: string;
}

/** Mail `me@example.test` from Ravi and wait until it is in me's INBOX. */
export async function seed(opts: {
  subject: string;
  text?: string;
  html?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}): Promise<Seeded> {
  const messageId = `<seed-${randomUUID()}@example.test>`;
  const transport = nodemailer.createTransport({
    host: HOST,
    port: SMTP_PORT,
    secure: false,
    auth: { user: RAVI, pass: PASSWORD },
  });
  try {
    await transport.sendMail({
      from: { name: "Ravi Kumar", address: RAVI },
      to: ME,
      subject: opts.subject,
      text: opts.text,
      html: opts.html,
      attachments: opts.attachments,
      messageId,
    });
  } finally {
    transport.close();
  }
  const found = await waitFor(ME, "INBOX", messageId);
  const ref = { account: "me", folder: "INBOX", uidValidity: found.uidValidity, uid: found.uid };
  return { messageId, ref, id: encodeId(ref) };
}

export async function flagsOf(user: string, folder: string, uid: number): Promise<Set<string>> {
  return withImap(user, async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const msg = await client.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
      if (!msg) throw new Error(`uid ${uid} not in ${user} ${folder}`);
      return msg.flags ?? new Set<string>();
    } finally {
      lock.release();
    }
  });
}

export async function countIn(user: string, folder: string): Promise<number> {
  return withImap(user, async (client) => {
    const status = await client.status(folder, { messages: true });
    return status.messages ?? 0;
  });
}

/** The highest-UID message in a folder, parsed. */
export async function newestIn(
  user: string,
  folder: string,
): Promise<{ uid: number; flags: Set<string>; parsed: ParsedMail }> {
  return withImap(user, async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const msg = await client.fetchOne("*", { uid: true, flags: true, source: true });
      if (!msg || !msg.source) throw new Error(`${user} ${folder} is empty`);
      return { uid: msg.uid, flags: msg.flags ?? new Set<string>(), parsed: await simpleParser(msg.source) };
    } finally {
      lock.release();
    }
  });
}

export async function deleteMessage(user: string, folder: string, uid: number): Promise<void> {
  await withImap(user, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      await client.messageDelete(String(uid), { uid: true });
    } finally {
      lock.release();
    }
  });
}

/** One message by UID, parsed. */
export async function messageAt(user: string, folder: string, uid: number): Promise<ParsedMail> {
  return withImap(user, async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!msg || !msg.source) throw new Error(`uid ${uid} not in ${user} ${folder}`);
      return simpleParser(msg.source);
    } finally {
      lock.release();
    }
  });
}
