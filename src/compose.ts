import MailComposer from "nodemailer/lib/mail-composer";
import type { Address, ReplyDraft } from "./reply.js";

const toNodemailer = (a: Address) => (a.name ? { name: a.name, address: a.address } : a.address);

/**
 * The reply as RFC 822 bytes. The same bytes are appended to Drafts, sent over
 * SMTP and copied to Sent, so all three match. MailComposer adds Message-ID,
 * Date and MIME-Version, and encodes non-ASCII headers.
 */
export function composeRaw(d: ReplyDraft): Promise<Buffer> {
  const composer = new MailComposer({
    from: toNodemailer(d.from),
    to: d.to.map(toNodemailer),
    cc: d.cc.length ? d.cc.map(toNodemailer) : undefined,
    subject: d.subject,
    text: d.text,
    inReplyTo: d.inReplyTo,
    references: d.references.length ? d.references : undefined,
  });
  return new Promise((resolve, reject) => {
    composer.compile().build((err, message) => (err ? reject(err) : resolve(message)));
  });
}
