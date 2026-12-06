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
  /** Workspace chứa phiên (phiên cũ chưa có → "default"). */
  workspace?: string;
  /** Tóm tắt chạy của hội thoại: bao phủ history[0..upto). */
  summary?: { text: string; upto: number };
  /** Model trả lời lượt gần nhất (để biết khi nào đổi model). */
  lastModel?: string;
  /** Sổ nhiệm vụ: ràng buộc nguyên văn, quyết định, file… dùng chung cho mọi model. */
  ledger?: import("./ledger.js").Ledger;
  /** Số tin trong history lúc lượt agent gần nhất kết thúc (agent tự nhớ phần trước đó). */
  agentUpto?: number;
  /** Orchestrator kiểu lead: phiên claude của lead (nối tiếp giữa các câu hỏi). */
  lead?: { id: string; model: string; cwd: string; upto: number };
  /** Cuộc hội thoại agy của helper (nối tiếp giữa các lần giao việc). */
  /** Kiểu eco: agy dẫn dắt, nối tiếp hội thoại agy. */
  eco?: { conv: string; model: string; totals?: { input: number; output: number; cache: number }; upto: number };
  helper?: { conv: string; model: string; totals?: import("./providers/types.js").Totals };
}

export const wsOf = (s: Session) => s.workspace ?? "default";

const DIR = join(CONFIG_DIR, "sessions");

export function newSession(cwd: string, workspace = "default"): Session {
  const now = new Date();
  const id = now.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "-" + Math.random().toString(36).slice(2, 6);
  return { id, cwd, title: "", created: now.toISOString(), updated: now.toISOString(), history: [], workspace };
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

/** Các phiên đã lưu, mới nhất trước. Lọc theo thư mục và/hoặc workspace. */
export function listSessions(cwd?: string, workspace?: string): Session[] {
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
  return all
    .filter((s) => (!cwd || s.cwd === cwd) && (!workspace || wsOf(s) === workspace))
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Chuyển các phiên từ workspace này sang workspace khác (khi xoá/đổi tên). */
export function moveSessions(from: string, to: string): number {
  let n = 0;
  for (const s of listSessions(undefined, from)) {
    s.workspace = to;
    try {
      writeFileSync(join(DIR, `${s.id}.json`), JSON.stringify(s));
      n++;
    } catch {
      /* bỏ qua */
    }
  }
  return n;
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "vừa xong";
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return `${Math.floor(s / 86400)} ngày trước`;
}
