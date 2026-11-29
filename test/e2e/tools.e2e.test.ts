import { beforeAll, expect, test } from "vitest";
import { composeRaw } from "../../src/compose.js";
import { openMailbox } from "../../src/mailbox.js";
import { sendRaw } from "../../src/smtp.js";
import { createTools } from "../../src/tools.js";
import { countIn, ensureFolders, flagsOf, ME, meAccount, messageAt, RAVI, seed, waitFor, type Seeded } from "./greenmail.js";

const tools = createTools({ accounts: [meAccount], open: openMailbox, send: sendRaw, compose: composeRaw });
let seeded: Seeded;

beforeAll(async () => {
  await ensureFolders();
  seeded = await seed({ subject: "बिल 42", text: "Please send the invoice.\n\nThanks" });
});

test("draftReply adds one draft and leaves the original unread and unanswered", async () => {
  const before = await countIn(ME, "Drafts");
  const res = await tools.draftReply(seeded.id, "Will send today.");
  expect(res).toEqual({ folder: "Drafts", to: "Ravi Kumar <ravi@example.test>", cc: "", subject: "Re: बिल 42" });
  expect(await countIn(ME, "Drafts")).toBe(before + 1);
  const flags = await flagsOf(ME, "INBOX", seeded.ref.uid);
  expect(flags.has("\\Seen")).toBe(false);
  expect(flags.has("\\Answered")).toBe(false);
});

test("sendReply delivers a threaded reply, files one copy in Sent and marks the original answered", async () => {
  const sentBefore = await countIn(ME, "Sent");
  const res = await tools.sendReply(seeded.id, "Sent it today.", RAVI);
  expect(res.warnings).toEqual([]);

  const arrived = await waitFor(RAVI, "INBOX", seeded.messageId, "in-reply-to");
  const reply = await messageAt(RAVI, "INBOX", arrived.uid);
  expect(reply.subject).toBe("Re: बिल 42");
  expect(reply.inReplyTo).toBe(seeded.messageId);
  expect(reply.text).toContain("Sent it today.");

  expect(await countIn(ME, "Sent")).toBe(sentBefore + 1);
  expect((await flagsOf(ME, "INBOX", seeded.ref.uid)).has("\\Answered")).toBe(true);
});
