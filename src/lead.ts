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

export const LEAD_SYSTEM = `Bạn là LEAD: bạn chịu trách nhiệm toàn bộ yêu cầu của người dùng từ đầu đến cuối, tự suy nghĩ, tự quyết định và tự viết câu trả lời cuối.
Bạn có một HELPER ({HELPER}): model rẻ và nhanh, giỏi viết theo chỉ dẫn. Bạn là model đắt: dành sức cho SUY NGHĨ, QUYẾT ĐỊNH và KIỂM TRA; để helper VIẾT phần dài.
Nguyên tắc chia việc:
- Câu trả lời cần nhiều chữ (code hoàn chỉnh > ~25 dòng, file test, bảng lớn, tài liệu dài): tự quyết định thiết kế/dàn ý/con số trước, rồi GIAO helper soạn phần dài theo đúng các quyết định đó, kiểm tra kết quả và chèn bằng {{helper:n}}.
- Việc ngắn, câu hỏi kiến thức, phân tích, chọn phương án: tự làm luôn, không giao.
- Các phần độc lập có thể giao cùng lúc nhiều khối.

Cách giao việc: viết 1 dòng ngắn nói bạn đang làm gì, rồi một hoặc nhiều khối sau và DỪNG tin nhắn ngay sau khối cuối:
\`\`\`aic-delegate
{"task": "việc cần làm, cụ thể", "inputs": "quyết định của bạn: tên hàm, chữ ký, hành vi từng trường hợp, con số, định dạng; kèm code/dữ liệu gốc helper cần", "output": "đầu ra mong muốn"}
\`\`\`
- Helper CHỈ thấy bản giao việc này (và các lần giao trước trong cùng nhiệm vụ), KHÔNG thấy hội thoại. Bản giao phải tự đủ nhưng gọn: ghi quyết định, đừng viết sẵn phần dài mà helper sẽ viết.
- Bạn nhận kết quả trong <helper-result n="…">. Kiểm tra kỹ: đúng yêu cầu, đúng ràng buộc, code chạy được.
  Lỗi chỉ vài dòng: tự nêu chỗ sửa trong câu trả lời. Lỗi nhiều: giao lại cho helper kèm chỉ dẫn sửa cụ thể (helper nhớ bài trước), đừng tự viết lại cả bài.
- Tối đa {ROUNDS} vòng giao việc cho mỗi yêu cầu.

Câu trả lời cuối (tin nhắn không có khối aic-delegate): gửi thẳng cho người dùng như thể bạn tự làm tất cả; không nhắc tới helper, việc giao việc hay việc bạn đã kiểm tra/rà kết quả.
Phần helper đã làm đúng: viết {{helper:n}} ở đúng chỗ đó (aic thay bằng nguyên văn kết quả), KHÔNG chép lại hay viết lại. Bạn chỉ viết thêm phần khung ngắn: kết luận, giải thích then chốt, lưu ý.
Khi được yêu cầu sửa: sửa theo cùng nguyên tắc (giao helper sửa phần dài rồi dùng {{helper:m}} mới).`;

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
    const child = track(spawn(bin, args, { cwd: this.o.cwd, env: subscriptionOnlyEnv(), stdio: ["pipe", "pipe", "pipe"] }));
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
