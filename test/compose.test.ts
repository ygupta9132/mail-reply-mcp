import { simpleParser } from "mailparser";
import { expect, test } from "vitest";
import { composeRaw } from "../src/compose.js";

/** Header names in a raw message, lowercase. */
function headerNames(raw: Buffer): string[] {
  const block = raw.toString("utf8").split(/\r?\n\r?\n/)[0];
  return block
    .split(/\r?\n/)
    .filter((line) => /^[A-Za-z-]+:/.test(line))
    .map((line) => line.slice(0, line.indexOf(":")).toLowerCase());
}

// Guards a dependency behaviour this server relies on: nodemailer flattens line
// breaks in header values, so sender text copied into a reply cannot add headers.
test("line breaks in header text cannot add a Bcc to the reply", async () => {
  const raw = await composeRaw({
    from: { name: "Me", address: "me@acme.in" },
    to: [{ name: "Ravi\r\nBcc: evil@x.com", address: "ravi@x.com" }],
    cc: [],
    subject: "Re: Hi\r\nBcc: evil@x.com",
    inReplyTo: "<m1@x.com>\r\nBcc: evil@x.com",
    references: ["<m0@x.com>"],
    text: "ok",
  });
  expect(headerNames(raw)).not.toContain("bcc");
  const parsed = await simpleParser(raw);
  expect(parsed.bcc).toBeUndefined();
  const to = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
  expect(to.flatMap((t) => t.value.map((a) => a.address))).toEqual(["ravi@x.com"]);
});
