import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR } from "./config.js";
import { findCommand, runProcess } from "./providers/subprocess.js";
import { c } from "./ui.js";

/**
 * Hạn mức gói (5 giờ và tuần) còn lại, lấy từ chính CLI chính thức:
 *  - Claude Code: event `rate_limit_event` trong `claude -p --output-format stream-json`
 *    (unifiedWindows.five_hour / seven_day: utilization 0..1, resetsAt epoch giây).
 *  - Antigravity: `agy usage --json` (mỗi nhóm model có bucket 5h và weekly: remaining_fraction, reset_time).
 * Không đọc token, không gọi HTTP: chỉ dùng dữ liệu CLI tự in ra. Lưu bản gần nhất vào quota.json để mở lại vẫn thấy.
 */

export interface QuotaWindow {
  /** Phần còn lại 0..1. */
  left: number;
  /** Thời điểm hồi lại (ms). */
  resetsAt?: number;
  disabled?: boolean;
}

export interface Quota {
  label: string;
  five?: QuotaWindow;
  week?: QuotaWindow;
  /** Lúc lấy số liệu (ms). */
  at: number;
  /** Model thuộc nhóm này (agy có mô tả). */
  models?: string;
}

const FILE = join(CONFIG_DIR, "quota.json");
const store: Record<string, Quota> = (() => {
  try {
    return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
  } catch {
    return {};
  }
})();

const listeners = new Set<() => void>();
/** Theo dõi thay đổi hạn mức (để vẽ lại dòng trạng thái ngay). Trả hàm huỷ. */
export function onQuotaChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function persist(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      /* bỏ qua */
    }
  }
  try {
    writeFileSync(FILE, JSON.stringify(store, null, 2));
  } catch {
    /* thư mục chưa có: bỏ qua */
  }
}

/** Gọi khi gặp `rate_limit_event` trong stream-json của claude. */
export function noteClaudeRateLimit(info: any): void {
  if (!info || typeof info !== "object") return;
  const w = info.unifiedWindows ?? {};
  const win = (x: any): QuotaWindow | undefined =>
    x && typeof x.utilization === "number"
      ? { left: Math.max(0, 1 - x.utilization), resetsAt: typeof x.resetsAt === "number" ? x.resetsAt * 1000 : undefined }
      : undefined;
  const prev = store.claude;
  const five = win(w.five_hour) ?? (info.rateLimitType === "five_hour" && typeof info.utilization === "number" ? win(info) : prev?.five);
  const week = win(w.seven_day) ?? prev?.week;
  if (!five && !week) return;
  store.claude = { label: "Claude", five, week, at: Date.now() };
  persist();
}

/** Nhóm hạn mức của agy chứa model này. */
function agyGroup(model: string): string {
  return /claude|gpt|sonnet|opus|haiku/i.test(model) ? "agy:3p" : "agy:gemini";
}

/** Khoá hạn mức cho một model "provider:model". */
export function quotaKey(spec: string): string {
  const [prov, ...rest] = spec.split(":");
  return prov === "agy" ? agyGroup(rest.join(":")) : "claude";
}

let agyAt = 0;
let agyJob: Promise<void> | undefined;

/** Làm mới hạn mức agy (chạy nền, tối đa mỗi 60 giây trừ khi force). */
export function refreshAgy(force = false): Promise<void> {
  if (agyJob) return agyJob;
  if (!force && Date.now() - agyAt < 60_000) return Promise.resolve();
  const bin = findCommand(process.env.AIC_AGY_BIN ?? "agy");
  if (!bin) return Promise.resolve();
  agyAt = Date.now();
  let raw = "";
  agyJob = runProcess({ cmd: bin, args: ["usage", "--json"], onStdout: (d) => (raw += d) })
    .then(() => {
      const groups: any[] = JSON.parse(raw)?.command?.data?.groups ?? [];
      for (const g of groups) {
        const key = /gemini/i.test(g.name) ? "agy:gemini" : "agy:3p";
        const pick = (re: RegExp): QuotaWindow | undefined => {
          const b = (g.buckets ?? []).find((x: any) => re.test(String(x.window ?? x.id)));
          if (!b) return undefined;
          return {
            left: typeof b.remaining_fraction === "number" ? b.remaining_fraction : 1,
            resetsAt: b.reset_time ? Date.parse(b.reset_time) : undefined,
            disabled: Boolean(b.disabled),
          };
        };
        store[key] = {
          label: key === "agy:gemini" ? "Gemini" : "agy Claude/GPT",
          five: pick(/5h/),
          week: pick(/week/),
          at: Date.now(),
          models: typeof g.description === "string" ? g.description : undefined,
        };
      }
      persist();
    })
    .catch(() => {})
    .finally(() => (agyJob = undefined));
  return agyJob;
}

const pctColor = (left: number) => (left >= 0.5 ? c.green : left >= 0.2 ? c.yellow : c.red);
const pct = (w?: QuotaWindow) =>
  !w ? c.gray("?") : w.disabled ? c.gray("—") : pctColor(w.left)(`${Math.round(w.left * 100)}%`);

/** Một nhóm: "Claude 5h 70% · 7d 77%". */
export function quotaBrief(key: string): string | undefined {
  const q = store[key];
  if (!q) return undefined;
  return `${q.label} ${c.gray("5h")} ${pct(q.five)} ${c.gray("· 7d")} ${pct(q.week)}`;
}

/** Thanh nhỏ 5 ô: ▰▰▰▱▱. */
const mini = (w?: QuotaWindow) => {
  if (!w || w.disabled) return c.gray("▱▱▱▱▱");
  const n = Math.max(0, Math.min(5, Math.round(w.left * 5)));
  return pctColor(w.left)("▰".repeat(n)) + c.gray("▱".repeat(5 - n));
};

