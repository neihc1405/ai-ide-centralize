#!/usr/bin/env node
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { allPresets, BUILTIN_PRESETS, loadConfig, type OrchPreset, type Style } from "./config.js";
import { readLine, type Suggestion } from "./lineinput.js";
import { emitKeypressEvents } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { banner, shortPath, VERSION } from "./banner.js";
import { listFiles } from "./files.js";
import { listSessions, moveSessions, timeAgo, wsOf, type Session } from "./session.js";
import { dirOk, slugWs, WS_KEYS, wsForDir, type Workspace } from "./workspace.js";
import { showSections } from "./viewer.js";
import { findCommand, killChildren } from "./providers/subprocess.js";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import * as rlp from "node:readline/promises";
import { renderMarkdown } from "./markdown.js";
import { Spinner } from "./spinner.js";
import { formatRef } from "./providers/registry.js";
import { pick } from "./picker.js";
import { c, clock, cols, fit, fmtNum, fmtSec, live, out, promptBar, stripAnsi, turnFooter } from "./ui.js";
import { onQuotaChange, quotaLine, quotaReport, refreshAgy } from "./quota.js";
import { formatError } from "./errors.js";
import { customStyles, newStyle } from "./styles.js";
import { notify, runCommand } from "./hooks.js";
import { dropEntry, emptyLedger, ledgerMarkdown, pinConstraint, scanConstraints, updateLedger } from "./ledger.js";
import { CONFIG_DIR, EFFORTS, type Effort, type EffortRole } from "./config.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toolPreview, toolTitle, type Decision, type PlanDecision } from "./agent.js";
import { runInstaller, updateNotice } from "./update.js";
import {
  fetchSource, findSkillDirs, installPlugin, installSkillDirs, knownMarketplaces,
  listPlugins, pluginSource, readMarketplace, removePlugin, removeSkill, scaffoldSkill, shortDesc,
  type Invocable, type MarketEntry,
} from "./extensions.js";
import { readFileSync } from "node:fs";
import { Engine } from "./engine.js";
import { TerminalView } from "./termview.js";
import { COMMANDS, EFFORT_HINT, fuzzyScore, HELP, modelHint, ROLE_NAME, SHORTCUTS } from "./commands.js";
class App extends Engine {
  view = new TerminalView(this);
  constructor() {
    super();
    this.agentInline = true;
    this.on((e) => this.view.handle(e));
  }
  /** Dòng trạng thái tuỳ chỉnh (statusLine) gần nhất. */
  customStatus = "";
  private statusAt = 0;
  refreshStatusLine(force = false): void {
    const cmd = this.cfg.statusLine;
    if (!cmd || (!force && Date.now() - this.statusAt < 5000)) return;
    this.statusAt = Date.now();
    const input = JSON.stringify({
      hook_event_name: "Status",
      session_id: this.session.id,
      cwd: process.cwd(),
      model: { id: this.modelsInUse()[0], display_name: this.modelsInUse().join(" → ") },
      workspace: { current_dir: process.cwd(), project_dir: process.cwd(), name: this.ws.name },
      mode: this.cfg.mode,
      version: VERSION,
      context_tokens: this.contextTokens(),
    });
    void runCommand(cmd, input, 2000).then((r) => {
      this.customStatus = r.stdout.split("\n").find((l) => l.trim())?.replace(/\x1b\[[0-9;]*[^m0-9;]/g, "") ?? "";
    });
  }


  /** Lưu phiên, dừng tiến trình con, nhắc cách mở lại. */
  shutdown(): void {
    this.view.closeBlock();
    killChildren();
    if (this.history.length) {
      this.save();
      const w = this.ws.name !== "default" ? ` -w ${this.ws.name}` : "";
      out(c.gray(`\n  Đã lưu phiên · mở lại: `) + c.bold(`aic -c${w}`) + "\n");
    }
  }


  /** 2 dòng dưới ô nhập: chế độ (màu) và workspace · ngữ cảnh · % hạn mức 5h/7d. */
  statusLine(): string {
    const mode =
      this.cfg.mode === "chat"
        ? c.orange(`⏵ chat · ${this.cfg.model}${this.effortTag("model", this.cfg.model)}`)
        : this.cfg.mode === "orchestrator"
          ? c.yellow(
              this.leadActive()
                ? `⏵⏵ orchestrator${this.cfg.preset ? " " + this.cfg.preset : ""} · lead ${this.leadLabel()}${this.effortTag("planner", formatRef(this.leadRef()))} · helper ${this.cfg.executor}${this.effortTag("executor", this.cfg.executor)} · ${this.cfg.orchBudget ?? "claude"}`
                : `⏵⏵ orchestrator${this.cfg.preset ? " " + this.cfg.preset : ""} · ${this.cfg.planner}${this.effortTag("planner", this.cfg.planner)} → ${this.cfg.executor}${this.effortTag("executor", this.cfg.executor)}`,
            )
          : this.cfg.agentPerm === "edit"
            ? c.magenta(`⏵⏵⏵ agent · tự sửa file · ${this.agentModel()}${this.effortTag("model", this.agentModel())}`)
            : this.cfg.agentPerm === "plan"
              ? c.blue(`⏸ agent · lập kế hoạch (chỉ đọc) · ${this.agentModel()}${this.effortTag("model", this.agentModel())}`)
              : c.cyan(`⏵⏵⏵ agent · hỏi trước khi sửa · ${this.agentModel()}${this.effortTag("model", this.agentModel())}`);
    const ctx = this.history.length ? ` · ~${fmtNum(this.contextTokens())} token ngữ cảnh` : "";
    this.refreshStatusLine();
    void refreshAgy(); // tối đa mỗi 60 giây, chạy nền; xong thì ô nhập tự vẽ lại
    const w = cols() - 3;
    const tk = this.turnTokens();
    return `  ${mode} ${c.gray("(shift+tab đổi)")}\n` +
      `  ${c.gray("▣ " + this.ws.name + ctx)}${tk ? c.gray(" · lượt trước: ") + tk : ""}\n` +
      `  ${quotaLine(this.modelsInUse(), w)}` +
      (this.customStatus ? `\n  ${this.customStatus}` : "");
  }

  /** /usage live: bảng hạn mức tự cập nhật mỗi giây (agy mỗi 60 giây, Claude sau mỗi lượt gọi), phím bất kỳ để thoát. */
  async usageLive(): Promise<void> {
    let drawn = 0;
    const draw = () => {
      const body =
        quotaReport(this.modelsInUse()) +
        "\n\n" +
        this.usage.report() +
        "\n" +
        c.gray(`  Tự cập nhật · Gemini mỗi 60 giây (agy usage), Claude sau mỗi lượt gọi · ${clock()} · phím bất kỳ để thoát`);
      // cắt từng dòng cho vừa bề ngang để đếm đúng số dòng khi vẽ lại
      const lines = body.split("\n").map((l) => fit(l, cols() - 1));
      if (drawn) out(`\x1b[${drawn}A\r\x1b[J`);
      out(lines.join("\n") + "\n");
      drawn = lines.length;
    };
    draw();
    const timer = setInterval(() => {
      void refreshAgy();
      draw();
    }, 1000);
    const off = onQuotaChange(draw);
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    await new Promise<void>((r) => stdin.once("keypress", () => r()));
    clearInterval(timer);
    off();
    stdin.setRawMode(false);
    stdin.pause();
  }

  /** Token theo nền tảng của lượt gần nhất (hoặc lượt đang chạy): "Claude ↑1.1k ↓302 · agy ↑20k ↓1.5k". */
  turnTokens(): string {
    const by = new Map<string, { i: number; o: number; k: number }>();
    for (const e of this.tracer.last) {
      const p = e.model.startsWith("claude:") ? "Claude" : e.model.startsWith("agy:") ? "agy" : e.model.split(":")[0]!;
      const v = by.get(p) ?? { i: 0, o: 0, k: 0 };
      v.i += e.inputTokens;
      v.o += e.outputTokens;
      v.k += e.cachedTokens ?? 0;
      by.set(p, v);
    }
    return [...by.entries()]
      .map(([p, v]) => `${c.gray(p)} ↑${fmtNum(v.i)}${v.k ? c.gray(`+${fmtNum(v.k)} cache`) : ""} ↓${fmtNum(v.o)}`)
      .join(c.gray(" · "));
  }

  /** Shift+Tab: chat → orchestrator → agent (hỏi) → agent (tự sửa file) → agent (lập kế hoạch) → chat. */
  cycleMode(): void {
    if (this.cfg.mode === "chat") this.cfg.mode = "orchestrator";
    else if (this.cfg.mode === "orchestrator") {
      this.cfg.mode = "agent";
      this.cfg.agentPerm = "ask";
    } else if (this.cfg.agentPerm === "ask") this.cfg.agentPerm = "edit";
    else if (this.cfg.agentPerm === "edit") this.cfg.agentPerm = "plan";
    else {
      this.cfg.mode = "chat";
      this.cfg.agentPerm = "ask";
    }
    this.saveCfg();
  }


  /** " · effort X" cạnh tên model Claude trên dòng trạng thái (agy: mức nằm trong tên model). */
  effortTag(role: EffortRole, model: string): string {
    if (!model.startsWith("claude:")) return "";
    const e = this.effortOf(role);
    return e ? ` · effort ${e}` : "";
  }

  keysPaused = false;

  /** Hộp xin phép kiểu Claude Code (engine phát sự kiện permission, terminal hỏi rồi trả lời). */
  async termPermission(tool: string, input: any, rule: string): Promise<Decision> {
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
          { label: `Có, luôn cho phép ${rule}`, value: "rule", hint: "lưu vào luật allow" },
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

  /** Chế độ plan: hiện kế hoạch, hỏi duyệt (giống Claude Code). */
  async termApprovePlan(plan: string): Promise<PlanDecision> {
    out(`${c.blue("●")} ${c.bold("Kế hoạch đề xuất")}\n`);
    renderMarkdown(plan || "(trống)", "  ");
    if (!stdin.isTTY) return "no";
    this.keysPaused = true;
    try {
      const v = await pick(
        "Làm theo kế hoạch này?",
        [
          { label: "Có, tự sửa file", value: "edit", hint: "chạy lệnh vẫn hỏi" },
          { label: "Có, hỏi trước mỗi lần sửa", value: "ask", hint: "" },
          { label: "Không, lập kế hoạch tiếp", value: "no", hint: "Esc · gõ góp ý ở câu sau" },
        ],
        "edit",
        { allowCustom: false },
      );
      return (v as PlanDecision | undefined) ?? "no";
    } finally {
      this.keysPaused = false;
      stdin.setRawMode(true);
      stdin.resume();
    }
  }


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

  async resumeMenu(all = false): Promise<string> {
    const list = listSessions(undefined, all ? undefined : this.ws.name).slice(0, 80);
    if (!list.length && !all) return `Workspace ${this.ws.name} chưa có phiên nào. /resume all để xem mọi workspace.`;
    if (!list.length) return "Chưa có phiên nào được lưu.";
    if (!stdin.isTTY)
      return list.slice(0, 20).map((s) => `  ${s.title || "(không tên)"} ${c.gray(`· ${wsOf(s)} · ${timeAgo(s.updated)}`)}`).join("\n");
    const here = process.cwd();
    const v = await pick(
      all ? "Mở lại phiên (mọi workspace)" : `Mở lại phiên · ${this.ws.name}`,
      [
        ...list.map((s) => ({
          label: s.title || "(không tên)",
          value: s.id,
          hint: `${timeAgo(s.updated)} · ${s.history.length} tin${all ? " · ▣ " + wsOf(s) : ""}${!all && s.cwd !== here ? " · " + shortPath(s.cwd) : ""}`,
        })),
        ...(all ? [] : [{ label: "… phiên ở workspace khác", value: "*all", hint: "" }]),
      ],
      undefined,
      { allowCustom: false },
    );
    if (!v) return "Giữ nguyên.";
    if (v === "*all") return this.resumeMenu(true);
    const s = list.find((x) => x.id === v)!;
    if (wsOf(s) !== this.ws.name && this.wsFile.list[wsOf(s)]) out(this.useWorkspace(wsOf(s), false) + "\n");
    return this.loadSession(s);
  }

  loadSession(s: Session): string {
    const last = [...s.history].reverse().find((m) => m.role === "assistant");
    const r = super.loadSession(s);
    if (last) {
      out(c.gray(`  Câu trả lời cuối của phiên:\n`));
      renderMarkdown(last.content.length > 1500 ? last.content.slice(0, 1500) + "\n…" : last.content, "  ", c.gray("● "));
    }
    return r;
  }


  /** Ctrl+O / /expand: xem chi tiết lượt orchestrator gần nhất. */
  async openDetails(): Promise<void> {
    if (!this.lastRun) {
      out(c.gray("  ⎿ Chưa có chi tiết nào: chạy một nhiệm vụ ở chế độ orchestrator trước.\n"));
      return;
    }
    if (!stdin.isTTY) {
      for (const sec of this.lastRun.sections) {
        out(`${"●"} ${c.bold(sec.title)} ${c.gray(sec.meta ?? "")}\n`);
        renderMarkdown(sec.body, "  ");
      }
      return;
    }
    await showSections(this.lastRun.title, this.lastRun.sections);
  }


  /** Gọi skill hoặc lệnh tuỳ chỉnh (một lượt, có Esc để dừng). */
  async invoke(it: Invocable, args: string): Promise<void> {
    this.emit({ type: "skill", kind: it.kind === "skill" ? "skill" : "command", name: it.name, origin: it.origin });
    await this.withAbort(() => this.runSkill(it, args), true);
  }


  /** Danh sách model cho bộ chọn: dùng bản đã lấy lúc khởi động (agy liệt kê model khá chậm), chưa có thì lấy ngay. */
  async models(): Promise<string[]> {
    if (this.modelCache.length) return this.modelCache.slice();
    out(c.dim("Đang lấy danh sách model…\n"));
    // chờ lượt tải sẵn đang chạy (không gọi agy song song); quá 10 giây thì dùng danh sách gợi ý có sẵn
    this.modelsP ??= this.registry.allModels().then((m) => (this.modelCache = m));
    const fallback = this.registry.providers.filter((p) => p.isConfigured()).flatMap((p) => p.suggestedModels.map((m) => `${p.id}:${m}`));
    const got = await Promise.race([this.modelsP.catch(() => [] as string[]), new Promise<string[]>((r) => setTimeout(() => r([]), 10_000).unref())]);
    return got.length ? got.slice() : fallback;
  }

  /** Gợi ý cho dòng đang gõ. */
  suggest(line: string): Suggestion[] {
    const at = line.match(/(^|\s)@([^\s]*)$/);
    if (at) {
      const q = at[2]!.toLowerCase();
      const head = line.slice(0, line.length - at[2]!.length - 1);
      return listFiles()
        .map((f) => ({ f, s: fuzzyScore(q, f) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.f.length - b.f.length)
        .slice(0, 30)
        .map((x) => x.f)
        .map((f) => ({ value: `${head}@${f}${f.endsWith("/") ? "" : " "}`, label: "@" + f, desc: f.endsWith("/") ? "thư mục" : "" }));
    }
    if (!line.startsWith("/")) return [];
    const sp = line.indexOf(" ");
    if (sp < 0) {
      const q = line.toLowerCase();
      const builtin = COMMANDS.filter((c) => c.name.startsWith(q)).map((c) => ({
        value: c.name + (c.args ? " " : ""),
        label: c.name + (c.args ? " " + c.args : ""),
        desc: c.desc,
      }));
      const ext = this.exts()
        .filter((i) => ("/" + i.name.toLowerCase()).startsWith(q) || (q.length > 2 && i.name.toLowerCase().includes(q.slice(1))))
        .map((i) => ({
          value: `/${i.name} `,
          label: `/${i.name}`,
          desc: `${i.kind === "skill" ? "skill" : "lệnh"} · ${shortDesc(i.description, 60)}`,
        }));
      return [...builtin, ...ext];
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
        const m = arg.match(/^(\S+)\s+(\S*)$/);
        if (m) {
          // đã gõ model + dấu cách: gợi ý mức effort (Claude)
          if (!m[1]!.startsWith("claude:")) return [];
          return ["auto", ...EFFORTS]
            .filter((e) => e.startsWith(m[2]!))
            .map((e) => ({ value: `${cmd} ${m[1]} ${e}`, label: e, desc: e === "auto" ? "mặc định" : EFFORT_HINT[e as Effort] }));
        }
        return opts(this.modelCache.map((x) => [x, (x === cur ? "đang dùng · " : "") + modelHint(x, false)]));
      }
      case "/effort": {
        const roles: [string, string][] = [["chat ", "model chat/agent"], ["planner ", "planner + lead"], ["executor ", "executor/helper"], ["review ", "người duyệt"]];
        const m = arg.match(/^(chat|planner|executor|review)\s+(\S*)$/);
        const lv = (pre: string, q: string) =>
          ["auto", ...EFFORTS].filter((e) => e.startsWith(q)).map((e) => ({ value: `${cmd} ${pre}${e}`, label: e, desc: e === "auto" ? "mặc định" : EFFORT_HINT[e as Effort] }));
        if (m) return lv(m[1] + " ", m[2]!);
        return [...opts(roles), ...lv("", arg)];
      }
      case "/mode":
        return opts([["chat", "chat thường"], ["orch", "orchestrator"], ["agent", "đọc/sửa file, chạy lệnh"]]);
      case "/permissions":
        return opts([
          ["ask", "hỏi trước khi sửa"],
          ["edit", "tự sửa file, chạy lệnh vẫn hỏi"],
          ["plan", "lập kế hoạch, duyệt rồi mới sửa"],
          ["allow ", "luật cho phép: Bash(npm test:*)"],
          ["deny ", "luật chặn: Bash(rm:*)"],
          ["remove ", "xoá luật"],
          ["rules", "xem luật"],
        ]);
      case "/fallback":
        return opts([["auto", "model của nền tảng kia"], ["off", "tắt"], ...this.modelCache.map((m): [string, string] => [m, ""])]);
      case "/notify":
        return opts([["on", "bật"], ["off", "tắt"], ["60", "chỉ báo khi lượt ≥ 60 giây"], ["test", "thử thông báo"]]);
      case "/statusline":
        return opts([["git branch --show-current", "nhánh git"], ["off", "tắt"]]);
      case "/review":
        return opts([["on", "luôn duyệt"], ["auto", "chat chỉ soát khi có code/dài"], ["off", "tắt"]]);
      case "/verbose":
        return opts([["on", "bật"], ["off", "tắt"]]);
      case "/models":
        return opts([["claude", "Claude Code"], ["agy", "Antigravity"]]);
      case "/orchestrator":
        return opts([
          ["planner", `chọn model planner/lead (${this.cfg.planner})`],
          ["executor", `chọn model executor/helper (${this.cfg.executor})`],
          ["lead ", `model dẫn dắt (${this.cfg.leadModel ?? "auto"})`],
          ["effort", "effort từng vai"],
          ["budget ", `mức dùng Claude (${this.cfg.orchBudget ?? "claude"})`],
          ["style ", `lead | pipeline (${this.cfg.orchStyle})`],
          ...Object.entries(allPresets(this.cfg)).map(([n, p]): [string, string] => [n, `preset · ${p.planner} → ${p.executor}`]),
        ]);
      case "/ws":
      case "/workspace":
        return opts([
          ...Object.values(this.wsFile.list).map((w): [string, string] => [w.name, w.name === this.ws.name ? "đang dùng" : w.dir ? shortPath(w.dir) : ""]),
          ["new ", "tạo workspace mới"],
          ["list", "danh sách"],
          ["rename ", "đổi tên"],
          ["delete ", "xoá (phiên chuyển về default)"],
          ["dir ", "đổi thư mục làm việc"],
          ["notes ", "ghi chú luôn gửi kèm cho model"],
          ["set ", "model/chế độ riêng: set model claude:opus"],
        ]);
      case "/resume":
        return opts([["all", "phiên của mọi workspace"]]);
      case "/style":
        return opts([
          ["ngan", "ngắn gọn (mặc định)"],
          ["vua", "vừa đủ"],
          ["chi-tiet", "chi tiết"],
          ...customStyles().map((x): [string, string] => [x.name, x.description]),
          ["new ", "tạo output style mới"],
        ]);
      case "/skills":
        return opts([
          ["add ", "cài từ GitHub (owner/repo) hoặc đường dẫn"],
          ["new ", "tạo skill mới"],
          ["show ", "xem nội dung skill"],
          ["remove ", "xoá skill đã cài bằng aic"],
          ...this.exts().filter((i) => i.kind === "skill").map((i): [string, string] => [i.name, shortDesc(i.description, 50)]),
        ]);
      case "/plugin":
      case "/plugins":
        return opts([
          ["install ", "owner/repo · URL · đường dẫn · tên@marketplace"],
          ["list", "plugin đã cài"],
          ["marketplace ", "add | list | remove"],
          ["enable ", "bật plugin"],
          ["disable ", "tắt plugin"],
          ["update ", "cập nhật plugin"],
          ["remove ", "gỡ plugin"],
        ]);
      default:
        return [];
    }
  }


  async chooseModel(key: "model" | "planner" | "executor", spec: string): Promise<string> {
    const [m0, eff] = spec.split(/\s+/);
    if (eff) {
      const e = eff.toLowerCase();
      if (e !== "auto" && !(EFFORTS as string[]).includes(e)) return c.yellow(`Effort không hợp lệ: ${eff} (${EFFORTS.join("|")}|auto)`);
      const r = this.setModel(key, m0!);
      this.setEffort(key, e === "auto" ? undefined : (e as Effort));
      this.saveCfg();
      return `${r} · effort ${e}`;
    }
    if (!spec) {
      const labels = { model: "Model chat", planner: "Planner / lead (lập kế hoạch, dẫn dắt)", executor: "Executor / helper (thực thi)" };
      const items = await this.models();
      if (!stdin.isTTY) {
        return items.map((m) => `  ${m}`).join("\n") + c.yellow(`\nGõ /${key} <provider:model> [effort] để chọn.`);
      }
      if (!items.includes(this.cfg[key])) items.unshift(this.cfg[key]);
      const chosen = await pick(labels[key], items.map((m) => ({ label: m, value: m, hint: modelHint(m, m === this.cfg[key]) })), this.cfg[key]);
      if (!chosen) return "Giữ nguyên " + this.cfg[key];
      const r = this.setModel(key, chosen);
      // Claude: chọn tiếp mức effort cho vai này
      if (this.cfg[key].startsWith("claude:")) return r + "\n" + (await this.pickEffort(key, this.cfg[key]));
      return r + c.gray(" · agy: mức suy nghĩ nằm trong tên model");
    }
    return this.setModel(key, spec);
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
    const models = await this.models();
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
    this.saveCfg();
    return this.applyPreset(name);
  }

  /** Menu orchestrator: chọn preset, tạo mới, sửa, xoá. */
  async orchestratorMenu(arg: string): Promise<string> {
    const presets = allPresets(this.cfg);
    if (arg.startsWith("style") || arg.startsWith("budget")) return this.orchestratorSetting(arg)!;
    if (arg === "planner" || arg === "executor") return this.chooseModel(arg, "");
    if (arg.startsWith("planner ") || arg.startsWith("executor ")) {
      const [k, ...rest] = arg.split(/\s+/);
      return this.chooseModel(k as "planner" | "executor", rest.join(" "));
    }
    if (arg.startsWith("effort")) return this.effortCommand(arg.slice(6).trim());
    if (arg.startsWith("lead")) return this.orchestratorSetting(arg)!;
    if (arg) return this.applyPreset(arg);
    if (!stdin.isTTY) {
      return Object.entries(presets)
        .map(([n, p]) => `  ${n.padEnd(14)} ${p.planner} → ${p.executor}${p.review ? " (duyệt lại)" : ""}`)
        .join("\n") + c.yellow("\nGõ /orchestrator <tên> để dùng.");
    }
    const tag = (r: EffortRole, m: string) => (m.startsWith("claude:") ? ` · effort ${this.effortOf(r) ?? "auto"}` : "");
    const items = [
      { label: "◆ Planner / lead", value: "set:planner", hint: `${this.cfg.planner}${tag("planner", this.cfg.planner)} · lead ${this.cfg.leadModel ?? "auto"}` },
      { label: "◆ Executor / helper", value: "set:executor", hint: `${this.cfg.executor}${tag("executor", this.cfg.executor)}` },
      { label: "◆ Model dẫn dắt (lead)", value: "set:lead", hint: `${this.cfg.leadModel ?? "auto"} → ${formatRef(this.leadRef())}` },
      { label: "◆ Effort người duyệt", value: "set:review", hint: this.cfg.efforts?.review ?? "low" },
      { label: "◆ Mức dùng Claude (budget)", value: "set:budget", hint: this.cfg.orchBudget ?? "claude" },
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
    if (v === "set:planner" || v === "set:executor") return this.chooseModel(v.slice(4) as "planner" | "executor", "");
    if (v === "set:review") return this.pickEffort("review", "claude:haiku");
    if (v === "set:lead") {
      const ms = await this.models();
      const lv = await pick(
        "Model dẫn dắt (kiểu lead)",
        [
          { label: "auto", value: "auto", hint: "tiết kiệm: Haiku việc thường / Sonnet việc khó" },
          { label: "planner", value: "planner", hint: `luôn dùng planner (${this.cfg.planner})` },
          ...ms.map((m) => ({ label: m, value: m, hint: modelHint(m, false) })),
        ],
        this.cfg.leadModel ?? "auto",
        { allowCustom: false },
      );
      return lv ? this.orchestratorMenu("lead " + lv) : "Giữ nguyên.";
    }
    if (v === "set:budget") {
      const bv = await pick(
        "Mức dùng Claude",
        [
          { label: "eco", value: "eco", hint: "agy dẫn dắt, chỉ hỏi Claude khi khó" },
          { label: "claude", value: "claude", hint: "tiết kiệm token Claude (mặc định)" },
          { label: "balanced", value: "balanced", hint: "lead Sonnet, effort medium" },
          { label: "quality", value: "quality", hint: "lead = planner" },
        ],
        this.cfg.orchBudget ?? "claude",
        { allowCustom: false },
      );
      return bv ? this.orchestratorMenu("budget " + bv) : "Giữ nguyên.";
    }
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
      this.saveCfg();
      return `Đã xoá preset ${n}` + (BUILTIN_PRESETS[n] ? " (preset có sẵn cùng tên vẫn còn)" : "");
    }
    return "";
  }

  // ───────────── skill ─────────────

  async skillsCommand(arg: string): Promise<string> {
    const [sub = "", ...restArr] = arg.split(/\s+/).filter(Boolean);
    const rest = restArr.filter((a) => a !== "--project");
    const project = restArr.includes("--project");
    const skills = () => this.exts().filter((i) => i.kind === "skill");
    switch (sub) {
      case "add":
      case "install":
        if (!rest[0]) return c.yellow("Dùng /skills add <owner/repo[/đường/dẫn] | URL | đường dẫn> [tên-skill…] [--project]");
        return this.skillsAdd(rest[0], rest.slice(1), project);
      case "new":
      case "create": {
        const f = scaffoldSkill(rest.join("-") || "skill-moi", project);
        this.refreshExts();
        return `Đã tạo ${c.bold(f)}\n${c.gray("  Sửa description (model dựa vào đó) và phần hướng dẫn, rồi gọi bằng /" + f.split(/[\\/]/).slice(-2, -1)[0])}`;
      }
      case "remove":
      case "rm":
      case "uninstall": {
        if (!rest[0]) return c.yellow("Dùng /skills remove <tên>");
        const d = removeSkill(rest[0]);
        this.refreshExts();
        return d ? `Đã xoá skill ${rest[0]} (${d})` : c.yellow(`Không thấy skill ${rest[0]} do aic cài (skill của Claude Code/plugin không xoá ở đây).`);
      }
      case "show":
      case "view": {
        const it = skills().find((i) => i.name === rest[0]);
        if (!it) return c.yellow(`Không thấy skill ${rest[0] ?? ""}`);
        renderMarkdown(readFileSync(it.file, "utf8"), "  ");
        return c.gray(`  ⎿ ${it.file}`);
      }
      case "list":
      case "ls":
        return this.skillsList();
      case "":
        if (!stdin.isTTY) return this.skillsList();
        return this.skillsMenu();
      default: {
        const it = this.exts().find((i) => i.name === sub);
        if (!it) return c.yellow(`Không thấy skill ${sub}. Gõ /skills để xem danh sách.`);
        await this.invoke(it, rest.join(" "));
        return "";
      }
    }
  }

  skillsList(): string {
    const all = this.exts();
    if (!all.length) return `Chưa có skill nào. Cài: ${c.bold("/skills add anthropics/skills")} · tạo: ${c.bold("/skills new <tên>")}`;
    const groups = new Map<string, Invocable[]>();
    for (const i of all) groups.set(i.origin, [...(groups.get(i.origin) ?? []), i]);
    const w = Math.min(28, Math.max(...all.map((i) => i.name.length)) + 3);
    const lines: string[] = [];
    for (const [origin, items] of groups) {
      lines.push(c.bold(origin) + c.gray(` · ${items.length}`));
      for (const i of items)
        lines.push(`  ${("/" + i.name).padEnd(w - 1)} ${c.gray((i.kind === "command" ? "lệnh · " : "") + shortDesc(i.description, Math.max(20, cols() - w - 12)))}`);
    }
    return lines.join("\n") + c.gray("\nGọi: /tên-skill [yêu cầu] · Cài thêm: /skills add owner/repo");
  }

  async skillsMenu(): Promise<string> {
    const all = this.exts();
    const v = await pick(
      `Skill & lệnh (${all.length})`,
      [
        ...all.map((i) => ({ label: "/" + i.name, value: "use:" + i.name, hint: `${i.origin} · ${shortDesc(i.description, 60)}` })),
        { label: "+ Cài skill từ GitHub / đường dẫn…", value: "add", hint: "ví dụ anthropics/skills" },
        { label: "+ Tạo skill mới…", value: "new", hint: "tạo khung SKILL.md" },
      ],
      undefined,
      { allowCustom: false },
    );
    if (!v) return "Giữ nguyên.";
    if (v === "add") {
      const src = await this.ask("Nguồn (owner/repo, URL GitHub hoặc đường dẫn)");
      return src ? this.skillsAdd(src, [], false) : "Đã huỷ.";
    }
    if (v === "new") {
      const n = await this.ask("Tên skill", "skill-moi");
      return this.skillsCommand(`new ${n}`);
    }
    const it = all.find((i) => i.name === v.slice(4))!;
    const removable = it.origin === "aic" || it.origin === "dự án";
    const act = await pick(
      "/" + it.name,
      [
        { label: "Dùng ngay", value: "run", hint: "nhập yêu cầu cho skill" },
        { label: "Xem nội dung", value: "show", hint: it.file },
        ...(removable && it.kind === "skill" ? [{ label: "Xoá", value: "rm", hint: "" }] : []),
      ],
      "run",
      { allowCustom: false },
    );
    if (act === "show") return this.skillsCommand(`show ${it.name}`);
    if (act === "rm") return this.skillsCommand(`remove ${it.name}`);
    if (act === "run") {
      const req = await this.ask("Yêu cầu (Enter để bỏ trống)");
      await this.invoke(it, req);
      return "";
    }
    return "Giữ nguyên.";
  }

  async skillsAdd(src: string, names: string[], project: boolean): Promise<string> {
    out(c.gray(`  ⎿ Đang tải ${src}…\n`));
    const f = fetchSource(src);
    try {
      let dirs = findSkillDirs(f.dir, 4);
      if (!dirs.length) return c.yellow(`Không thấy SKILL.md nào trong ${f.label}. Nếu là plugin, dùng /plugin install ${src}`);
      const nameOf = (d: string) => d.split(/[\\/]/).pop()!;
      if (names.length) dirs = dirs.filter((d) => names.includes(nameOf(d)));
      else if (dirs.length > 1 && stdin.isTTY) {
        const v = await pick(
          `${dirs.length} skill trong ${src}`,
          [{ label: `Tất cả (${dirs.length})`, value: "*" }, ...dirs.map((d) => ({ label: nameOf(d), value: d }))],
          undefined,
          { allowCustom: false },
        );
        if (!v) return "Đã huỷ.";
        if (v !== "*") dirs = [v];
      }
      if (!dirs.length) return c.yellow(`Không có skill tên ${names.join(", ")} trong ${src}`);
      const done = installSkillDirs(dirs, project);
      this.refreshExts();
      return `${c.green("✓")} Đã cài ${done.length} skill${project ? " vào .aic/skills" : ""}: ${done.map((n) => c.bold("/" + n)).join(", ")}`;
    } finally {
      f.cleanup();
    }
  }

  // ───────────── plugin ─────────────

  async pluginCommand(arg: string): Promise<string> {
    const [sub = "", ...rest] = arg.split(/\s+/).filter(Boolean);
    const find = (n?: string) => listPlugins(this.cfg).find((p) => p.key === n || p.name === n);
    switch (sub) {
      case "install":
      case "add":
      case "i":
        if (!rest[0]) return stdin.isTTY ? this.pluginBrowse() : c.yellow("Dùng /plugin install <owner/repo | URL | đường dẫn | tên@marketplace> [tên-plugin]");
        return this.pluginInstall(rest[0], rest[1]);
      case "list":
      case "ls":
        return this.pluginList();
      case "enable":
      case "disable": {
        const p = find(rest[0]);
        if (!p) return c.yellow(`Không thấy plugin ${rest[0] ?? ""}`);
        this.cfg.plugins[p.key] = { enabled: sub === "enable" };
        this.saveCfg();
        this.refreshExts();
        return `Plugin ${c.bold(p.name)} → ${sub === "enable" ? c.green("bật") : c.yellow("tắt")}`;
      }
      case "remove":
      case "rm":
      case "uninstall": {
        const p = find(rest[0]);
        if (!p) return c.yellow(`Không thấy plugin ${rest[0] ?? ""}`);
        if (p.from === "claude") return c.yellow(`${p.name} là plugin của Claude Code: gỡ bằng claude (/plugin), hoặc tắt ở đây: /plugin disable ${p.name}`);
        removePlugin(p.key);
        delete this.cfg.plugins[p.key];
        this.saveCfg();
        this.refreshExts();
        return `Đã gỡ plugin ${p.name}`;
      }
      case "update": {
        const targets = rest[0] ? [find(rest[0])].filter(Boolean) : listPlugins(this.cfg).filter((p) => p.from === "aic");
        if (!targets.length) return c.yellow("Không có plugin nào để cập nhật.");
        const res: string[] = [];
        for (const p of targets) {
          const s = pluginSource(p!.key);
          if (!s) {
            res.push(c.yellow(`${p!.name}: ${p!.from === "claude" ? "cập nhật trong Claude Code" : "không rõ nguồn cài"}`));
            continue;
          }
          res.push(await this.pluginInstall(s.source, s.entry));
        }
        return res.join("\n");
      }
      case "marketplace":
      case "market":
        return this.marketplaceCommand(rest);
      case "":
        if (!stdin.isTTY) return this.pluginList();
        return this.pluginMenu();
      default:
        return c.yellow("Dùng /plugin [install|list|enable|disable|update|remove|marketplace] …");
    }
  }

  pluginList(): string {
    const ps = listPlugins(this.cfg);
    if (!ps.length) return `Chưa có plugin nào. Cài: ${c.bold("/plugin install owner/repo")} · duyệt: ${c.bold("/plugin")}`;
    return ps
      .map(
        (p) =>
          `${p.enabled ? c.green("●") : c.gray("○")} ${c.bold(p.name)}${p.version ? c.gray(" v" + p.version) : ""}${p.from === "claude" ? c.gray(" (Claude Code)") : ""}` +
          c.gray(` · ${p.skills.length} skill · ${p.commands.length} lệnh`) +
          (p.unsupported.length ? c.gray(` · chưa hỗ trợ: ${p.unsupported.join(", ")}`) : "") +
          (p.description ? `\n    ${c.gray(shortDesc(p.description, cols() - 8))}` : ""),
      )
      .join("\n");
  }

  async pluginMenu(): Promise<string> {
    const ps = listPlugins(this.cfg);
    const v = await pick(
      "Plugin",
      [
        ...ps.map((p) => ({
          label: `${p.enabled ? "●" : "○"} ${p.name}`,
          value: "p:" + p.key,
          hint: `${p.from === "claude" ? "Claude Code · " : ""}${p.skills.length} skill · ${p.commands.length} lệnh${p.enabled ? "" : " · đang tắt"}`,
        })),
        { label: "+ Duyệt marketplace…", value: "browse", hint: knownMarketplaces(this.cfg).map((m) => m.name).join(", ") },
        { label: "+ Cài từ GitHub / đường dẫn…", value: "src", hint: "owner/repo, URL, thư mục" },
        { label: "+ Thêm marketplace…", value: "mk", hint: "repo có .claude-plugin/marketplace.json" },
      ],
      undefined,
      { allowCustom: false },
    );
    if (!v) return "Giữ nguyên.";
    if (v === "browse") return this.pluginBrowse();
    if (v === "src") {
      const src = await this.ask("Nguồn plugin (owner/repo, URL hoặc đường dẫn)");
      return src ? this.pluginInstall(src) : "Đã huỷ.";
    }
    if (v === "mk") {
      const src = await this.ask("Nguồn marketplace (owner/repo, URL hoặc đường dẫn)");
      return src ? this.marketplaceCommand(["add", src]) : "Đã huỷ.";
    }
    const p = ps.find((x) => x.key === v.slice(2))!;
    const act = await pick(
      p.name,
      [
        { label: p.enabled ? "Tắt" : "Bật", value: p.enabled ? "disable" : "enable", hint: "" },
        { label: "Xem skill và lệnh", value: "show", hint: `${p.skills.length} skill · ${p.commands.length} lệnh` },
        ...(p.from === "aic"
          ? [
              { label: "Cập nhật", value: "update", hint: "tải lại từ nguồn" },
              { label: "Gỡ", value: "remove", hint: "" },
            ]
          : []),
      ],
      undefined,
      { allowCustom: false },
    );
    if (!act) return "Giữ nguyên.";
    if (act === "show")
      return [...p.skills, ...p.commands].map((i) => `  /${i.name}  ${c.gray(shortDesc(i.description, cols() - i.name.length - 8))}`).join("\n") || "(trống)";
    return this.pluginCommand(`${act} ${p.key}`);
  }

  /** Chọn marketplace rồi chọn plugin để cài. */
  async pluginBrowse(): Promise<string> {
    const mks = knownMarketplaces(this.cfg);
    if (!mks.length) return `Chưa có marketplace. Thêm: ${c.bold("/plugin marketplace add anthropics/skills")}`;
    const v =
      mks.length === 1
        ? mks[0]!.name
        : await pick("Marketplace", mks.map((m) => ({ label: m.name, value: m.name, hint: (m.from === "claude" ? "Claude Code · " : "") + m.source })), undefined, { allowCustom: false });
    if (!v) return "Đã huỷ.";
    return this.pluginInstall(mks.find((m) => m.name === v)!.source);
  }

  /** Cài từ nguồn; nguồn là marketplace thì chọn plugin (hoặc lấy theo `entryName`). Hỗ trợ "tên@marketplace". */
  async pluginInstall(src: string, entryName?: string): Promise<string> {
    const at = src.match(/^([\w.-]+)@([\w.-]+)$/);
    if (at) {
      const mk = knownMarketplaces(this.cfg).find((m) => m.name === at[2]);
      if (!mk) return c.yellow(`Không biết marketplace ${at[2]}. Thêm bằng /plugin marketplace add <nguồn>`);
      return this.pluginInstall(mk.source, at[1]);
    }
    out(c.gray(`  ⎿ Đang tải ${src}…\n`));
    const f = fetchSource(src);
    try {
      const mk = readMarketplace(f.dir);
      let entries: MarketEntry[] | undefined;
      if (mk) {
        entries = mk.plugins;
        if (entryName) entries = entries.filter((e) => e.name === entryName);
        else if (stdin.isTTY) {
          const installed = new Set(listPlugins(this.cfg).map((p) => p.name));
          const v = await pick(
            `${mk.name} · ${mk.plugins.length} plugin`,
            mk.plugins.map((e) => ({ label: e.name + (installed.has(e.name) ? " ✓" : ""), value: e.name, hint: shortDesc(e.description, 70) })),
            undefined,
            { allowCustom: false },
          );
          if (!v) return "Đã huỷ.";
          entries = entries.filter((e) => e.name === v);
        } else {
          return mk.plugins.map((e) => `  ${e.name.padEnd(24)} ${c.gray(shortDesc(e.description, 70))}`).join("\n") +
            c.gray(`\nGõ /plugin install ${src} <tên>`);
        }
        if (!entries.length) return c.yellow(`Không có plugin ${entryName} trong ${mk.name}`);
      }
      const lines: string[] = [];
      for (const e of entries ?? [undefined]) {
        const { name, info } = installPlugin(f.dir, e ? `${src}#${e.name}` : src, e);
        this.cfg.plugins[name] = { enabled: true };
        lines.push(
          `${c.green("✓")} Đã cài plugin ${c.bold(name)}: ${info.skills.length} skill, ${info.commands.length} lệnh` +
            (info.unsupported.length ? c.gray(` (aic chưa dùng: ${info.unsupported.join(", ")})`) : "") +
            ([...info.skills, ...info.commands].length
              ? c.gray(`\n  ⎿ ${[...info.skills, ...info.commands].slice(0, 8).map((i) => "/" + i.name).join(" · ")}${info.skills.length + info.commands.length > 8 ? " …" : ""}`)
              : ""),
        );
      }
      this.saveCfg();
      this.refreshExts();
      return lines.join("\n");
    } finally {
      f.cleanup();
    }
  }

  async marketplaceCommand(args: string[]): Promise<string> {
    const [sub = "list", src] = args;
    if (sub === "add") {
      if (!src) return c.yellow("Dùng /plugin marketplace add <owner/repo | URL | đường dẫn>");
      out(c.gray(`  ⎿ Đang kiểm tra ${src}…\n`));
      const f = fetchSource(src);
      try {
        const mk = readMarketplace(f.dir);
        if (!mk) return c.yellow(`${src} không có .claude-plugin/marketplace.json`);
        this.cfg.marketplaces[mk.name] = /^[.~/]/.test(src) ? f.dir : src;
        this.saveCfg();
        return `${c.green("✓")} Đã thêm marketplace ${c.bold(mk.name)} (${mk.plugins.length} plugin) · cài: /plugin install <tên>@${mk.name}`;
      } finally {
        f.cleanup();
      }
    }
    if (sub === "remove" || sub === "rm") {
      if (!src || !this.cfg.marketplaces[src]) return c.yellow(`Không có marketplace ${src ?? ""} (do aic thêm)`);
      delete this.cfg.marketplaces[src];
      this.saveCfg();
      return `Đã bỏ marketplace ${src}`;
    }
    const mks = knownMarketplaces(this.cfg);
    if (!mks.length) return "Chưa có marketplace. Thêm: /plugin marketplace add anthropics/skills";
    return mks.map((m) => `  ${c.bold(m.name.padEnd(28))} ${c.gray((m.from === "claude" ? "Claude Code · " : "") + m.source)}`).join("\n");
  }

  // ───────────── workspace ─────────────


  workspaceList(): string {
    const all = listSessions();
    return Object.values(this.wsFile.list)
      .map((w) => {
        const ss = all.filter((s) => wsOf(s) === w.name);
        const cur = w.name === this.ws.name;
        return (
          `${cur ? c.green("●") : c.gray("○")} ${c.bold(w.name.padEnd(16))} ${c.gray(w.dir ? shortPath(w.dir) : "(thư mục đang đứng)")}` +
          c.gray(` · ${ss.length} phiên${ss[0] ? " · " + timeAgo(ss[0].updated) : ""}${w.notes ? " · có ghi chú" : ""}`)
        );
      })
      .join("\n");
  }

  async workspaceMenu(): Promise<string> {
    const all = listSessions();
    const v = await pick(
      "Workspace",
      [
        ...Object.values(this.wsFile.list).map((w) => {
          const n = all.filter((s) => wsOf(s) === w.name).length;
          return { label: (w.name === this.ws.name ? "● " : "  ") + w.name, value: "use:" + w.name, hint: `${w.dir ? shortPath(w.dir) : "thư mục đang đứng"} · ${n} phiên` };
        }),
        { label: "+ Tạo workspace mới…", value: "new", hint: `thư mục mặc định: ${shortPath(process.cwd())}` },
        { label: `✎ Cài đặt workspace ${this.ws.name}…`, value: "edit", hint: "tên, thư mục, ghi chú, model riêng, xoá" },
      ],
      "use:" + this.ws.name,
      { allowCustom: false },
    );
    if (!v) return "Giữ nguyên.";
    if (v.startsWith("use:")) return this.useWorkspace(v.slice(4));
    if (v === "new") {
      const name = await this.ask("Tên workspace");
      if (!name) return "Đã huỷ.";
      const dir = await this.ask("Thư mục làm việc", process.cwd());
      return this.workspaceCommand(`new ${slugWs(name)} ${dir}`);
    }
    const isDefault = this.ws.name === "default";
    const act = await pick(
      `Workspace ${this.ws.name}`,
      [
        ...(isDefault ? [] : [{ label: "Đổi tên", value: "rename", hint: "" }]),
        { label: "Đổi thư mục làm việc", value: "dir", hint: this.ws.dir ? shortPath(this.ws.dir) : "(thư mục đang đứng)" },
        { label: "Ghi chú cho model", value: "notes", hint: this.ws.notes ? this.ws.notes.slice(0, 40) : "trống" },
        { label: "Ghim model/chế độ đang dùng cho workspace này", value: "pin", hint: `${this.cfg.mode} · ${this.cfg.model}` },
        { label: "Bỏ model riêng (dùng cấu hình chung)", value: "unpin", hint: "" },
        ...(isDefault ? [] : [{ label: "Xoá workspace", value: "delete", hint: "phiên chuyển về default" }]),
      ],
      undefined,
      { allowCustom: false },
    );
    if (!act) return "Giữ nguyên.";
    if (act === "rename") {
      const n = await this.ask("Tên mới", this.ws.name);
      return this.workspaceCommand(`rename ${this.ws.name} ${n}`);
    }
    if (act === "dir") return this.workspaceCommand(`dir ${await this.ask("Thư mục", this.ws.dir ?? process.cwd())}`);
    if (act === "notes") return this.workspaceCommand(`notes ${await this.ask("Ghi chú (trống để xoá)", this.ws.notes ?? "")}`);
    if (act === "pin") {
      for (const k of WS_KEYS) (this.ws as any)[k] = this.cfg[k];
      this.saveWs();
      return `Đã ghim ${this.cfg.mode} · chat ${this.cfg.model} · orch ${this.cfg.planner} → ${this.cfg.executor} cho ${this.ws.name}`;
    }
    if (act === "unpin") return this.workspaceCommand("set clear");
    if (act === "delete") return this.workspaceCommand(`delete ${this.ws.name}`);
    return "";
  }

  async workspaceCommand(arg: string): Promise<string> {
    const [sub = "", ...rest] = arg.split(/\s+/).filter(Boolean);
    const f = this.wsFile;
    const expand = (p: string) => resolvePath(p.replace(/^~(?=\/|$)/, homedir()));
    switch (sub) {
      case "":
        return stdin.isTTY ? this.workspaceMenu() : this.workspaceList();
      case "list":
      case "ls":
        return this.workspaceList();
      case "new":
      case "create":
      case "add": {
        if (!rest[0]) return c.yellow("Dùng /ws new <tên> [thư mục]");
        const name = slugWs(rest[0]);
        if (f.list[name]) return c.yellow(`Đã có workspace ${name}. Đổi sang: /ws ${name}`);
        const dir = rest[1] ? expand(rest.slice(1).join(" ")) : process.cwd();
        if (!existsSync(dir)) return c.yellow(`Không thấy thư mục ${dir}`);
        f.list[name] = { name, dir, created: new Date().toISOString() };
        this.saveWs();
        return `${c.green("✓")} Đã tạo workspace ${c.bold(name)}\n` + this.useWorkspace(name);
      }
      case "switch":
      case "use":
      case "cd":
        return rest[0] ? this.useWorkspace(rest[0]) : c.yellow("Dùng /ws switch <tên>");
      case "rename": {
        const [from, to] = rest.length >= 2 ? [rest[0]!, rest[1]!] : [this.ws.name, rest[0]];
        if (!to) return c.yellow("Dùng /ws rename [tên-cũ] <tên-mới>");
        const nt = slugWs(to);
        if (!f.list[from]) return c.yellow(`Không có workspace ${from}`);
        if (from === "default") return c.yellow("Không đổi tên được workspace default.");
        if (f.list[nt]) return c.yellow(`Đã có workspace ${nt}`);
        f.list[nt] = { ...f.list[from]!, name: nt };
        delete f.list[from];
        const n = moveSessions(from, nt);
        if (f.current === from) f.current = nt;
        if (this.ws.name === from) {
          this.ws = f.list[nt]!;
          this.session.workspace = nt;
        }
        this.saveWs();
        return `Đã đổi tên ${from} → ${c.bold(nt)} (${n} phiên)`;
      }
      case "delete":
      case "remove":
      case "rm": {
        const name = rest.find((r) => !r.startsWith("--")) ?? this.ws.name;
        if (!f.list[name]) return c.yellow(`Không có workspace ${name}`);
        if (name === "default") return c.yellow("Không xoá được workspace default.");
        if (!rest.includes("--yes")) {
          if (!stdin.isTTY) return c.yellow(`Thêm --yes để xác nhận xoá workspace ${name}`);
          const ok = await pick(
            `Xoá workspace ${name}? Phiên của nó chuyển về default, thư mục không bị đụng tới.`,
            [
              { label: "Không", value: "no", hint: "" },
              { label: "Có, xoá", value: "yes", hint: "" },
            ],
            "no",
            { allowCustom: false },
          );
          if (ok !== "yes") return "Đã huỷ.";
        }
        if (this.ws.name === name) this.save();
        const n = moveSessions(name, "default");
        delete f.list[name];
        if (f.current === name) f.current = "default";
        this.saveWs();
        const sw = this.ws.name === name ? "\n" + this.useWorkspace("default", false) : "";
        return `Đã xoá workspace ${name} · ${n} phiên chuyển về default${sw}`;
      }
      case "dir": {
        const dir = expand(rest.join(" ") || process.cwd());
        if (!existsSync(dir)) return c.yellow(`Không thấy thư mục ${dir}`);
        this.ws.dir = dir;
        this.saveWs();
        process.chdir(dir);
        this.refreshExts();
        return `Thư mục của ${this.ws.name} → ${shortPath(dir)}`;
      }
      case "notes":
      case "note":
        this.ws.notes = rest.join(" ") || undefined;
        this.saveWs();
        return this.ws.notes ? `Ghi chú của ${this.ws.name} → ${this.ws.notes}` : `Đã xoá ghi chú của ${this.ws.name}`;
      case "set": {
        const [k, ...v] = rest;
        const val = v.join(" ");
        if (k === "clear") {
          for (const key of WS_KEYS) delete (this.ws as any)[key];
          this.saveWs();
          const g = loadConfig();
          for (const key of WS_KEYS) (this.cfg as any)[key] = g[key];
          return `${this.ws.name} dùng lại cấu hình chung.`;
        }
        if (!k || !(WS_KEYS as readonly string[]).includes(k)) return c.yellow("Dùng /ws set model|planner|executor|mode <giá trị|clear> · /ws set clear");
        const key = k as (typeof WS_KEYS)[number];
        if (val === "clear" || !val) {
          delete (this.ws as any)[key];
          (this.cfg as any)[key] = loadConfig()[key];
        } else if (key === "mode") {
          const m = val === "orch" ? "orchestrator" : val;
          if (!["chat", "orchestrator", "agent"].includes(m)) return c.yellow("mode: chat | orch | agent");
          this.ws.mode = m as Workspace["mode"];
          this.cfg.mode = this.ws.mode!;
        } else {
          (this.ws as any)[key] = formatRef(this.ref(val));
          (this.cfg as any)[key] = this.ws[key];
        }
        this.saveWs();
        return `${this.ws.name}: ${key} → ${this.ws[key] ?? "(cấu hình chung)"}`;
      }
      case "info":
      case "show":
        return this.workspaceList();
      default:
        if (f.list[sub]) return this.useWorkspace(sub);
        return c.yellow(`Không có workspace ${sub}. Tạo: /ws new ${sub} · xem: /ws list`);
    }
  }

  /** /effort [vai] [mức]: vai = chat|planner|executor|review (bỏ trống = mức chung cho mọi vai chưa đặt riêng). */
  async effortCommand(arg: string): Promise<string> {
    const ROLE: Record<string, EffortRole> = { chat: "model", model: "model", agent: "model", planner: "planner", lead: "planner", executor: "executor", helper: "executor", review: "review", reviewer: "review" };
    const parts = arg.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const role = parts[0] && ROLE[parts[0]] ? ROLE[parts.shift()!] : undefined;
    const v = parts[0];
    if (!v) {
      if (role && stdin.isTTY) return this.pickEffort(role, role === "model" ? this.cfg.model : role === "review" ? "claude:haiku" : this.cfg[role]);
      return this.effortSummary();
    }
    if (!(v === "auto" || v === "default" || (EFFORTS as string[]).includes(v))) return c.yellow(`Dùng /effort [chat|planner|executor|review] ${EFFORTS.join("|")}|auto`);
    const e = v === "auto" || v === "default" ? undefined : (v as Effort);
    if (role) this.setEffort(role, e);
    else this.cfg.effort = e;
    this.saveCfg();
    return role ? `Effort ${ROLE_NAME[role]} → ${e ?? "auto"}` : `Effort chung → ${e ?? "auto (mặc định của CLI)"}`;
  }

  /** Bộ chọn effort cho một vai (sau khi chọn model Claude). */
  async pickEffort(role: EffortRole, model: string): Promise<string> {
    const cur = this.cfg.efforts?.[role] ?? "auto";
    const items = [
      { label: "auto", value: "auto", hint: this.cfg.effort ? `theo effort chung (${this.cfg.effort})` : "mặc định của Claude Code" },
      ...EFFORTS.map((e) => ({ label: e, value: e, hint: EFFORT_HINT[e] })),
    ];
    const v = await pick(`Effort cho ${ROLE_NAME[role]} (${model.replace(/^claude:/, "")})`, items, cur, { allowCustom: false });
    if (!v) return `Giữ effort ${ROLE_NAME[role]}: ${cur}`;
    this.setEffort(role, v === "auto" ? undefined : (v as Effort));
    this.saveCfg();
    return `Effort ${ROLE_NAME[role]} → ${v}`;
  }

  /** /init: model đọc dự án (chỉ đọc) rồi viết AIC.md: luôn gửi kèm cho mọi model sau này. */
  async initProject(): Promise<void> {
    const file = join(process.cwd(), "AIC.md");
    const old = existsSync(file) ? readFileSync(file, "utf8") : "";
    const r = this.ref(this.cfg.model.startsWith("claude:") ? this.cfg.model : "claude:sonnet");
    const res = await this.runModel({ kind: "step", label: "Phân tích dự án", final: false }, r, {
      model: r.model,
      tools: "read",
      cwd: process.cwd(),
      system: "Bạn soạn nội dung file AIC.md (ghi nhớ dự án cho các model AI làm việc trong repo này). Bạn chỉ được đọc file; KHÔNG ghi file: aic sẽ tự lưu nội dung bạn trả về.",
      messages: [{
        role: "user",
        content:
          "Đọc nhanh cấu trúc và các file chính của dự án trong thư mục hiện tại (README, package/build files, thư mục src). " +
          "Rồi viết nội dung AIC.md bằng tiếng Việt, ngắn gọn (tối đa ~60 dòng): mục đích dự án; lệnh build/test/chạy; " +
          "cấu trúc thư mục chính; quy ước code; điều cần lưu ý. Chỉ trả về nội dung markdown của file, không giải thích thêm." +
          (old ? `\n\nAIC.md hiện tại (giữ các ghi chú người dùng đã thêm):\n${old}` : ""),
      }],
      signal: this.abort?.signal,
    });
    // Lấy phần trong ```markdown … ``` nếu model bọc lại (có thể có code block lồng bên trong).
    let body = res.text.trim();
    const m = body.match(/```(?:markdown|md)\n/);
    if (m) {
      body = body.slice(m.index! + m[0].length);
      const end = body.lastIndexOf("\n```");
      if (end >= 0) body = body.slice(0, end);
    }
    body = body.trim();
    if (!body) throw new Error("model không trả về nội dung");
    writeFileSync(file, body + "\n");
    out(`${c.green("●")} ${old ? "Đã cập nhật" : "Đã tạo"} ${c.bold("AIC.md")} ${c.gray(`(${body.split("\n").length} dòng · luôn gửi kèm cho model trong thư mục này)`)}\n`);
    renderMarkdown(body.split("\n").slice(0, 12).join("\n") + (body.split("\n").length > 12 ? "\n…" : ""), "  ");
  }

  /** /export: lưu hội thoại thành markdown. */
  exportChat(arg: string): string {
    if (!this.history.length) return c.gray("  ⎿ Chưa có gì để xuất.");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const file = resolvePath(arg.trim() || `aic-${this.ws.name}-${stamp}.md`);
    const md = [
      `# Hội thoại aic · ${this.ws.name} · ${new Date().toLocaleString("vi-VN")}`,
      "",
      ...this.history.map((m) => `## ${m.role === "user" ? "❯ Bạn" : "● Trợ lý"}\n\n${m.content}\n`),
    ].join("\n");
    writeFileSync(file, md);
    return `${c.green("●")} Đã xuất ${this.history.length} tin → ${c.bold(shortPath(file))}`;
  }

  /** /copy: câu trả lời gần nhất vào clipboard (pbcopy / clip / xclip / wl-copy). */
  copyLast(arg = ""): string {
    const last = [...this.history].reverse().find((m) => m.role === "assistant");
    if (!last) return c.gray("  ⎿ Chưa có câu trả lời nào.");
    let text = last.content;
    let what = "câu trả lời";
    const m = arg.match(/^code\s*(\d+)?$/);
    if (m) {
      const blocks = [...last.content.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((x) => x[1]!);
      if (!blocks.length) return c.yellow("Câu trả lời cuối không có khối code.");
      const n = m[1] ? Number(m[1]) : blocks.length;
      if (!blocks[n - 1]) return c.yellow(`Chỉ có ${blocks.length} khối code.`);
      text = blocks[n - 1]!;
      what = `khối code ${n}`;
    }
    const tools: [string, string[]][] = process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32" ? [["clip", []]] : [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["-b", "-i"]]];
    for (const [cmd, args] of tools) {
      try {
        const r = spawnSync(cmd, args, { input: text });
        if (r.status === 0) return `${c.green("●")} Đã chép ${what} (${fmtNum(text.length)} ký tự) vào clipboard`;
      } catch {
        /* thử lệnh khác */
      }
    }
    return c.yellow("Không tìm thấy lệnh clipboard (pbcopy/clip/wl-copy/xclip).");
  }

  /** /doctor: kiểm tra nhanh môi trường. */
  async doctor(): Promise<string> {
    const ok = (b: boolean) => (b ? c.green("✓") : c.red("✗"));
    const ver = (cmd: string, args: string[]) => {
      try {
        const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15000 });
        return r.status === 0 ? (r.stdout || r.stderr).trim().split("\n")[0] : undefined;
      } catch {
        return undefined;
      }
    };
    const lines = [c.bold(`aic ${VERSION} · node ${process.version} · ${process.platform}`)];
    for (const p of this.registry.providers) {
      const found = p.isConfigured();
      const v = found ? ver(findCommand(p.id === "claude" ? process.env.AIC_CLAUDE_BIN ?? "claude" : process.env.AIC_AGY_BIN ?? "agy") ?? p.id, ["--version"]) : undefined;
      lines.push(`${ok(found)} ${p.displayName}${v ? c.gray(" · " + v) : ""}${found ? "" : c.yellow(" · " + p.authHint())}`);
    }
    await refreshAgy(true);
    lines.push(`${ok(true)} Hạn mức: ${quotaLine(["claude:x", "agy:gemini"])}`);
    let writable = true;
    try {
      mkdirSync(CONFIG_DIR, { recursive: true });
      writeFileSync(join(CONFIG_DIR, ".doctor"), "ok");
    } catch {
      writable = false;
    }
    lines.push(`${ok(writable)} Thư mục dữ liệu ${shortPath(CONFIG_DIR)}`);
    const keys = ["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"].filter((k) => process.env[k]);
    lines.push(`${ok(true)} Chỉ dùng gói đăng nhập${keys.length ? c.gray(` · có ${keys.join(", ")} trong môi trường nhưng aic tự bỏ khi gọi CLI`) : ""}`);
    const mem = existsSync(join(process.cwd(), "AIC.md"));
    lines.push(`${mem ? c.green("✓") : c.gray("○")} AIC.md dự án ${mem ? "có" : c.gray("chưa có · /init để tạo")}`);
    return lines.join("\n");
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
          this.saveCfg();
          out(`Số bước tối đa → ${n}\n`);
        } else out(c.yellow("Dùng /steps <số>, ví dụ /steps 4\n"));
        break;
      }
      case "notes":
        this.cfg.plannerNotes = arg || undefined;
        this.cfg.preset = undefined;
        this.saveCfg();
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
          this.saveCfg();
          out(`Chế độ → ${this.cfg.mode}\n`);
        } else out(c.yellow("Dùng /mode chat, /mode orch hoặc /mode agent\n"));
        break;
      case "permissions":
      case "perm": {
        const [sub0 = "", ...pr] = arg.split(/\s+/);
        const ruleArg = pr.join(" ").trim();
        if (sub0 === "allow" || sub0 === "deny" || sub0 === "remove" || sub0 === "rules" || sub0 === "list") {
          const p = (this.cfg.permissions ??= { allow: [], deny: [] });
          if ((sub0 === "allow" || sub0 === "deny") && ruleArg) {
            if (!/^[A-Za-z_]+(\(.*\))?$/.test(ruleArg)) {
              out(c.yellow("Luật dạng Tool hoặc Tool(mẫu), ví dụ Bash(npm test:*), Edit(src/**), Bash(rm:*)\n"));
              break;
            }
            const other = sub0 === "allow" ? p.deny : p.allow;
            if (other.includes(ruleArg)) other.splice(other.indexOf(ruleArg), 1);
            if (!p[sub0].includes(ruleArg)) p[sub0].push(ruleArg);
            this.saveCfg();
            out(`${c.green("●")} ${sub0} ${ruleArg}\n`);
          } else if (sub0 === "remove" && ruleArg) {
            const n = p.allow.length + p.deny.length;
            p.allow = p.allow.filter((r) => r !== ruleArg);
            p.deny = p.deny.filter((r) => r !== ruleArg);
            this.saveCfg();
            out(n === p.allow.length + p.deny.length ? c.yellow(`Không có luật ${ruleArg}\n`) : `Đã xoá luật ${ruleArg}\n`);
          }
          out(
            `${c.bold("Luật quyền agent")} ${c.gray("(deny thắng allow; khớp thì không hỏi)")}\n` +
              `  allow: ${p.allow.length ? p.allow.map((r) => c.green(r)).join(", ") : c.gray("(trống)")}\n` +
              `  deny:  ${p.deny.length ? p.deny.map((r) => c.red(r)).join(", ") : c.gray("(trống)")}\n` +
              c.gray("  /permissions allow Bash(npm test:*) · /permissions deny Bash(rm:*) · /permissions remove <luật>\n") +
              c.gray("  Luật trong .claude/settings.json của dự án cũng được claude áp dụng.\n"),
          );
          break;
        }
        let v = arg;
        if (!v && stdin.isTTY)
          v =
            (await pick(
              "Quyền agent",
              [
                { label: "Hỏi trước khi sửa", value: "ask", hint: "tự đọc/tìm file; sửa file và chạy lệnh đều hỏi" },
                { label: "Tự sửa file", value: "edit", hint: "chạy lệnh vẫn hỏi" },
                { label: "Lập kế hoạch", value: "plan", hint: "chỉ đọc, trình kế hoạch để bạn duyệt rồi mới sửa" },
                { label: "Xem luật allow/deny", value: "rules", hint: "" },
              ],
              this.cfg.agentPerm,
              { allowCustom: false },
            )) ?? "";
        if (v === "rules") return this.handleCommand("/permissions rules");
        if (v === "ask" || v === "edit" || v === "plan") {
          this.cfg.agentPerm = v;
          this.cfg.mode = "agent";
          this.saveCfg();
          out(`Agent → ${v === "ask" ? "hỏi trước khi sửa" : v === "edit" ? "tự sửa file" : "lập kế hoạch (chỉ đọc, duyệt rồi mới sửa)"}\n`);
        }
        if (this.agentAllow.size) out(c.gray(`  Đang cho phép luôn: ${[...this.agentAllow].join(", ")} (/clear để đặt lại)\n`));
        break;
      }
      case "orch":
        if (!arg) out((await this.orchestratorMenu("")) + "\n");
        else await this.withAbort(() => this.orchestrate(arg));
        break;
      case "review": {
        if (arg === "on" || arg === "off" || arg === "auto") {
          this.cfg.review = arg !== "off";
          this.cfg.chatReview = arg;
          this.cfg.preset = undefined;
          this.saveCfg();
        } else if (arg) {
          out(c.yellow("Dùng /review on | off | auto\n"));
          break;
        }
        out(
          `Duyệt kết quả: orchestrator ${c.bold(this.cfg.review ? `bật (sửa tối đa ${this.cfg.reviewRounds} lần)` : "tắt")} · ` +
            `chat ${c.bold(this.cfg.chatReview)}${this.cfg.chatReview === "auto" ? c.gray(" (chỉ soát khi có code hoặc trả lời dài)") : ""}\n`,
        );
        break;
      }
      case "rounds": {
        const n = parseInt(arg, 10);
        if (n >= 0 && n <= 5) {
          this.cfg.reviewRounds = n;
          this.saveCfg();
          out(`Số lần sửa tối đa khi chưa đạt → ${n}\n`);
        } else out(c.yellow(`Dùng /rounds <0-5> (đang là ${this.cfg.reviewRounds})\n`));
        break;
      }
      case "status":
        out(this.status() + "\n");
        break;
      case "trace":
        out(this.tracer.report() + "\n" + (this.lastRun ? c.gray("  Nội dung từng bước: ctrl+o hoặc /expand\n") : ""));
        break;
      case "verbose":
        this.cfg.verbose = arg !== "off";
        this.saveCfg();
        out(`Hiện kết quả từng bước → ${this.cfg.verbose ? "bật" : "tắt"}\n`);
        break;
      case "usage":
      case "cost":
        await refreshAgy(true);
        if (arg === "live" && stdin.isTTY) {
          await this.usageLive();
          break;
        }
        out(quotaReport(this.modelsInUse()) + "\n\n" + this.usage.report() + "\n" + c.gray("  Xem cập nhật liên tục: /usage live\n"));
        break;
      case "keys":
      case "shortcuts":
        out(c.bold("Phím tắt") + "\n" + SHORTCUTS.map((x) => "  " + x).join("\n") + "\n");
        break;
      case "effort":
        out((await this.effortCommand(arg)) + "\n");
        break;
      case "ledger":
      case "so": {
        const [sub2 = "", ...r2] = arg.split(/\s+/);
        const rest2 = r2.join(" ").trim();
        const l = this.ledger();
        if (sub2 === "pin" && rest2) {
          pinConstraint(l, rest2);
          this.save();
          out(`${c.green("●")} Đã ghim ràng buộc: ${rest2}\n`);
        } else if (sub2 === "drop" && rest2) {
          out(dropEntry(l, rest2) ? `${c.green("●")} Đã bỏ ${rest2}\n` : c.yellow(`Không thấy ${rest2} trong sổ.\n`));
          this.save();
        } else if (sub2 === "clear") {
          this.session.ledger = emptyLedger();
          this.save();
          out("Đã xoá sổ nhiệm vụ của phiên này.\n");
        } else if (sub2 === "update") {
          await this.withAbort(async () => {
            const sp = new Spinner("Đang cập nhật sổ nhiệm vụ", formatRef(this.cheapRef())).start();
            scanConstraints(l, this.history);
            await updateLedger(l, this.history, this.cheapRef(), this.auxUsage("Cập nhật sổ"));
            sp.clear();
            this.save();
            renderMarkdown(ledgerMarkdown(l), "  ");
          });
        } else renderMarkdown(ledgerMarkdown(l) + "\n\n_/ledger pin <câu> · /ledger drop <C2|chữ> · /ledger update · /ledger clear_", "  ");
        break;
      }
      case "init":
        await this.withAbort(() => this.initProject(), true);
        break;
      case "rewind":
      case "checkpoint": {
        const pf = await this.rewindMenu();
        if (pf) this.typeahead = pf;
        break;
      }
      case "btw":
        if (!arg) out(c.yellow("Dùng /btw <câu hỏi>\n"));
        else await this.withAbort(() => this.btw(arg), true);
        break;
      case "add-dir": {
        if (!arg) {
          out(this.addDirs.length ? `Thư mục thêm cho agent: ${this.addDirs.map(shortPath).join(", ")}\n` : c.gray("Chưa thêm thư mục nào · /add-dir <thư mục>\n"));
          break;
        }
        const d = resolvePath(arg.replace(/^~(?=\/|$)/, homedir()));
        if (!dirOk(d)) out(c.yellow(`Không thấy thư mục ${d}\n`));
        else {
          if (!this.addDirs.includes(d)) this.addDirs.push(d);
          out(`${c.green("●")} Agent được dùng thêm ${shortPath(d)} (trong phiên này)\n`);
        }
        break;
      }
      case "fallback": {
        if (arg) {
          if (arg === "auto" || arg === "off") this.cfg.fallback = arg;
          else this.cfg.fallback = formatRef(this.ref(arg));
          this.saveCfg();
        }
        const fb = this.fallbackFor(this.modelsInUse()[0]!);
        out(`Model dự phòng: ${c.bold(this.cfg.fallback)}${fb ? c.gray(` · lúc này: ${this.modelsInUse()[0]} → ${formatRef(fb)}`) : ""}\n` +
          c.gray("  Dùng khi model hết hạn mức 5h/tuần (theo số liệu claude/agy) hoặc báo quá tải; chỉ chuyển khi chưa in chữ nào.\n"));
        break;
      }
      case "notify": {
        const n = parseInt(arg, 10);
        if (arg === "on" || arg === "off") this.cfg.notify = arg === "on";
        else if (n > 0) {
          this.cfg.notify = true;
          this.cfg.notifyAfter = n;
        }
        if (arg) this.saveCfg();
        out(`Thông báo khi xong: ${this.cfg.notify ? `bật (lượt ≥ ${this.cfg.notifyAfter} giây)` : "tắt"}\n`);
        if (arg === "test") notify("aic", "Thử thông báo");
        break;
      }
      case "statusline": {
        if (arg === "off") this.cfg.statusLine = undefined;
        else if (arg) this.cfg.statusLine = arg;
        if (arg) {
          this.saveCfg();
          this.customStatus = "";
          this.refreshStatusLine(true);
        }
        out(
          (this.cfg.statusLine ? `Dòng trạng thái: ${c.bold(this.cfg.statusLine)}\n` : "Chưa có dòng trạng thái tuỳ chỉnh.\n") +
            c.gray('  Lệnh nhận JSON qua stdin (model, workspace.current_dir, mode, session_id…), dòng đầu stdout được hiện dưới ô nhập.\n') +
            c.gray('  Ví dụ: /statusline git branch --show-current · /statusline off\n'),
        );
        break;
      }
      case "hooks": {
        const hk = this.cfg.hooks ?? {};
        const rows = Object.entries(hk).flatMap(([ev, gs]) => (gs ?? []).flatMap((g) => g.hooks.map((h) => `  ${c.bold(ev)} ${c.gray("→")} ${h.command}`)));
        out(
          (rows.length ? rows.join("\n") + "\n" : c.gray("Chưa có hook nào.\n")) +
            c.gray(`  Sửa khoá "hooks" trong ${shortPath(join(CONFIG_DIR, "config.json"))} (định dạng Claude Code):\n`) +
            c.gray('  {"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"…"}]}],"Stop":[…],"SessionStart":[…]}}\n') +
            c.gray("  UserPromptSubmit: exit 2 = chặn, stdout = ngữ cảnh thêm · Stop: sau mỗi lượt · PreToolUse/PostToolUse: .claude/settings.json (claude tự chạy)\n"),
        );
        break;
      }
      case "export":
        out(this.exportChat(arg) + "\n");
        break;
      case "copy":
        out(this.copyLast(arg) + "\n");
        break;
      case "doctor":
        out((await this.doctor()) + "\n");
        break;
      case "clear":
        this.clearSession();
        out("Đã bắt đầu hội thoại mới (phiên cũ vẫn mở lại được bằng /resume).\n");
        break;
      case "resume":
        out((await this.resumeMenu(arg === "all")) + "\n");
        break;
      case "workspace":
      case "workspaces":
      case "ws":
        out((await this.workspaceCommand(arg)) + "\n");
        break;
      case "expand":
      case "details":
        await this.openDetails();
        break;
      case "compact":
        await this.withAbort(async () => { out((await this.compact()) + "\n"); });
        break;
      case "context":
        out(this.contextReport() + "\n");
        break;
      case "skills":
      case "skill":
        out((await this.skillsCommand(arg)) + "\n");
        break;
      case "plugin":
      case "plugins":
        out((await this.pluginCommand(arg)) + "\n");
        break;
      case "style": {
        let v = arg;
        const customs = customStyles();
        if (v.startsWith("new ")) {
          const name = slugWs(v.slice(4).trim());
          const f = newStyle(name);
          out(`${c.green("●")} Đã tạo ${shortPath(f)} · sửa file rồi chọn bằng /style ${name}\n`);
          break;
        }
        if (!v && stdin.isTTY)
          v =
            (await pick(
              "Độ dài câu trả lời",
              [
                { label: "Ngắn gọn", value: "ngan", hint: "đi thẳng vào ý chính (mặc định)" },
                { label: "Vừa", value: "vua", hint: "đủ ý, có ví dụ khi cần" },
                { label: "Chi tiết", value: "chi-tiet", hint: "giải thích đầy đủ" },
                ...customs.map((x) => ({ label: x.name, value: x.name, hint: x.description || shortPath(x.file) })),
              ],
              this.cfg.style,
              { allowCustom: false },
            )) ?? "";
        const cs = customs.find((x) => x.name.toLowerCase() === v.toLowerCase());
        if (v === "ngan" || v === "vua" || v === "chi-tiet" || cs) {
          this.cfg.style = cs ? cs.name : (v as Style);
          this.saveCfg();
          out(`Phong cách trả lời → ${this.cfg.style}${cs ? c.gray(" · " + shortPath(cs.file)) : ""}\n`);
        } else if (v) out(c.yellow(`Dùng /style ngan | vua | chi-tiet${customs.length ? " | " + customs.map((x) => x.name).join(" | ") : ""} | new <tên>\n`));
        break;
      }
      case "update":
      case "upgrade": {
        const code = runInstaller();
        out(code === 0 ? c.green("Đã cập nhật. Thoát rồi mở lại aic để dùng bản mới.\n") : c.red("Cập nhật lỗi.\n"));
        break;
      }
      case "exit":
      case "quit":
      case "thoat":
      case "q":
        return false;
      default: {
        const it = this.exts().find((i) => i.name === cmd);
        if (it) await this.invoke(it, arg);
        else out(c.yellow(`Không rõ lệnh /${cmd}. Gõ /help hoặc /skills.\n`));
      }
    }
    return true;
  }

  /** Chữ gõ trước trong lúc model đang trả lời (điền sẵn vào ô nhập sau đó). */
  typeahead = "";
  /** Các câu đã gõ xong (Enter) trong lúc chờ: tự gửi lần lượt sau lượt hiện tại. */
  queue: string[] = [];

  async withAbort(fn: () => Promise<void>, footer = false): Promise<void> {
    if (stdout.isTTY) out("\n");
    // Esc / Ctrl+C để dừng; chữ gõ thêm được giữ lại (xếp hàng) thay vì lẫn vào chữ đang hiện
    const onKey = (str: string | undefined, key: { name?: string; ctrl?: boolean; meta?: boolean } = {}) => {
      if (this.keysPaused) return;
      if (key.name === "escape" || (key.ctrl && key.name === "c")) return this.stop();
      if (key.name === "return" || key.name === "enter") {
        if (this.typeahead.trim()) this.queue.push(this.typeahead.trim());
        this.typeahead = "";
      } else if (key.name === "backspace") this.typeahead = this.typeahead.slice(0, -1);
      else if (str && !key.ctrl && !key.meta && str >= " ") this.typeahead += str;
    };
    const tty = stdin.isTTY;
    if (tty) {
      emitKeypressEvents(stdin);
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("keypress", onKey);
    }
    let r: Awaited<ReturnType<Engine["runTurn"]>>;
    try {
      r = await this.runTurn(fn, this.lastPrompt);
    } finally {
      if (tty) {
        stdin.off("keypress", onKey);
        stdin.setRawMode(false);
        stdin.pause();
      }
    }
    const failed = !r.ok;
    if (failed) {
      if (r.aborted) out(c.yellow("\n  ⎿ Đã dừng theo yêu cầu\n"));
      else out("\n" + formatError(r.error ?? "lỗi không rõ"));
    }
    if (footer && this.cfg.notify && !r.aborted && r.ms >= (this.cfg.notifyAfter ?? 30) * 1000)
      notify("aic", `${failed ? "Lỗi" : "Xong"} sau ${fmtSec(r.ms)}: ${this.lastPrompt.replace(/\s+/g, " ").slice(0, 80)}`);
    if (footer && stdout.isTTY) {
      const extra = [failed ? (r.aborted ? "đã dừng" : "lỗi") : "", this.queue.length ? `${this.queue.length} câu đang xếp hàng` : ""];
      out("\n" + turnFooter(r.ms, extra.filter(Boolean).join(" · ")) + "\n");
    }
  }


  async handle(line: string): Promise<boolean> {
    if (!line) return true;
    if (line.startsWith("!")) {
      await this.runShell(line.slice(1).trim());
      return true;
    }
    if (line === "?") {
      out(c.bold("Phím tắt") + "\n" + SHORTCUTS.map((x) => "  " + x).join("\n") + "\n");
      return true;
    }
    if (line.startsWith("/")) {
      try {
        return await this.handleCommand(line);
      } catch (e) {
        out(formatError((e as Error).message));
        return true;
      }
    }
    await this.submit(line, (fn) => this.withAbort(fn, true));
    this.refreshStatusLine(true);
    return true;
  }

  /** /rewind, Esc Esc: chọn câu hỏi để quay về trước nó. Trả về chữ để điền lại vào ô nhập. */
  async rewindMenu(): Promise<string> {
    const cps = this.cps();
    const items = cps.list.map((cp, i) => ({ cp, i })).filter(({ cp }) => cp.turn < this.history.length || Object.keys(cp.files).length);
    if (!items.length) {
      out(c.gray("  ⎿ Chưa có câu hỏi nào để quay lại.\n"));
      return "";
    }
    if (!stdin.isTTY) {
      out(items.map(({ cp }) => `  ${cp.prompt.replace(/\s+/g, " ").slice(0, 80)}`).join("\n") + "\n");
      return "";
    }
    const v = await pick(
      "Quay lại trước câu hỏi",
      items.reverse().map(({ cp, i }) => {
        const n = cps.filesFrom(i).length;
        return {
          label: cp.prompt.replace(/\s+/g, " ").slice(0, 70),
          value: String(i),
          hint: `${timeAgo(cp.at)} · ${cp.mode}${n ? ` · ${n} file agent đã sửa từ đây` : ""}`,
        };
      }),
      undefined,
      { allowCustom: false },
    );
    if (v === undefined) return "";
    const i = Number(v);
    const cp = cps.list[i]!;
    const files = cps.filesFrom(i);
    let action = "conv";
    if (files.length) {
      action =
        (await pick(
          `Khôi phục? (${files.length} file: ${files.slice(0, 3).map(relp).join(", ")}${files.length > 3 ? "…" : ""})`,
          [
            { label: "Hội thoại và code", value: "both", hint: "trả file về như trước câu này" },
            { label: "Chỉ hội thoại", value: "conv", hint: "giữ nguyên file" },
            { label: "Chỉ code", value: "code", hint: "giữ nguyên hội thoại" },
          ],
          "both",
          { allowCustom: false },
        )) ?? "";
      if (!action) return "";
    }
    if (action === "both" || action === "code") {
      const r = cps.restoreFiles(i);
      for (const f of r.restored) out(c.gray(`  ⎿ Trả lại ${relp(f)}\n`));
      for (const f of r.removed) out(c.gray(`  ⎿ Xoá file agent tạo: ${relp(f)}\n`));
      for (const f of r.failed) out(c.red(`  ⎿ Không khôi phục được ${relp(f)}\n`));
      const skipped = cps.list.slice(i).flatMap((x) => x.skipped ?? []);
      if (skipped.length) out(c.yellow(`  ⎿ File quá lớn, không có bản sao lưu: ${skipped.map(relp).join(", ")}\n`));
      out(c.gray("  ⎿ Lưu ý: thay đổi do lệnh shell (Bash) không được theo dõi.\n"));
    }
    if (action === "both" || action === "conv") {
      this.history.splice(cp.turn);
      this.session.history = this.history;
      const s = this.session;
      if ((s.agentUpto ?? 0) > cp.turn) {
        s.agentSessionId = undefined; // phiên claude của agent đã nhớ phần bị bỏ: lượt sau bàn giao lại từ đầu
        s.agentUpto = 0;
      }
      if (s.summary && s.summary.upto > cp.turn) s.summary = undefined;
      if (s.ledger && s.ledger.upto > cp.turn) s.ledger.upto = cp.turn;
      this.lastRun = undefined;
      this.save();
      cps.truncate(i);
      out(c.gray(`  ⎿ Đã quay về trước câu "${cp.prompt.replace(/\s+/g, " ").slice(0, 50)}" (${this.history.length} tin) · câu cũ đã điền sẵn để sửa\n`));
      return cp.prompt;
    }
    cps.truncate(i);
    return "";
  }

}

