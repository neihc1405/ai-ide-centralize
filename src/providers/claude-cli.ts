import { findCommand, flattenMessages, imageBlocks, runProcess } from "./subprocess.js";
import type { ChatRequest, ChatResult, Provider, Usage } from "./types.js";
import { noteClaudeRateLimit } from "../quota.js";

/**
 * Claude qua binary `claude` (Claude Code) gốc, đăng nhập bằng tài khoản Claude Pro của bạn.
 * CLI này không đọc hay chạm vào token: việc xác thực do `claude` tự lo (chạy `claude` rồi /login một lần).
 */
export class ClaudeCliProvider implements Provider {
  readonly id = "claude";
  readonly displayName = "Claude Code CLI (gói Claude Pro)";
  readonly suggestedModels = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "opus", "sonnet", "haiku"];

  constructor(private readonly bin = process.env.AIC_CLAUDE_BIN ?? "claude") {}

  isConfigured(): boolean {
    return findCommand(this.bin) !== undefined;
  }

  authHint(): string {
    return `cài Claude Code (lệnh \`${this.bin}\`) rồi chạy \`claude\` và /login một lần`;
  }

  async listModels(): Promise<string[]> {
    // Claude Code không có lệnh liệt kê model; trả về danh sách gợi ý (alias opus/sonnet/haiku luôn dùng được).
    return this.suggestedModels;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const mode = req.tools ?? "off";
    const tools = CLAUDE_TOOLS[mode];
    const args = [
      "-p",
      "--model", req.model,
      "--output-format", "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools", tools.join(","), // "" = chỉ chat
      "--no-session-persistence",
    ];
    if (tools.length) args.push("--allowedTools", tools.join(","));
    // Tin cuối có ảnh: gửi dạng stream-json (khối ảnh base64 + chữ), claude xem ảnh trực tiếp.
    const imgs = req.messages[req.messages.length - 1]?.images ?? [];
    const blocks = imgs.length ? imageBlocks(imgs) : [];
    if (blocks.length) args.push("--input-format", "stream-json");
    if (req.effort) args.push("--effort", req.effort);
    if (mode === "edit") args.push("--permission-mode", "acceptEdits");
    // Bỏ hook, plugin, MCP và skill của cấu hình người dùng: mỗi lần gọi khởi động nhanh hơn
    // và đỡ vài nghìn token ngữ cảnh. Tắt bằng AIC_CLAUDE_FULL=1.
    if (!process.env.AIC_CLAUDE_FULL) {
      args.push("--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands");
    }
    // Có tool thì giữ system prompt gốc của Claude Code (hướng dẫn dùng tool) và nối thêm của mình.
    if (req.system) args.push(mode === "off" ? "--system-prompt" : "--append-system-prompt", req.system);

    let buf = "";
    let text = "";
    let final: string | undefined;
    let streamed = false;
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let apiMs: number | undefined;
    let errorMsg: string | undefined;
    const pending = new Map<string, { name: string; detail: string; input?: Record<string, any> }>();
    const cwd = mode === "off" ? undefined : (req.cwd ?? process.cwd());

    const emitText = (t: string) => {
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
      if (ev.type === "rate_limit_event") noteClaudeRateLimit(ev.rate_limit_info);
      else if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta") {
        streamed = true;
        emitText(ev.event.delta.text);
      } else if (ev.type === "stream_event" && ev.event?.type === "message_start" && text && !text.endsWith("\n\n")) {
        // lượt mới sau khi dùng tool: tách đoạn
        emitText(text.endsWith("\n") ? "\n" : "\n\n");
      } else if (ev.type === "assistant") {
        for (const b of ev.message?.content ?? []) {
          if (b.type === "text" && !streamed) emitText(b.text);
          else if (b.type === "tool_use") {
            const detail = toolDetail(b.name, b.input ?? {}, cwd);
            pending.set(b.id, { name: b.name, detail, input: b.input });
            req.onTool?.({ id: b.id, name: b.name, detail, state: "start", input: b.input });
          }
        }
      } else if (ev.type === "user") {
        for (const b of ev.message?.content ?? []) {
          if (typeof b !== "object" || b.type !== "tool_result") continue;
          const p = pending.get(b.tool_use_id) ?? { name: "Tool", detail: "" };
          const output = typeof b.content === "string"
            ? b.content
            : Array.isArray(b.content) ? b.content.map((x: any) => x.text ?? "").join("\n") : "";
          req.onTool?.({ id: b.tool_use_id, ...p, state: b.is_error ? "error" : "done", output });
        }
      } else if (ev.type === "result" || ("usage" in ev && "stop_reason" in ev && !ev.type)) {
        const u = ev.usage ?? {};
        usage = {
          inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens ?? 0,
          cachedTokens: u.cache_read_input_tokens ?? 0,
        };
        if (typeof ev.duration_api_ms === "number") apiMs = ev.duration_api_ms;
        if (ev.is_error) errorMsg = String(ev.result ?? "lỗi không rõ");
        if (typeof ev.result === "string") final = ev.result;
      }
    };

    await runProcess({
      cmd: findCommand(this.bin) ?? this.bin,
      args,
      stdin: blocks.length
        ? JSON.stringify({ type: "user", message: { role: "user", content: [...blocks, { type: "text", text: flattenMessages(req.messages) }] } }) + "\n"
        : flattenMessages(req.messages),
      signal: req.signal,
      cwd,
      onStdout: (chunk) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          handle(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      },
    });
    handle(buf);
    if (errorMsg) throw new Error(`claude: ${errorMsg}`);
    // Có dùng tool: lưu vào lịch sử câu trả lời cuối (không kèm lời dẫn giữa các tool).
    const answer = pending.size && final ? final : text || final || "";
    return { text: answer.trim(), usage, apiMs };
  }
}

const READ_TOOLS = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
const CLAUDE_TOOLS: Record<string, string[]> = {
  off: [],
  read: READ_TOOLS,
  edit: [...READ_TOOLS, "Edit", "Write", "NotebookEdit"],
};

/** Tham số chính của tool để hiện ngắn gọn, ví dụ Read(src/cli.ts). */
export function toolDetail(name: string, input: Record<string, any>, cwd?: string): string {
  const rel = (p: string) => (cwd && typeof p === "string" && p.startsWith(cwd + "/") ? p.slice(cwd.length + 1) : p);
  const pick =
    input.file_path ?? input.notebook_path ?? input.pattern ?? input.query ?? input.url ?? input.command ?? input.path ??
    Object.values(input).find((v) => typeof v === "string") ?? "";
  let d = rel(String(pick));
  if (name === "Grep" && input.path) d += ` trong ${rel(input.path)}`;
  return d.length > 80 ? d.slice(0, 79) + "…" : d;
}
