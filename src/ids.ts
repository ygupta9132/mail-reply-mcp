import { MailError } from "./errors.js";

/**
 * Where a message lives. UIDs are only stable while the folder's UIDVALIDITY is
 * unchanged, so the id carries it and every use checks it.
 */
export interface MessageRef {
  account: string;
  folder: string;
  uidValidity: string;
  uid: number;
}

/** Opaque id handed to the model: base64url of a JSON array. */
export function encodeId(ref: MessageRef): string {
  return Buffer.from(JSON.stringify([ref.account, ref.folder, ref.uidValidity, ref.uid]), "utf8").toString(
    "base64url",
  );
}

export function decodeId(id: string): MessageRef {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
  } catch {
    value = undefined;
  }
  if (
    Array.isArray(value) &&
    value.length === 4 &&
    typeof value[0] === "string" &&
    typeof value[1] === "string" &&
    typeof value[2] === "string" &&
    /^\d+$/.test(value[2]) &&
    Number.isInteger(value[3]) &&
    value[3] > 0
  ) {
    return { account: value[0], folder: value[1], uidValidity: value[2], uid: value[3] };
  }
  throw new MailError("BAD_ID", "That message id is not valid. List the messages again and use an id from the list.");
}