/** "2g10p", "35p", "3n4g": thời gian tới lúc hồi. */
export function untilShort(ms?: number): string {
  if (!ms) return "";
  const d = ms - Date.now();
  if (d <= 0) return "đã hồi";
  const m = Math.floor(d / 60_000);
  if (m < 60) return `${Math.max(1, m)}p`;
  const h = Math.floor(m / 60);
  return h >= 24 ? `${Math.floor(h / 24)}n${h % 24}g` : `${h}g${String(m % 60).padStart(2, "0")}p`;
}

const groupName = (k: string) => (k === "claude" ? "Claude" : k === "agy:gemini" ? "Gemini" : "agy Claude/GPT");

/**
 * Dòng hạn mức cho các model đang dùng (không trùng nhóm), tự gọn theo bề ngang:
 *  rộng:  Claude 5h ▰▰▱▱▱ 35% ⟳2g10p · 7d 89% │ Gemini 5h ▰▰▰▰▰ 95% ⟳4g · 7d 95%
 *  hẹp:   Claude 35%·89% │ Gemini 95%·95%
 */
export function quotaLine(specs: string[], width = 200): string {
  const keys = [...new Set(specs.map(quotaKey))];
  const full = (k: string) => {
    const q = store[k];
    if (!q) return `${groupName(k)} ${c.gray("chưa rõ")}`;
    const r = q.five && !q.five.disabled ? untilShort(q.five.resetsAt) : "";
    return `${q.label} ${c.gray("5h")} ${mini(q.five)} ${pct(q.five)}${r ? c.gray(" ⟳" + r) : ""} ${c.gray("· 7d")} ${pct(q.week)}`;
  };
  const brief = (k: string) => quotaBrief(k) ?? `${groupName(k)} ${c.gray("chưa rõ")}`;
  const tiny = (k: string) => {
    const q = store[k];
    return q ? `${q.label} ${pct(q.five)}${c.gray("·")}${pct(q.week)}` : `${groupName(k)} ${c.gray("?")}`;
  };
  for (const f of [full, brief, tiny]) {
    const s = keys.map(f).join(c.gray(" │ "));
    if (s.replace(/\x1b\[[0-9;]*m/g, "").length <= width) return s;
  }
  return keys.map(tiny).join(c.gray(" │ "));
}

function until(ms?: number): string {
  if (!ms) return "";
  const d = ms - Date.now();
  if (d <= 0) return "đã hồi";
  const h = Math.floor(d / 3_600_000);
  const m = Math.round((d % 3_600_000) / 60_000);
  const when = new Date(ms).toLocaleString("vi-VN", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return `hồi sau ${h >= 24 ? `${Math.floor(h / 24)}n ${h % 24}g` : h ? `${h}g ${m}p` : `${m}p`} (${when})`;
}

const bar = (w?: QuotaWindow) => {
  if (!w || w.disabled) return c.gray("░".repeat(20));
  const n = Math.round(w.left * 20);
  return pctColor(w.left)("█".repeat(n)) + c.gray("░".repeat(20 - n));
};

/** Thời điểm cập nhật gần nhất của nhóm (ms), để hiện "cập nhật x phút trước". */
export const quotaAt = (key: string) => store[key]?.at;

/** Báo cáo cho /usage. */
export function quotaReport(inUse: string[]): string {
  const used = new Set(inUse.map(quotaKey));
  const keys = ["claude", "agy:gemini", "agy:3p"].filter((k) => store[k] || used.has(k));
  if (!keys.length) return c.gray("Chưa có số liệu hạn mức: gửi một câu hỏi tới Claude hoặc chờ agy usage.");
  const lines = [c.bold("Hạn mức gói còn lại") + c.gray(" (số liệu từ claude/agy CLI)")];
  for (const k of keys) {
    const q = store[k];
    const src = k === "claude" ? "claude CLI · gói Claude" : "agy CLI · gói Google AI";
    lines.push(`${used.has(k) ? c.orange("●") : c.gray("○")} ${c.bold(q?.label ?? k)} ${c.gray(`· ${src}${q ? " · cập nhật " + ago(q.at) : ""}`)}`);
    if (!q) {
      lines.push(c.gray("    chưa có số liệu (sẽ có sau lượt đầu tiên)"));
      continue;
    }
    for (const [name, w] of [["5 giờ ", q.five], ["tuần  ", q.week]] as const)
      lines.push(`    ${name} ${bar(w)} ${pct(w).padEnd(4)} ${c.gray(w?.disabled ? "không áp dụng" : until(w?.resetsAt))}`);
  }
  return lines.join("\n");
}

function ago(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? "vừa xong" : s < 3600 ? `${Math.round(s / 60)} phút trước` : `${Math.round(s / 3600)} giờ trước`;
}

/** Phần hạn mức còn lại của nhóm chứa model (min 5h/tuần), undefined nếu chưa rõ hoặc số liệu cũ/đã hồi. */
export function quotaLeft(spec: string): number | undefined {
  const q = store[quotaKey(spec)];
  if (!q || Date.now() - q.at > 6 * 3_600_000) return undefined;
  const vals = [q.five, q.week]
    .filter((w): w is QuotaWindow => Boolean(w && !w.disabled && !(w.resetsAt && w.resetsAt < Date.now())))
    .map((w) => w.left);
  return vals.length ? Math.min(...vals) : undefined;
}

/** Bản sao số liệu hạn mức (cho giao diện web): claude, agy:gemini, agy:3p. */
export function quotaSnapshot(): Record<string, Quota> {
  return JSON.parse(JSON.stringify(store));
}
