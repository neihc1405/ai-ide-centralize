import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR } from "./config.js";

/** Bộ nhớ (giống CLAUDE.md): ghi bằng "# ghi chú", luôn được đưa vào system prompt. */
export const memoryFiles = (cwd = process.cwd()) => ({
  project: join(cwd, "AIC.md"),
  user: join(CONFIG_DIR, "AIC.md"),
});

export function loadMemory(cwd = process.cwd()): string {
  const f = memoryFiles(cwd);
  const parts: string[] = [];
  for (const [label, p] of [["người dùng", f.user], ["dự án", f.project]] as const) {
    if (!existsSync(p)) continue;
    try {
      const t = readFileSync(p, "utf8").trim();
      if (t) parts.push(`Ghi nhớ của ${label} (${p}):\n${t.slice(0, 8000)}`);
    } catch {
      /* bỏ qua */
    }
  }
  return parts.join("\n\n");
}

export function addMemory(where: "project" | "user", note: string, cwd = process.cwd()): string {
  const p = memoryFiles(cwd)[where];
  if (where === "user") mkdirSync(CONFIG_DIR, { recursive: true });
  const head = existsSync(p) ? "" : "# Ghi nhớ cho ai-centralize\n\n";
  appendFileSync(p, `${head}- ${note.trim()}\n`);
  return p;
}
