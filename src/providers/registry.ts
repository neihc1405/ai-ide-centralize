import { AgyCliProvider } from "./agy-cli.js";
import { ClaudeCliProvider } from "./claude-cli.js";
import type { Provider } from "./types.js";

export interface ModelRef {
  provider: Provider;
  model: string;
}

export class Registry {
  readonly providers: Provider[];

  /** Chỉ dùng CLI gốc, tính vào hạn mức gói đã mua. Không có backend API key. */
  constructor() {
    this.providers = [new ClaudeCliProvider(), new AgyCliProvider()];
  }

  get(id: string): Provider | undefined {
    return this.providers.find((p) => p.id === id);
  }

  /**
   * Phân tích "provider:model". Nếu thiếu tiền tố thì đoán theo tên
   * (claude-* → claude, gemini-* → gemini).
   */
  resolve(spec: string): ModelRef {
    const s = spec.trim();
    let pid: string | undefined;
    let model = s;
    const idx = s.indexOf(":");
    if (idx > 0) {
      pid = s.slice(0, idx);
      model = s.slice(idx + 1);
    } else if (s.startsWith("claude") || ["opus", "sonnet", "haiku"].includes(s)) pid = "claude";
    else if (s.startsWith("gemini")) pid = "agy";
    if (pid === "gemini") pid = "agy"; // tên cũ
    if (!pid) throw new Error(`Không rõ nền tảng của "${spec}". Dùng dạng claude:<model> hoặc agy:<model>.`);
    const provider = this.get(pid);
    if (!provider) throw new Error(`Không có provider "${pid}".`);
    if (!model) throw new Error("Thiếu tên model.");
    return { provider, model };
  }

  /** Tất cả model chọn được, dạng "provider:model", từ mọi provider đã cài. */
  async allModels(): Promise<string[]> {
    const lists = await Promise.all(
      this.providers.map(async (p) => {
        if (!p.isConfigured()) return [];
        const ids = await p.listModels().catch(() => p.suggestedModels);
        return ids.map((m) => `${p.id}:${m}`);
      }),
    );
    return lists.flat();
  }
}

export function formatRef(ref: ModelRef): string {
  return `${ref.provider.id}:${ref.model}`;
}
