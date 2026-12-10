// Remove secret values from command output before a model sees it.
//
// This is best effort, and the README says so. It catches a value printed as
// is, or in a common encoding. It does not stop a command that is built to
// leak: one that prints a value a character at a time, or transforms it some
// other way. The control for that is the permission prompt on the tool, which
// shows the command before it runs.

const MIN_LINE = 6;

function encodings(value) {
  const buffer = Buffer.from(value, "utf8");
  const base64 = buffer.toString("base64");
  const forms = new Set([
    value,
    base64,
    base64.replace(/=+$/, ""),
    buffer.toString("base64url"),
    buffer.toString("hex"),
    buffer.toString("hex").toUpperCase(),
    encodeURIComponent(value),
    JSON.stringify(value).slice(1, -1),
  ]);
  // Cheap to add, and catches `rev`.
  forms.add([...value].reverse().join(""));
  return forms;
}

/**
 * @param {{name: string, value: string}[]} secrets
 * @returns {((text: string) => {text: string, redactions: number}) & {longest: number}}
 *   `longest` is the length of the longest form any value can take. A capture
 *   that was cut short may end in a partial value up to that long.
 */
export function createScrubber(secrets) {
  const needles = [];
  for (const { name, value } of secrets) {
    const marker = `[bw-bridge:${name}]`;
    for (const form of encodings(value)) {
      if (form.length > 0) needles.push({ form, marker });
    }
    // A multi-line value (a key file in a note) may be printed line by line.
    const lines = value.split(/\r?\n/).filter((line) => line.length >= MIN_LINE);
    if (lines.length > 1) {
      for (const line of lines) needles.push({ form: line, marker });
    }
  }
  // Longest first, so a value that contains another is replaced whole.
  needles.sort((a, b) => b.form.length - a.form.length);

  const scrub = (text) => {
    let output = text;
    let redactions = 0;
    for (const { form, marker } of needles) {
      if (!output.includes(form)) continue;
      const parts = output.split(form);
      redactions += parts.length - 1;
      output = parts.join(marker);
    }
    return { text: output, redactions };
  };
  scrub.longest = needles.length > 0 ? needles[0].form.length : 0;
  return scrub;
}
