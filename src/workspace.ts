import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONFIG_DIR, type Mode } from "./config.js";

/**
 * Workspace: một không gian chat riêng (dự án, chủ đề) có phiên riêng, thư mục làm việc riêng,
 * và tuỳ chọn model/chế độ/ghi chú riêng. Lưu ở ~/.ai-centralize/workspaces.json.
 */
export interface Workspace {
  name: string;
  /** Thư mục làm việc; đổi sang workspace là cd vào đây. */
  dir?: string;
  model?: string;
  planner?: string;
  executor?: string;
  mode?: Mode;
  /** Ghi chú luôn đưa vào system prompt khi ở workspace này. */
  notes?: string;
  created: string;
}

export const WS_KEYS = ["model", "planner", "executor", "mode"] as const;
export type WsKey = (typeof WS_KEYS)[number];

interface WsFile {
  current?: string;
  list: Record<string, Workspace>;
}

const FILE = () => join(CONFIG_DIR, "workspaces.json");

export function loadWorkspaces(): WsFile {
  let f: WsFile = { list: {} };
  try {
    f = JSON.parse(readFileSync(FILE(), "utf8"));
    f.list ??= {};
  } catch {
    /* chưa có */
  }
  f.list.default ??= { name: "default", created: new Date().toISOString() };
  return f;
}

export function saveWorkspaces(f: WsFile): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(FILE(), JSON.stringify(f, null, 2) + "\n");
}

export const slugWs = (n: string) => n.trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}._-]/gu, "") || "ws";

/** Workspace có thư mục trùng `dir` (để tự chọn khi mở aic trong thư mục đó). */
export function wsForDir(f: WsFile, dir: string): Workspace | undefined {
  const d = resolve(dir);
  return Object.values(f.list).find((w) => w.dir && resolve(w.dir) === d);
}

export const dirOk = (d?: string) => Boolean(d && existsSync(d));
