import { spawn } from "node:child_process";
import { findCommand, subscriptionOnlyEnv, track } from "./providers/subprocess.js";
import type { Usage } from "./providers/types.js";
import { MarkdownStream } from "./markdown.js";
import { Spinner } from "./spinner.js";
import { noteClaudeRateLimit } from "./quota.js";
import { c, cols, fit, fmtNum, fmtSec, isTTY, out, stripAnsi } from "./ui.js";

/**
 * Chế độ agent: Claude Code (`claude -p`, gói Claude Pro) đọc file, sửa code, chạy lệnh
 * trong thư mục hiện tại. Mỗi thao tác sửa file hoặc chạy lệnh đều hỏi bạn trước
 * (giao thức điều khiển stream-json, --permission-prompt-tool stdio).
 *
 * Quyền:
 *  - "ask":  chỉ tự đọc/tìm file; sửa file và chạy lệnh đều hỏi.
 *  - "edit": tự sửa file; chạy lệnh vẫn hỏi.
 */
import type { AgentPerm } from "./config.js";

export const AGENT_TOOLS = ["Read", "Grep", "Glob", "Edit", "Write", "Bash"];
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export type Decision = "once" | "always" | "deny";

export interface AgentTurnOptions {
  model: string;
  prompt: string;
  cwd: string;
  perm: AgentPerm;
  /** session_id của Claude để nối tiếp hội thoại agent. */
  resume?: string;
  /** Tool đã được cho phép luôn trong phiên này. */
  alwaysAllow: Set<string>;
  signal?: AbortSignal;
  /** Thêm vào system prompt (phong cách trả lời, danh sách skill). */
  system?: string;
  effort?: string;
  /** In dòng thời gian/token cuối lượt. */
  stats?: boolean;
  /** Hỏi người dùng có cho phép không (hiện hộp chọn). */
  ask: (tool: string, input: any) => Promise<Decision>;
}

export interface AgentTurnResult {
  text: string;
  sessionId?: string;
  usage: Usage;
  apiMs?: number;
  wallMs: number;
  tools: number;
  /** Từng thao tác (tiêu đề + kết quả đầy đủ) để xem bằng Ctrl+O. */
  log: { title: string; meta?: string; body: string }[];
}

/** Tool chỉ đọc/chạy lệnh: gộp thành một dòng "Đọc 3 file · chạy 2 lệnh · 1 lỗi" như Claude Code. */
const GROUPABLE: Record<string, string> = {
  Read: "read", Glob: "search", Grep: "search", LS: "search", Bash: "run", WebSearch: "web", WebFetch: "web",
};
const GROUP_WORDS: Record<string, (n: number) => string> = {
  read: (n) => `Đọc ${n} file`,
  search: (n) => `Tìm ${n} lần`,
  run: (n) => `Chạy ${n} lệnh shell`,
  web: (n) => `Tra web ${n} lần`,
};

const plainText = (content: any): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content) ? content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n") : "";

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** Dòng tóm tắt tool kiểu Claude Code: Bash(npm test), Read(src/a.ts). */
export function toolTitle(name: string, input: any, cwd: string): string {
  const rel = (p?: string) => (p && p.startsWith(cwd + "/") ? p.slice(cwd.length + 1) : p ?? "");
  let arg = "";
  switch (name) {
    case "Bash":
      arg = String(input?.command ?? "");
      break;
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
      arg = rel(input?.file_path);
      break;
    case "Grep":
      arg = `"${input?.pattern ?? ""}"${input?.path ? " in " + rel(input.path) : ""}`;
      break;
    case "Glob":
      arg = String(input?.pattern ?? "");
      break;
    default:
      arg = JSON.stringify(input ?? {});
  }
  return `${c.bold(name)}(${short(arg.replace(/\s*\n\s*/g, " "), 100)})`;
}

/** Xem trước thay đổi: dòng đỏ bị xoá, dòng xanh được thêm. */
export function toolPreview(name: string, input: any): string[] {
  const lines: string[] = [];
  const cap = (arr: string[], color: (s: string) => string, sign: string) => {
    for (const l of arr.slice(0, 15)) lines.push(color(`${sign} ${l}`));
    if (arr.length > 15) lines.push(c.gray(`  … thêm ${arr.length - 15} dòng`));
  };
  if (name === "Edit") {
    cap(String(input?.old_string ?? "").split("\n"), c.red, "-");
    cap(String(input?.new_string ?? "").split("\n"), c.green, "+");
  } else if (name === "Write") {
    cap(String(input?.content ?? "").split("\n"), c.green, "+");
  } else if (name === "Bash") {
    lines.push(c.cyan("$ ") + String(input?.command ?? ""));
    if (input?.description) lines.push(c.gray(String(input.description)));
  }
  return lines;
}

