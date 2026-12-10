// Native dialogs: the two places where a person, not the model, decides.
//
// The master password goes from the dialog to this process and on to `bw`
// through a one-shot environment variable. It never crosses the MCP channel,
// so the model cannot see it and cannot supply it.
//
// The approval confirmation is answered on the desktop for the same reason:
// the answer does not travel over a channel the model writes to.

import { execFile } from "node:child_process";
import { renderCommand, renderDirectory, visible } from "./approvals.mjs";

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

const ALLOW = "Allow for this session";

const CONFIRM_APPLESCRIPT = [
  "on run argv",
  `  set r to display dialog (item 1 of argv) with title "bw-bridge" buttons {"Deny", "${ALLOW}"} default button "Deny" cancel button "Deny" giving up after 120 with icon caution`,
  "  if gave up of r then error number -128",
  "  return button returned of r",
  "end run",
];

function clip(text, max) {
  const flat = String(text).replace(/[\u0000-\u001f\u007f]+/g, " ");
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * The text the person reads. The command, the directory and the fields are
 * shown in full: the bridge refuses an approval that does not fit (see
 * fitsDialog). Only item names, which are vault text, are clipped.
 */
export function approvalMessage({ vault, approval, command, cwd, bindings }) {
  const lines = [
    `Claude wants to run the saved approval "${approval}" on vault "${vault}".`,
    "",
    "Command:",
    renderCommand(command),
    "",
    `Directory: ${renderDirectory(cwd)}`,
    "",
    "Secrets the command receives:",
    ...bindings.map(
      (binding) =>
        `${binding.name} = ${visible(binding.field)} of item ${visible(clip(binding.itemName ?? "?", 80))}`,
    ),
    "",
    "Allow this approval to run until this Claude session ends?",
  ];
  return lines.join("\n");
}

/**
 * Ask the person to allow a saved approval for this session.
 * @returns {Promise<true | "denied" | "unsupported">}
 */
export function confirmApproval(details, { platform = process.platform } = {}) {
  if (platform !== "darwin") return Promise.resolve("unsupported");
  const args = CONFIRM_APPLESCRIPT.flatMap((line) => ["-e", line]);
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/osascript",
      [...args, "--", approvalMessage(details)],
      { timeout: 150_000 },
      (error, stdout) => {
        resolve(!error && stdout.replace(/\r?\n$/, "") === ALLOW ? true : "denied");
      },
    );
  });
}
