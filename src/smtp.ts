import nodemailer from "nodemailer";
import type { ResolvedAccount } from "./config.js";

const TIMEOUT_MS = 30000;

/** Send already-built RFC 822 bytes, so what goes out is byte-for-byte what was composed. */
export async function sendRaw(
  account: ResolvedAccount,
  envelope: { from: string; to: string[] },
  raw: Buffer,
): Promise<void> {
  const transport = nodemailer.createTransport({
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.secure,
    auth: { user: account.user, pass: account.password },
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    logger: false,
  });
  try {
    await transport.sendMail({ envelope, raw });
  } finally {
    transport.close();
  }
}
