import type { ModelRef } from "./providers/registry.js";
import type { ChatMessage, ChatRequest, ChatResult, ToolsMode } from "./providers/types.js";
import { splitNotes } from "./ledger.js";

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

export type PhaseKind = "plan" | "step" | "synth" | "review" | "fix";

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
  /** Số lần sửa tối đa khi người duyệt chưa đạt (mặc định 2). */
  rounds?: number;
  /** Bỏ lập kế hoạch (việc đơn giản): executor làm luôn 1 bước. */
  skipPlan?: boolean;
  /** Sau mỗi lần duyệt (để CLI hiện kết quả vào khối tiến trình). */
  onReview?: (key: string, round: number, r: Review) => void;
  /** Gói bàn giao từ sổ nhiệm vụ (ràng buộc nguyên văn, quyết định…): gửi cho planner, executor, người sửa. */
  packet?: string;
  /** Danh sách ràng buộc "[C1] …" để người duyệt kiểm từng cái. */
  constraints?: string;
  /** Giả định / khác kế hoạch executor tự ghi lại (khối <aic-notes>). */
  onNotes?: (notes: string[]) => void;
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
{TOOLS} Không làm các bước khác. Tuân thủ mọi ràng buộc của người dùng trong phần bàn giao (nếu có). Trả lời bằng ngôn ngữ người dùng yêu cầu, dùng markdown khi cần.
Nếu bạn phải TỰ GIẢ ĐỊNH điều gì hoặc làm KHÁC kế hoạch, thêm ở cuối đúng khối sau (không có thì bỏ qua):
<aic-notes>
- Giả định: …
- Khác kế hoạch: …
</aic-notes>`;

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

export const REVIEW_SYSTEM = `Bạn là người DUYỆT kết quả. Chấm câu trả lời theo 4 tiêu chí: ĐÚNG (không sai kiến thức, logic, số liệu), ĐỦ (làm hết các ý của yêu cầu), ĐÚNG TRỌNG TÂM (trả lời đúng câu hỏi), CODE CHẠY ĐƯỢC (nếu có code: cú pháp, import, trường hợp biên, lệnh đúng).
Chỉ bắt lỗi thật, bỏ qua văn phong và độ dài. Trả lời DUY NHẤT một JSON, không markdown:
{"pass": boolean, "score": số 0-10, "issues": [tối đa 5 câu ngắn, cụ thể], "fix": "chỉ dẫn sửa cụ thể ≤ 80 từ, rỗng nếu pass", "replan": boolean}
pass = true khi score ≥ 8 và không có lỗi nghiêm trọng. replan = true chỉ khi cách tiếp cận sai từ gốc, phải làm lại từ đầu.
Nếu có danh sách RÀNG BUỘC của người dùng: kiểm TỪNG ràng buộc; vi phạm bất kỳ ràng buộc nào thì pass = false, score ≤ 6, issue ghi "Vi phạm [Cx]: …".`;

/** Duyệt gọn (tiết kiệm token): chỉ đạt/không đạt + lỗi ngắn. */
export const REVIEW_SHORT = `Duyệt câu trả lời: chỉ bắt lỗi THẬT (sai kiến thức/logic, thiếu ý được yêu cầu, code lỗi cú pháp/import/trường hợp biên, vi phạm ràng buộc). Bỏ qua văn phong.
Trả lời DUY NHẤT một JSON một dòng: {"pass": boolean, "score": 0-10, "issues": ["tối đa 3 lỗi, mỗi lỗi ≤ 15 từ"]}. Không giải thích thêm.`;

const FIX_SYSTEM = `Bạn sửa câu trả lời theo nhận xét của người duyệt. Trả về BẢN HOÀN CHỈNH đã sửa cho người dùng (giữ nguyên phần đúng, không bình luận, không nhắc đến việc duyệt hay sửa). Dùng markdown khi cần.`;

const LAST_STEP = `\n\nĐây là BƯỚC CUỐI: viết câu trả lời hoàn chỉnh cho người dùng, gộp kết quả các bước trước (giữ nguyên code, lệnh, số liệu), không nhắc đến "bước", "planner" hay "executor".`;

export interface Review {
  pass: boolean;
  score: number;
  issues: string[];
  fix: string;
  replan?: boolean;
  /** Bỏ qua duyệt (câu trả lời ngắn). */
  skipped?: boolean;
}

/** Đọc JSON của người duyệt; không đọc được thì coi như đạt nếu chỉ có "OK". */
export function parseReview(text: string): Review {
  const t = text.trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try {
      const o = JSON.parse(escapeControlCharsInStrings(t.slice(a, b + 1)));
      const score = Math.max(0, Math.min(10, Number(o.score ?? (o.pass ? 9 : 5))));
      const issues = Array.isArray(o.issues) ? o.issues.map(String).filter(Boolean).slice(0, 5) : [];
      return { pass: Boolean(o.pass) || (score >= 8 && !issues.length), score, issues, fix: String(o.fix ?? ""), replan: Boolean(o.replan) };
    } catch {
      /* rơi xuống dưới */
    }
  }
  return /^ok\b/i.test(t) ? { pass: true, score: 9, issues: [], fix: "" } : { pass: true, score: 7, issues: [], fix: "", skipped: true };
}

/** Câu trả lời ngắn, không có code: không cần tốn một lượt duyệt. */
export const reviewWorthy = (answer: string) => /```/.test(answer) || answer.length > 400;

