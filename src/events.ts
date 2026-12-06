import type { AgentPerm, Mode } from "./config.js";
import type { PhaseKind } from "./orchestrator.js";
import type { Usage } from "./providers/types.js";
import type { Decision, PlanDecision } from "./agent.js";

/**
 * Sự kiện engine phát ra trong một lượt. CLI (termview.ts) vẽ chúng ra terminal như trước,
 * giao diện web nhận qua WebSocket. Không chứa mã màu ANSI.
 */
export type Tone = "info" | "warn" | "error" | "ok";
export type StepState = "wait" | "run" | "done" | "fail";

export interface TurnTokens {
  /** Theo nền tảng: "Claude", "agy". */
  provider: string;
  input: number;
  output: number;
  cached: number;
}

export type EngineEvent =
  | { type: "turn-start"; turnId: string; mode: Mode; prompt: string }
  | { type: "turn-end"; turnId: string; ok: boolean; aborted: boolean; error?: string; ms: number }
  /** Dòng phụ: "⎿ Đính kèm …", "↪ đổi model …". */
  | { type: "note"; tone: Tone; text: string }
  /** Gọi skill / lệnh tuỳ chỉnh. */
  | { type: "skill"; kind: "skill" | "command"; name: string; origin: string }
  /** Việc ngắn có spinner (cập nhật sổ, bàn giao ngữ cảnh). */
  | { type: "busy"; id: string; label: string; model?: string }
  | { type: "busy-end"; id: string }
  /** Khối tiến trình orchestrator. */
  | { type: "block-start"; title: string }
  | { type: "step"; op: "add" | "set"; key: string; label?: string; state?: StepState; meta?: string }
  /** summary undefined: khối bị dừng/lỗi, giữ nguyên các dòng. */
  | { type: "block-end"; title: string; summary?: string; failed: boolean; aborted?: boolean; ms: number }
  /** Một lần gọi model. inBlock: hiện như một dòng trong khối tiến trình. final: chữ là câu trả lời, hiện theo luồng. */
  | { type: "phase-start"; key: string; label: string; model: string; kind: PhaseKind; final: boolean; header: boolean; spin: string; inBlock: boolean }
  | { type: "phase-status"; key: string; status: string }
  | { type: "text"; key: string; delta: string }
  | { type: "phase-end"; key: string; label: string; model: string; kind: PhaseKind; ms: number; usage?: Usage; ok: boolean; streamed: boolean; final: boolean; inBlock: boolean; text?: string }
  /** Câu trả lời cuối hiện một lần (không stream), ví dụ orchestrator kiểu lead. */
  | { type: "answer"; text: string }
  /** Agent (claude có tool). */
  | { type: "agent-start"; model: string }
  | { type: "agent-text"; delta: string }
  | { type: "agent-text-end" }
  | { type: "agent-status"; status: string }
  | { type: "tool"; id: string; name: string; title: string; state: "start" | "done" | "error"; output?: string; input?: any }
  | { type: "todos"; items: { content: string; status: string; activeForm?: string }[] }
  /** Cần người dùng trả lời: engine chờ answer(id, …). */
  | { type: "permission"; id: string; tool: string; title: string; preview: string[]; input: any; rule: string }
  | { type: "plan-approval"; id: string; plan: string }
  | { type: "request-done"; id: string }
  /** Token lượt này (cập nhật sau mỗi lần gọi model). */
  | { type: "usage"; turn: TurnTokens[] }
  /** Cấu hình / phiên / workspace đã đổi. */
  | { type: "state" }
  /** Hội thoại đã đổi (thêm tin, mở phiên khác, rewind). */
  | { type: "history" };

export type PermissionAnswer = Decision;
export type PlanAnswer = PlanDecision;
export type { AgentPerm };
