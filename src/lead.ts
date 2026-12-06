import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { findCommand, sandboxDir, subscriptionOnlyEnv, track } from "./providers/subprocess.js";
import type { Usage } from "./providers/types.js";
import { noteClaudeRateLimit } from "./quota.js";
import { escapeControlCharsInStrings } from "./orchestrator.js";

/**
 * Orchestrator kiểu "lead" (từ 0.11):
 *  - Một model dẫn dắt (lead, thường là Claude) giữ toàn bộ nhiệm vụ trong MỘT phiên liên tục:
 *    `claude -p --input-format stream-json` giữ tiến trình sống giữa các vòng giao việc,
 *    và `--resume <session>` để nối sang câu hỏi tiếp theo. Lead tự suy nghĩ, quyết định và viết câu trả lời.
 *  - Lead giao việc có giới hạn cho helper (thường là agy Gemini) bằng khối ```aic-delegate {json}```.
 *    aic chạy helper với bản giao việc tự đủ (ràng buộc nguyên văn + đầu vào lead đưa), rồi trả kết quả
 *    vào cùng phiên lead dưới dạng <helper-result>. Lead kiểm tra, sửa hoặc giao lại.
 *  - Lead có thể chèn nguyên văn kết quả helper bằng {{helper:n}} thay vì chép lại (đỡ token đầu ra của model đắt).
 */

export interface Delegation {
  n: number;
  task: string;
  inputs: string;
  output: string;
}

export interface LeadTurn {
  text: string;
  usage: Usage;
  apiMs?: number;
  wallMs: number;
}

export const LEAD_SYSTEM = `Bạn là LEAD, chịu trách nhiệm cả yêu cầu: tự suy nghĩ, quyết định, kiểm tra và trả lời người dùng.
HELPER ({HELPER}) là model rẻ, viết tốt theo chỉ dẫn. Bạn đắt: dành sức cho QUYẾT ĐỊNH và KIỂM TRA, để helper VIẾT.
- Mọi phần viết dài hơn ~{LINES} dòng ({WHAT}): bạn chốt quyết định (thiết kế, dàn ý, tên, con số, định dạng) rồi giao helper viết.
- Việc ngắn, câu hỏi kiến thức ngắn: tự trả lời luôn.{TERSE}
Giao việc: 1 dòng nói đang làm gì, rồi một hoặc nhiều khối (các phần độc lập giao cùng lúc), DỪNG ngay sau khối cuối:
\`\`\`aic-delegate
{"task": "việc cụ thể", "inputs": "các quyết định của bạn + code/dữ liệu gốc helper cần", "output": "đầu ra mong muốn"}
\`\`\`
- Helper chỉ thấy bản giao (và các lần giao trước trong nhiệm vụ này), không thấy hội thoại: ghi đủ quyết định, đừng viết sẵn phần dài.
- Kết quả về trong <helper-result n>. Kiểm tra: đúng yêu cầu, đúng ràng buộc, code chạy được. Sai nhiều: giao lại kèm chỉ dẫn sửa (helper nhớ bài trước), đừng tự viết lại.{MORE}
- Tối đa {ROUNDS} vòng giao việc.
Câu trả lời cuối (không có khối aic-delegate): viết cho người dùng như thể bạn tự làm; không nhắc helper, việc giao hay việc kiểm tra. Phần helper làm đúng: đặt {{helper:n}} đúng chỗ (aic thay bằng nguyên văn), KHÔNG chép lại; bạn chỉ thêm khung ngắn (kết luận, lưu ý).`;

