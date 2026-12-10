// Turn a decrypted vault item into what the model is allowed to see.
//
// This is an allowlist: output is built field by field from names listed here.
// Anything the CLI returns that is not named below is dropped, so a new field
// in a future CLI release is hidden by default.
//
// Never projected: passwords, TOTP seeds, notes, custom field values, card
// numbers and codes, identity documents, SSH private keys, password history,
// passkey material.

const TYPES = { 1: "login", 2: "note", 3: "card", 4: "identity", 5: "sshKey" };
const FIELD_TYPES = { 0: "text", 1: "hidden", 2: "boolean", 3: "linked" };

const MAX_TEXT = 200;
const MAX_LIST = 50;

/** Vault text is untrusted input: bound its length before it reaches a model. */
function text(value) {
  if (typeof value !== "string") return null;
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
}

/**
 * Keep scheme and host only. User info, path, query and fragment can all
 * carry tokens (webhook URLs keep theirs in the path).
 */
export function safeUri(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (!url.host) return null;
    return text(`${url.protocol}//${url.host}`);
  } catch {
    return null;
  }
}

function uris(item) {
  const list = Array.isArray(item.login?.uris) ? item.login.uris : [];
  return list
    .map((entry) => safeUri(entry?.uri))
    .filter((uri) => uri !== null)
    .slice(0, MAX_LIST);
}

function ids(value) {
  return Array.isArray(value)
    ? value.filter((id) => typeof id === "string").slice(0, MAX_LIST)
    : [];
}

function present(value) {
  return typeof value === "string" ? value.length > 0 : value != null;
}

export function summarize(item) {
  return {
    id: typeof item.id === "string" ? item.id : null,
    name: text(item.name),
    type: TYPES[item.type] ?? "unknown",
    username: text(item.login?.username),
    uris: uris(item),
    folderId: typeof item.folderId === "string" ? item.folderId : null,
    organizationId:
      typeof item.organizationId === "string" ? item.organizationId : null,
    collectionIds: ids(item.collectionIds),
  };
}

export function describe(item) {
  const fields = Array.isArray(item.fields) ? item.fields : [];
  const attachments = Array.isArray(item.attachments) ? item.attachments : [];
  const detail = {
    ...summarize(item),
    revisionDate:
      typeof item.revisionDate === "string" ? text(item.revisionDate) : null,
    has: {
      password: present(item.login?.password),
      totp: present(item.login?.totp),
      notes: present(item.notes),
      passkey:
        Array.isArray(item.login?.fido2Credentials) &&
        item.login.fido2Credentials.length > 0,
    },
    // Field names and kinds only. Values are withheld for every field kind.
    fields: fields.slice(0, MAX_LIST).map((field) => ({
      name: text(field?.name),
      type: FIELD_TYPES[field?.type] ?? "unknown",
    })),
    attachments: attachments.slice(0, MAX_LIST).map((attachment) => ({
      fileName: text(attachment?.fileName),
    })),
  };
  if (item.type === 3) detail.card = { brand: text(item.card?.brand) };
  if (item.type === 5) {
    detail.sshKey = { fingerprint: text(item.sshKey?.keyFingerprint) };
  }
  return detail;
}

/**
 * A vault profile may be restricted to a set of collections. A restricted
 * profile sees only items in one of them; personal items are hidden.
 */
export function isVisible(item, allowedCollections) {
  if (!Array.isArray(allowedCollections) || allowedCollections.length === 0) {
    return true;
  }
  const own = ids(item.collectionIds);
  return own.some((id) => allowedCollections.includes(id));
}
