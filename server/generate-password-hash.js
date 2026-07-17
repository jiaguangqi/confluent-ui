import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { hashPassword } from "./auth.js";

const password = process.argv[2] === "--stdin" ? readFileSync(0, "utf8").replace(/[\r\n]+$/, "") : process.argv[2];
if (!password || password.length < 12) {
  process.stderr.write("用法：node server/generate-password-hash.js '<至少12位密码>'\n");
  process.exitCode = 1;
} else {
  process.stdout.write(`${hashPassword(password, randomBytes(16).toString("hex"))}\n`);
}