/** Số dòng code trong các khối ``` của câu trả lời. */
export const codeLines = (answer: string) =>
  [...answer.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].reduce((a, m) => a + m[1]!.split("\n").filter((l) => l.trim()).length, 0);

/** Mô tả kết quả duyệt một dòng. */
export const reviewLine = (r: Review) =>
  r.skipped ? "bỏ qua" : r.pass ? `đạt ${r.score}/10` : `chưa đạt ${r.score}/10 · ${r.issues.length} vấn đề`;

/** Nhận xét dạng markdown (xem bằng Ctrl+O). */
export const reviewMarkdown = (r: Review) =>
  `**${r.pass ? "Đạt" : "Chưa đạt"}: ${r.score}/10**` +
  (r.issues.length ? "\n\n" + r.issues.map((i) => `- ${i}`).join("\n") : "") +
  (r.fix ? `\n\n**Cần sửa:** ${r.fix}` : "") +
  (r.replan ? "\n\n_Làm lại kế hoạch từ đầu._" : "");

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
export function escapeControlCharsInStrings(json: string): string {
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
  /** Các lần duyệt (rỗng nếu tắt duyệt). */
  reviews: Review[];
  /** Số lần đã sửa. */
  fixes: number;
}

/**
 * Chạy một nhiệm vụ theo kiểu orchestrator, có vòng duyệt:
 *   planner lập kế hoạch → executor làm từng bước (bước cuối viết luôn câu trả lời, không cần lượt tổng hợp)
 *   → planner duyệt (JSON: đạt/chưa, điểm, vấn đề, cách sửa)
 *   → chưa đạt: executor sửa đúng các vấn đề (hoặc lập lại kế hoạch nếu sai từ gốc) → duyệt lại
 *   → dừng khi đạt, hết số lần sửa, hoặc điểm không tăng; trả về bản điểm cao nhất.
 */
