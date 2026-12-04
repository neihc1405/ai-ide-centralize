import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const IGNORE = new Set(["node_modules", ".git", "dist", "build", ".next", ".venv", "venv", "__pycache__", ".cache", "coverage"]);
let cache: { cwd: string; at: number; files: string[] } | undefined;

/** Danh sách file trong thư mục hiện tại (tối đa 4 cấp, 3000 file), cache 10 giây. */
export function listFiles(cwd = process.cwd()): string[] {
  if (cache && cache.cwd === cwd && Date.now() - cache.at < 10_000) return cache.files;
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || files.length > 3000) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") && e.name !== ".env.example") continue;
      if (IGNORE.has(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        files.push(relative(cwd, p) + "/");
        walk(p, depth + 1);
      } else if (e.isFile()) files.push(relative(cwd, p));
    }
  };
  walk(cwd, 0);
  cache = { cwd, at: Date.now(), files };
  return files;
}

export interface Attached {
  path: string;
  lines: number;
  truncated: boolean;
}

const MAX_BYTES = 100_000;

/**
 * Đổi "@đường/dẫn" trong câu hỏi thành nội dung file đính kèm (model chạy ở thư mục tạm nên không tự đọc được file).
 * Thư mục: đính kèm danh sách file bên trong.
 */
export function expandMentions(text: string, cwd = process.cwd()): { text: string; attached: Attached[] } {
  const attached: Attached[] = [];
  const blocks: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/(^|\s)@([^\s]+)/g)) {
    const rel = m[2]!.replace(/[,.;:!?)]+$/, "");
    if (seen.has(rel)) continue;
    const abs = resolve(cwd, rel);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    seen.add(rel);
    if (st.isDirectory()) {
      const list = listFiles(abs).slice(0, 300);
      blocks.push(`<directory path="${rel}">\n${list.join("\n")}\n</directory>`);
      attached.push({ path: rel, lines: list.length, truncated: false });
      continue;
    }
    let content = readFileSync(abs, "utf8");
    const truncated = content.length > MAX_BYTES;
    if (truncated) content = content.slice(0, MAX_BYTES) + "\n…(đã cắt bớt)";
    blocks.push(`<file path="${rel}">\n${content}\n</file>`);
    attached.push({ path: rel, lines: content.split("\n").length, truncated });
  }
  if (!blocks.length) return { text, attached };
  return { text: `${text}\n\nFile đính kèm:\n${blocks.join("\n\n")}`, attached };
}
