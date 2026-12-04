import type { ModelRef } from "./providers/registry.js";
import type { ChatMessage, ChatRequest, ChatResult, ToolsMode } from "./providers/types.js";

export interface PlanStep {
  id: number;
  title: string;
  instruction: string;
}

export interface Plan {
  goal: string;
  /** Ghi chú chung của planner cho executor (bối cảnh, quyết định). */
  notes?: string;
  steps: PlanStep[];
}

export type PhaseKind = "plan" | "step" | "synth" | "review";

export interface Phase {
  kind: PhaseKind;
  /** Khoá ổn định: "plan", "step:1", "synth", "review". */
  key?: string;
  /** Nhãn hiển thị, ví dụ "Bước 2/3: Viết test". */
  label: string;
  /** true: kết quả của lượt này là câu trả lời cuối, nên hiện ra theo luồng. */
  final: boolean;
  /** false: không in dòng tiêu đề "● nhãn (model)", chữ bắt đầu bằng "● " (kiểu chat). */
  header?: boolean;
  /** Chữ trên spinner (mặc định = label). */
  spin?: string;
}

/** CLI cài hàm này: gọi model, hiển thị tiến trình, ghi thời gian. */
export type Runner = (phase: Phase, ref: ModelRef, req: ChatRequest) => Promise<ChatResult>;

export interface OrchestratorOptions {
  planner: ModelRef;
  executor: ModelRef;
  run: Runner;
  review?: boolean;
  maxSteps?: number;
  /** Chỉ dẫn thêm cho planner. */
  plannerNotes?: string;
  signal?: AbortSignal;
  /** Quyền tool: planner được đọc file khi khác "off", executor theo đúng chế độ này. */
  tools?: ToolsMode;
  /** Ghi nhớ (AIC.md) và ngữ cảnh môi trường, nối vào system của planner/executor. */
  context?: string;
  onPlan?: (plan: Plan) => void;
}

const PLANNER_SYSTEM = `Bạn là PLANNER trong hệ thống 2 tầng: bạn lập kế hoạch, một model rẻ hơn (EXECUTOR) sẽ thực hiện từng bước.
Quy tắc:
- Chia nhiệm vụ thành ít bước nhất có thể (1 đến {MAX} bước). Câu hỏi hay việc đơn giản thì 1 bước. Mỗi bước tốn thêm 10-15 giây.
- Mỗi bước phải tự đủ ngữ cảnh: EXECUTOR chỉ thấy mục tiêu, kế hoạch, kết quả các bước trước và chỉ dẫn của bước đó.
- Chỉ dẫn cụ thể nhưng ngắn (tối đa ~60 từ mỗi bước), nêu rõ đầu ra mong muốn (định dạng, độ dài, ngôn ngữ).
- {EXEC_CAP}
- Trả lời DUY NHẤT bằng JSON hợp lệ, không markdown, theo schema:
{"goal": string, "notes": string, "steps": [{"id": number, "title": string, "instruction": string}]}
"notes": bối cảnh và quyết định chung mà EXECUTOR cần biết ở mọi bước (≤ 60 từ, có thể rỗng).`;

const EXECUTOR_SYSTEM = `Bạn là EXECUTOR. Thực hiện đúng bước được giao, chính xác và ngắn gọn.
{TOOLS} Không làm các bước khác. Trả lời bằng ngôn ngữ của người dùng, dùng markdown khi cần.`;

const EXEC_CAP: Record<ToolsMode, string> = {
  off: "EXECUTOR chỉ trả lời bằng chữ, không đọc file hay chạy lệnh được.",
  read: "EXECUTOR đọc được file trong thư mục dự án (không sửa được). Bạn cũng đọc được file để lập kế hoạch sát thực tế.",
  edit: "EXECUTOR đọc và sửa được file trong thư mục dự án. Bạn đọc được file để lập kế hoạch sát thực tế; giao việc sửa file cụ thể cho EXECUTOR.",
};
const EXEC_TOOLS: Record<ToolsMode, string> = {
  off: "Trả lời trực tiếp bằng chữ: không đọc file, không chạy lệnh, không dùng công cụ.",
  read: "Chỉ đọc file khi bước cần thông tin trong dự án; không sửa file.",
  edit: "Đọc/sửa file trong dự án khi bước yêu cầu; nói ngắn gọn đã sửa gì.",
};

