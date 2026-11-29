import { describe, expect, test } from "vitest";
import { buildReply, replySubject, type OriginalMessage } from "../src/reply.js";

const self = { name: "Yash", address: "me@acme.in" };
const base: OriginalMessage = {
  messageId: "<m1@x.com>",
  references: ["<m0@x.com>"],
  subject: "Invoice 42",
  date: new Date("2026-10-24T10:36:00Z"),
  from: [{ name: "Ravi Kumar", address: "ravi@x.com" }],
  to: [{ address: "ME@acme.in" }, { address: "anu@x.com" }],
  cc: [{ address: "ops@x.com" }, { address: "anu@x.com" }],
  replyTo: [],
  text: "Please send the invoice.\n\nThanks",
};
const opts = { body: "Will send today.", replyAll: false, self, signature: "Regards,\nYash" };

describe("recipients", () => {
  test("replies to From when there is no Reply-To", () => {
    const r = buildReply(base, opts);
    expect(r.to).toEqual([{ name: "Ravi Kumar", address: "ravi@x.com" }]);
    expect(r.cc).toEqual([]);
  });

  test("uses Reply-To when present", () => {
    const r = buildReply({ ...base, replyTo: [{ address: "billing@x.com" }] }, opts);
    expect(r.to.map((a) => a.address)).toEqual(["billing@x.com"]);
  });

  test("reply-all adds To and Cc minus self, deduped, case-insensitive", () => {
    expect(buildReply(base, { ...opts, replyAll: true }).cc.map((a) => a.address)).toEqual([
      "anu@x.com",
      "ops@x.com",
    ]);
  });

  test("replying to my own message goes to the original recipients", () => {
    const r = buildReply({ ...base, from: [{ address: "Me@Acme.in" }] }, opts);
    expect(r.to.map((a) => a.address)).toEqual(["anu@x.com"]);
  });

  test("an email with no usable From address is not treated as mine", () => {
    expect(() => buildReply({ ...base, from: [], replyTo: [] }, opts)).toThrow(/Nobody to reply to/);
  });

  test("a Reply-To that is my own address falls back to From", () => {
    const r = buildReply({ ...base, from: [{ address: "forms@site.com" }], replyTo: [{ address: "me@acme.in" }] }, opts);
    expect(r.to.map((a) => a.address)).toEqual(["forms@site.com"]);
  });

  test("nobody left to reply to is rejected", () => {
    const lonely = { ...base, from: [{ address: "me@acme.in" }], to: [{ address: "me@acme.in" }], cc: [] };
    expect(() => buildReply(lonely, opts)).toThrow(/Nobody to reply to/);
  });

  test("the reply is from the account's own address", () => {
    expect(buildReply(base, opts).from).toEqual(self);
  });
});

describe("subject", () => {
  test("subject prefix is not doubled and keeps non-English text", () => {
    expect(replySubject("Invoice 42")).toBe("Re: Invoice 42");
    expect(replySubject("RE: Invoice 42")).toBe("RE: Invoice 42");
    expect(replySubject("re:x")).toBe("re:x");
    expect(replySubject("Fwd: x")).toBe("Re: Fwd: x");
    expect(replySubject("")).toBe("Re:");
    expect(replySubject("बिल 42")).toBe("Re: बिल 42");
  });
});

describe("threading", () => {
  test("threading headers", () => {
    const r = buildReply(base, opts);
    expect(r.inReplyTo).toBe("<m1@x.com>");
    expect(r.references).toEqual(["<m0@x.com>", "<m1@x.com>"]);
  });

  test("no Message-ID means no In-Reply-To", () => {
    const r = buildReply({ ...base, messageId: undefined }, opts);
    expect(r.inReplyTo).toBeUndefined();
    expect(r.references).toEqual(["<m0@x.com>"]);
  });

  test("references keep the last 20 ids, ending with the parent", () => {
    const refs = Array.from({ length: 30 }, (_, i) => `<r${i}@x.com>`);
    const r = buildReply({ ...base, references: refs }, opts);
    expect(r.references).toHaveLength(20);
    expect(r.references[19]).toBe("<m1@x.com>");
    expect(r.references[0]).toBe("<r11@x.com>");
  });
});

describe("text", () => {
  test("body, signature, then the quote", () => {
    expect(buildReply(base, opts).text).toBe(
      "Will send today.\n\nRegards,\nYash\n\nOn 24 Oct 2026 at 16:06, Ravi Kumar <ravi@x.com> wrote:\n> Please send the invoice.\n>\n> Thanks",
    );
  });

  test("empty original text gives the attribution line only", () => {
    expect(buildReply({ ...base, text: "" }, opts).text.endsWith("wrote:")).toBe(true);
  });

  test("an unknown date leaves the date out of the attribution", () => {
    const r = buildReply({ ...base, date: new Date(Number.NaN), text: "" }, { ...opts, signature: undefined });
    expect(r.text).toBe("Will send today.\n\nRavi Kumar <ravi@x.com> wrote:");
  });

  test("the quote stops after 200 lines", () => {
    const long = Array.from({ length: 250 }, (_, i) => `line ${i}`).join("\n");
    const quoted = buildReply({ ...base, text: long }, opts).text.split("\n").filter((l) => l.startsWith(">"));
    expect(quoted).toHaveLength(201);
    expect(quoted[199]).toBe("> line 199");
    expect(quoted[200]).toBe("> [...]");
  });

  test("empty body is rejected", () => {
    expect(() => buildReply(base, { ...opts, body: "   " })).toThrow(/empty/);
  });

  test("a body over 20000 characters is rejected, not cut", () => {
    expect(() => buildReply(base, { ...opts, body: "x".repeat(20001) })).toThrow(/20000/);
  });
});
