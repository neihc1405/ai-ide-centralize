import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Mode = "chat" | "orchestrator" | "agent";
/** Quyền của chế độ agent: ask = chỉ tự đọc file; edit = tự sửa file, chạy lệnh vẫn hỏi. */
export type AgentPerm = "ask" | "edit";


/** Một cấu hình orchestrator đặt tên được: ai lập kế hoạch, ai thực thi. */
export interface OrchPreset {
  planner: string;
  executor: string;
  /** Planner duyệt lại câu trả lời cuối. */
  review: boolean;
  /** Số bước tối đa planner được chia. */
  maxSteps: number;
  /** Chỉ dẫn thêm cho planner (tuỳ chọn), ví dụ "luôn viết test". */
  plannerNotes?: string;
}

export const BUILTIN_PRESETS: Record<string, OrchPreset> = {
  "tiet-kiem": { planner: "claude:sonnet", executor: "agy:gemini-4-carbon-low", review: false, maxSteps: 6 },
  "chat-luong": { planner: "claude:opus", executor: "agy:gemini-4-neon-medium", review: true, maxSteps: 6 },
  "chi-claude": { planner: "claude:opus", executor: "claude:haiku", review: false, maxSteps: 6 },
  "chi-google": { planner: "agy:gemini-pro-orchestrator", executor: "agy:gemini-4-carbon-low", review: false, maxSteps: 6 },
};

export interface Config {
  /** Model dùng cho chế độ chat thường. */
  model: string;
  /** Model mạnh: lập kế hoạch. */
  planner: string;
  /** Model trung bình: thực thi từng bước. */
  executor: string;
  mode: Mode;
  /** Có cho planner duyệt lại kết quả cuối không (tốn thêm token model mạnh). */
  review: boolean;
  /** Số bước tối đa của orchestrator. */
  maxSteps: number;
  /** Chỉ dẫn thêm cho planner. */
  plannerNotes?: string;
  /** Preset orchestrator đang dùng (nếu có). */
  preset?: string;
  /** Preset người dùng tự tạo; ghi đè preset có sẵn cùng tên. */
  presets: Record<string, OrchPreset>;
  /** Hiện cả kết quả từng bước của orchestrator. */
  verbose: boolean;
  /** Quyền chế độ agent. */
  agentPerm: AgentPerm;
}

export const DEFAULT_CONFIG: Config = {
  model: "claude:claude-sonnet-5-5",
  planner: "claude:claude-opus-5-5",
  executor: "agy:gemini-4-carbon-low",
  mode: "chat",
  review: false,
  maxSteps: 6,
  presets: {},
  verbose: false,
  agentPerm: "ask",
};

export const CONFIG_DIR = process.env.AIC_HOME ?? join(homedir(), ".ai-centralize");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

export function loadConfig(): Config {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    const { backends: _ignored, ...rest } = raw;
    const cfg: Config = { ...DEFAULT_CONFIG, ...rest };
    // đổi tiền tố cũ gemini: → agy:
    for (const k of ["model", "planner", "executor"] as const) cfg[k] = cfg[k].replace(/^gemini:/, "agy:");
    return cfg;
  } catch {
    return { ...DEFAULT_CONFIG, presets: {} };
  }
}

export function saveConfig(cfg: Config): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n");
}

/** Preset có sẵn + preset của người dùng. */
export function allPresets(cfg: Config): Record<string, OrchPreset> {
  return { ...BUILTIN_PRESETS, ...cfg.presets };
}
