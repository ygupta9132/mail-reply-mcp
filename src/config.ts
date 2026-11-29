import { readFileSync } from "node:fs";
import { z } from "zod";
import { MailError } from "./errors.js";

/**
 * Account configuration.
 *
 * accounts.json lists the mailboxes and holds NO secrets: each account names the
 * environment variable (`passwordEnv`) that carries its app password, which the
 * server reads from .env. Provider presets fill in the IMAP/SMTP hosts; any
 * explicit `imap` / `smtp` block in the file wins over the preset.
 */

export type Provider = "gmail" | "zoho" | "imap";

export interface Endpoint {
  host: string;
  port: number;
  secure: boolean;
}

export interface ResolvedAccount {
  id: string;
  provider: Provider;
  email: string;
  displayName?: string;
  user: string;
  password: string;
  passwordEnv: string;
  imap: Endpoint;
  smtp: Endpoint;
  signature?: string;
  allowSend: boolean;
  saveToSent: boolean;
  draftsFolder?: string;
  sentFolder?: string;
}

const ZOHO_REGIONS = ["com", "in", "eu", "com.au", "jp", "ca"] as const;

const endpointSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
});

// .strict() so a misspelt key ("draftFolder", "allowsend") is an error instead of
// being silently ignored.
const accountSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/, "use lowercase letters, digits and -"),
    provider: z.enum(["gmail", "zoho", "imap"]),
    email: z.string().min(3).includes("@"),
    passwordEnv: z.string().min(1),
    user: z.string().min(1).optional(),
    displayName: z.string().optional(),
    signature: z.string().optional(),
    allowSend: z.boolean().optional(),
    zoho: z.object({ region: z.enum(ZOHO_REGIONS), paid: z.boolean() }).strict().optional(),
    imap: endpointSchema.optional(),
    smtp: endpointSchema.optional(),
    saveToSent: z.boolean().optional(),
    draftsFolder: z.string().min(1).optional(),
    sentFolder: z.string().min(1).optional(),
  })
  .strict();

const fileSchema = z.object({ accounts: z.array(accountSchema).min(1) }).strict();

type AccountInput = z.infer<typeof accountSchema>;

interface Preset {
  imap: Endpoint;
  smtp: Endpoint;
  saveToSent: boolean;
}

function presetFor(a: AccountInput): Preset | null {
  switch (a.provider) {
    case "gmail":
      // Gmail files SMTP-sent mail into Sent by itself.
      return {
        imap: { host: "imap.gmail.com", port: 993, secure: true },
        smtp: { host: "smtp.gmail.com", port: 465, secure: true },
        saveToSent: false,
      };
    case "zoho": {
      if (!a.zoho) return null;
      // Paid organisation accounts use the "pro" hosts; the data centre picks the TLD.
      const pro = a.zoho.paid ? "pro" : "";
      return {
        imap: { host: `imap${pro}.zoho.${a.zoho.region}`, port: 993, secure: true },
        smtp: { host: `smtp${pro}.zoho.${a.zoho.region}`, port: 465, secure: true },
        saveToSent: true,
      };
    }
    case "imap":
      return null;
  }
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.length ? i.path.join(".") : "(file)"}: ${i.message}`)
    .join("; ");
}

/** Validate parsed accounts.json and resolve hosts and passwords. Throws MailError("CONFIG"). */
export function resolveAccounts(
  json: unknown,
  env: Record<string, string | undefined>,
): ResolvedAccount[] {
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    throw new MailError("CONFIG", `accounts.json is invalid: ${describeIssues(parsed.error)}`);
  }

  const seen = new Set<string>();
  return parsed.data.accounts.map((a) => {
    if (seen.has(a.id)) {
      throw new MailError("CONFIG", `Duplicate account id '${a.id}' in accounts.json.`);
    }
    seen.add(a.id);

    if (a.provider === "zoho" && !a.zoho) {
      throw new MailError(
        "CONFIG",
        `Account '${a.id}': provider zoho needs a "zoho" block, for example { "region": "in", "paid": true }.`,
      );
    }
    const preset = presetFor(a);
    const imap = a.imap ?? preset?.imap;
    const smtp = a.smtp ?? preset?.smtp;
    if (!imap || !smtp) {
      throw new MailError("CONFIG", `Account '${a.id}': provider imap needs both "imap" and "smtp" blocks.`);
    }

    const raw = env[a.passwordEnv];
    if (!raw || !raw.trim()) {
      throw new MailError(
        "CONFIG",
        `Account '${a.id}': environment variable ${a.passwordEnv} is not set. Put the app password in .env as ${a.passwordEnv}=...`,
      );
    }
    // Google shows app passwords in groups of four ("abcd efgh ijkl mnop"); the
    // spaces are not part of the password.
    const password = a.provider === "gmail" ? raw.replace(/\s+/g, "") : raw;

    return {
      id: a.id,
      provider: a.provider,
      email: a.email,
      displayName: a.displayName,
      user: a.user ?? a.email,
      password,
      passwordEnv: a.passwordEnv,
      imap,
      smtp,
      signature: a.signature,
      allowSend: a.allowSend ?? false,
      saveToSent: a.saveToSent ?? preset?.saveToSent ?? true,
      draftsFolder: a.draftsFolder,
      sentFolder: a.sentFolder,
    };
  });
}

/** Read and resolve an accounts file. Throws MailError("CONFIG"). */
export function loadAccounts(
  path: string,
  env: Record<string, string | undefined> = process.env,
): ResolvedAccount[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      throw new MailError(
        "CONFIG",
        `accounts file not found at ${path}. Copy accounts.example.json to accounts.json and fill it in.`,
      );
    }
    throw new MailError("CONFIG", `Cannot read accounts file ${path}: ${(e as Error).message}`);
  }

  let json: unknown;
  try {
    // Notepad saves UTF-8 with a byte order mark, which JSON.parse rejects.
    json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    // The parser's own message quotes file content; keep it out of tool output.
    throw new MailError("CONFIG", `accounts file ${path} is not valid JSON.`);
  }
  return resolveAccounts(json, env);
}

/** What list_accounts shows: no password, no env var name. */
export function publicAccount(a: ResolvedAccount): {
  id: string;
  provider: Provider;
  email: string;
  sendEnabled: boolean;
} {
  return { id: a.id, provider: a.provider, email: a.email, sendEnabled: a.allowSend };
}
