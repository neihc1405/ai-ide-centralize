import { spawn } from "node:child_process";
import { c } from "./ui.js";

/**
 * Hook kiểu Claude Code (cấu hình trong config.json, khoá "hooks"):
 *   { "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "…" }] }], "Stop": […], "SessionStart": […] }
 * Lệnh nhận JSON qua stdin (hook_event_name, cwd, session_id, prompt…).
 *  - UserPromptSubmit: exit 2 = chặn câu hỏi (stderr là lý do); stdout được gửi kèm làm ngữ cảnh.
 *  - SessionStart: stdout được gửi kèm làm ngữ cảnh cho câu hỏi đầu.
 *  - Stop: chạy sau mỗi lượt (thông báo, ghi log…).
 * Hook PreToolUse/PostToolUse của agent: đặt trong .claude/settings.json của dự án, claude tự chạy.
 */
export type HookEvent = "UserPromptSubmit" | "Stop" | "SessionStart";
export type HookConfig = Partial<Record<HookEvent, { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] }[]>>;

export interface HookResult {
  blocked?: string;
  context: string;
}

export function runCommand(cmd: string, input: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.env.SHELL || "/bin/sh", ["-c", cmd], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let so = "";
    let se = "";
    const t = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.on("data", (d) => (so += d));
    child.stderr.on("data", (d) => (se += d));
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: 1, stdout: so, stderr: se + e.message });
    });
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code, stdout: so, stderr: se });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export async function runHooks(cfg: HookConfig | undefined, event: HookEvent, payload: Record<string, unknown>): Promise<HookResult> {
  const res: HookResult = { context: "" };
  const groups = cfg?.[event] ?? [];
  const input = JSON.stringify({ hook_event_name: event, cwd: process.cwd(), ...payload });
  for (const g of groups)
    for (const h of g.hooks ?? []) {
      if (h.type !== "command" || !h.command) continue;
      const r = await runCommand(h.command, input, (h.timeout ?? 60) * 1000);
      if (r.code === 2 && event === "UserPromptSubmit") {
        res.blocked = r.stderr.trim() || "bị hook chặn";
        return res;
      }
      if (r.code !== 0 && r.code !== 2) process.stdout.write(c.yellow(`  ⎿ hook ${event} lỗi (mã ${r.code}): ${r.stderr.trim().slice(0, 200)}\n`));
      if (r.code === 0 && r.stdout.trim() && event !== "Stop") res.context += (res.context ? "\n" : "") + r.stdout.trim();
    }
  return res;
}

/** Thông báo khi lượt dài xong: chuông terminal + thông báo hệ thống (macOS/Linux). */
export function notify(title: string, body: string): void {
  process.stdout.write("\x07");
  try {
    if (process.platform === "darwin") {
      const q = (s: string) => JSON.stringify(s.replace(/[\r\n]+/g, " ").slice(0, 200));
      spawn("osascript", ["-e", `display notification ${q(body)} with title ${q(title)}`], { stdio: "ignore", detached: true }).unref();
    } else if (process.platform === "linux") {
      spawn("notify-send", [title, body.slice(0, 200)], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    }
  } catch {
    /* không có trình thông báo */
  }
}
