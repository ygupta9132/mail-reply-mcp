#!/usr/bin/env node
/**
 * Mail Reply MCP server: read Zoho Mail and Gmail over IMAP and write replies,
 * saved as drafts by default (see README.md).
 *
 * Accounts come from accounts.json (or $MAIL_ACCOUNTS_FILE); app passwords from
 * .env. A bad config does not stop the server: every tool then returns the
 * config error, so the user sees what to fix.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { composeRaw } from "./compose.js";
import { loadAccounts, type ResolvedAccount } from "./config.js";
import { loadEnvFile } from "./env.js";
import { MailError } from "./errors.js";
import { openMailbox } from "./mailbox.js";
import { buildServer } from "./server.js";
import { sendRaw } from "./smtp.js";

// stdout carries the MCP protocol; everything for humans goes to stderr.
const log = (line: string) => process.stderr.write(`[mail-reply] ${line}\n`);

async function main(): Promise<void> {
  const envPath = loadEnvFile();
  if (envPath) log(`loaded env from ${envPath}`);

  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const accountsPath = process.env.MAIL_ACCOUNTS_FILE || resolve(root, "accounts.json");

  let accounts: ResolvedAccount[] = [];
  let configError: string | undefined;
  try {
    accounts = loadAccounts(accountsPath);
  } catch (e) {
    configError = e instanceof MailError ? `${e.code}: ${e.message}` : `CONFIG: ${String(e)}`;
    log(`warning: ${configError}`);
  }

  const server = buildServer({ accounts, open: openMailbox, send: sendRaw, compose: composeRaw }, configError);
  await server.connect(new StdioServerTransport());
  const sending = accounts.filter((a) => a.allowSend).map((a) => a.id);
  log(`ready: ${accounts.length} account(s); sending ${sending.length ? `on for ${sending.join(", ")}` : "off"}.`);
}

main().catch((e) => {
  log(`fatal: ${e instanceof Error ? e.stack : String(e)}`);
  process.exit(1);
});
