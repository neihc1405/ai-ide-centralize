import { dirname } from "node:path";
import { realpathSync } from "node:fs";
import { findCommand, flattenMessages, runProcess } from "./subprocess.js";
import type { ChatRequest, ChatResult, Provider, Totals, Usage } from "./types.js";
import { refreshAgy } from "../quota.js";

/**
 * Gemini qua Antigravity CLI (`agy`) gốc ở chế độ headless, đăng nhập bằng tài khoản Google AI Pro của bạn.
 * Đã kiểm tra với agy 1.5.24.
 *
 * `agy -p` là một agent có ~60 tool (chạy lệnh, đọc/ghi file). Để nó chỉ trả lời bằng chữ:
 *  - chạy trong thư mục tạm rỗng (subprocess.sandboxDir), không phải thư mục dự án
 *  - `--sandbox` (giới hạn terminal) và `--mode plan`
 *  - prompt dặn rõ không dùng tool
 * Khi bật tool (/tools read|edit): chạy trong thư mục bạn đang đứng, --mode plan (đọc) hoặc accept-edits (sửa).
 * Mỗi lần gọi agy tự nạp ~17k token ngữ cảnh; --disable-slash-commands giúp phần này được cache (chỉ ~2k token tính đầy đủ).
 *
 * Đọc `--output-format stream-json`: event "step_update" có text_delta (step_type agent_response),
 * event "result" có response, usage, duration_seconds.
 * Đổi cờ bằng AIC_AGY_ARGS nếu cần (giữ {prompt} và {model}).
 */
const DEFAULT_ARGS =
  "-p {prompt} --model {model} --output-format stream-json --sandbox --mode {mode} --print-timeout 600s --disable-slash-commands";

const NO_TOOLS = "QUAN TRỌNG: chỉ trả lời trực tiếp bằng chữ. Không dùng bất kỳ tool nào, không chạy lệnh, không đọc hay ghi file.";
const FEW_TOOLS = "Chỉ dùng tool khi thật sự cần xem (hoặc sửa) file trong thư mục dự án; câu hỏi chung thì trả lời thẳng.";

export class AgyCliProvider implements Provider {
  readonly id = "agy";
  readonly displayName = "Antigravity CLI (gói Google AI Pro)";
  readonly suggestedModels = [
    "gemini-pro-orchestrator",
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator-argon",
    "gemini-4-carbon-low",
  ];
  private cache?: string[];

  constructor(
    private readonly bin = process.env.AIC_AGY_BIN ?? "agy",
    private readonly argTemplate = process.env.AIC_AGY_ARGS ?? DEFAULT_ARGS,
  ) {}

  private path(): string {
    return findCommand(this.bin) ?? this.bin;
  }

  isConfigured(): boolean {
    return findCommand(this.bin) !== undefined;
  }

  authHint(): string {
    return `cài Antigravity CLI (lệnh \`${this.bin}\`) và đăng nhập một lần`;
  }

