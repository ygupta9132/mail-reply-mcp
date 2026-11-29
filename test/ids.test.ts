import { expect, test } from "vitest";
import { MailError } from "../src/errors.js";
import { decodeId, encodeId } from "../src/ids.js";

test("round trip keeps account, folder, uidValidity and uid", () => {
  const ref = { account: "gmail", folder: "[Gmail]/All Mail", uidValidity: "1700000000", uid: 42 };
  expect(decodeId(encodeId(ref))).toEqual(ref);
});

test("garbage is a BAD_ID error", () => {
  try {
    decodeId("garbage");
    throw new Error("no throw");
  } catch (e) {
    expect((e as MailError).code).toBe("BAD_ID");
  }
});

test("well-formed JSON of the wrong shape is a BAD_ID error", () => {
  const id = Buffer.from(JSON.stringify({ uid: 1 }), "utf8").toString("base64url");
  expect(() => decodeId(id)).toThrow(MailError);
});
