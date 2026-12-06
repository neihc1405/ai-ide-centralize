import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCommand } from "./providers/subprocess.js";

/**
 * Kiểm tra cú pháp các khối code trong câu trả lời bằng công cụ có sẵn trên máy (không tốn token):
 * python → py_compile, js/mjs → node --check, sh/bash → -n, json → JSON.parse.
 * Chỉ kiểm cú pháp, không chạy code. Thiếu công cụ thì bỏ qua khối đó.
 */
export interface CodeIssue {
  lang: string;
  block: number;
  error: string;
}

const KINDS: Record<string, { ext: string; cmd?: (f: string) => [string, string[]] }> = {
  python: { ext: ".py", cmd: (f) => ["python3", ["-m", "py_compile", f]] },
  py: { ext: ".py", cmd: (f) => ["python3", ["-m", "py_compile", f]] },
  javascript: { ext: ".mjs", cmd: (f) => [process.execPath, ["--check", f]] },
  js: { ext: ".mjs", cmd: (f) => [process.execPath, ["--check", f]] },
  mjs: { ext: ".mjs", cmd: (f) => [process.execPath, ["--check", f]] },
  sh: { ext: ".sh", cmd: (f) => ["sh", ["-n", f]] },
  bash: { ext: ".sh", cmd: (f) => ["bash", ["-n", f]] },
  json: { ext: ".json" },
};

export function codeBlocks(text: string): { lang: string; code: string }[] {
  return [...text.matchAll(/```([\w+-]*)[^\n]*\n([\s\S]*?)```/g)].map((m) => ({ lang: (m[1] ?? "").toLowerCase(), code: m[2] ?? "" }));
}

export function checkCode(text: string): { checked: number; issues: CodeIssue[] } {
  const blocks = codeBlocks(text);
  const issues: CodeIssue[] = [];
  let checked = 0;
  let dir: string | undefined;
  try {
    blocks.forEach((b, i) => {
      const k = KINDS[b.lang];
      if (!k || b.code.trim().split("\n").length < 5 || /^\s*(>>>|\$ )/m.test(b.code)) return;
      if (b.lang === "json") {
        checked++;
        try {
          JSON.parse(b.code);
        } catch (e) {
          issues.push({ lang: b.lang, block: i + 1, error: (e as Error).message.slice(0, 200) });
        }
        return;
      }
      const [bin, args] = k.cmd!("");
      if (bin !== process.execPath && !findCommand(bin)) return;
      dir ??= mkdtempSync(join(tmpdir(), "aic-check-"));
      const f = join(dir, `b${i}${k.ext}`);
      writeFileSync(f, b.code);
      const [cmd, a] = k.cmd!(f);
      const r = spawnSync(cmd, a, { encoding: "utf8", timeout: 10000, cwd: dir });
      checked++;
      if (r.status !== 0 && !r.error) {
        const err = (r.stderr || r.stdout || "").replaceAll(f, `khối ${i + 1}`).trim().split("\n").slice(-4).join(" ").slice(0, 300);
        issues.push({ lang: b.lang, block: i + 1, error: err || `mã thoát ${r.status}` });
      }
    });
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  return { checked, issues };
}