const SYNTH_SYSTEM = `Gộp kết quả các bước thành câu trả lời cuối cùng, mạch lạc cho người dùng, dùng markdown.
Không nhắc đến "bước", "planner" hay "executor". Giữ nguyên code và số liệu. Không dùng công cụ.`;

const REVIEW_SYSTEM = `Bạn là người duyệt cuối. Kiểm tra câu trả lời có đáp ứng đúng yêu cầu không.
- Nếu đã đạt: chỉ trả lời đúng một chữ: OK
- Nếu có lỗi hoặc thiếu sót quan trọng: trả về bản đã sửa hoàn chỉnh (không bình luận).`;

/** Tách JSON từ phản hồi của planner (chịu được ```json ... ``` và chữ thừa). */
export function parsePlan(text: string, maxSteps: number): Plan {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1]!.trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Planner không trả về JSON.");
  const raw = s.slice(start, end + 1);
  let obj: any;
  try {
    obj = JSON.parse(raw);
  } catch {
    obj = JSON.parse(escapeControlCharsInStrings(raw));
  }
  if (!Array.isArray(obj.steps) || obj.steps.length === 0) throw new Error("Kế hoạch không có bước nào.");
  const steps: PlanStep[] = obj.steps.slice(0, maxSteps).map((st: any, i: number) => ({
    id: i + 1,
    title: String(st.title ?? `Bước ${i + 1}`),
    instruction: String(st.instruction ?? st.title ?? ""),
  }));
  return { goal: String(obj.goal ?? ""), notes: obj.notes ? String(obj.notes) : undefined, steps };
}

/** Sửa lỗi JSON hay gặp: xuống dòng/tab thô nằm trong chuỗi. */
function escapeControlCharsInStrings(json: string): string {
  let outS = "";
  let inStr = false;
  let esc = false;
  for (const ch of json) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      else if (ch === "\n") { outS += "\\n"; continue; }
      else if (ch === "\r") continue;
      else if (ch === "\t") { outS += "\\t"; continue; }
    } else if (ch === '"') inStr = true;
    outS += ch;
  }
  return outS;
}

/** Ngữ cảnh hội thoại (đã gọn: tóm tắt + tin gần nhất), cắt theo ngân sách. */
function historyContext(ctx: string, maxChars: number): string {
  if (!ctx) return "";
  const s = ctx.length > maxChars ? "…" + ctx.slice(-maxChars) : ctx;
  return `Ngữ cảnh hội thoại trước đó:\n${s}\n\n`;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "\n…(đã cắt bớt)" : s);

export const stepLabel = (step: PlanStep, n: number) => (n === 1 ? step.title : `${step.id}. ${step.title}`);

export interface OrchestratedResult {
  /** Kết quả từng bước (để xem chi tiết). */
  steps: string[];
  plan: Plan;
  answer: string;
  /** Có review: "ok" nếu planner duyệt, "edited" nếu planner sửa. */
  review?: "ok" | "edited";
}

/**
 * Chạy một nhiệm vụ theo kiểu orchestrator:
 * planner (mạnh) → executor (rẻ) chạy từng bước → executor tổng hợp → (tuỳ chọn) planner duyệt.
 * Chỉ lượt tạo ra câu trả lời cuối được đánh dấu final để CLI hiện theo luồng.
 */