function resultSummary(content: any, isError: boolean): string {
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) text = content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n");
  text = text.replace(/\r/g, "").trimEnd();
  const all = text ? text.split("\n") : [];
  const first = all.slice(0, 3).map((l) => short(l, 160));
  const more = all.length > 3 ? c.gray(` … +${all.length - 3} dòng`) : "";
  if (!first.length) return c.gray("  ⎿ (không có kết quả)");
  const color = isError ? c.red : c.gray;
  return first.map((l, i) => color(i === 0 ? `  ⎿ ${l}` : `    ${l}`)).join("\n") + more;
}

/** Chạy một lượt agent. */
export async function runAgentTurn(o: AgentTurnOptions): Promise<AgentTurnResult> {
  const bin = findCommand(process.env.AIC_CLAUDE_BIN ?? "claude");
  if (!bin) throw new Error("Không tìm thấy lệnh `claude`. Chế độ agent cần Claude Code đã đăng nhập.");
  const args = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model", o.model,
    "--permission-prompt-tool", "stdio",
    "--tools", AGENT_TOOLS.join(","),
    "--append-system-prompt",
    "Trả lời người dùng bằng tiếng Việt, ngắn gọn. Thư mục làm việc là thư mục dự án của người dùng. " +
      "Sau khi sửa code, tự kiểm tra bằng cách chạy build/test/lint sẵn có của dự án (nếu có) trước khi kết thúc; lỗi thì sửa tiếp. Cuối cùng nói rõ đã kiểm tra bằng lệnh gì và kết quả." + (o.system ? "\n\n" + o.system : ""),
  ];
  if (!process.env.AIC_CLAUDE_FULL) args.push("--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands");
  if (o.resume) args.push("--resume", o.resume);
  if (o.effort) args.push("--effort", o.effort);

  const child = track(spawn(bin, args, { cwd: o.cwd, env: subscriptionOnlyEnv(), stdio: ["pipe", "pipe", "pipe"] }));
  const send = (obj: unknown) => {
    if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(obj) + "\n");
  };

  const t0 = Date.now();
  let sp: Spinner | undefined = new Spinner("Đang làm", o.model).start();
  let md: MarkdownStream | undefined;
  let streamedThisMsg = false;
  let finalText = "";
  let msgText = "";
  let tools = 0;
  let sessionId: string | undefined;
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let apiMs: number | undefined;
  let errorMsg: string | undefined;
  let stderr = "";
  const pendingTools = new Map<string, { name: string; title: string }>();
  const log: AgentTurnResult["log"] = [];
  /** Dòng gộp đang hiện (null khi đã có chữ khác in sau nó). */
  let group: { counts: Record<string, number>; failed: number; last: string; rows: number; ids: Set<string> } | null = null;
  const drawGroup = () => {
    if (!group) return;
    const g = group;
    const parts = Object.entries(g.counts).map(([k, n]) => GROUP_WORDS[k]!(n));
    const head = `${g.failed ? c.red("●") : c.green("●")} ${parts.join(" · ")}${g.failed ? " · " + c.red(`${g.failed} lỗi`) : ""}`;
    const lines = [fit(head, cols() - 1), c.gray(fit(`  ⎿ ${g.last}`, cols() - 1))];
    out((g.rows ? `\x1b[${g.rows}A\r\x1b[J` : "") + lines.join("\n") + "\n");
    g.rows = lines.length;
  };

  const spin = (label = "Đang làm") => {
    if (!sp) sp = new Spinner(label, o.model).start();
  };
  const stopSpin = () => {
    sp?.clear();
    sp = undefined;
  };
  const endText = () => {
    if (md) {
      md.end();
      md = undefined;
    }
  };
  const pushText = (d: string) => {
    if (!md) {
      stopSpin();
      group = null;
      md = new MarkdownStream("  ", "●" + " ");
    }
    md.push(d);
    msgText += d;
  };

  const handlePermission = async (id: string, req: any) => {
    const tool: string = req.tool_name;
    const input = req.input ?? {};
    let decision: Decision;
    if (o.alwaysAllow.has(tool) || (o.perm === "edit" && EDIT_TOOLS.has(tool))) decision = "once";
    else {
      stopSpin();
      endText();
      group = null;
      decision = await o.ask(tool, input);
    }
    if (decision === "always") o.alwaysAllow.add(tool);
    if (decision === "deny") {
      send({
        type: "control_response",
        response: { subtype: "success", request_id: id, response: { behavior: "deny", message: "Người dùng không cho phép thao tác này. Hãy dừng lại và hỏi người dùng muốn làm thế nào." } },
      });
    } else {
      send({ type: "control_response", response: { subtype: "success", request_id: id, response: { behavior: "allow", updatedInput: input } } });
    }
    spin();
  };

  const handle = (line: string) => {
    if (!line.trim()) return;
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.session_id) sessionId = ev.session_id;
    switch (ev.type) {
      case "rate_limit_event":
        noteClaudeRateLimit(ev.rate_limit_info);
        break;
      case "control_request":
        if (ev.request?.subtype === "can_use_tool") void handlePermission(ev.request_id, ev.request);
        else send({ type: "control_response", response: { subtype: "success", request_id: ev.request_id, response: {} } });
        break;
      case "stream_event": {
        const e = ev.event;
        if (e?.type === "message_start") {
          streamedThisMsg = false;
          msgText = "";
        } else if (e?.type === "content_block_delta" && e.delta?.type === "text_delta") {
          streamedThisMsg = true;
          pushText(e.delta.text);
        } else if (e?.type === "content_block_stop") endText();
        break;
      }
      case "assistant": {
        for (const b of ev.message?.content ?? []) {
          if (b.type === "text" && !streamedThisMsg) pushText(b.text);
          if (b.type === "tool_use") {
            endText();
            stopSpin();
            tools++;
            const title = toolTitle(b.name, b.input, o.cwd);
            pendingTools.set(b.id, { name: b.name, title });
            const kind = GROUPABLE[b.name];
            if (kind && isTTY) {
              group ??= { counts: {}, failed: 0, last: "", rows: 0, ids: new Set() };
              group.counts[kind] = (group.counts[kind] ?? 0) + 1;
              group.last = stripAnsi(title);
              group.ids.add(b.id);
              drawGroup();
            } else {
              group = null;
              out(`${c.green("●")} ${title}\n`);
            }
            spin(`Đang chạy ${b.name}`);
          }
        }
        endText();
        if (msgText.trim()) finalText = msgText;
        break;
      }
      case "user": {
        const content = ev.message?.content;
        if (Array.isArray(content)) {
          for (const b of content) {
            if (b.type !== "tool_result") continue;
            stopSpin();
            const t = pendingTools.get(b.tool_use_id);
            const body = plainText(b.content).trim();
            log.push({
              title: stripAnsi(t?.title ?? "Tool"),
              meta: b.is_error ? "lỗi" : undefined,
              body: body ? "```\n" + (body.length > 20000 ? body.slice(0, 20000) + "\n…" : body) + "\n```" : "(không có kết quả)",
            });
            if (group?.ids.has(b.tool_use_id)) {
              if (b.is_error) group.failed++;
              drawGroup();
            } else out(resultSummary(b.content, Boolean(b.is_error)) + "\n");
            pendingTools.delete(b.tool_use_id);
            spin();
          }
        }
        break;
      }
      case "result": {
        const u = ev.usage ?? {};
        usage = {
          inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens ?? 0,
          cachedTokens: u.cache_read_input_tokens ?? 0,
        };
        if (typeof ev.duration_api_ms === "number") apiMs = ev.duration_api_ms;
        if (ev.is_error) errorMsg = String(ev.result ?? ev.subtype ?? "lỗi không rõ");
        if (!finalText && typeof ev.result === "string") finalText = ev.result;
        child.stdin.end();
        break;
      }
    }
  };

  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      handle(l);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => (stderr += d));

  const onAbort = () => {
    child.stdin.end();
    child.kill("SIGTERM");
  };
  o.signal?.addEventListener("abort", onAbort, { once: true });

  send({ type: "control_request", request_id: "init", request: { subtype: "initialize", hooks: null } });
  send({ type: "user", message: { role: "user", content: o.prompt }, parent_tool_use_id: null, session_id: "" });

  const code: number | null = await new Promise((resolve) => {
    child.on("close", (c) => resolve(c));
    child.on("error", (e) => {
      stderr += e.message;
      resolve(1);
    });
  });
  o.signal?.removeEventListener("abort", onAbort);
  if (buf.trim()) handle(buf);
  endText();
  stopSpin();
  if (o.signal?.aborted) throw new Error("aborted");
  if (errorMsg) throw new Error(errorMsg);
  if (code !== 0 && !finalText) throw new Error(short(stderr.trim() || `claude thoát mã ${code}`, 400));
  const wallMs = Date.now() - t0;
  if (o.stats)
    out(
      c.gray(
        `  ⎿ ${o.model} · ${fmtSec(wallMs)} · ${tools} thao tác · in ${fmtNum(usage.inputTokens)} · out ${fmtNum(usage.outputTokens)}\n`,
      ),
    );
  return { text: finalText, sessionId, usage, apiMs, wallMs, tools, log };
}
