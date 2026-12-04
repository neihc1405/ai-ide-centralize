import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR } from "./config.js";
import type { ChatMessage } from "./providers/types.js";

export interface Session {
  id: string;
  cwd: string;
  title: string;
  created: string;
  updated: string;
  history: ChatMessage[];
  /** session_id của Claude Code cho chế độ agent (để nối tiếp). */
  agentSessionId?: string;
}

const DIR = join(CONFIG_DIR, "sessions");

export function newSession(cwd: string): Session {
  const now = new Date();
  const id = now.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "-" + Math.random().toString(36).slice(2, 6);
  return { id, cwd, title: "", created: now.toISOString(), updated: now.toISOString(), history: [] };
}

/** Lưu phiên sau mỗi lượt (bỏ qua phiên chưa có tin nhắn). */
export function saveSession(s: Session): void {
  if (!s.history.length) return;
  if (!s.title) {
    const first = s.history.find((m) => m.role === "user")?.content ?? "";
    s.title = first.replace(/\s+/g, " ").slice(0, 70);
  }
  s.updated = new Date().toISOString();
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, `${s.id}.json`), JSON.stringify(s));
  } catch {
    /* không lưu được thì thôi */
  }
}

/** Các phiên đã lưu, mới nhất trước. cwd: chỉ lấy phiên của thư mục đó. */
export function listSessions(cwd?: string): Session[] {
  let files: string[] = [];
  try {
    files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const all: Session[] = [];
  for (const f of files) {
    try {
      all.push(JSON.parse(readFileSync(join(DIR, f), "utf8")));
    } catch {
      /* bỏ file hỏng */
    }
  }
  return all.filter((s) => !cwd || s.cwd === cwd).sort((a, b) => b.updated.localeCompare(a.updated));
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "vừa xong";
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return `${Math.floor(s / 86400)} ngày trước`;
}
