import { spawn } from "node:child_process";
import { findCommand, imageBlocks, subscriptionOnlyEnv, track } from "./providers/subprocess.js";
import type { Usage } from "./providers/types.js";
import { MarkdownStream } from "./markdown.js";
import { Spinner } from "./spinner.js";
import { noteClaudeRateLimit } from "./quota.js";
import { c, cols, fit, fmtNum, fmtSec, isTTY as ttyOut, out as uiOut, stripAnsi } from "./ui.js";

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
import { checkRules, type PermRules } from "./permrules.js";

export const AGENT_TOOLS = ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "TaskCreate", "TaskUpdate", "TaskList", "TodoWrite"];
/** Tool danh sách việc: không cần hỏi, hiện thành checklist thay vì dòng tool. */
const TASK_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "ExitPlanMode"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export type Decision = "once" | "always" | "rule" | "deny";
export type PlanDecision = "edit" | "ask" | "no";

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
  /** Luật allow/deny (đối tượng dùng chung: thêm luật giữa lượt có hiệu lực ngay). */
  rules?: PermRules;
  /** Ngay trước khi agent sửa/ghi file (để sao lưu cho /rewind). */
  onBeforeEdit?: (path: string) => void;
  /** Chế độ plan: duyệt kế hoạch (ExitPlanMode). */
  approvePlan?: (plan: string) => Promise<PlanDecision>;
  /** Plugin nạp cho lượt này (--plugin-dir): Claude Code tự chạy hook (SessionStart, PreToolUse…) của plugin. */
  pluginDirs?: string[];
  /** Thư mục thêm ngoài thư mục làm việc (--add-dir). */
  addDirs?: string[];
  /** Ảnh đính kèm câu hỏi (đường dẫn tuyệt đối). */
  images?: string[];
  /** Không vẽ gì ra terminal (giao diện web): chỉ phát sự kiện qua onEvent. */
  quiet?: boolean;
  /** Sự kiện của lượt agent (chữ, tool, danh sách việc) cho giao diện không phải terminal. */
  onEvent?: (e: AgentEvent) => void;
}

/** Sự kiện của một lượt agent (dùng cho giao diện web). */
export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "text-end" }
  | { type: "tool"; id: string; name: string; title: string; state: "start" | "done" | "error"; output?: string; input?: any }
  | { type: "todos"; items: { content: string; status: string; activeForm?: string }[] }
  | { type: "status"; status: string };

export interface AgentTurnResult {
  text: string;
  sessionId?: string;
  usage: Usage;
  apiMs?: number;
  wallMs: number;
  tools: number;
  /** Từng thao tác (tiêu đề + kết quả đầy đủ) để xem bằng Ctrl+O. */
  log: { title: string; meta?: string; body: string }[];
  /** Quyền sau lượt (đổi khi duyệt kế hoạch ở chế độ plan). */
  perm: AgentPerm;
}

