#!/usr/bin/env node
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { allPresets, BUILTIN_PRESETS, loadConfig, saveConfig, type Config, type OrchPreset } from "./config.js";
import { readLine, type Suggestion } from "./lineinput.js";
import { emitKeypressEvents } from "node:readline";
import { spawn } from "node:child_process";
import { banner, shortPath, VERSION } from "./banner.js";
import { expandMentions, listFiles } from "./files.js";
import { listSessions, newSession, saveSession, timeAgo, type Session } from "./session.js";
import * as rlp from "node:readline/promises";
import { runOrchestrated, type Phase } from "./orchestrator.js";
import { MarkdownStream, renderMarkdown } from "./markdown.js";
import { Spinner } from "./spinner.js";
import { Tracer } from "./trace.js";
import { Registry, formatRef, type ModelRef } from "./providers/registry.js";
import type { ChatMessage, ChatRequest, ChatResult } from "./providers/types.js";
import { pick } from "./picker.js";
import { c, cols, fmtNum, fmtSec, out } from "./ui.js";
import { UsageTracker } from "./usage.js";
import { runAgentTurn, toolPreview, toolTitle, type Decision } from "./agent.js";
import { runInstaller, updateNotice } from "./update.js";

const SYSTEM_PROMPT = "Bạn là trợ lý lập trình trong terminal. Trả lời ngắn gọn, chính xác, dùng markdown khi cần.";

/** Danh sách lệnh: dùng cho /help và gợi ý khi gõ. */
const COMMANDS: { name: string; args?: string; desc: string }[] = [
  { name: "/help", desc: "Xem trợ giúp" },
  { name: "/model", args: "[provider:model]", desc: "Chọn model chat" },
  { name: "/orchestrator", desc: "Chọn hoặc tạo cấu hình orchestrator (preset)" },
  { name: "/orch", args: "<nhiệm vụ>", desc: "Chạy 1 nhiệm vụ bằng orchestrator" },
  { name: "/planner", args: "[provider:model]", desc: "Chọn model lập kế hoạch (mạnh)" },
  { name: "/executor", args: "[provider:model]", desc: "Chọn model thực thi (rẻ hơn)" },
  { name: "/mode", args: "[chat|orch|agent]", desc: "Chat thường, orchestrator hay agent" },
  { name: "/permissions", args: "[ask|edit]", desc: "Quyền agent: chỉ đọc (hỏi khi sửa) hay tự sửa file" },
  { name: "/review", args: "on|off", desc: "Planner duyệt lại câu trả lời cuối" },
  { name: "/steps", args: "<số>", desc: "Số bước tối đa planner được chia" },
  { name: "/notes", args: "<chỉ dẫn>", desc: "Chỉ dẫn thêm cho planner (trống để xoá)" },
  { name: "/models", args: "[claude|agy]", desc: "Liệt kê model" },
  { name: "/status", desc: "Xem cấu hình hiện tại" },
  { name: "/usage", desc: "Token đã dùng theo từng model" },
  { name: "/trace", desc: "Thời gian từng giai đoạn của lượt vừa rồi (tìm chỗ chậm)" },
  { name: "/verbose", args: "on|off", desc: "Hiện cả kết quả từng bước của orchestrator" },
  { name: "/resume", desc: "Mở lại một phiên trò chuyện đã lưu" },
  { name: "/compact", desc: "Tóm tắt hội thoại để giảm ngữ cảnh" },
  { name: "/context", desc: "Ngữ cảnh đang dùng bao nhiêu token" },
  { name: "/cost", desc: "Token đã dùng theo từng model (như /usage)" },
  { name: "/clear", desc: "Bắt đầu hội thoại mới" },
  { name: "/update", desc: "Cập nhật aic lên bản mới nhất" },
  { name: "/exit", desc: "Thoát" },
];

const HELP =
  "Lệnh (gõ / để thấy gợi ý, Tab để điền):\n" +
  COMMANDS.map((c) => `  ${(c.name + (c.args ? " " + c.args : "")).padEnd(34)} ${c.desc}`).join("\n") +
  `
Phím tắt: Esc hoặc Ctrl+C khi đang trả lời = dừng · Ctrl+C khi đang gõ = xoá dòng, 2 lần ở dòng trống = thoát
  Shift+Tab = đổi chế độ: chat → orchestrator → agent (hỏi khi sửa) → agent (tự sửa file) · ↑/↓ = lịch sử · \ rồi Enter = xuống dòng
  @đường/dẫn = đính kèm file · !lệnh = chạy lệnh shell, kết quả đưa vào ngữ cảnh
Chế độ agent: Claude đọc file, sửa code, chạy lệnh trong thư mục hiện tại; sửa file/chạy lệnh đều hỏi bạn trước.
Lựa chọn được lưu vào ~/.ai-centralize/config.json.
Tên model không có tiền tố sẽ được đoán (claude-*, opus/sonnet/haiku → claude; gemini-* → agy).`;

class App {
  cfg: Config = loadConfig();
  registry = new Registry();
  usage = new UsageTracker();
  history: ChatMessage[] = [];
  abort?: AbortController;
  session: Session = newSession(process.cwd());
  /** Kết quả lệnh ! chờ gửi kèm câu hỏi tiếp theo. */
  pending: string[] = [];