  /** Lấy danh sách từ `agy models`; lỗi thì trả danh sách gợi ý. */
  async listModels(): Promise<string[]> {
    if (this.cache) return this.cache;
    let raw = "";
    try {
      await runProcess({ cmd: this.path(), args: ["models"], onStdout: (c) => (raw += c) });
    } catch {
      return this.suggestedModels;
    }
    const ids = raw
      .split("\n")
      .map((l) => l.trim().split(/\s+/)[0] ?? "")
      .filter((t) => /^[a-z0-9][\w.\-]*$/i.test(t) && /\d|-/.test(t));
    if (!ids.length) return this.suggestedModels;
    this.cache = [...new Set(ids)];
    return this.cache;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const mode = req.tools ?? "off";
    const cwd = mode === "off" ? undefined : (req.cwd ?? process.cwd());
    const imgs = req.messages[req.messages.length - 1]?.images ?? [];
    const sys = [
      req.system,
      mode === "off" ? NO_TOOLS : FEW_TOOLS,
      imgs.length ? `Người dùng đính kèm ảnh: ${imgs.join(", ")}. Được phép dùng công cụ xem file để xem các ảnh này.` : "",
    ].filter(Boolean).join("\n\n");
    const prompt = `${sys}\n\n${flattenMessages(req.messages)}`;
    const agyMode = mode === "edit" ? "accept-edits" : "plan";
    const args = this.argTemplate
      .split(/\s+/)
      .filter(Boolean)
      .map((a) =>
        a.replace("{prompt}", () => prompt).replace("{model}", () => req.model).replace("{mode}", () => agyMode),
      );
    if (req.effort && !args.includes("--effort")) args.push("--effort", req.effort);
    if (req.resume) args.push("--conversation", req.resume);
    for (const d of new Set(imgs.map((p) => dirname(p)))) args.push("--add-dir", d);
    let conv: string | undefined;
    let totals: Totals | undefined;
    const json = args.includes("stream-json");

    let buf = "";
    let text = "";
    let final: string | undefined;
    let usage: Usage | undefined;
    let apiMs: number | undefined;
    let error: string | undefined;
    let lastTextStep: number | undefined;
    const started = new Set<string>();
    const finished = new Set<string>();

    /** Hook của người dùng (plugin agy) có thể chèn tin hệ thống sau câu trả lời và model viết thêm: bỏ phần đó. */
    let cutAt: number | undefined;
    const emitText = (t: string) => {
      if (cutAt !== undefined) return;
      text += t;
      req.onText?.(t);
    };

    const handle = (line: string) => {
      if (!line.trim()) return;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof ev.conversation_id === "string") conv = ev.conversation_id;
      if (typeof ev.result?.conversation_id === "string") conv = ev.result.conversation_id;
      const su = ev.step_update;
      if (ev.event === "step_update" && su) {
        if ((su.step_type === "system_message" || su.step_type === "user_input") && lastTextStep !== undefined && su.step_index > lastTextStep && text.trim())
          cutAt ??= text.length;
        if (typeof su.text_delta === "string" && su.step_type === "agent_response") {
          if (lastTextStep !== undefined && su.step_index !== lastTextStep && text && !text.endsWith("\n\n"))
            emitText(text.endsWith("\n") ? "\n" : "\n\n");
          lastTextStep = su.step_index;
          emitText(su.text_delta);
        } else if (su.step_type === "tool") {
          const info = su.tool_info ?? {};
          const name = String(su.tool_name ?? info.name ?? "tool");
          const id = String(su.step_index ?? name);
          const detail = agyDetail(info.parameters ?? {}, cwd);
          if (!started.has(id)) {
            started.add(id);
            req.onTool?.({ id, name, detail, state: "start" });
          }
          if ((su.state === "DONE" || su.state === "ERROR") && !finished.has(id)) {
            finished.add(id);
            const err = su.state === "ERROR";
            const output = err ? String(info.error?.message ?? "lỗi") : String(info.output ?? "");
            req.onTool?.({ id, name, detail, state: err ? "error" : "done", output });
          }
        } else if (su.step_type && !["agent_response", "user_input", "system_message"].includes(su.step_type) && su.state === "ACTIVE") {
          req.onStatus?.(`agy: ${su.step_type}`);
        }
      } else if (ev.event === "result" && ev.result) {
        const r = ev.result;
        if (typeof r.response === "string") final = r.response;
        if (r.usage && req.resume) {
          // nối tiếp: agy báo usage LUỸ KẾ của cả cuộc hội thoại → lấy phần chênh so với lần trước
          const t: Totals = {
            input: r.usage.input_tokens ?? 0,
            output: (r.usage.output_tokens ?? 0) + (r.usage.thinking_tokens ?? 0),
            cache: r.usage.cache_read_tokens ?? 0,
          };
          totals = t;
          const p = req.prevTotals ?? { input: 0, output: 0, cache: 0 };
          usage = { inputTokens: Math.max(0, t.input - p.input), outputTokens: Math.max(0, t.output - p.output), cachedTokens: Math.max(0, t.cache - p.cache) };
        } else if (r.usage) {
          totals = {
            input: r.usage.input_tokens ?? 0,
            output: (r.usage.output_tokens ?? 0) + (r.usage.thinking_tokens ?? 0),
            cache: r.usage.cache_read_tokens ?? 0,
          };
          // input_tokens thường không gồm phần cache; nếu lớn hơn cache thì coi như đã gồm và trừ ra.
          const inp = r.usage.input_tokens ?? 0;
          const cached = r.usage.cache_read_tokens ?? 0;
          usage = {
            inputTokens: inp > cached && cached > 0 ? inp - cached : inp,
            outputTokens: (r.usage.output_tokens ?? 0) + (r.usage.thinking_tokens ?? 0),
            cachedTokens: cached,
          };
        }
        if (typeof r.duration_seconds === "number") apiMs = Math.round(r.duration_seconds * 1000);
        if (r.status && r.status !== "SUCCESS") error = `agy trả về trạng thái ${r.status}`;
      }
    };

    await runProcess({
      cmd: this.path(),
      args,
      signal: req.signal,
      cwd,
      onStdout: (chunk) => {
        if (!json) {
          emitText(chunk);
          return;
        }
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          handle(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      },
    });
    handle(buf);
    void refreshAgy(true); // cập nhật % hạn mức sau mỗi lượt
    if (error) throw new Error(error);
    if (!text && final) emitText(final);
    const est = (s: string) => Math.ceil(s.length / 4);
    return {
      text: (cutAt !== undefined ? text : (final ?? text)).trim(),
      usage: usage ?? { inputTokens: est(prompt) + 19000, outputTokens: est(text) },
      apiMs,
      sessionId: conv,
      totals,
    };
  }
}

/** Tham số chính của tool agy (CommandLine, AbsolutePath, …) để hiện ngắn gọn. */
function agyDetail(params: Record<string, any>, cwd?: string): string {
  const v =
    params.CommandLine ?? params.AbsolutePath ?? params.TargetFile ?? params.SearchPath ?? params.DirectoryPath ??
    params.Query ?? params.Url ?? Object.values(params).find((x) => typeof x === "string") ?? "";
  let d = String(v);
  if (cwd) {
    let real = cwd;
    try {
      real = realpathSync(cwd);
    } catch {
      /* giữ nguyên */
    }
    for (const base of new Set([cwd, real, real.replace(/^\/private/, "")])) d = d.split(base + "/").join("");
  }
  d = d.replace(/\s+/g, " ");
  return d.length > 80 ? d.slice(0, 79) + "…" : d;
}
