import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ensureFolders, HOST, IMAP_PORT, ME, PASSWORD, seed, SMTP_PORT } from "./greenmail.js";

// The built server, started the way Claude Code starts it. Anything written to
// stdout besides the protocol would break this client.
const root = fileURLToPath(new URL("../..", import.meta.url));
let client: Client;

beforeAll(async () => {
  execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc")], { cwd: root, stdio: "pipe" });
  const dir = mkdtempSync(join(tmpdir(), "mail-reply-stdio-"));
  const accountsFile = join(dir, "accounts.json");
  writeFileSync(
    accountsFile,
    JSON.stringify({
      accounts: [
        {
          id: "me",
          provider: "imap",
          email: ME,
          passwordEnv: "E2E_STDIO_PW",
          imap: { host: HOST, port: IMAP_PORT, secure: false },
          smtp: { host: HOST, port: SMTP_PORT, secure: false },
          draftsFolder: "Drafts",
          sentFolder: "Sent",
        },
      ],
    }),
  );
  await ensureFolders();
  client = new Client({ name: "stdio-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, "dist", "index.js")],
      env: {
        ...getDefaultEnvironment(),
        MAIL_ACCOUNTS_FILE: accountsFile,
        E2E_STDIO_PW: PASSWORD,
        MAIL_MCP_ENV_FILE: join(dir, "none.env"),
      },
      stderr: "pipe",
    }),
  );
}, 120000);

afterAll(async () => {
  await client?.close();
});

test("the built server starts over stdio, without send_reply when sending is off", async () => {
  const names = (await client.listTools()).tools.map((t) => t.name);
  expect(names).toContain("draft_reply");
  expect(names).not.toContain("send_reply");
});

test("list_messages works through the real entry point", async () => {
  const seeded = await seed({ subject: "stdio check", text: "hello" });
  const res = await client.callTool({ name: "list_messages", arguments: { account: "me", limit: 5 } });
  expect(res.isError).toBeFalsy();
  const rows = JSON.parse((res.content as { text: string }[])[0].text);
  expect(rows[0].id).toBe(seeded.id);
});
