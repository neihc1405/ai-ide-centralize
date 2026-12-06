// Kiểu dữ liệu trao đổi với server aic web (khớp src/events.ts và src/web/server.ts).

export type Mode = "chat" | "orchestrator" | "agent";
export type Tone = "info" | "warn" | "error" | "ok";
export type StepState = "wait" | "run" | "done" | "fail";

export interface Msg {
  role: "user" | "assistant";
  content: string;
  model?: string;
  images?: string[];
}

export interface TurnTokens {
  provider: string;
  input: number;
  output: number;
  cached: number;
}

export interface QuotaWindow {
  left: number;
  resetsAt?: number;
  disabled?: boolean;
}
export interface Quota {
  label: string;
  five?: QuotaWindow;
  week?: QuotaWindow;
  at: number;
}

export interface State {
  version: string;
  cwd: string;
  home: string;
  mode: Mode;
  agentPerm: "ask" | "edit" | "plan";
  model: string;
  planner: string;
  executor: string;
  agentModel: string;
  leadActive: boolean;
  leadLabel: string;
  orchStyle: "lead" | "pipeline";
  orchBudget: string;
  effort: string | null;
  efforts: Partial<Record<"model" | "planner" | "executor" | "review", string>>;
  style: string;
  notify: boolean;
  notifyAfter: number;
  review: boolean;
  chatReview: string;
  workspace: { name: string; dir: string | null; notes: string | null };
  workspaces: { name: string; dir: string | null }[];
  session: { id: string; title: string; workspace: string; count: number };
  running: boolean;
  waiting: string[];
  providers: { id: string; name: string; configured: boolean }[];
  modelsInUse: string[];
  contextTokens: number;
  turnTokens: TurnTokens[];
  quota: Record<string, Quota>;
  now: number;
}

export interface SessionInfo {
  id: string;
  title: string;
  updated: string;
  ago: string;
  count: number;
  workspace: string;
  cwd: string;
}

export interface Command {
  name: string;
  args: string;
  desc: string;
  kind: string;
}

export type EngineEvent =
  | { type: "turn-start"; turnId: string; mode: Mode; prompt: string }
  | { type: "turn-end"; turnId: string; ok: boolean; aborted: boolean; error?: string; ms: number }
  | { type: "note"; tone: Tone; text: string }
  | { type: "skill"; kind: string; name: string; origin: string }
  | { type: "busy"; id: string; label: string; model?: string }
  | { type: "busy-end"; id: string }
  | { type: "block-start"; title: string }
  | { type: "step"; op: "add" | "set"; key: string; label?: string; state?: StepState; meta?: string }
  | { type: "block-end"; title: string; summary?: string; failed: boolean; aborted?: boolean; ms: number }
  | { type: "phase-start"; key: string; label: string; model: string; kind: string; final: boolean; header: boolean; spin: string; inBlock: boolean }
  | { type: "phase-status"; key: string; status: string }
  | { type: "text"; key: string; delta: string }
  | { type: "phase-end"; key: string; label: string; model: string; kind: string; ms: number; ok: boolean; streamed: boolean; final: boolean; inBlock: boolean; text?: string }
  | { type: "answer"; text: string }
  | { type: "agent-start"; model: string }
  | { type: "agent-text"; delta: string }
  | { type: "agent-text-end" }
  | { type: "agent-status"; status: string }
  | { type: "tool"; id: string; name: string; title: string; state: "start" | "done" | "error"; output?: string; input?: any }
  | { type: "todos"; items: { content: string; status: string; activeForm?: string }[] }
  | { type: "permission"; id: string; tool: string; title: string; preview: string[]; input: any; rule: string }
  | { type: "plan-approval"; id: string; plan: string }
  | { type: "request-done"; id: string }
  | { type: "usage"; turn: TurnTokens[] }
  | { type: "state" }
  | { type: "history" };

export interface Step {
  key: string;
  label: string;
  state: StepState;
  meta?: string;
  t0?: number;
  ms?: number;
}

export type Item =
  | { kind: "note"; tone: Tone; text: string }
  | { kind: "skill"; name: string; origin: string; what: string }
  | { kind: "busy"; id: string; label: string; model?: string; done: boolean }
  | { kind: "block"; title: string; steps: Step[]; t0: number; ended: boolean; summary?: string; failed: boolean; ms?: number }
  | { kind: "phase"; key: string; label: string; model: string; final: boolean; header: boolean; spin: string; text: string; status: string; done: boolean; ok: boolean; ms?: number; t0: number; pkind: string }
  | { kind: "answer"; text: string }
  | { kind: "agent-text"; text: string; open: boolean }
  | { kind: "tool"; id: string; name: string; title: string; state: "start" | "done" | "error"; output?: string; input?: any }
  | { kind: "todos"; items: { content: string; status: string; activeForm?: string }[] }
  | { kind: "permission"; id: string; tool: string; title: string; preview: string[]; rule: string; answered?: string }
  | { kind: "plan"; id: string; plan: string; answered?: string };

/** Một lượt đang chạy hoặc vừa xong (dựng lại từ sự kiện). */
export interface Run {
  turnId: string;
  mode: Mode;
  prompt: string;
  items: Item[];
  t0: number;
  /** Số tin của hội thoại lúc bắt đầu lượt. */
  base: number;
  done: boolean;
  ok?: boolean;
  aborted?: boolean;
  error?: string;
  ms?: number;
  tokens: TurnTokens[];
}

/** Thẻ hệ thống: kết quả lệnh /, lỗi, … (chỉ hiện trên trang, không lưu). */
export interface SysCard {
  id: number;
  after: number;
  text: string;
  ok: boolean;
  cmd?: string;
}
