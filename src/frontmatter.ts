/** Đọc phần đầu YAML đơn giản (--- key: value ---) của SKILL.md / lệnh .md. Hỗ trợ chuỗi nhiều dòng `>` và `|`. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const m = text.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i]!.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const k = kv[1]!;
    let v = kv[2]!;
    if (/^[>|][-+]?$/.test(v) || v === "") {
      const parts: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || lines[i + 1] === "")) parts.push(lines[++i]!.trim());
      v = v.startsWith("|") ? parts.join("\n") : parts.join(" ").replace(/\s+/g, " ");
    }
    data[k] = v.trim().replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
  }
  return { data, body: text.slice(m[0].length) };
}
