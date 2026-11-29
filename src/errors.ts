export type MailErrorCode =
  | "CONFIG"
  | "BAD_ID"
  | "STALE_ID"
  | "NOT_FOUND"
  | "AUTH"
  | "CONNECT"
  | "SEND_DISABLED"
  | "SEND_UNCERTAIN"
  | "BAD_INPUT";

/**
 * An error whose message is safe to show to the model and the user: it never
 * holds a password. Tools return it as "<code>: <message>".
 */
export class MailError extends Error {
  readonly code: MailErrorCode;

  constructor(code: MailErrorCode, message: string) {
    super(message);
    this.name = "MailError";
    this.code = code;
  }
}

/** Remove every occurrence of `secret` from `text` (used on third-party error text). */
export function redact(text: string, secret: string | undefined): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}