  /** Gộp câu hỏi với file @ và kết quả lệnh !; in dòng báo file đã đính kèm. */
  prepare(input: string): string {
    const { text, attached } = expandMentions(input);
    for (const a of attached)
      out(c.gray(`  ⎿ Đính kèm ${a.path} (${a.lines} dòng${a.truncated ? ", đã cắt bớt" : ""})\n`));
    let full = text;
    if (this.pending.length) {
      full = `Kết quả lệnh tôi vừa chạy:\n${this.pending.join("\n\n")}\n\n${text}`;
      this.pending = [];
    }
    return full;
  }

  save(): void {
    this.session.history = this.history;
    saveSession(this.session);
  }

  /** Ước lượng token của ngữ cảnh hiện tại (~4 ký tự/token). */
  contextTokens(): number {
    return Math.ceil(this.history.reduce((a, m) => a + m.content.length, 0) / 4);
  }

  statusLine(): string {
    const mode =
      this.cfg.mode === "chat"
        ? `${c.orange("⏵")} chat · ${this.cfg.model}`
        : this.cfg.mode === "orchestrator"
          ? `${c.orange("⏵⏵")} orchestrator${this.cfg.preset ? " " + this.cfg.preset : ""} · ${this.cfg.planner} → ${this.cfg.executor}`
          : this.cfg.agentPerm === "edit"
            ? `${c.magenta("⏵⏵⏵")} agent · ${c.magenta("tự sửa file")} · ${this.agentModel()}`
            : `${c.cyan("⏵⏵⏵")} agent · ${c.cyan("hỏi trước khi sửa")} · ${this.agentModel()}`;
    const ctx = this.history.length ? ` · ngữ cảnh ~${fmtNum(this.contextTokens())} token` : "";
    return `  ${mode}${c.gray(ctx + " · shift+tab đổi chế độ · / lệnh · @ file · ! shell")}`;
  }

  /** Shift+Tab: chat → orchestrator → agent (hỏi) → agent (tự sửa file) → chat. */
  cycleMode(): void {
    if (this.cfg.mode === "chat") this.cfg.mode = "orchestrator";
    else if (this.cfg.mode === "orchestrator") {
      this.cfg.mode = "agent";
      this.cfg.agentPerm = "ask";
    } else if (this.cfg.agentPerm === "ask") this.cfg.agentPerm = "edit";
    else {
      this.cfg.mode = "chat";
      this.cfg.agentPerm = "ask";
    }
    saveConfig(this.cfg);
  }

  /** Model cho agent: model chat nếu là Claude, không thì claude:sonnet (agy chưa hỗ trợ xin phép từng thao tác). */
  agentModel(): string {
    return this.cfg.model.startsWith("claude:") ? this.cfg.model : "claude:sonnet";
  }

  agentAllow = new Set<string>();
  keysPaused = false;

  /** Hộp xin phép kiểu Claude Code. */
  async askPermission(tool: string, input: any): Promise<Decision> {
    if (!stdin.isTTY) {
      out(c.yellow(`  ⎿ Từ chối ${tool}: không có terminal để hỏi\n`));
      return "deny";
    }
    const w = Math.min(cols() - 2, 100);
    out(c.orange("╭" + "─".repeat(w - 2)) + "\n");
    out(c.orange("│ ") + c.bold(tool === "Bash" ? "Chạy lệnh" : tool === "Write" ? "Tạo/ghi file" : tool === "Edit" ? "Sửa file" : tool) + "  " + toolTitle(tool, input, process.cwd()) + "\n");
    for (const l of toolPreview(tool, input)) out(c.orange("│ ") + "  " + l + "\n");
    out(c.orange("╰" + "─".repeat(w - 2)) + "\n");
    this.keysPaused = true;
    try {
      const v = await pick(
        "Cho phép?",
        [
          { label: "Có", value: "once", hint: "chỉ lần này" },
          { label: `Có, không hỏi lại ${tool} trong phiên này`, value: "always", hint: "" },
          { label: "Không, bảo Claude làm cách khác", value: "deny", hint: "Esc" },
        ],
        "once",
        { allowCustom: false },
      );
      return (v as Decision | undefined) ?? "deny";
    } finally {
      this.keysPaused = false;
      // pick() trả terminal về chế độ cũ; bật lại raw để Esc vẫn dừng được
      stdin.setRawMode(true);
      stdin.resume();
    }
  }

  async agent(input: string): Promise<void> {
    const prompt = this.prepare(input);
    const model = this.agentModel();
    if (!this.cfg.model.startsWith("claude:") && !this.warnedAgentModel) {
      this.warnedAgentModel = true;
      out(c.yellow(`  ⎿ Agent dùng Claude (${model}): agy chưa hỗ trợ hỏi phép từng thao tác.\n`));
    }
    this.tracer.begin();
    const res = await runAgentTurn({
      model: model.replace(/^claude:/, ""),
      prompt,
      cwd: process.cwd(),
      perm: this.cfg.agentPerm,
      resume: this.session.agentSessionId,
      alwaysAllow: this.agentAllow,
      signal: this.abort?.signal,
      ask: (t, i) => this.askPermission(t, i),
    });
    this.usage.add(model, res.usage);
    this.tracer.add({
      phase: "Agent",
      model,
      wallMs: res.wallMs,
      apiMs: res.apiMs,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      chars: res.text.length,
    });
    if (res.sessionId) this.session.agentSessionId = res.sessionId;
    this.history.push({ role: "user", content: prompt }, { role: "assistant", content: res.text });
    this.save();
  }
  warnedAgentModel = false;