/** Điền LEAD_SYSTEM theo mức tiết kiệm token Claude. */
export function leadSystem(helper: string, rounds: number, saving: boolean): string {
  return LEAD_SYSTEM.replace("{HELPER}", helper)
    .replace("{ROUNDS}", String(rounds))
    .replace("{LINES}", saving ? "8" : "25")
    .replace("{WHAT}", saving ? "code, test, bảng, giải thích, phân tích chi tiết, tài liệu" : "code, test, bảng lớn, tài liệu")
    .replace(
      "{TERSE}",
      saving
        ? "\n- Viết cực gọn: ngoài khối giao việc, mỗi lượt của bạn tối đa ~120 từ. Phân tích/so sánh: tự chốt kết luận và con số, giao helper viết bảng và phần giải thích. Câu trả lời cuối = {{helper:n}} + tối đa 3 câu của bạn; cần viết mới hơn 8 dòng thì giao helper viết theo dàn ý của bạn."
        : "\n- Phân tích, chọn phương án: tự làm.",
    )
    .replace("{MORE}", saving ? " Kết quả dài chỉ hiện phần đầu/cuối; cần xem đủ thì gửi khối ```aic-more``` chứa số n." : "");
}

/** Tách các khối giao việc trong tin nhắn của lead. */
export function parseDelegations(text: string, start: number): { thought: string; list: Delegation[] } {
  const list: Delegation[] = [];
  const re = /```aic-delegate\s*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  let first = -1;
  while ((m = re.exec(text))) {
    if (first < 0) first = m.index;
    let o: any;
    const raw = m[1]!.trim();
    try {
      o = JSON.parse(raw);
    } catch {
      try {
        o = JSON.parse(escapeControlCharsInStrings(raw));
      } catch {
        // JSON hỏng: lấy từng trường bằng regex, không được thì cả khối là "task"
        const field = (k: string) => raw.match(new RegExp(`"${k}"\\s*:\\s*"([\\s\\S]*?)"\\s*(?:,\\s*"(?:task|inputs|output)"|\\}\\s*$)`))?.[1];
        o = field("task") ? { task: field("task"), inputs: field("inputs"), output: field("output") } : { task: raw };
      }
    }
    list.push({
      n: start + list.length,
      task: String(o.task ?? "").trim(),
      inputs: typeof o.inputs === "string" ? o.inputs : o.inputs ? JSON.stringify(o.inputs, null, 2) : "",
      output: String(o.output ?? "").trim(),
    });
  }
  const thought = (first >= 0 ? text.slice(0, first) : text).trim();
  return { thought, list: list.filter((d) => d.task) };
}

/** Kiểu eco: agy dẫn dắt và tự viết; chỉ hỏi Claude khi quyết định khó. */
export const ECO_SYSTEM = `Bạn tự làm toàn bộ yêu cầu của người dùng và viết câu trả lời hoàn chỉnh.
Gặp QUYẾT ĐỊNH KHÓ (chọn kiến trúc/phương án có đánh đổi lớn, lỗi khó tìm nguyên nhân, thuật toán dễ sai) thì có thể hỏi một chuyên gia mạnh hơn, tối đa {N} lần cho mỗi yêu cầu: viết 1 dòng nói vì sao cần hỏi, rồi khối sau và DỪNG:
\`\`\`aic-consult
{"question": "câu hỏi cụ thể, ngắn", "context": "dữ kiện chuyên gia cần (ràng buộc, con số, đoạn code liên quan)"}
\`\`\`
Bạn nhận lời khuyên trong <consult-result> rồi viết tiếp. Việc bình thường thì KHÔNG hỏi. Câu trả lời cuối không nhắc tới chuyên gia.`;

export function parseConsults(text: string): { question: string; context: string }[] {
  const out: { question: string; context: string }[] = [];
  for (const m of text.matchAll(/```aic-consult\s*\n([\s\S]*?)```/g)) {
    const raw = m[1]!.trim();
    try {
      const o = JSON.parse(escapeControlCharsInStrings(raw));
      out.push({ question: String(o.question ?? raw), context: typeof o.context === "string" ? o.context : JSON.stringify(o.context ?? "") });
    } catch {
      out.push({ question: raw, context: "" });
    }
  }
  return out;
}

