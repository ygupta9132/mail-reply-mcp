import { beforeAll, expect, test } from "vitest";
import { composeRaw } from "../../src/compose.js";
import { openMailbox } from "../../src/mailbox.js";
import { buildReply } from "../../src/reply.js";
import { deleteMessage, ensureFolders, ME, meAccount, newestIn, seed, type Seeded } from "./greenmail.js";

const mailbox = openMailbox(meAccount);
let seeded: Seeded;

beforeAll(async () => {
  await ensureFolders();
  seeded = await seed({ subject: "बिल 42", text: "Please send the invoice.\n\nThanks" });
});

test("lists the seeded message first, with its decoded subject, unread", async () => {
  const list = await mailbox.listMessages({ folder: "INBOX", unreadOnly: true, limit: 20 });
  expect(list[0].id).toBe(seeded.id);
  expect(list[0].subject).toBe("बिल 42");
  expect(list[0].unread).toBe(true);
  expect(list[0].from).toBe("Ravi Kumar <ravi@example.test>");
});

test("getMessage returns the text and leaves the message unread", async () => {
  const m = await mailbox.getMessage(seeded.ref);
  expect(m.text).toContain("Please send the invoice.");
  expect(m.subject).toBe("बिल 42");
  expect(m.messageId).toBe(seeded.messageId);
  const again = await mailbox.listMessages({ folder: "INBOX", unreadOnly: true, limit: 20 });
  expect(again.find((x) => x.id === seeded.id)?.unread).toBe(true);
});

test("a changed UIDVALIDITY is STALE_ID", async () => {
  const stale = { ...seeded.ref, uidValidity: String(BigInt(seeded.ref.uidValidity) + 1n) };
  await expect(mailbox.getMessage(stale)).rejects.toMatchObject({ code: "STALE_ID" });
});

test("a deleted message is NOT_FOUND", async () => {
  const gone = await seed({ subject: "to delete", text: "bye" });
  await deleteMessage(ME, "INBOX", gone.ref.uid);
  await expect(mailbox.getMessage(gone.ref)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("an attachment-only message has no text and lists the attachment", async () => {
  const photo = await seed({
    subject: "photo",
    attachments: [{ filename: "photo.png", content: Buffer.alloc(2048, 1), contentType: "image/png" }],
  });
  const m = await mailbox.getMessage(photo.ref);
  expect(m.text).toBe("");
  expect(m.attachments).toEqual([{ filename: "photo.png", size: 2048, contentType: "image/png" }]);
  const row = (await mailbox.listMessages({ folder: "INBOX", unreadOnly: false, limit: 5 })).find(
    (x) => x.id === photo.id,
  );
  expect(row?.hasAttachments).toBe(true);
});

test("appendDraft saves a threaded draft in Drafts", async () => {
  const original = await mailbox.getMessage(seeded.ref);
  const draft = buildReply(original, {
    body: "Will send today.",
    replyAll: false,
    self: { name: "Me Tester", address: ME },
  });
  expect(await mailbox.appendDraft(await composeRaw(draft))).toEqual({ folder: "Drafts" });
  const newest = await newestIn(ME, "Drafts");
  expect(newest.parsed.inReplyTo).toBe(seeded.messageId);
  expect(newest.parsed.subject).toBe("Re: बिल 42");
  expect(newest.flags.has("\\Draft")).toBe(true);
});

test("folder roles", async () => {
  const folders = await mailbox.listFolders();
  const role = (path: string) => folders.find((f) => f.path === path)?.role;
  expect(role("INBOX")).toBe("inbox");
  expect(role("Drafts")).toBe("drafts");
  expect(role("Sent")).toBe("sent");
});

test("an unknown folder is NOT_FOUND and points at list_folders", async () => {
  await expect(
    mailbox.listMessages({ folder: "No Such Folder", unreadOnly: false, limit: 5 }),
  ).rejects.toMatchObject({ code: "NOT_FOUND", message: expect.stringContaining("list_folders") });
});

test("an image-only HTML email has no text body", async () => {
  const promo = await seed({
    subject: "promo",
    html: '<p><img src="cid:logo@x" alt="Logo"><img src="https://t.example/p.gif" width="1" height="1"></p>',
  });
  expect((await mailbox.getMessage(promo.ref)).text).toBe("");
});

test("an HTML-only email becomes text without hard wrapping", async () => {
  const sentence = "This paragraph is long enough that an eighty column wrap would split it into several lines of text.";
  const note = await seed({ subject: "html note", html: `<p>${sentence}</p>` });
  expect((await mailbox.getMessage(note.ref)).text).toBe(sentence);
});