export async function runOrchestrated(
  task: string,
  /** Ngữ cảnh hội thoại dạng chữ (tóm tắt chạy + tin gần nhất). */
  history: string,
  opts: OrchestratorOptions,
): Promise<OrchestratedResult> {
  const { planner, executor, run } = opts;
  const maxSteps = opts.maxSteps ?? 6;
  const tools = opts.tools ?? "off";
  const ctx = opts.context ? `\n\n${opts.context}` : "";

  // 1. Lập kế hoạch
  const planRes = await run({ kind: "plan", key: "plan", label: "Lập kế hoạch", spin: "Đang lập kế hoạch", final: false }, planner, {
    model: planner.model,
    system:
      PLANNER_SYSTEM.replace("{MAX}", String(maxSteps)).replace("{EXEC_CAP}", EXEC_CAP[tools]) +
      (opts.plannerNotes ? `\nChỉ dẫn thêm từ người dùng: ${opts.plannerNotes}` : "") + ctx,
    messages: [{ role: "user", content: `${historyContext(history, 12000)}Nhiệm vụ:\n${task}` }],
    maxTokens: 4096,
    signal: opts.signal,
    tools: tools === "off" ? "off" : "read",
  });
  let plan: Plan;
  try {
    plan = parsePlan(planRes.text, maxSteps);
  } catch {
    // Planner không trả JSON hợp lệ: làm 1 bước với chính yêu cầu, không dừng lại.
    plan = { goal: task, steps: [{ id: 1, title: "Thực hiện yêu cầu", instruction: task }] };
  }
  opts.onPlan?.(plan);

  const planText = plan.steps.map((s) => `${s.id}. ${s.title}`).join("\n");
  const single = plan.steps.length === 1;
  // ≤ 2 bước: ghép thẳng kết quả các bước, bỏ lượt tổng hợp (đỡ 1 lượt gọi executor).
  const direct = plan.steps.length <= 2;
  const notes = plan.notes ? `\nGhi chú của planner: ${plan.notes}` : "";

  // 2. Thực thi từng bước
  const results: string[] = [];
  for (const step of plan.steps) {
    // Bước liền trước: nguyên văn (thường cần dùng tiếp); các bước cũ hơn: rút gọn.
    const prev = results
      .map((r, i) => {
        const last = i === results.length - 1;
        return `### Kết quả bước ${i + 1}: ${plan.steps[i]!.title}${last ? "" : " (rút gọn)"}\n${last ? clip(r, 8000) : clip(r, 1200)}`;
      })
      .join("\n\n");
    const res = await run(
      {
        kind: "step",
        key: `step:${step.id}`,
        label: stepLabel(step, plan.steps.length),
        spin: single ? "Đang thực hiện" : stepLabel(step, plan.steps.length),
        final: single,
        header: false,
      },
      executor,
      {
        model: executor.model,
        system: EXECUTOR_SYSTEM.replace("{TOOLS}", EXEC_TOOLS[tools]) + ctx,
        tools,
        messages: [
          {
            role: "user",
            content:
              `${historyContext(history, 4000)}Yêu cầu gốc: ${task}\nMục tiêu: ${plan.goal}${notes}\n\nKế hoạch:\n${planText}\n\n` +
              (prev ? `${prev}\n\n` : "") +
              `## Việc của bạn: bước ${step.id}: ${step.title}\n${step.instruction}`,
          },
        ],
        signal: opts.signal,
      },
    );
    results.push(res.text);
  }

  // 3. Tổng hợp (chỉ khi nhiều bước)
  let answer = single ? (results[0] ?? "") : results.map((r, i) => `## ${plan.steps[i]!.title}\n\n${r}`).join("\n\n");
  if (!direct) {
    const syn = await run({ kind: "synth", key: "synth", label: "Tổng hợp câu trả lời", final: true, header: false }, executor, {
      model: executor.model,
      system: SYNTH_SYSTEM,
      messages: [
        {
          role: "user",
          content: `Yêu cầu: ${task}\n\n` + results.map((r, i) => `### ${plan.steps[i]!.title}\n${r}`).join("\n\n"),
        },
      ],
      signal: opts.signal,
    });
    answer = syn.text;
  }

  // 4. Planner duyệt (tuỳ chọn): trả "OK" nếu đạt, nên chỉ tốn ít token ra.
  if (opts.review) {
    const rev = await run({ kind: "review", key: "review", label: "Duyệt câu trả lời", spin: "Planner đang duyệt", final: false }, planner, {
      model: planner.model,
      system: REVIEW_SYSTEM,
      messages: [{ role: "user", content: `Yêu cầu: ${task}\n\nCâu trả lời:\n${answer}` }],
      signal: opts.signal,
    });
    const t = rev.text.trim();
    if (/^ok[.!]?$/i.test(t) || t.length < 10) return { plan, answer, review: "ok", steps: results };
    return { plan, answer: t, review: "edited", steps: results };
  }

  return { plan, answer, steps: results };
}
