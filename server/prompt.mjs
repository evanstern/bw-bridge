// Ask the person for a master password in a native dialog.
//
// The password goes from the dialog to this process and on to `bw` through a
// one-shot environment variable. It never crosses the MCP channel, so the
// model cannot see it and cannot supply it.

import { execFile } from "node:child_process";

const APPLESCRIPT = [
  "on run argv",
  '  set r to display dialog (item 1 of argv) default answer "" with hidden answer with title "bw-bridge" buttons {"Cancel", "Unlock"} default button "Unlock" cancel button "Cancel" giving up after 120 with icon caution',
  "  if gave up of r then error number -128",
  "  return text returned of r",
  "end run",
];

/**
 * @returns {Promise<{password: string} | {reason: "cancelled" | "unsupported"}>}
 */
export function promptPassword({ vault, serverUrl, platform = process.platform }) {
  if (platform !== "darwin") return Promise.resolve({ reason: "unsupported" });
  // The message is passed as an argument to the script, not spliced into it.
  const message = `Master password for vault "${vault}"\n${serverUrl}`;
  const args = APPLESCRIPT.flatMap((line) => ["-e", line]);
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/osascript",
      [...args, "--", message],
      { timeout: 150_000 },
      (error, stdout) => {
        if (error) {
          resolve({ reason: "cancelled" });
          return;
        }
        const password = stdout.replace(/\r?\n$/, "");
        resolve(password === "" ? { reason: "cancelled" } : { password });
      },
    );
  });
}