/** Danh sách việc (TodoWrite) kiểu Claude Code. */
export function renderTodos(todos: any[]): string {
  if (!Array.isArray(todos)) return "";
  todos = todos.filter((t) => t?.status !== "deleted");
  if (!todos.length) return "";
  return todos
    .map((t, i) => {
      const txt = String(t?.content ?? "");
      const pre = i === 0 ? "  ⎿ " : "    ";
      if (t?.status === "completed") return c.gray(pre + "☒ " + c.strike(txt));
      if (t?.status === "in_progress") return pre + c.bold("◼ " + String(t?.activeForm || txt));
      return pre + "☐ " + txt;
    })
    .join("\n");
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
    "--tools", [...AGENT_TOOLS, ...(o.perm === "plan" ? ["ExitPlanMode"] : [])].join(","),
    "--append-system-prompt",
    "Trả lời người dùng bằng tiếng Việt, ngắn gọn. Thư mục làm việc là thư mục dự án của người dùng. " +
      "Sau khi sửa code, tự kiểm tra bằng cách chạy build/test/lint sẵn có của dự án (nếu có) trước khi kết thúc; lỗi thì sửa tiếp. Cuối cùng nói rõ đã kiểm tra bằng lệnh gì và kết quả." + (o.system ? "\n\n" + o.system : ""),
  ];
  if (!process.env.AIC_CLAUDE_FULL) args.push("--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands");
  if (o.resume) args.push("--resume", o.resume);
  if (o.effort) args.push("--effort", o.effort);
  if (o.perm === "plan") args.push("--permission-mode", "plan");
  for (const d of o.addDirs ?? []) args.push("--add-dir", d);
  for (const d of o.pluginDirs ?? []) args.push("--plugin-dir", d);
  let perm: AgentPerm = o.perm;

  const child = track(spawn(bin, args, { cwd: o.cwd, env: subscriptionOnlyEnv(), stdio: ["pipe", "pipe", "pipe"] }));
  const send = (obj: unknown) => {
    if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(obj) + "\n");
  };

  const t0 = Date.now();
  const emit = (e: AgentEvent) => o.onEvent?.(e);
  const out = (s: string) => {
    if (!o.quiet) uiOut(s);
  };
  let sp: Spinner | undefined = o.quiet ? undefined : new Spinner("Đang làm", o.model).start();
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
  const pendingTools = new Map<string, { name: string; title: string; input?: any }>();
  /** Danh sách việc của lượt (TaskCreate/TaskUpdate hoặc TodoWrite). */
  const tasks: { id: string; content: string; activeForm?: string; status: string }[] = [];
  let pendingCreate = false;
  /** Vừa tạo xong loạt việc: hiện danh sách một lần trước thao tác/chữ tiếp theo. */
  const flushCreated = () => {
    if (!pendingCreate) return;
    pendingCreate = false;
    stopSpin();
    showTodos(tasks);
  };
  const showTodos = (list: any[]) => {
    if (Array.isArray(list))
      emit({ type: "todos", items: list.filter((t) => t?.status !== "deleted").map((t) => ({ content: String(t?.content ?? ""), status: String(t?.status ?? "pending"), activeForm: t?.activeForm })) });
    const body = renderTodos(list);
    if (body) out(`${c.green("●")} ${c.bold("Danh sách việc")}\n${body}\n`);
  };
  /** Claude ở chế độ plan ghi kế hoạch vào ~/.claude/plans: không hiện như một thao tác. */
  const isPlanFile = (b: any) => (b.name === "Write" || b.name === "Edit") && /\/\.claude\/plans\//.test(String(b.input?.file_path ?? ""));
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
    emit({ type: "status", status: label });
    if (!sp && !o.quiet) sp = new Spinner(label, o.model).start();
  };
  const stopSpin = () => {
    sp?.clear();
    sp = undefined;
  };
  let textOpen = false;
  const endText = () => {
    if (textOpen) emit({ type: "text-end" });
    textOpen = false;
    if (md) {
      md.end();
      md = undefined;
    }
  };
  const pushText = (d: string) => {
    flushCreated();
    if (!textOpen) {
      stopSpin();
      group = null;
      textOpen = true;
      if (!o.quiet) md = new MarkdownStream("  ", "●" + " ");
    }
    md?.push(d);
    emit({ type: "text", delta: d });
    msgText += d;
  };

  const allow = (id: string, input: any) =>
    send({ type: "control_response", response: { subtype: "success", request_id: id, response: { behavior: "allow", updatedInput: input } } });
  const deny = (id: string, message: string) =>
    send({ type: "control_response", response: { subtype: "success", request_id: id, response: { behavior: "deny", message } } });

  const handlePermission = async (id: string, req: any) => {
    const tool: string = req.tool_name;
    const input = req.input ?? {};
    if (TASK_TOOLS.has(tool) && tool !== "ExitPlanMode") return allow(id, input);
    if (tool === "ExitPlanMode") {
      stopSpin();
      endText();
      group = null;
      const v = o.approvePlan ? await o.approvePlan(String(input.plan ?? "")) : "ask";
      if (v === "no") deny(id, "Người dùng chưa duyệt kế hoạch. Giữ chế độ lập kế hoạch: hỏi người dùng muốn sửa gì rồi trình lại.");
      else {
        perm = v;
        allow(id, input);
        // "default" (không phải acceptEdits) để claude vẫn hỏi aic trước mỗi lần sửa: aic tự cho phép theo quyền và sao lưu file cho /rewind
        send({ type: "control_request", request_id: "mode-" + id, request: { subtype: "set_permission_mode", mode: "default" } });
      }
      spin();
      return;
    }
    const rule = checkRules(o.rules, tool, input, o.cwd);
    if (rule === "deny") {
      stopSpin();
      endText();
      group = null;
      deny(id, "Bị luật deny của aic chặn (người dùng xem/sửa bằng /permissions trong aic). Đừng thử cách khác để làm đúng việc đó; báo người dùng.");
      spin();
      return;
    }
    let decision: Decision;
    if (rule === "allow" || o.alwaysAllow.has(tool) || (perm === "edit" && EDIT_TOOLS.has(tool))) decision = "once";
    else {
      stopSpin();
      endText();
      group = null;
      decision = await o.ask(tool, input);
    }
    if (decision === "always") o.alwaysAllow.add(tool);
    if (decision === "deny") deny(id, "Người dùng không cho phép thao tác này. Hãy dừng lại và hỏi người dùng muốn làm thế nào.");
    else {
      if (EDIT_TOOLS.has(tool)) {
        const p = input.file_path ?? input.notebook_path;
        if (typeof p === "string" && !/\/\.claude\/plans\//.test(p)) o.onBeforeEdit?.(p.startsWith("/") ? p : o.cwd + "/" + p);
      }
      allow(id, input);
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
          if (b.type === "tool_use" && (TASK_TOOLS.has(b.name) || isPlanFile(b))) {
            endText();
            stopSpin();
            group = null;
            if (b.name !== "TaskCreate") flushCreated();
            pendingTools.set(b.id, { name: isPlanFile(b) ? "PlanFile" : b.name, title: b.name, input: b.input });
            if (b.name === "TodoWrite") showTodos(b.input?.todos);
            else if (b.name === "TaskUpdate") {
              const t = tasks.find((x) => x.id === String(b.input?.taskId ?? ""));
              if (t && b.input?.status) {
                t.status = String(b.input.status);
                if (b.input?.subject) t.content = String(b.input.subject);
                showTodos(tasks);
              }
            }
            spin();
          } else if (b.type === "tool_use") {
            flushCreated();
            endText();
            stopSpin();
            tools++;
            const title = toolTitle(b.name, b.input, o.cwd);
            pendingTools.set(b.id, { name: b.name, title });
            emit({ type: "tool", id: b.id, name: b.name, title: stripAnsi(title), state: "start", input: b.input });
            const kind = GROUPABLE[b.name];
            if (kind && ttyOut && !o.quiet) {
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
            if (t && (TASK_TOOLS.has(t.name) || t.name === "PlanFile")) {
              if (t.name === "TaskCreate" && !b.is_error) {
                const m = plainText(b.content).match(/#?(\d+)/);
                tasks.push({ id: m?.[1] ?? String(tasks.length + 1), content: String(t.input?.subject ?? ""), activeForm: t.input?.activeForm, status: "pending" });
                pendingCreate = true;
              }
              pendingTools.delete(b.tool_use_id);
              spin();
              continue;
            }
            const body = plainText(b.content).trim();
            emit({ type: "tool", id: b.tool_use_id, name: t?.name ?? "Tool", title: stripAnsi(t?.title ?? "Tool"), state: b.is_error ? "error" : "done", output: body.length > 20000 ? body.slice(0, 20000) + "\n…" : body });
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
  const blocks = o.images?.length ? imageBlocks(o.images) : [];
  send({
    type: "user",
    message: { role: "user", content: blocks.length ? [...blocks, { type: "text", text: o.prompt }] : o.prompt },
    parent_tool_use_id: null,
    session_id: "",
  });

  const code: number | null = await new Promise((resolve) => {
    child.on("close", (c) => resolve(c));
    child.on("error", (e) => {
      stderr += e.message;
      resolve(1);
    });
  });
  o.signal?.removeEventListener("abort", onAbort);
  if (buf.trim()) handle(buf);
  flushCreated();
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
  return { text: finalText, sessionId, usage, apiMs, wallMs, tools, log, perm };
}
