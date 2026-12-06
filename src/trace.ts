import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR } from "./config.js";
import { c, fmtNum, fmtSec } from "./ui.js";

export interface TraceEntry {
  phase: string;
  model: string;
  /** Tổng thời gian từ lúc gọi đến khi xong. */
  wallMs: number;
  /** Chờ bao lâu mới có chữ đầu tiên. */
  firstTokenMs?: number;
  /** Thời gian phía model tự báo; phần còn lại là khởi động CLI. */
  apiMs?: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  chars: number;
}

/** Ghi lại thời gian từng lượt gọi model để biết chậm ở đâu (/trace). */
export class Tracer {
  last: TraceEntry[] = [];
  private runStart = 0;

  begin(): void {
    this.last = [];
    this.runStart = Date.now();
  }

  /** Gọi sau mỗi lượt gọi model (app dùng để làm mới hạn mức ngay). */
  onAdd?: (e: TraceEntry) => void;

  add(e: TraceEntry): void {
    this.last.push(e);
    this.onAdd?.(e);
    try {
      mkdirSync(CONFIG_DIR, { recursive: true });
      appendFileSync(join(CONFIG_DIR, "trace.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...e }) + "\n");
    } catch {
      /* bỏ qua */
    }
  }

  totalMs(): number {
    return this.runStart ? Date.now() - this.runStart : 0;
  }

  report(): string {
    if (!this.last.length) return "Chưa có lượt nào. Hỏi gì đó rồi gõ /trace.";
    const head = ["Giai đoạn", "Model", "Tổng", "Chữ đầu", "Khởi động CLI", "Vào", "Cache", "Ra"];
    const rows = this.last.map((e) => [
      e.phase,
      e.model,
      fmtSec(e.wallMs),
      e.firstTokenMs !== undefined ? fmtSec(e.firstTokenMs) : "-",
      e.apiMs !== undefined ? fmtSec(Math.max(0, e.wallMs - e.apiMs)) : "?",
      fmtNum(e.inputTokens),
      fmtNum(e.cachedTokens ?? 0),
      fmtNum(e.outputTokens),
    ]);
    const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
    const fmt = (r: string[]) => "  " + r.map((x, i) => x.padEnd(w[i]!)).join("  ");
    const sum = this.last.reduce((a, e) => a + e.wallMs, 0);
    const tin = this.last.reduce((a, e) => a + e.inputTokens, 0);
    const tcache = this.last.reduce((a, e) => a + (e.cachedTokens ?? 0), 0);
    const tout = this.last.reduce((a, e) => a + e.outputTokens, 0);
    const slow = [...this.last].sort((a, b) => b.wallMs - a.wallMs)[0]!;
    return [
      c.bold("Thời gian lượt vừa rồi:"),
      c.gray(fmt(head)),
      ...rows.map(fmt),
      c.gray(`  Tổng: ${this.last.length} lượt gọi · vào ${fmtNum(tin)} · cache ${fmtNum(tcache)} · ra ${fmtNum(tout)} · ${fmtSec(sum)} · chậm nhất: ${slow.phase} (${slow.model}, ${fmtSec(slow.wallMs)})`),
      c.gray(`  "Khởi động CLI" = tổng − thời gian model tự báo. Lịch sử: ~/.ai-centralize/trace.jsonl`),
    ].join("\n");
  }
}
