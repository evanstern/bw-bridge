// Picking one secret value out of a vault item, for the use tier.
//
// Values returned here go to a child process's environment and to the
// scrubber. They must never be returned from a tool or written to a log.

/** A field reference: `username`, `password`, `notes`, or `field:<custom field name>`. */
export const FIELD_SPEC = /^(username|password|notes|field:.{1,200})$/s;

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * Names a secret may not be bound to: they change which code a program loads
 * or belong to the bridge itself.
 */
const FORBIDDEN_ENV = [
  /^PATH$/,
  /^HOME$/,
  /^SHELL$/,
  /^IFS$/,
  /^ENV$/,
  /^BASH_ENV$/,
  /^PROMPT_COMMAND$/,
  /^LD_/,
  /^DYLD_/,
  /^NODE_OPTIONS$/,
  /^NODE_PATH$/,
  /^PYTHONPATH$/,
  /^PYTHONSTARTUP$/,
  /^PERL5/,
  /^RUBY/,
  /^GIT_/,
  /^BW_/,
  /^BITWARDENCLI_/,
];

export function isAllowedEnvName(name) {
  return (
    typeof name === "string" &&
    ENV_NAME.test(name) &&
    !FORBIDDEN_ENV.some((pattern) => pattern.test(name))
  );
}

/**
 * @returns {{value: string} | {error: "no_such_field" | "ambiguous_field" | "empty_field"}}
 */
export function extractField(item, spec) {
  let value;
  if (spec === "username") value = item.login?.username;
  else if (spec === "password") value = item.login?.password;
  else if (spec === "notes") value = item.notes;
  else if (typeof spec === "string" && spec.startsWith("field:")) {
    const name = spec.slice("field:".length);
    const fields = Array.isArray(item.fields) ? item.fields : [];
    const matches = fields.filter((field) => field?.name === name);
    if (matches.length === 0) return { error: "no_such_field" };
    if (matches.length > 1) return { error: "ambiguous_field" };
    value = matches[0].value;
  } else {
    return { error: "no_such_field" };
  }
  if (value === undefined || value === null) return { error: "no_such_field" };
  if (typeof value !== "string" || value === "") return { error: "empty_field" };
  return { value };
}
