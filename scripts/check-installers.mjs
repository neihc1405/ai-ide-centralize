#!/usr/bin/env node
// Kiểm tra tĩnh install.ps1 và install.sh (npm run check:install).
// Bắt lại các lỗi đã gặp thật trên Windows PowerShell 5.1 mà macOS/Linux không tái hiện được:
//   - khối param(...) ở cấp ngoài cùng → "param is not recognized" khi chạy bằng `irm | iex`;
//   - truyền mã JavaScript có dấu " cho node (node -p / -e) → PS 5.1 bỏ dấu " → SyntaxError;
//   - thiếu BOM UTF-8 → PS 5.1 đọc file .ps1 theo ANSI, hỏng chữ tiếng Việt (và có thể hỏng cú pháp);
//   - `exit` không có điều kiện → đóng cửa sổ PowerShell của người dùng khi chạy bằng iex.
// Có pwsh (PowerShell 7) thì phân tích cú pháp thật; có bash thì `bash -n`; có shellcheck thì chạy thêm.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const notes = [];
const fail = (m) => errors.push(m);

// ---------- install.ps1 ----------
const ps1Path = join(root, "install.ps1");
const raw = readFileSync(ps1Path);
if (!(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf)) fail("install.ps1: thiếu BOM UTF-8 (PowerShell 5.1 sẽ đọc sai tiếng Việt)");
const ps1 = raw.toString("utf8").replace(/^﻿/, "");
const code = ps1.split("\n").map((l, i) => ({ n: i + 1, l, c: l.replace(/#.*$/, "") }));
for (const { n, c } of code) {
  if (/^param\s*\(/i.test(c)) fail(`install.ps1:${n}: khối param(...) ở cấp ngoài cùng không chạy được với 'irm | iex'`);
  if (/\bnode(\.exe)?\s+(-p|-e|--eval|--print)\b/i.test(c)) fail(`install.ps1:${n}: đừng truyền mã JS cho node (PS 5.1 bỏ dấu "); dùng 'node -v' rồi tách trong PowerShell`);
  if (/\bexit\b/i.test(c) && !/__aicIsChild/.test(c)) fail(`install.ps1:${n}: 'exit' không điều kiện sẽ đóng cửa sổ PowerShell khi chạy bằng iex`);
  if (/\.Trim\(\)/.test(c) && /\(\s*(node|npm|git|claude|agy)\b/i.test(c)) fail(`install.ps1:${n}: .Trim() thẳng trên kết quả lệnh ngoài có thể là null; dùng First-Line`);
}
const firstCode = code.find(({ c }) => c.trim());
if (firstCode && !/^\$__aicArgs\s*=/.test(firstCode.c.trim())) fail(`install.ps1:${firstCode.n}: dòng lệnh đầu tiên phải là $__aicArgs = @($args)`);

const pwsh = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command",
  `$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}',[ref]$t,[ref]$e);` +
  `if($e.Count){$e|%{ "dòng $($_.Extent.StartLineNumber): $($_.Message)" };exit 1}`], { encoding: "utf8" });
if (pwsh.error) notes.push("pwsh: không có → bỏ qua phân tích cú pháp PowerShell (cài PowerShell 7 để kiểm tra đầy đủ)");
else if (pwsh.status !== 0) fail(`install.ps1: lỗi cú pháp PowerShell:\n${pwsh.stdout}${pwsh.stderr}`);
else notes.push("pwsh: phân tích cú pháp install.ps1 OK");

// ---------- install.sh ----------
const shPath = join(root, "install.sh");
const sh = readFileSync(shPath, "utf8");
if (!sh.startsWith("#!/usr/bin/env bash")) fail("install.sh: thiếu shebang bash");
if (/\bnode\s+-(p|e)\b/.test(sh)) fail("install.sh: dùng 'node -v' để lấy phiên bản, không chạy mã JS");
const bash = spawnSync("bash", ["-n", shPath], { encoding: "utf8" });
if (bash.error) notes.push("bash: không có → bỏ qua bash -n");
else if (bash.status !== 0) fail(`install.sh: lỗi cú pháp bash:\n${bash.stderr}`);
else notes.push("bash -n install.sh OK");
const sc = spawnSync("shellcheck", ["-S", "error", shPath], { encoding: "utf8" });
if (sc.error) notes.push("shellcheck: không có → bỏ qua");
else if (sc.status !== 0) fail(`install.sh: shellcheck:\n${sc.stdout}`);
else notes.push("shellcheck OK");

for (const n of notes) console.log("  · " + n);
if (errors.length) {
  for (const e of errors) console.error("✗ " + e);
  process.exit(1);
}
console.log("✓ install.ps1 / install.sh qua kiểm tra tĩnh");