/** Đường dẫn gọn: tương đối thư mục làm việc nếu nằm trong đó. */
const relp = (f: string) => (f.startsWith(process.cwd() + "/") ? f.slice(process.cwd().length + 1) : shortPath(f));


/** Gõ chữ thường cũng thoát được, như shell. */
const EXIT_WORDS = /^(exit|quit|:q!?|:wq|thoát|thoat|bye)$/i;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const app = new App();
  const args = process.argv.slice(2);

  if (args.includes("-h") || args.includes("--help")) {
    out(`Cách dùng: aic update | aic uninstall [--purge] | aic skills … | aic plugin …
       aic [-w workspace] [-c | -r] [--model M] [--planner M] [--executor M] [--mode chat|orch|agent] [-p "câu hỏi" | --orch "nhiệm vụ"]
  -c, --continue   tiếp tục phiên gần nhất trong thư mục này
  -r, --resume     chọn phiên cũ để mở lại
  -w, --workspace  mở workspace (tạo mới nếu chưa có, thư mục = thư mục đang đứng)
  --model/--planner/--executor/--mode chỉ áp dụng cho lần chạy này; dùng lệnh / trong REPL để lưu.
\n${HELP}\n`);
    return;
  }
  // aic web [--port N] [--host 127.0.0.1] [--no-open]: giao diện web trên máy
  if (args[0] === "web") {
    const { startWeb } = await import("./web/server.js");
    await startWeb(args.slice(1));
    return;
  }
  // aic update · aic uninstall [--purge]  (giống claude update)
  if (args[0] === "update" || args[0] === "upgrade") process.exit(runInstaller());
  if (args[0] === "uninstall") process.exit(runInstaller({ uninstall: true, purge: args.includes("--purge") }));
  // aic skills … · aic plugin … (giống claude plugin install …)
  if (["skills", "skill", "plugin", "plugins"].includes(args[0] ?? "")) {
    const cmd = args[0]!.startsWith("skill") ? "skills" : "plugin";
    const r = cmd === "skills" ? await app.skillsCommand(args.slice(1).join(" ")) : await app.pluginCommand(args.slice(1).join(" "));
    if (r) out(r + "\n");
    return;
  }
  if (args.includes("-v") || args.includes("--version")) {
    out(`ai-centralize ${VERSION}\n`);
    return;
  }
  // Workspace: -w <tên> (tạo nếu chưa có, thư mục = thư mục đang đứng), hoặc workspace gắn với thư mục này.
  const wsArg = flag(args, "-w") ?? flag(args, "--workspace");
  if (wsArg) {
    const name = slugWs(wsArg);
    if (!app.wsFile.list[name]) {
      app.wsFile.list[name] = { name, dir: process.cwd(), created: new Date().toISOString() };
      app.saveWs();
    }
    app.useWorkspace(name, false);
  } else app.useWorkspace(wsForDir(app.wsFile, process.cwd())?.name ?? "default", false);

  // Ghi đè model cho lần chạy này (không lưu)
  for (const k of ["model", "planner", "executor"] as const) {
    const v = flag(args, `--${k}`);
    if (v) app.cfg[k] = app.runOnly[k] = formatRef(app.ref(v));
  }
  const modeArg = flag(args, "--mode");
  if (modeArg) app.cfg.mode = app.runOnly.mode = modeArg === "orch" ? "orchestrator" : (modeArg as typeof app.cfg.mode);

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
    process.exit(0); // không chờ tiến trình nền (agy usage, tóm tắt)
  }

  live.status = (w) => {
    const tk = app.turnTokens();
    const q = quotaLine(app.modelsInUse(), Math.max(20, w - (tk ? stripAnsi(tk).length + 14 : 0)));
    return fit((tk ? c.gray("lượt này: ") + tk + c.gray(" │ ") : "") + q, w);
  };
  const cwd = process.cwd();
  const plan = app.registry.providers.filter((p) => p.isConfigured()).map((p) => (p.id === "claude" ? "Claude Pro" : "Google AI Pro"));
  void refreshAgy(); // % hạn mức agy chạy nền
  const modeName = { chat: "chat", orchestrator: "orchestrator", agent: "agent" }[app.cfg.mode as string] ?? app.cfg.mode;
  const tips = [
    "Gõ câu hỏi rồi Enter",
    "/ xem lệnh",
    "@file đính kèm",
    "shift+tab đổi chế độ",
    "? phím tắt",
    "/usage live hạn mức",
  ];
  const w0 = cols();
  const head =
    w0 >= 60
      ? banner([
          `${c.bold("ai-centralize")} ${c.gray("v" + VERSION)}  ${c.gray("·")} ${plan.join(" + ") || c.yellow("chưa đăng nhập CLI nào")}`,
          `${c.gray("chế độ")} ${c.bold(modeName)} ${c.gray("· model")} ${app.modelsInUse().join(c.gray(" → "))}`,
          c.gray(`${shortPath(cwd)} · workspace ${app.ws.name}`),
        ])
      : `${c.orange("●")} ${c.bold("aic")} ${c.gray("v" + VERSION)}\n  ${app.modelsInUse()[0]}`;
  out("\n" + head + "\n\n");
  out(fit(c.gray("  ") + tips.map((t) => c.gray(t)).join(c.gray(" · ")), w0 - 1) + "\n");
  if (!plan.length) out(c.yellow("  ✗ Chưa thấy claude hoặc agy (chưa cài/đăng nhập)") + c.gray(" · xem docs/INSTALL.md hoặc chạy /doctor\n"));
  const latest = updateNotice(VERSION);
  if (latest) out(c.yellow(`  ✻ Có bản mới (${latest}, đang dùng ${VERSION}) · chạy: aic update\n`));

  // -c: phiên gần nhất trong thư mục này · -r: chọn phiên
  if (args.includes("-c") || args.includes("--continue")) {
    const last = listSessions(app.ws.name === "default" ? cwd : undefined, app.ws.name)[0];
    out((last ? app.loadSession(last) : c.gray(`  ⎿ Chưa có phiên nào trong workspace ${app.ws.name}.`)) + "\n");
  } else if ((args.includes("-r") || args.includes("--resume")) && stdin.isTTY) {
    out((await app.resumeMenu()) + "\n");
  }

  if (!stdin.isTTY) {
    // Nhập qua pipe: đọc từng dòng.
    const rl = readline.createInterface({ input: stdin, terminal: false });
    out(c.bold("> "));
    for await (const raw of rl) {
      out(raw + "\n");
      if (EXIT_WORDS.test(raw.trim()) || !(await app.handle(raw.trim()))) break;
      out(c.bold("\n> "));
    }
    rl.close();
    app.shutdown();
    return;
  }

  // Terminal: ô nhập có gợi ý khi gõ (lineinput.ts).
  app.warmModels();
  const histFile = join(CONFIG_DIR, "input-history.json");
  let history: string[] = [];
  try {
    history = existsSync(histFile) ? JSON.parse(readFileSync(histFile, "utf8")) : [];
  } catch {
    history = [];
  }
  const saveHistory = () => {
    try {
      mkdirSync(CONFIG_DIR, { recursive: true });
      writeFileSync(histFile, JSON.stringify(history.slice(0, 500)));
    } catch {
      /* bỏ qua */
    }
  };
  process.on("SIGINT", () => app.abort?.abort());
  process.on("exit", () => killChildren());
  let lastInterrupt = 0;
  let multi: string[] = [];
  let prefill = "";
  while (true) {
    out("\n");
    // Câu đã gõ xong trong lúc model trả lời: gửi luôn.
    const queued = app.queue.shift();
    if (queued) {
      out(promptBar(queued) + "\n");
      if (history[0] !== queued) history.unshift(queued);
      if (EXIT_WORDS.test(queued) || !(await app.handle(queued))) break;
      continue;
    }
    if (app.typeahead) {
      prefill = app.typeahead + prefill;
      app.typeahead = "";
    }
    const res = await readLine({
      prefill,
      prompt: multi.length ? c.gray("… ") : "❯ ",
      history,
      suggest: (l) => (multi.length ? [] : app.suggest(l)),
      placeholder: multi.length ? undefined : "Hỏi gì đó · / lệnh · @ file · ! shell · ? phím tắt",
      echo: true,
      status: () => app.statusLine(),
      refreshEvery: 30_000,
      subscribe: onQuotaChange,
      shortcuts: SHORTCUTS,
      onShiftTab: () => app.cycleMode(),
    });
    prefill = "";
    if (typeof res !== "string") {
      if (res.signal === "eof") break;
      if (res.signal === "expand") {
        prefill = res.line ?? "";
        await app.openDetails();
        continue;
      }
      if (res.signal === "rewind") {
        prefill = await app.rewindMenu();
        continue;
      }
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
    if (full && history[0] !== full) {
      history.unshift(full);
      saveHistory();
    }
    if (EXIT_WORDS.test(full) || !(await app.handle(full))) break;
  }
  app.shutdown();
  out("\n");
  process.exit(0);
}

main().catch((e) => {
  console.error(c.red(`Lỗi: ${(e as Error).message}`));
  process.exit(1);
});

