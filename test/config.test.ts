import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadAccounts, publicAccount, resolveAccounts } from "../src/config.js";
import { MailError } from "../src/errors.js";

const zoho = (extra = {}) => ({
  accounts: [
    {
      id: "work",
      provider: "zoho",
      email: "me@acme.in",
      passwordEnv: "ZW",
      zoho: { region: "in", paid: true },
      ...extra,
    },
  ],
});

describe("resolveAccounts", () => {
  test("zoho paid india uses pro hosts on zoho.in", () => {
    const [a] = resolveAccounts(zoho(), { ZW: "pw" });
    expect(a.imap).toEqual({ host: "imappro.zoho.in", port: 993, secure: true });
    expect(a.smtp).toEqual({ host: "smtppro.zoho.in", port: 465, secure: true });
    expect(a.saveToSent).toBe(true);
    expect(a.allowSend).toBe(false);
    expect(a.user).toBe("me@acme.in");
  });

  test("zoho free uses imap/smtp hosts", () => {
    const [a] = resolveAccounts(zoho({ zoho: { region: "com", paid: false } }), { ZW: "pw" });
    expect(a.imap.host).toBe("imap.zoho.com");
    expect(a.smtp.host).toBe("smtp.zoho.com");
  });

  test("gmail preset", () => {
    const [a] = resolveAccounts(
      { accounts: [{ id: "g", provider: "gmail", email: "x@gmail.com", passwordEnv: "GP" }] },
      { GP: "pw" },
    );
    expect(a.imap).toEqual({ host: "imap.gmail.com", port: 993, secure: true });
    expect(a.smtp).toEqual({ host: "smtp.gmail.com", port: 465, secure: true });
    expect(a.saveToSent).toBe(false);
  });

  test("gmail app password is used without the spaces Google shows it with", () => {
    const [a] = resolveAccounts(
      { accounts: [{ id: "g", provider: "gmail", email: "x@gmail.com", passwordEnv: "GP" }] },
      { GP: "abcd efgh ijkl mnop" },
    );
    expect(a.password).toBe("abcdefghijklmnop");
  });

  test("explicit imap/smtp override the preset", () => {
    const [a] = resolveAccounts(zoho({ imap: { host: "mail.x", port: 143, secure: false } }), { ZW: "pw" });
    expect(a.imap).toEqual({ host: "mail.x", port: 143, secure: false });
  });

  test("missing password env var names the var", () => {
    expect(() => resolveAccounts(zoho(), {})).toThrow(/ZW/);
  });

  test("duplicate ids are rejected and the error never includes a password", () => {
    const json = { accounts: [zoho().accounts[0], zoho().accounts[0]] };
    try {
      resolveAccounts(json, { ZW: "s3cret-xyz" });
      throw new Error("no throw");
    } catch (e) {
      expect((e as MailError).code).toBe("CONFIG");
      expect(String(e)).not.toContain("s3cret-xyz");
    }
  });

  test("publicAccount carries no secrets", () => {
    const [a] = resolveAccounts(zoho(), { ZW: "s3cret-xyz" });
    expect(publicAccount(a)).toEqual({ id: "work", provider: "zoho", email: "me@acme.in", sendEnabled: false });
  });
});

describe("loadAccounts", () => {
  const dir = mkdtempSync(join(tmpdir(), "mail-reply-config-"));

  test("reads a file saved with a byte order mark (Windows Notepad)", () => {
    const path = join(dir, "bom.json");
    writeFileSync(path, String.fromCharCode(0xfeff) + JSON.stringify(zoho()), "utf8");
    expect(loadAccounts(path, { ZW: "pw" })[0].id).toBe("work");
  });

  test("a missing file is a CONFIG error that says where it looked", () => {
    const path = join(dir, "nope.json");
    try {
      loadAccounts(path, {});
      throw new Error("no throw");
    } catch (e) {
      expect((e as MailError).code).toBe("CONFIG");
      expect((e as MailError).message).toContain(path);
    }
  });
});