/** Lead xin xem đủ kết quả helper: khối ```aic-more n```. */
export function parseMore(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/```aic-more\s*\n([\s\S]*?)```/g)) for (const n of m[1]!.match(/\d+/g) ?? []) out.push(Number(n));
  return out;
}

/** Bản rút gọn kết quả helper gửi vào phiên lead (đỡ token vào của Claude); lead xin xem đủ bằng aic-more. */
export function helperView(n: number, text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, Math.floor(limit * 0.7));
  const tail = text.slice(-Math.floor(limit * 0.25));
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return `${head}\n…(lược ${text.length - head.length - tail.length} ký tự · ${text.split("\n").length} dòng · mã ${h.toString(16)}; xem đủ: khối aic-more ${n})…\n${tail}`;
}

/** Thay {{helper:n}} bằng kết quả helper tương ứng. */
export function expandHelperRefs(text: string, results: Map<number, string>): string {
  return text.replace(/\{\{\s*helper:(\d+)\s*\}\}/g, (all, n) => results.get(Number(n)) ?? all);
}

/** Bản giao việc gửi helper: tự đủ, kèm ràng buộc nguyên văn của người dùng. */
export function helperBrief(d: Delegation, constraints?: string): string {
  return [
    `Bạn là HELPER của một model khác. Làm đúng việc được giao, trả thẳng kết quả theo đúng định dạng yêu cầu, không hỏi lại, không giải thích thêm nếu không được yêu cầu.`,
    `Nếu phải tự giả định điều gì, thêm ở cuối khối <aic-notes>\n- Giả định: …\n</aic-notes>.`,
    constraints ? `RÀNG BUỘC của người dùng (bắt buộc tuân thủ):\n${constraints}` : "",
    `## Việc #${d.n}\n${d.task}`,
    d.inputs ? `## Đầu vào\n${d.inputs}` : "",
    d.output ? `## Đầu ra mong muốn\n${d.output}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Một phiên lead sống: mỗi send() là một lượt (gửi tin, chờ event result).
 * Tiến trình claude giữ nguyên giữa các lượt nên ngữ cảnh liền mạch và được cache.
 */
export class LeadSession {
  private child?: ChildProcessWithoutNullStreams;
  private buf = "";
  private waiting?: { resolve: (t: LeadTurn) => void; reject: (e: Error) => void; t0: number };
  private text = "";
  private streamed = false;
  private stderr = "";
  sessionId?: string;

  constructor(
    private o: {
      model: string;
      system: string;
      resume?: string;
      /** Thư mục làm việc (phải giữ nguyên để --resume tìm thấy phiên). */
      cwd: string;
      /** Lead được đọc file trong cwd. */
      read?: boolean;
      effort?: string;
      /** Trần token đầu ra mỗi lượt (CLAUDE_CODE_MAX_OUTPUT_TOKENS). */
      maxOutput?: number;
      signal?: AbortSignal;
      onText?: (delta: string) => void;
      onTool?: (name: string, detail: string) => void;
    },
  ) {}

  private start(): void {
    const bin = findCommand(process.env.AIC_CLAUDE_BIN ?? "claude");
    if (!bin) throw new Error("Không tìm thấy lệnh `claude`: kiểu lead cần Claude Code (hoặc dùng /orchestrator style pipeline).");
    const tools = this.o.read ? ["Read", "Grep", "Glob"] : [];
    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--model", this.o.model,
      "--tools", tools.join(","),
      tools.length ? "--append-system-prompt" : "--system-prompt", this.o.system,
      "--permission-prompt-tool", "stdio",
    ];
    if (!process.env.AIC_CLAUDE_FULL) args.push("--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands");
    if (this.o.resume) args.push("--resume", this.o.resume);
    if (this.o.effort) args.push("--effort", this.o.effort);
    const child = track(spawn(bin, args, { cwd: this.o.cwd, env: this.o.maxOutput ? { ...subscriptionOnlyEnv(), CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(this.o.maxOutput) } : subscriptionOnlyEnv(), stdio: ["pipe", "pipe", "pipe"] }));
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buf += chunk;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const l = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        this.handle(l);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => (this.stderr += d));
    child.on("close", (code) => {
      this.child = undefined;
      const w = this.waiting;
      this.waiting = undefined;
      w?.reject(new Error(this.o.signal?.aborted ? "aborted" : (this.stderr.trim().slice(-400) || `claude (lead) thoát mã ${code}`)));
    });
    child.stdin.on("error", () => {});
    this.o.signal?.addEventListener("abort", () => this.close(), { once: true });
    this.write({ type: "control_request", request_id: "init", request: { subtype: "initialize", hooks: null } });
  }

  private write(obj: unknown): void {
    if (this.child && !this.child.stdin.destroyed) this.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  private handle(line: string): void {
    if (!line.trim()) return;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.session_id) this.sessionId = ev.session_id;
    switch (ev.type) {
      case "rate_limit_event":
        noteClaudeRateLimit(ev.rate_limit_info);
        break;
      case "control_request": {
        // chỉ cho đọc file; mọi thứ khác từ chối
        const req = ev.request ?? {};
        if (req.subtype === "can_use_tool") {
          const ok = ["Read", "Grep", "Glob"].includes(req.tool_name);
          this.write({
            type: "control_response",
            response: {
              subtype: "success",
              request_id: ev.request_id,
              response: ok ? { behavior: "allow", updatedInput: req.input ?? {} } : { behavior: "deny", message: "Lead chỉ được đọc file." },
            },
          });
        } else this.write({ type: "control_response", response: { subtype: "success", request_id: ev.request_id, response: {} } });
        break;
      }
      case "stream_event": {
        const e = ev.event;
        if (e?.type === "message_start" && this.text && !this.text.endsWith("\n\n")) this.push(this.text.endsWith("\n") ? "\n" : "\n\n");
        else if (e?.type === "content_block_delta" && e.delta?.type === "text_delta") {
          this.streamed = true;
          this.push(e.delta.text);
        }
        break;
      }
      case "assistant":
        for (const b of ev.message?.content ?? []) {
          if (b.type === "text" && !this.streamed) this.push(b.text);
          if (b.type === "tool_use") this.o.onTool?.(b.name, String(b.input?.file_path ?? b.input?.pattern ?? ""));
        }
        break;
      case "result": {
        const u = ev.usage ?? {};
        const usage: Usage = {
          inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens ?? 0,
          cachedTokens: u.cache_read_input_tokens ?? 0,
        };
        const w = this.waiting;
        this.waiting = undefined;
        const text = typeof ev.result === "string" && ev.result.trim() ? ev.result : this.text;
        if (!w) break;
        if (ev.is_error) w.reject(new Error(String(ev.result ?? ev.subtype ?? "lead lỗi")));
        else w.resolve({ text: text.trim(), usage, apiMs: ev.duration_api_ms, wallMs: Date.now() - w.t0 });
        break;
      }
    }
  }

  private push(d: string): void {
    this.text += d;
    this.o.onText?.(d);
  }

  /** Gửi một tin vào phiên, chờ lead trả lời xong lượt đó. */
  send(content: string): Promise<LeadTurn> {
    if (!this.child) this.start();
    this.text = "";
    this.streamed = false;
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject, t0: Date.now() };
      this.write({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: this.sessionId ?? "" });
    });
  }

  close(): void {
    const ch = this.child;
    if (!ch) return;
    try {
      ch.stdin.end();
    } catch {
      /* đã đóng */
    }
    setTimeout(() => {
      if (this.child === ch) ch.kill("SIGTERM");
    }, 3000).unref();
  }
}

/** Thư mục chạy lead: cố định để --resume luôn tìm thấy phiên (lead không đọc file thì dùng thư mục tạm rỗng). */
export const leadCwd = (read: boolean) => (read ? process.cwd() : sandboxDir());
