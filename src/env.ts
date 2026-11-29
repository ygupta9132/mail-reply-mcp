import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/**
 * Load environment variables from a .env file if one is present.
 *
 * Search order (first existing file wins):
 *   1. $MAIL_MCP_ENV_FILE  - explicit path override
 *   2. <project root>/.env      - one level up from dist/ (where this repo lives)
 *   3. <cwd>/.env               - current working directory
 *
 * Keys already present in process.env are NOT overridden, so credentials passed
 * by the MCP client config / shell take precedence over the file.
 *
 * Returns the path that was loaded, or null if no .env was found.
 */
export function loadEnvFile(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.MAIL_MCP_ENV_FILE,
    resolve(here, "..", ".env"),
    resolve(process.cwd(), ".env"),
  ].filter((p): p is string => Boolean(p));

  for (const path of candidates) {
    try {
      if (!existsSync(path)) continue;
      parseEnv(readFileSync(path, "utf8"));
      return path;
    } catch {
      // ignore unreadable candidate, try the next
    }
  }
  return null;
}

function parseEnv(text: string): void {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eq = body.indexOf("=");
    if (eq === -1) continue;
    const key = body.slice(0, eq).trim();
    if (!key) continue;
    let value = body.slice(eq + 1).trim();
    // Strip a single layer of matching surrounding quotes (preserve inner chars).
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    // Fill the key if it is unset OR set to an empty string (an MCP client passing
    // an unresolved "${VAR}" placeholder can leave it empty - the .env should win then).
    if (!process.env[key]) process.env[key] = value;
  }
}