  /** !lệnh: chạy trong thư mục hiện tại, hiện kết quả, đưa vào ngữ cảnh lượt sau. */
  runShell(cmd: string): Promise<void> {
    return new Promise((resolve) => {
      out(`${c.magenta("!")} ${c.bold(cmd)}\n`);
      const child = spawn(process.env.SHELL || "/bin/sh", ["-c", cmd], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      const onData = (d: Buffer) => {
        const t = d.toString();
        buf += t;
        out(c.gray(t.replace(/^(?=.)/gm, "  ")));
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("close", (code) => {
        out(c.gray(`  ⎿ thoát mã ${code}\n`));
        const clipped = buf.length > 20000 ? buf.slice(0, 20000) + "\n…(đã cắt bớt)" : buf;
        this.pending.push(`$ ${cmd}\n${clipped}\n(thoát mã ${code})`);
        resolve();
      });
      child.on("error", (e) => {
        out(c.red(`  ⎿ lỗi: ${e.message}\n`));
        resolve();
      });
    });
  }

  async resumeMenu(): Promise<string> {
    const list = listSessions().slice(0, 50);
    if (!list.length) return "Chưa có phiên nào được lưu.";
    const here = process.cwd();
    const v = await pick(
      "Mở lại phiên",
      list.map((s) => ({
        label: s.title || "(không tên)",
        value: s.id,
        hint: `${timeAgo(s.updated)} · ${s.history.length} tin${s.cwd !== here ? " · " + shortPath(s.cwd) : ""}`,
      })),
      undefined,
      { allowCustom: false },
    );
    if (!v) return "Giữ nguyên.";
    return this.loadSession(list.find((s) => s.id === v)!);
  }

  loadSession(s: Session): string {
    this.session = s;
    this.history = s.history;
    const last = [...s.history].reverse().find((m) => m.role === "assistant");
    if (last) {
      out(c.gray(`  Câu trả lời cuối của phiên:\n`));
      renderMarkdown(last.content.length > 3000 ? last.content.slice(0, 3000) + "\n…" : last.content, "  ");
    }
    return `Đã mở lại phiên "${s.title}" (${s.history.length} tin).`;
  }

  async compact(): Promise<string> {
    if (this.history.length < 2) return "Hội thoại còn ngắn, chưa cần tóm tắt.";
    const r = this.ref(this.cfg.model);
    const before = this.contextTokens();
    this.tracer.begin();
    const res = await this.runModel({ kind: "step", label: "Tóm tắt hội thoại", final: false }, r, {
      model: r.model,
      system: "Tóm tắt cuộc trò chuyện để tiếp tục làm việc: mục tiêu, quyết định, code/file quan trọng, việc còn dở. Ngắn gọn, giữ chi tiết kỹ thuật.",
      messages: [{ role: "user", content: this.history.map((m) => `${m.role}: ${m.content}`).join("\n\n") }],
      signal: this.abort?.signal,
    });
    this.history = [
      { role: "user", content: `Tóm tắt cuộc trò chuyện trước:\n${res.text}` },
      { role: "assistant", content: "Đã nắm nội dung, tiếp tục nhé." },
    ];
    this.save();
    return `Đã tóm tắt: ngữ cảnh ~${fmtNum(before)} → ~${fmtNum(this.contextTokens())} token.`;
  }

  contextReport(): string {
    const t = this.contextTokens();
    const limit = 200_000;
    const pct = Math.min(1, t / limit);
    const bar = "█".repeat(Math.round(pct * 30)).padEnd(30, "░");
    return `Ngữ cảnh: ${c.orange(bar)} ~${fmtNum(t)} token (${this.history.length} tin)\n` +
      c.gray(`  Mỗi lượt gửi lại toàn bộ ngữ cảnh. agy còn tự nạp thêm ~20k token. Gõ /compact để tóm tắt.`);
  }
  modelCache: string[] = [];
  tracer = new Tracer();

  /**
   * Gọi model với hiển thị kiểu Claude Code:
   * spinner + thời gian khi chờ; lượt "final" (hoặc khi /verbose on) hiện chữ theo luồng có định dạng markdown.
   */
  async runModel(phase: Phase, ref: ModelRef, req: ChatRequest): Promise<ChatResult> {
    const model = formatRef(ref);
    const show = phase.final || this.cfg.verbose;
    const sp = new Spinner(phase.kind === "step" || phase.kind === "synth" || phase.kind === "review" ? phase.label : phase.label, model).start();
    const t0 = Date.now();
    let first: number | undefined;
    let chars = 0;
    let md: MarkdownStream | undefined;
    const onText = (d: string) => {
      if (first === undefined) first = Date.now() - t0;
      chars += d.length;
      if (show) {
        if (!md) {
          sp.clear();
          out(`${c.orange("⏺")} ${c.bold(phase.label)} ${c.gray(`(${model})`)}\n`);
          md = new MarkdownStream("  ");
        }
        md.push(d);
      } else sp.set(`${fmtNum(chars)} ký tự`);
    };
    let res: ChatResult;
    try {
      res = await ref.provider.chat({ ...req, onText, onStatus: (st) => sp.set(st) });
    } catch (e) {
      md?.end();
      sp.fail(`${phase.label} lỗi`, `${model} · ${fmtSec(Date.now() - t0)}`);
      throw e;
    }
    const wall = Date.now() - t0;
    this.usage.add(model, res.usage);
    this.tracer.add({
      phase: phase.label.length > 40 ? phase.label.slice(0, 39) + "…" : phase.label,
      model,
      wallMs: wall,
      firstTokenMs: first,
      apiMs: res.apiMs,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      chars,
    });
    const info = `${model} · ${fmtSec(wall)} · in ${fmtNum(res.usage.inputTokens)} · out ${fmtNum(res.usage.outputTokens)}`;
    if (md) {
      md.end();
      out(c.gray(`  ⎿ ${info}`) + "\n");
    } else if (show && res.text) {
      // provider không stream: hiện cả khối
      sp.clear();
      out(`${c.orange("⏺")} ${c.bold(phase.label)} ${c.gray(`(${model})`)}\n`);
      renderMarkdown(res.text, "  ");
      out(c.gray(`  ⎿ ${info}`) + "\n");
    } else sp.succeed(phase.label, info);
    return res;
  }

  /** Tải sẵn danh sách model để gợi ý khi gõ. */
  warmModels(): void {
    this.registry.allModels().then((m) => (this.modelCache = m)).catch(() => {});
  }

  /** Gợi ý cho dòng đang gõ. */
  suggest(line: string): Suggestion[] {
    const at = line.match(/(^|\s)@([^\s]*)$/);
    if (at) {
      const q = at[2]!.toLowerCase();
      const head = line.slice(0, line.length - at[2]!.length - 1);
      return listFiles()
        .filter((f) => f.toLowerCase().includes(q))
        .sort((a, b) => (a.toLowerCase().startsWith(q) ? 0 : 1) - (b.toLowerCase().startsWith(q) ? 0 : 1) || a.length - b.length)
        .slice(0, 30)
        .map((f) => ({ value: `${head}@${f}${f.endsWith("/") ? "" : " "}`, label: "@" + f, desc: f.endsWith("/") ? "thư mục" : "" }));
    }
    if (!line.startsWith("/")) return [];
    const sp = line.indexOf(" ");
    if (sp < 0) {
      const q = line.toLowerCase();
      return COMMANDS.filter((c) => c.name.startsWith(q)).map((c) => ({
        value: c.name + (c.args ? " " : ""),
        label: c.name + (c.args ? " " + c.args : ""),
        desc: c.desc,
      }));
    }
    const cmd = line.slice(0, sp);
    const arg = line.slice(sp + 1).toLowerCase();
    const opts = (vals: [string, string?][]) =>
      vals
        .filter(([v]) => v.toLowerCase().includes(arg))
        .map(([v, d]) => ({ value: `${cmd} ${v}`, label: v, desc: d }));
    switch (cmd) {
      case "/model":
      case "/planner":
      case "/executor": {
        const cur = this.cfg[cmd.slice(1) as "model" | "planner" | "executor"];
        return opts(this.modelCache.map((m) => [m, m === cur ? "đang dùng" : undefined]));
      }
      case "/mode":
        return opts([["chat", "chat thường"], ["orch", "orchestrator"], ["agent", "đọc/sửa file, chạy lệnh"]]);
      case "/permissions":
        return opts([["ask", "hỏi trước khi sửa"], ["edit", "tự sửa file, chạy lệnh vẫn hỏi"]]);
      case "/review":
      case "/verbose":
        return opts([["on", "bật"], ["off", "tắt"]]);
      case "/models":
        return opts([["claude", "Claude Code"], ["agy", "Antigravity"]]);
      case "/orchestrator":
        return opts(Object.entries(allPresets(this.cfg)).map(([n, p]) => [n, `${p.planner} → ${p.executor}`]));
      default:
        return [];
    }
  }

  ref(spec: string): ModelRef {
    return this.registry.resolve(spec);
  }

  status(): string {
    const prov = this.registry.providers
      .map((p) => `  ${p.displayName}: ${p.isConfigured() ? c.green("đã cấu hình") : c.yellow("chưa cấu hình, " + p.authHint())}`)
      .join("\n");
    return [
      `Chế độ:   ${c.bold(this.cfg.mode)}`,
      `Chat:     ${this.cfg.model}`,
      `Agent:    ${this.agentModel()} · ${this.cfg.agentPerm === "edit" ? "tự sửa file" : "hỏi trước khi sửa"}`,
      `Orchestrator${this.cfg.preset ? ` (preset ${c.bold(this.cfg.preset)})` : ""}:`,
      `  Planner:  ${this.cfg.planner}`,
      `  Executor: ${this.cfg.executor}`,
      `  Review:   ${this.cfg.review ? "bật" : "tắt"} · tối đa ${this.cfg.maxSteps} bước` +
        (this.cfg.plannerNotes ? `\n  Chỉ dẫn:  ${this.cfg.plannerNotes}` : ""),
      `Nền tảng:\n${prov}`,
    ].join("\n");
  }

  async chooseModel(key: "model" | "planner" | "executor", spec: string): Promise<string> {
    if (!spec) {
      const labels = { model: "Model chat", planner: "Planner (lập kế hoạch)", executor: "Executor (thực thi)" };
      out(c.dim("Đang lấy danh sách model…\n"));
      const items = await this.registry.allModels();
      if (!stdin.isTTY) {
        return items.map((m) => `  ${m}`).join("\n") + c.yellow(`\nGõ /${key} <provider:model> để chọn.`);
      }
      if (!items.includes(this.cfg[key])) items.unshift(this.cfg[key]);
      const chosen = await pick(labels[key], items, this.cfg[key]);
      if (!chosen) return "Giữ nguyên " + this.cfg[key];
      spec = chosen;
    }
    return this.setModel(key, spec);
  }

  setModel(key: "model" | "planner" | "executor", spec: string): string {
    const r = this.ref(spec);
    this.cfg[key] = formatRef(r);
    if (key !== "model") this.cfg.preset = undefined; // đã chỉnh tay, không còn khớp preset
    saveConfig(this.cfg);
    const warn = r.provider.isConfigured() ? "" : c.yellow(` (chưa cấu hình: ${r.provider.authHint()})`);
    return `${key} → ${this.cfg[key]}${warn}`;
  }

  async listModels(filter?: string): Promise<void> {
    for (const p of this.registry.providers) {
      if (filter && p.id !== (filter === "gemini" ? "agy" : filter)) continue;
      out(c.bold(`${p.displayName} (${p.id}:)\n`));
      if (!p.isConfigured()) {
        out(c.yellow(`  chưa cấu hình: ${p.authHint()}\n  gợi ý: ${p.suggestedModels.join(", ")}\n`));
        continue;
      }
      try {
        const ids = await p.listModels();
        out(ids.map((m) => `  ${p.id}:${m}`).join("\n") + "\n");
      } catch (e) {
        out(c.red(`  lỗi khi lấy danh sách: ${(e as Error).message}\n`));
      }
    }
  }

  async chat(input: string): Promise<void> {
    const r = this.ref(this.cfg.model);
    this.history.push({ role: "user", content: this.prepare(input) });
    this.tracer.begin();
    try {
      const res = await this.runModel({ kind: "step", label: "Trả lời", final: true }, r, {
        model: r.model,
        system: SYSTEM_PROMPT,
        messages: this.history,
        signal: this.abort?.signal,
      });
      this.history.push({ role: "assistant", content: res.text });
      this.save();
    } catch (e) {
      this.history.pop(); // bỏ câu hỏi lỗi để lịch sử luân phiên user/assistant
      throw e;
    }
  }

  async orchestrate(task: string): Promise<void> {
    task = this.prepare(task);
    const planner = this.ref(this.cfg.planner);
    const executor = this.ref(this.cfg.executor);
    const before = this.history.slice();
    this.tracer.begin();
    const res = await runOrchestrated(task, before, {
      planner,
      executor,
      run: (phase, ref, req) => this.runModel(phase, ref, req),
      review: this.cfg.review,
      maxSteps: this.cfg.maxSteps,
      plannerNotes: this.cfg.plannerNotes,
      signal: this.abort?.signal,
      onPlan: (plan) => {
        if (plan.goal) out(c.gray(`  ⎿ Mục tiêu: ${plan.goal}\n`));
        for (const s of plan.steps) out(c.gray(`    ${s.id}. ${s.title}\n`));
      },
    });
    if (res.review === "ok") out(`${c.green("⏺")} Planner duyệt: câu trả lời đạt yêu cầu\n`);
    else if (res.review === "edited") {
      out(`${c.orange("⏺")} ${c.bold("Planner đã chỉnh lại câu trả lời")}\n`);
      renderMarkdown(res.answer, "  ");
    }
    this.history.push({ role: "user", content: task }, { role: "assistant", content: res.answer });
    this.save();
    out(c.gray(`\n  Tổng ${fmtSec(this.tracer.totalMs())} · gõ /trace để xem từng giai đoạn\n`));
  }

  applyPreset(name: string): string {
    const p = allPresets(this.cfg)[name];
    if (!p) return c.yellow(`Không có preset "${name}". Gõ /orchestrator để xem.`);
    this.cfg.planner = formatRef(this.ref(p.planner));
    this.cfg.executor = formatRef(this.ref(p.executor));
    this.cfg.review = p.review;
    this.cfg.maxSteps = p.maxSteps;
    this.cfg.plannerNotes = p.plannerNotes;
    this.cfg.preset = name;
    this.cfg.mode = "orchestrator";
    saveConfig(this.cfg);
    return `Orchestrator → ${c.bold(name)}: ${this.cfg.planner} lập kế hoạch → ${this.cfg.executor} thực thi` +
      `${p.review ? ", có duyệt lại" : ""}. Đã chuyển sang chế độ orchestrator.`;
  }

  /** Hỏi một dòng chữ (dùng trong trình tạo preset). */
  async ask(q: string, def = ""): Promise<string> {
    const rl = rlp.createInterface({ input: stdin, output: stdout, terminal: true });
    try {
      const a = (await rl.question(`${q}${def ? c.dim(` (${def})`) : ""}: `)).trim();
      return a || def;
    } finally {
      rl.close();
    }
  }

  /** Trình tạo/sửa preset: chọn planner, executor, review, số bước, chỉ dẫn, tên. */
  async presetWizard(base?: { name: string; p: OrchPreset }): Promise<string> {
    out(c.bold(base ? `Sửa preset ${base.name}\n` : "Tạo preset orchestrator mới\n"));
    const models = await this.registry.allModels();
    const planner = await pick("1/5 Planner (model mạnh, lập kế hoạch)", models, base?.p.planner ?? this.cfg.planner);
    if (!planner) return "Đã huỷ.";
    const executor = await pick("2/5 Executor (model rẻ, làm từng bước)", models, base?.p.executor ?? this.cfg.executor);
    if (!executor) return "Đã huỷ.";
    const review = await pick(
      "3/5 Planner duyệt lại câu trả lời cuối?",
      [
        { label: "Không", value: "off", hint: "tiết kiệm hơn" },
        { label: "Có", value: "on", hint: "tốn thêm 1 lượt model mạnh" },
      ],
      (base?.p.review ?? this.cfg.review) ? "on" : "off",
      { allowCustom: false },
    );
    if (!review) return "Đã huỷ.";
    const steps = await pick(
      "4/5 Số bước tối đa",
      ["1", "2", "3", "4", "6", "8", "10"].map((n) => ({ label: n, value: n })),
      String(base?.p.maxSteps ?? this.cfg.maxSteps),
    );
    if (!steps) return "Đã huỷ.";
    const notes = await this.ask("5/5 Chỉ dẫn thêm cho planner (Enter để bỏ qua)", base?.p.plannerNotes ?? "");
    const name = (await this.ask("Tên preset", base?.name ?? "cua-toi")).replace(/\s+/g, "-");
    const preset: OrchPreset = {
      planner: formatRef(this.ref(planner)),
      executor: formatRef(this.ref(executor)),
      review: review === "on",
      maxSteps: Math.max(1, parseInt(steps, 10) || 6),
      plannerNotes: notes || undefined,
    };
    this.cfg.presets[name] = preset;
    saveConfig(this.cfg);
    return this.applyPreset(name);
  }

  /** Menu orchestrator: chọn preset, tạo mới, sửa, xoá. */
  async orchestratorMenu(arg: string): Promise<string> {
    const presets = allPresets(this.cfg);
    if (arg) return this.applyPreset(arg);
    if (!stdin.isTTY) {
      return Object.entries(presets)
        .map(([n, p]) => `  ${n.padEnd(14)} ${p.planner} → ${p.executor}${p.review ? " (duyệt lại)" : ""}`)
        .join("\n") + c.yellow("\nGõ /orchestrator <tên> để dùng.");
    }
    const items = [
      ...Object.entries(presets).map(([n, p]) => ({
        label: n + (this.cfg.presets[n] ? "" : c.dim(" (có sẵn)")),
        value: "use:" + n,
        hint: `${p.planner} → ${p.executor}${p.review ? " · duyệt lại" : ""} · ${p.maxSteps} bước`,
      })),
      { label: "+ Tạo preset mới", value: "new", hint: "chọn planner, executor, review…" },
      ...(this.cfg.preset
        ? [{ label: `✎ Sửa preset ${this.cfg.preset}`, value: "edit", hint: "" }]
        : [{ label: "✎ Lưu cấu hình hiện tại thành preset", value: "edit", hint: `${this.cfg.planner} → ${this.cfg.executor}` }]),
      ...Object.keys(this.cfg.presets).map((n) => ({ label: `✕ Xoá ${n}`, value: "del:" + n, hint: "" })),
    ];
    const cur = this.cfg.preset ? "use:" + this.cfg.preset : undefined;
    const v = await pick("Orchestrator", items, cur, { allowCustom: false });
    if (!v) return "Giữ nguyên.";
    if (v.startsWith("use:")) return this.applyPreset(v.slice(4));
    if (v === "new") return this.presetWizard();
    if (v === "edit") {
      const name = this.cfg.preset ?? "cua-toi";
      const p = presets[name] ?? {
        planner: this.cfg.planner,
        executor: this.cfg.executor,
        review: this.cfg.review,
        maxSteps: this.cfg.maxSteps,
        plannerNotes: this.cfg.plannerNotes,
      };
      return this.presetWizard({ name, p });
    }
    if (v.startsWith("del:")) {
      const n = v.slice(4);
      delete this.cfg.presets[n];
      if (this.cfg.preset === n) this.cfg.preset = undefined;
      saveConfig(this.cfg);
      return `Đã xoá preset ${n}` + (BUILTIN_PRESETS[n] ? " (preset có sẵn cùng tên vẫn còn)" : "");
    }
    return "";
  }

  async handleCommand(line: string): Promise<boolean> {
    const [cmd, ...rest] = line.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    switch (cmd) {
      case "help":
      case "h":
        out(HELP + "\n");
        break;
      case "models":
        await this.listModels(arg || undefined);
        break;
      case "model":
      case "planner":
      case "executor":
        out((await this.chooseModel(cmd, arg)) + "\n");
        break;
      case "orchestrator":
      case "o":
        out((await this.orchestratorMenu(arg)) + "\n");
        break;
      case "steps": {
        const n = parseInt(arg, 10);
        if (n > 0) {
          this.cfg.maxSteps = n;
          this.cfg.preset = undefined;
          saveConfig(this.cfg);
          out(`Số bước tối đa → ${n}\n`);
        } else out(c.yellow("Dùng /steps <số>, ví dụ /steps 4\n"));
        break;
      }
      case "notes":
        this.cfg.plannerNotes = arg || undefined;
        this.cfg.preset = undefined;
        saveConfig(this.cfg);
        out(arg ? `Chỉ dẫn cho planner → ${arg}\n` : "Đã xoá chỉ dẫn cho planner.\n");
        break;
      case "mode":
        if (!arg && stdin.isTTY) {
          const m = await pick(
            "Chế độ",
            [
              { label: "chat", value: "chat", hint: `1 model: ${this.cfg.model}` },
              { label: "orchestrator", value: "orch", hint: `${this.cfg.planner} → ${this.cfg.executor}` },
              { label: "agent", value: "agent", hint: `đọc/sửa file, chạy lệnh (có hỏi) · ${this.agentModel()}` },
            ],
            this.cfg.mode === "orchestrator" ? "orch" : this.cfg.mode,
            { allowCustom: false },
          );
          if (!m) break;
          rest[0] = m;
          return this.handleCommand(`/mode ${m}`);
        }
        if (arg === "chat" || arg === "orch" || arg === "orchestrator" || arg === "agent") {
          this.cfg.mode = arg === "orch" ? "orchestrator" : arg;
          saveConfig(this.cfg);
          out(`Chế độ → ${this.cfg.mode}\n`);
        } else out(c.yellow("Dùng /mode chat, /mode orch hoặc /mode agent\n"));
        break;
      case "permissions":
      case "perm": {
        let v = arg;
        if (!v && stdin.isTTY)
          v =
            (await pick(
              "Quyền agent",
              [
                { label: "Hỏi trước khi sửa", value: "ask", hint: "tự đọc/tìm file; sửa file và chạy lệnh đều hỏi" },
                { label: "Tự sửa file", value: "edit", hint: "chạy lệnh vẫn hỏi" },
              ],
              this.cfg.agentPerm,
              { allowCustom: false },
            )) ?? "";
        if (v === "ask" || v === "edit") {
          this.cfg.agentPerm = v;
          this.cfg.mode = "agent";
          saveConfig(this.cfg);
          out(`Agent → ${v === "ask" ? "hỏi trước khi sửa" : "tự sửa file"}\n`);
        }
        if (this.agentAllow.size) out(c.gray(`  Đang cho phép luôn: ${[...this.agentAllow].join(", ")} (/clear để đặt lại)\n`));
        break;
      }
      case "orch":
        if (!arg) out((await this.orchestratorMenu("")) + "\n");
        else await this.withAbort(() => this.orchestrate(arg));
        break;
      case "review":
        this.cfg.review = arg === "on";
        this.cfg.preset = undefined;
        saveConfig(this.cfg);
        out(`Review → ${this.cfg.review ? "bật" : "tắt"}\n`);
        break;
      case "status":
        out(this.status() + "\n");
        break;
      case "trace":
        out(this.tracer.report() + "\n");
        break;
      case "verbose":
        this.cfg.verbose = arg !== "off";
        saveConfig(this.cfg);
        out(`Hiện kết quả từng bước → ${this.cfg.verbose ? "bật" : "tắt"}\n`);
        break;
      case "usage":
      case "cost":
        out(this.usage.report() + "\n");
        break;
      case "clear":
        this.history = [];
        this.session = newSession(process.cwd());
        this.agentAllow.clear();
        this.tracer.begin();
        out("Đã bắt đầu hội thoại mới (phiên cũ vẫn mở lại được bằng /resume).\n");
        break;
      case "resume":
        out((await this.resumeMenu()) + "\n");
        break;
      case "compact":
        await this.withAbort(async () => { out((await this.compact()) + "\n"); });
        break;
      case "context":
        out(this.contextReport() + "\n");
        break;
      case "update":
      case "upgrade": {
        const code = runInstaller();
        out(code === 0 ? c.green("Đã cập nhật. Thoát rồi mở lại aic để dùng bản mới.\n") : c.red("Cập nhật lỗi.\n"));
        break;
      }
      case "exit":
      case "quit":
      case "q":
        return false;
      default:
        out(c.yellow(`Không rõ lệnh /${cmd}. Gõ /help.\n`));
    }
    return true;
  }

  async withAbort(fn: () => Promise<void>): Promise<void> {
    this.abort = new AbortController();
    const ac = this.abort;
    // Esc / Ctrl+C để dừng; phím khác bị bỏ qua để không lẫn vào chữ đang hiện
    const onKey = (_s: string, key: { name?: string; ctrl?: boolean } = {}) => {
      if (this.keysPaused) return;
      if (key.name === "escape" || (key.ctrl && key.name === "c")) ac.abort();
    };
    const tty = stdin.isTTY;
    if (tty) {
      emitKeypressEvents(stdin);
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("keypress", onKey);
    }
    try {
      await fn();
    } catch (e) {
      if (ac.signal.aborted) out(c.yellow("\n  ⎿ Đã dừng theo yêu cầu\n"));
      else out(c.red(`\nLỗi: ${(e as Error).message}\n`));
    } finally {
      this.abort = undefined;
      if (tty) {
        stdin.off("keypress", onKey);
        stdin.setRawMode(false);
        stdin.pause();
      }
    }
  }

  async handle(line: string): Promise<boolean> {
    if (!line) return true;
    if (line.startsWith("!")) {
      await this.runShell(line.slice(1).trim());
      return true;
    }
    if (line.startsWith("/")) {
      try {
        return await this.handleCommand(line);
      } catch (e) {
        out(c.red(`Lỗi: ${(e as Error).message}\n`));
        return true;
      }
    }
    await this.withAbort(() =>
      this.cfg.mode === "chat" ? this.chat(line) : this.cfg.mode === "agent" ? this.agent(line) : this.orchestrate(line),
    );
    return true;
  }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const app = new App();
  const args = process.argv.slice(2);

  if (args.includes("-h") || args.includes("--help")) {
    out(`Cách dùng: aic update | aic uninstall [--purge]
       aic [-c | -r] [--model M] [--planner M] [--executor M] [--mode chat|orch|agent] [-p "câu hỏi" | --orch "nhiệm vụ"]
  -c, --continue   tiếp tục phiên gần nhất trong thư mục này
  -r, --resume     chọn phiên cũ để mở lại
  --model/--planner/--executor/--mode chỉ áp dụng cho lần chạy này; dùng lệnh / trong REPL để lưu.
\n${HELP}\n`);
    return;
  }
  // aic update · aic uninstall [--purge]  (giống claude update)
  if (args[0] === "update" || args[0] === "upgrade") process.exit(runInstaller());
  if (args[0] === "uninstall") process.exit(runInstaller({ uninstall: true, purge: args.includes("--purge") }));
  if (args.includes("-v") || args.includes("--version")) {
    out(`ai-centralize ${VERSION}\n`);
    return;
  }
  // Ghi đè model cho lần chạy này (không lưu)
  for (const k of ["model", "planner", "executor"] as const) {
    const v = flag(args, `--${k}`);
    if (v) app.cfg[k] = formatRef(app.ref(v));
  }
  const modeArg = flag(args, "--mode");
  if (modeArg) app.cfg.mode = modeArg === "orch" ? "orchestrator" : (modeArg as typeof app.cfg.mode);

  // Chế độ một lần: aic -p "câu hỏi"  hoặc  aic --orch "nhiệm vụ"
  const printText = flag(args, "-p") ?? flag(args, "--print");
  const orchText = flag(args, "--orch");
  if (printText !== undefined || orchText !== undefined) {
    process.on("SIGINT", () => app.abort?.abort());
    await app.withAbort(() =>
      orchText !== undefined
        ? app.orchestrate(orchText)
        : app.cfg.mode === "agent"
          ? app.agent(printText!)
          : app.chat(printText!),
    );
    out("\n");
    return;
  }

  const cwd = process.cwd();
  const prov = app.registry.providers.map((p) => `${p.isConfigured() ? c.green("●") : c.yellow("○")} ${p.id}`).join("  ");
  out(
    banner([
      `${c.orange("✻")} ${c.bold("ai-centralize")} ${c.gray("v" + VERSION)}`,
      "",
      c.gray("  /help trợ giúp · shift+tab đổi chế độ · @ đính kèm file · ! lệnh shell"),
      "",
      c.gray(`  thư mục: ${shortPath(cwd)}`),
      c.gray(`  chat: ${app.cfg.model} · orch: ${app.cfg.planner} → ${app.cfg.executor}`),
      c.gray(`  đăng nhập: ${prov} ${c.gray("(chỉ dùng hạn mức gói, không API key)")}`),
    ]) + "\n",
  );
  const latest = updateNotice(VERSION);
  if (latest) out(c.yellow(`  ✻ Có bản mới (${latest}, đang dùng ${VERSION}) · chạy: aic update\n`));

  // -c: phiên gần nhất trong thư mục này · -r: chọn phiên
  if (args.includes("-c") || args.includes("--continue")) {
    const last = listSessions(cwd)[0];
    out((last ? app.loadSession(last) : "Chưa có phiên nào trong thư mục này.") + "\n");
  } else if ((args.includes("-r") || args.includes("--resume")) && stdin.isTTY) {
    out((await app.resumeMenu()) + "\n");
  }

  if (!stdin.isTTY) {
    // Nhập qua pipe: đọc từng dòng.
    const rl = readline.createInterface({ input: stdin, terminal: false });
    out(c.bold("> "));
    for await (const raw of rl) {
      out(raw + "\n");
      if (!(await app.handle(raw.trim()))) break;
      out(c.bold("\n> "));
    }
    rl.close();
    return;
  }

  // Terminal: ô nhập có gợi ý khi gõ (lineinput.ts).
  app.warmModels();
  const history: string[] = [];
  process.on("SIGINT", () => app.abort?.abort());
  let lastInterrupt = 0;
  let multi: string[] = [];
  while (true) {
    out("\n");
    const res = await readLine({
      prompt: multi.length ? c.gray("… ") : c.bold("> "),
      history,
      suggest: (l) => (multi.length ? [] : app.suggest(l)),
      emptyHint: multi.length ? undefined : "  gõ câu hỏi · / lệnh · @ file · ! shell · \\ rồi Enter để xuống dòng",
      status: () => app.statusLine(),
      onShiftTab: () => app.cycleMode(),
    });
    if (typeof res !== "string") {
      if (res.signal === "eof") break;
      // Ctrl+C ở dòng trống: bấm lần nữa trong 2 giây để thoát
      if (multi.length) {
        multi = [];
        continue;
      }
      if (Date.now() - lastInterrupt < 2000) break;
      lastInterrupt = Date.now();
      out(c.gray("  Bấm Ctrl+C lần nữa để thoát\n"));
      continue;
    }
    // "\" cuối dòng: viết tiếp dòng sau
    if (res.endsWith("\\")) {
      multi.push(res.slice(0, -1));
      continue;
    }
    const full = (multi.length ? [...multi, res].join("\n") : res).trim();
    multi = [];
    if (full && history[0] !== full) history.unshift(full);
    if (!(await app.handle(full))) break;
  }
  out("\n");
  process.exit(0);
}

main().catch((e) => {
  console.error(c.red(`Lỗi: ${(e as Error).message}`));
  process.exit(1);
});
