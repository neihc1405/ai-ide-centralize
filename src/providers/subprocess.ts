import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "./types.js";

/**
 * Tìm đường dẫn của một lệnh: trong PATH, rồi các thư mục cài đặt thường gặp
 * (~/.local/bin, nơi `claude` và `agy` được cài, kể cả khi chưa có trong PATH).
 * Trả về undefined nếu không thấy.
 */
export function findCommand(cmd: string): string | undefined {
  if (cmd.includes("/")) return existsSync(cmd) ? cmd : undefined;
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = [
    ...(process.env.PATH ?? "").split(sep).filter(Boolean),
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  // Windows: ưu tiên .exe (file không đuôi thường là script sh của npm, không chạy được)
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const d of dirs) for (const e of exts) {
    const p = join(d, cmd + e);
    if (existsSync(p)) return p;
  }
  return undefined;
}

/**
 * CLI gốc ở chế độ headless không giữ hội thoại giữa các lần gọi,
 * nên gộp lịch sử thành một prompt duy nhất.
 */
/** Khối nội dung ảnh (base64) cho claude --input-format stream-json. */
export function imageBlocks(paths: string[]): any[] {
  const out: any[] = [];
  for (const p of paths) {
    try {
      const ext = p.toLowerCase().split(".").pop() ?? "";
      const media = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "image/png";
      out.push({ type: "image", source: { type: "base64", media_type: media, data: readFileSync(p).toString("base64") } });
    } catch {
      /* ảnh đã bị xoá: bỏ qua */
    }
  }
  return out;
}

export function flattenMessages(messages: ChatMessage[]): string {
  if (messages.length === 1) return messages[0]!.content;
  // ghi rõ model nào đã trả lời lượt nào: model mới biết đó là phần hội thoại nó tiếp nối
  const past = messages
    .slice(0, -1)
    .map((m) => `<${m.role}${m.model ? ` model="${m.model}"` : ""}>\n${m.content}\n</${m.role}>`)
    .join("\n");
  const last = messages[messages.length - 1]!.content;
  return `Lịch sử hội thoại trước đó:\n${past}\n\nTin nhắn mới của người dùng:\n${last}`;
}

/**
 * Biến môi trường chứa API key bị gỡ khỏi tiến trình con, để `claude` / `agy`
 * luôn dùng đăng nhập theo gói đã mua, không bao giờ tính vào API credit.
 * (Claude Code ưu tiên ANTHROPIC_API_KEY nếu có, nên bước này là bắt buộc.)
 */
const API_KEY_VARS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENAI_USE_VERTEXAI",
];

export function subscriptionOnlyEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of API_KEY_VARS) delete env[k];
  return env;
}

/**
 * Thư mục làm việc rỗng cho tiến trình con: `claude`/`agy` không nạp CLAUDE.md, cấu hình dự án,
 * và không đọc/ghi được file trong thư mục bạn đang đứng (nhanh hơn và an toàn hơn).
 */
export function sandboxDir(): string {
  const d = join(tmpdir(), "ai-centralize-run");
  mkdirSync(d, { recursive: true });
  return d;
}

export interface RunOptions {
  cmd: string;
  args: string[];
  stdin?: string;
  cwd?: string;
  signal?: AbortSignal;
  onStdout: (chunk: string) => void;
}

/** Chạy tiến trình con, đẩy stdout theo từng đoạn, trả lỗi kèm stderr nếu exit khác 0. */
/** Tiến trình con đang chạy (claude/agy), để thoát aic là dừng hết. */
export const children = new Set<import("node:child_process").ChildProcess>();
export function track<T extends import("node:child_process").ChildProcess>(child: T): T {
  children.add(child);
  child.once("close", () => children.delete(child));
  return child;
}
export function killChildren(): void {
  for (const ch of children) {
    try {
      ch.kill("SIGTERM");
    } catch {
      /* đã thoát */
    }
  }
  children.clear();
}

export function runProcess(o: RunOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = track(spawn(o.cmd, o.args, { stdio: ["pipe", "pipe", "pipe"], signal: o.signal, env: subscriptionOnlyEnv(), cwd: o.cwd ?? sandboxDir() }));
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", o.onStdout);
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", (e) => reject(e));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${o.cmd} thoát với mã ${code}: ${stderr.trim().slice(-800)}`));
    });
    if (o.stdin !== undefined) child.stdin.end(o.stdin);
    else child.stdin.end();
  });
}