export async function runOrchestrated(
  task: string,
  /** Ngữ cảnh hội thoại dạng chữ (tóm tắt chạy + tin gần nhất). */
  history: string,
  opts: OrchestratorOptions,
): Promise<OrchestratedResult> {
  const { planner, executor, run } = opts;
  const maxSteps = opts.maxSteps ?? 4;
  const tools = opts.tools ?? "off";
  const ctx = opts.context ? `\n\n${opts.context}` : "";
  const rounds = opts.rounds ?? 2;
  const review = opts.review !== false;
  // Gói bàn giao đi kèm mọi lượt (planner, executor, người sửa): ràng buộc không bị rơi khi cắt ngữ cảnh.
  const pk = opts.packet ? `${opts.packet}\n\n` : "";
  let planRound = 0;

  const makePlan = async (extra = ""): Promise<Plan> => {
    planRound++;
    if (opts.skipPlan && !extra) return { goal: task, steps: [{ id: 1, title: "Trả lời", instruction: task }] };
    const key = planRound === 1 ? "plan" : `plan:${planRound}`;
    const planRes = await run({ kind: "plan", key, label: planRound === 1 ? "Lập kế hoạch" : "Lập lại kế hoạch", spin: "Đang lập kế hoạch", final: false }, planner, {
      model: planner.model,
      system:
        PLANNER_SYSTEM.replace("{MAX}", String(maxSteps)).replace("{EXEC_CAP}", EXEC_CAP[tools]) +
        (opts.plannerNotes ? `\nChỉ dẫn thêm từ người dùng: ${opts.plannerNotes}` : "") + ctx,
      messages: [{ role: "user", content: `${pk}${historyContext(history, 8000)}Nhiệm vụ:\n${task}${extra}` }],
      maxTokens: 2048,
      signal: opts.signal,
      tools: tools === "off" ? "off" : "read",
    });
    try {
      return parsePlan(planRes.text, maxSteps);
    } catch {
      // Planner không trả JSON hợp lệ: làm 1 bước với chính yêu cầu, không dừng lại.
      return { goal: task, steps: [{ id: 1, title: "Thực hiện yêu cầu", instruction: task }] };
    }
  };

  const execute = async (plan: Plan, tag: string): Promise<{ answer: string; results: string[] }> => {
    const planText = plan.steps.map((s) => `${s.id}. ${s.title}`).join("\n");
    const n = plan.steps.length;
    const notes = plan.notes ? `\nGhi chú của planner: ${plan.notes}` : "";
    const results: string[] = [];
    for (const step of plan.steps) {
      const last = step.id === n;
      // Bước cuối (viết câu trả lời) cần đủ kết quả trước; bước giữa chỉ cần bước liền trước đầy đủ, còn lại rút gọn.
      const prev = results
        .map((r, i) => {
          const full = last || i === results.length - 1;
          return `### Kết quả bước ${i + 1}: ${plan.steps[i]!.title}${full ? "" : " (rút gọn)"}\n${clip(r, full ? 6000 : 800)}`;
        })
        .join("\n\n");
      const res = await run(
        {
          kind: "step",
          key: `step${tag}:${step.id}`,
          label: stepLabel(step, n),
          spin: n === 1 ? "Đang thực hiện" : stepLabel(step, n),
          // Có duyệt thì chưa hiện ra vội: chỉ hiện bản cuối đã duyệt.
          final: last && !review,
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
                `${pk}${historyContext(history, 3000)}Yêu cầu gốc: ${task}\nMục tiêu: ${plan.goal}${notes}\n\n` +
                (n > 1 ? `Kế hoạch:\n${planText}\n\n` : "") +
                (prev ? `${prev}\n\n` : "") +
                `## Việc của bạn${n > 1 ? `: bước ${step.id}: ${step.title}` : ""}\n${step.instruction}${last && n > 1 ? LAST_STEP : ""}`,
            },
          ],
          signal: opts.signal,
        },
      );
      const split = splitNotes(res.text);
      if (split.notes.length) opts.onNotes?.(split.notes);
      results.push(split.text);
    }
    return { answer: results[results.length - 1] ?? "", results };
  };

  let plan = await makePlan();
  opts.onPlan?.(plan);
  let { answer, results } = await execute(plan, "");

  const reviews: Review[] = [];
  let fixes = 0;
  if (!review || (!reviewWorthy(answer) && !opts.constraints)) {
    if (review) reviews.push({ pass: true, score: 0, issues: [], fix: "", skipped: true });
    return { plan, answer, steps: results, reviews, fixes };
  }

  let best = { answer, score: -1 };
  for (let round = 1; ; round++) {
    const key = `review:${round}`;
    const rev = await run({ kind: "review", key, label: `Duyệt lần ${round}`, spin: "Đang duyệt kết quả", final: false }, planner, {
      model: planner.model,
      system: REVIEW_SYSTEM,
      messages: [
        {
          role: "user",
          content:
            (opts.constraints ? `RÀNG BUỘC của người dùng (kiểm từng cái):\n${opts.constraints}\n\n` : "") +
            `Yêu cầu của người dùng:\n${task}\n\nCâu trả lời cần duyệt:\n${clip(answer, 24000)}`,
        },
      ],
      maxTokens: 1024,
      effort: "low", // chỉ chấm điểm: không cần suy nghĩ dài
      signal: opts.signal,
    });
    const r = parseReview(rev.text);
    reviews.push(r);
    opts.onReview?.(key, round, r);
    const prevScore = best.score;
    if (r.score > best.score) best = { answer, score: r.score };
    if (r.pass || r.skipped) return { plan, answer, steps: results, reviews, fixes };
    // hết lượt sửa, hoặc đã sửa mà điểm không tăng: dừng, lấy bản tốt nhất
    if (fixes >= rounds || (round > 1 && r.score <= prevScore)) break;
    fixes++;
    const issues = r.issues.map((i) => `- ${i}`).join("\n");
    if (r.replan && fixes === 1) {
      plan = await makePlan(`\n\nLần làm trước bị người duyệt đánh giá chưa đạt vì:\n${issues}\n${r.fix}\nHãy lập kế hoạch khác tránh các lỗi này.`);
      opts.onPlan?.(plan);
      ({ answer, results } = await execute(plan, `#${fixes}`));
      continue;
    }
    const fix = await run({ kind: "fix", key: `fix:${fixes}`, label: `Sửa lần ${fixes} · ${r.issues.length || 1} vấn đề`, spin: "Đang sửa theo nhận xét", final: false }, executor, {
      model: executor.model,
      system: FIX_SYSTEM + ctx,
      tools,
      messages: [
        {
          role: "user",
          content:
            `${pk}Yêu cầu gốc của người dùng:\n${task}\n\nCâu trả lời hiện tại:\n${clip(answer, 20000)}\n\n` +
            `Người duyệt chấm ${r.score}/10, các vấn đề:\n${issues || "- (không nêu cụ thể)"}\n\nCách sửa: ${r.fix || "sửa các vấn đề trên"}`,
        },
      ],
      signal: opts.signal,
    });
    if (fix.text.trim()) answer = splitNotes(fix.text).text;
  }
  return { plan, answer: best.answer, steps: results, reviews, fixes };
}
