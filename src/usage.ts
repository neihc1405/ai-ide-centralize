import type { Usage } from "./providers/types.js";

/** Cộng dồn token theo từng model để thấy orchestrator tiết kiệm được bao nhiêu. */
export class UsageTracker {
  private byModel = new Map<string, Usage & { calls: number }>();

  add(model: string, u: Usage): void {
    const cur = this.byModel.get(model) ?? { inputTokens: 0, outputTokens: 0, calls: 0 };
    cur.inputTokens += u.inputTokens;
    cur.outputTokens += u.outputTokens;
    cur.calls += 1;
    this.byModel.set(model, cur);
  }

  report(): string {
    if (this.byModel.size === 0) return "Chưa dùng token nào.";
    const rows = [...this.byModel.entries()].map(
      ([m, u]) => `  ${m.padEnd(36)} ${String(u.calls).padStart(4)} lượt  in ${u.inputTokens}  out ${u.outputTokens}`,
    );
    return ["Token đã dùng trong phiên:", ...rows].join("\n");
  }

  reset(): void {
    this.byModel.clear();
  }
}
