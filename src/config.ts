import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Mode = "chat" | "orchestrator" | "agent";
/** Quyền của chế độ agent: ask = chỉ tự đọc file; edit = tự sửa file, chạy lệnh vẫn hỏi. */
export type AgentPerm = "ask" | "edit" | "plan";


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
  "tiet-kiem": { planner: "claude:sonnet", executor: "agy:gemini-4-carbon-low", review: true, maxSteps: 4 },
  "chat-luong": { planner: "claude:opus", executor: "agy:gemini-4-neon-medium", review: true, maxSteps: 4 },
  "chi-claude": { planner: "claude:opus", executor: "claude:haiku", review: true, maxSteps: 4 },
  "chi-google": { planner: "agy:gemini-pro-orchestrator", executor: "agy:gemini-4-carbon-low", review: true, maxSteps: 4 },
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
  /** Độ dài câu trả lời: ngan (mặc định) · vua · chi-tiet, hoặc tên output style tuỳ chỉnh. */
  style: string;
  /** Plugin đã cài: bật/tắt. Plugin của Claude Code có khoá "claude:<tên@marketplace>". */
  plugins: Record<string, { enabled: boolean }>;
  /** Marketplace plugin đã thêm: tên → nguồn (owner/repo, URL, đường dẫn). */
  marketplaces: Record<string, string>;
  /** Dùng lại skill, lệnh, plugin, marketplace đã có trong Claude Code (~/.claude, .claude/). */
  claudeCompat: boolean;
  /** Mức suy nghĩ gửi cho claude/agy (--effort); trống = mặc định của CLI. */
  effort?: Effort;
  /** Effort riêng từng vai (ưu tiên hơn effort chung): chat/agent, planner (cả lead), executor, review (người duyệt). */
  efforts?: Partial<Record<EffortRole, Effort>>;
  /** Orchestrator: số lần sửa tối đa khi người duyệt chấm chưa đạt. */
  reviewRounds: number;
  /** Chat: tự soát câu trả lời bằng model nhỏ (auto = chỉ khi có code hoặc trả lời dài). */
  chatReview: "auto" | "on" | "off";
  /** Luật quyền agent kiểu Claude Code: Bash(npm test:*), Edit(src/**)… deny thắng allow. */
  permissions?: import("./permrules.js").PermRules;
  /** Hook kiểu Claude Code: UserPromptSubmit, Stop, SessionStart. */
  hooks?: import("./hooks.js").HookConfig;
  /** Báo (chuông + thông báo hệ thống) khi lượt chạy lâu hơn notifyAfter giây. */
  notify: boolean;
  notifyAfter: number;
  /** Lệnh shell in thêm một dòng trạng thái (nhận JSON qua stdin, như statusLine của Claude Code). */
  statusLine?: string;
  /** Model dự phòng khi model đang dùng hết hạn mức/quá tải: "auto" (model của nền tảng kia), "off", hoặc provider:model. */
  fallback: string;
  /** Kiểu orchestrator: lead (1 model dẫn dắt liên tục, giao việc cho helper) hoặc pipeline (lập kế hoạch → từng bước). */
  orchStyle: "lead" | "pipeline";
  /** Model dẫn dắt của kiểu lead: "auto" (planner Opus → Sonnet cho đỡ hạn mức; còn lại = planner) hoặc provider:model. */
  leadModel: string;
  /** Mức dùng Claude của orchestrator: eco = agy dẫn dắt, claude = tiết kiệm token Claude (mặc định), balanced, quality. */
  orchBudget: "eco" | "claude" | "balanced" | "quality";
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];
export type EffortRole = "model" | "planner" | "executor" | "review";
export const EFFORT_ROLES: EffortRole[] = ["model", "planner", "executor", "review"];

export type Style = "ngan" | "vua" | "chi-tiet";
export const STYLE_PROMPT: Record<Style, string> = {
  ngan:
    "Trả lời NGẮN GỌN: đi thẳng vào ý chính, không mở bài/kết bài, không nhắc lại câu hỏi, không tóm tắt lại cuối bài. " +
    "Ưu tiên gạch đầu dòng ngắn; code chỉ phần cần thiết; chỉ viết dài khi người dùng yêu cầu.",
  vua: "Trả lời gọn, đủ ý, có ví dụ khi cần.",
  "chi-tiet": "Trả lời đầy đủ, giải thích chi tiết từng phần, kèm ví dụ.",
};

export const DEFAULT_CONFIG: Config = {
  model: "claude:claude-sonnet-5-5",
  planner: "claude:claude-opus-5-5",
  executor: "agy:gemini-4-carbon-low",
  mode: "chat",
  review: true,
  maxSteps: 4,
  presets: {},
  verbose: false,
  agentPerm: "ask",
  style: "ngan",
  plugins: {},
  marketplaces: {},
  claudeCompat: true,
  reviewRounds: 2,
  chatReview: "auto",
  notify: true,
  notifyAfter: 30,
  fallback: "auto",
  orchStyle: "lead",
  leadModel: "auto",
  orchBudget: "claude",
};

export const CONFIG_DIR = process.env.AIC_HOME ?? join(homedir(), ".ai-centralize");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

export function loadConfig(): Config {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    const { backends: _ignored, ...rest } = raw;
    const cfg: Config = { ...DEFAULT_CONFIG, plugins: {}, marketplaces: {}, presets: {}, ...rest };
    // đổi tiền tố cũ gemini: → agy:
    for (const k of ["model", "planner", "executor"] as const) cfg[k] = cfg[k].replace(/^gemini:/, "agy:");
    // Từ 0.8: mặc định có vòng duyệt và tối đa 4 bước (cấu hình cũ chưa có reviewRounds).
    if (raw.reviewRounds === undefined) {
      cfg.review = true;
      if (cfg.maxSteps > 4) cfg.maxSteps = 4;
    }
    return cfg;
  } catch {
    return { ...DEFAULT_CONFIG, presets: {}, plugins: {}, marketplaces: {} };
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
