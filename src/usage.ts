import { fmtNum } from "./ui.js";
import type { Usage } from "./providers/types.js";

/** Cộng dồn token theo từng model để thấy orchestrator tiết kiệm được bao nhiêu. */
export class UsageTracker {
  private byModel = new Map<string, Usage & { calls: number }>();

  add(model: string, u: Usage): void {
    const cur = this.byModel.get(model) ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0, calls: 0 };
    cur.inputTokens += u.inputTokens;
    cur.outputTokens += u.outputTokens;
    cur.cachedTokens = (cur.cachedTokens ?? 0) + (u.cachedTokens ?? 0);
    cur.calls += 1;
    this.byModel.set(model, cur);
  }

  report(): string {
    if (this.byModel.size === 0) return "Chưa dùng token nào.";
    const rows = [...this.byModel.entries()].map(
      ([m, u]) =>
        `  ${m.padEnd(30)} ${String(u.calls).padStart(3)} lượt  vào ${fmtNum(u.inputTokens).padStart(6)}  cache ${fmtNum(u.cachedTokens ?? 0).padStart(6)}  ra ${fmtNum(u.outputTokens).padStart(6)}`,
    );
    return ["Token đã dùng trong phiên (vào = tính đủ, cache = rẻ hơn nhiều):", ...rows].join("\n");
  }

  reset(): void {
    this.byModel.clear();
  }
}
