/**
 * Puts the built game (npm run build first) into the iOS project, with a new
 * build number. The number matters: an app that has updated itself goes on
 * opening its fetched copy until a newer app is installed over it.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const { status } = spawnSync("npx", ["cap", "sync", "ios"], { stdio: "inherit" });
if (status !== 0) process.exit(status ?? 1);
const now = new Date().toISOString().replace(/\D/g, "");
const number = `${now.slice(0, 8)}.${Number(now.slice(8, 12))}`;
const file = "ios/App/App.xcodeproj/project.pbxproj";
writeFileSync(file, readFileSync(file, "utf8").replace(/CURRENT_PROJECT_VERSION = [\d.]+;/g, `CURRENT_PROJECT_VERSION = ${number};`));
console.log(`SnapFort for iOS, build ${number}. Open it in Xcode: npx cap open ios`);
