import { shellOf } from "../native/bundle";
import { pageBuild } from "../net/client";

/** "Version 2026.11.30.2113" for build 20261130211333 (when it was made, UTC); in the app, the app's own version after it. */
export function versionText(build: string, shell: number): string {
  const made = /^(\d{4})(\d\d)(\d\d)(\d{4})\d\d$/.exec(build);
  return `Version ${made ? made.slice(1).join(".") : build}${shell > 0 ? ` · App ${shell}` : ""}`;
}

/** Writes it where it is shown: at the foot of the settings. */
export function paintVersion(): void {
  const text = versionText(pageBuild(), shellOf(navigator.userAgent));
  for (const el of document.querySelectorAll(".version")) el.textContent = text;
}
