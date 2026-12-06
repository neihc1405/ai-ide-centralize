import { allPresets, loadConfig, saveConfig, type Config } from "./config.js";
import { CONFIG_DIR, EFFORT_ROLES, EFFORTS, type Effort, type EffortRole } from "./config.js";
import { expandMentions } from "./files.js";
import { listSessions, newSession, saveSession, timeAgo, type Session } from "./session.js";
import { dirOk, loadWorkspaces, saveWorkspaces, WS_KEYS, type Workspace } from "./workspace.js";
import { buildHandoff, HANDOFF_NOTE, handoffText, needsSummary, updateSummary, type Handoff } from "./context.js";
import type { Section } from "./viewer.js";
import { codeLines, parseReview, REVIEW_SHORT, REVIEW_SYSTEM, reviewLine, reviewMarkdown, reviewWorthy, runOrchestrated, stepLabel, type Phase, type Plan } from "./orchestrator.js";
import { Tracer } from "./trace.js";
import { Registry, formatRef, type ModelRef } from "./providers/registry.js";
import type { ChatMessage, ChatRequest, ChatResult, Usage } from "./providers/types.js";
import { c, fmtNum, fmtSec } from "./ui.js";
import { quotaLeft, refreshAgy } from "./quota.js";
import { Checkpoints } from "./checkpoint.js";
import { ECO_SYSTEM, expandHelperRefs, helperBrief, parseConsults, helperView, leadCwd, LeadSession, leadSystem, parseDelegations, parseMore, type LeadTurn } from "./lead.js";
import { checkCode } from "./codecheck.js";
import { stylePrompt } from "./styles.js";
import { suggestRule } from "./permrules.js";
import { runHooks } from "./hooks.js";
import { loadMemory } from "./memory.js";
import {
  addArtifact, addAssumptions, constraintList, emptyLedger, isEmptyLedger, latestCode, renderPacket, scanConstraints, splitNotes, updateLedger, type Ledger,
} from "./ledger.js";
import { UsageTracker } from "./usage.js";
import { runAgentTurn, toolPreview, toolTitle, type Decision, type PlanDecision } from "./agent.js";
import { buildInvocation, listInvocables, skillIndex, type Invocable } from "./extensions.js";
import { dirname } from "node:path";
import { stripAnsi } from "./ui.js";
import { shortPath, VERSION } from "./banner.js";
import { isComplexTask, isSimpleTask, LIMIT_RE, ROLE_NAME, SYSTEM_PROMPT } from "./commands.js";
import type { EngineEvent, StepState, Tone, TurnTokens } from "./events.js";

export { VERSION };

/**
 * Lõi của aic, không phụ thuộc giao diện: phiên, workspace, chế độ (chat, orchestrator lead/pipeline/eco, agent),
 * provider, sổ nhiệm vụ, hạn mức, token, skill, cấu hình. Mọi thứ cần hiện ra đều đi qua sự kiện (events.ts);
 * câu hỏi cần người dùng trả lời (cho phép tool, duyệt kế hoạch) là sự kiện + answer(id, …).
 * CLI (cli.ts) và giao diện web (web/server.ts) đều dùng lớp này.
 */
export class Engine {
  cfg: Config = loadConfig();
  registry = new Registry();
  usage = new UsageTracker();
  history: ChatMessage[] = [];
  abort?: AbortController;
  session: Session = newSession(process.cwd());
  wsFile = loadWorkspaces();
  ws: Workspace = this.wsFile.list.default!;
  /** Chi tiết lượt gần nhất (các bước orchestrator, thao tác agent). */
  lastRun?: { title: string; sections: Section[] };
  protected runLog: Section[] = [];
  protected streamedFinal = false;
  protected summaryJob?: Promise<void>;
  /** Kết quả lệnh ! chờ gửi kèm câu hỏi tiếp theo. */
  pending: string[] = [];
  /** Ngữ cảnh do hook (UserPromptSubmit, SessionStart) in ra, gửi kèm câu hỏi tiếp theo. */
  hookContext: string[] = [];
  sessionStarted = false;
  /** Thư mục thêm cho agent (/add-dir). */
  addDirs: string[] = [];
  /** Câu hỏi đang chạy (để thông báo khi xong). */
  lastPrompt = "";
  /** Ghi đè từ tham số dòng lệnh (không lưu). */
  runOnly: Partial<Config> = {};
  agentAllow = new Set<string>();
  warnedAgentModel = false;
  warnedLead = false;
  /** Agent tự vẽ ra terminal (CLI). false: chỉ phát sự kiện (web). */
  agentInline = false;
  modelCache: string[] = [];
  modelsP?: Promise<string[]>;
  tracer = Object.assign(new Tracer(), {
    // agy vừa chạy xong: lấy lại % hạn mức Gemini ngay (agy usage --json, không tốn token)
    onAdd: (e: { model: string }) => {
      if (e.model.startsWith("agy:")) void refreshAgy(true);
      this.emit({ type: "usage", turn: this.turnTokenData() });
    },
  });

  // ───────────── sự kiện ─────────────

  private listeners = new Set<(e: EngineEvent) => void>();
  on(fn: (e: EngineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(e: EngineEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        /* một giao diện lỗi không làm hỏng lượt chạy */
      }
    }
  }
  note(text: string, tone: Tone = "info"): void {
    this.emit({ type: "note", tone, text: stripAnsi(text) });
  }

  private reqSeq = 0;
  private waiting = new Map<string, (v: string) => void>();
  /** Hỏi người dùng (cho phép tool, duyệt kế hoạch): phát sự kiện rồi chờ answer(id, giá trị). Dừng lượt = "deny"/"no". */
  protected request<T extends string>(ev: (id: string) => EngineEvent, onAbort: T): Promise<T> {
    const id = `r${++this.reqSeq}`;
    return new Promise<T>((resolve) => {
      const sig = this.abort?.signal;
      const done = (v: string) => {
        if (!this.waiting.has(id)) return;
        this.waiting.delete(id);
        sig?.removeEventListener("abort", stop);
        this.emit({ type: "request-done", id });
        resolve(v as T);
      };
      const stop = () => done(onAbort);
      this.waiting.set(id, done);
      sig?.addEventListener("abort", stop, { once: true });
      this.emit(ev(id));
    });
  }
  /** Trả lời một câu hỏi đang chờ. false nếu không có câu hỏi đó. */
  answer(id: string, value: string): boolean {
    const f = this.waiting.get(id);
    if (!f) return false;
    f(value);
    return true;
  }
  /** Câu hỏi đang chờ (id). */
  waitingIds(): string[] {
    return [...this.waiting.keys()];
  }

  // ───────────── khối tiến trình ─────────────

  protected block?: { title: string; t0: number; items: { key: string; state: StepState }[] };
  protected blockStart(title: string): void {
    this.block = { title, t0: Date.now(), items: [] };
    this.emit({ type: "block-start", title });
  }
  protected stepAdd(key: string, label: string, state: StepState = "wait"): void {
    const b = this.block;
    if (!b) return;
    const it = b.items.find((i) => i.key === key);
    if (!it) b.items.push({ key, state });
    else if (state === "run") it.state = "run";
    this.emit({ type: "step", op: "add", key, label, state });
  }
  protected stepSet(key: string, patch: { label?: string; state?: StepState; meta?: string }): void {
    const b = this.block;
    if (!b) return;
    const it = b.items.find((i) => i.key === key);
    if (!it) return;
    if (patch.state) it.state = patch.state;
    this.emit({ type: "step", op: "set", key, ...patch });
  }
  /** Dừng khối (lỗi/dừng): giữ nguyên các dòng. */
  protected blockAbort(): void {
    const b = this.block;
    if (!b) return;
    this.block = undefined;
    this.emit({ type: "block-end", title: b.title, failed: true, aborted: true, ms: Date.now() - b.t0 });
  }
  /** Thu khối tiến trình orchestrator về một dòng. */
  collapseBlock(note?: string): void {
    const b = this.block;
    if (!b) return;
    this.block = undefined;
    const steps = b.items.filter((i) => i.key.startsWith("step:")).length;
    const failed = b.items.some((i) => i.state === "fail" && !i.key.startsWith("review:"));
    this.emit({ type: "block-end", title: b.title, summary: failed ? undefined : note ?? `kế hoạch ${steps} bước`, failed, ms: Date.now() - b.t0 });
  }

  private busySeq = 0;
  /** Việc ngắn có spinner; gọi hàm trả về để tắt. */
  protected busy(label: string, model?: string): () => void {
    const id = `b${++this.busySeq}`;
    this.emit({ type: "busy", id, label, model });
    return () => this.emit({ type: "busy-end", id });
  }

  // ───────────── phiên, cấu hình ─────────────

  private cpStore?: Checkpoints;
  /** Ảnh gửi kèm câu hỏi kế tiếp (web dán/kéo ảnh vào). */
  nextImages: string[] = [];
  /** Ảnh của lượt đang chạy. */
  turnImages: string[] = [];
  /** Tin của người dùng để lưu vào lịch sử (kèm ảnh của lượt, nếu có). */
  userMsg(content: string): ChatMessage {
    return this.turnImages.length ? { role: "user", content, images: this.turnImages } : { role: "user", content };
  }
  /** Điểm khôi phục của phiên hiện tại. */
  cps(): Checkpoints {
    if (!this.cpStore || this.cpStore.sid !== this.session.id) this.cpStore = new Checkpoints(this.session.id);
    return this.cpStore;
  }

  /** Gộp câu hỏi với file @ và kết quả lệnh !; báo file đã đính kèm. */
  prepare(input: string): string {
    const { text: t0, attached } = expandMentions(input);
    let text = t0;
    this.turnImages = this.nextImages;
    this.nextImages = [];
    if (this.turnImages.length) text += "\n\n" + this.turnImages.map((p) => `[Ảnh đính kèm: ${p}]`).join("\n");
    for (const a of attached) this.note(`⎿ Đính kèm ${a.path} (${a.lines} dòng${a.truncated ? ", đã cắt bớt" : ""})`);
    let full = text;
    if (this.pending.length) {
      full = `Kết quả lệnh tôi vừa chạy:\n${this.pending.join("\n\n")}\n\n${text}`;
      this.pending = [];
    }
    if (this.hookContext.length) {
      full = `${full}\n\n<hook-context>\n${this.hookContext.join("\n")}\n</hook-context>`;
      this.hookContext = [];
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

  /** Lưu cấu hình; khoá nào workspace có giá trị riêng thì lưu vào workspace thay vì cấu hình chung. */
  saveCfg(): void {
    const global = loadConfig();
    const toSave: Config = { ...this.cfg };
    // Giá trị chỉ cho lần chạy này (--model/--mode…): chưa đổi thì không ghi vào cấu hình chung.
    for (const [k, v] of Object.entries(this.runOnly)) if ((this.cfg as any)[k] === v) (toSave as any)[k] = (global as any)[k];
    let wsChanged = false;
    for (const k of WS_KEYS) {
      if (this.ws[k] === undefined) continue;
      if (this.cfg[k] !== this.ws[k]) {
        (this.ws as any)[k] = this.cfg[k];
        wsChanged = true;
      }
      (toSave as any)[k] = global[k];
    }
    saveConfig(toSave);
    if (wsChanged) this.saveWs();
    this.emit({ type: "state" });
  }

  saveWs(): void {
    saveWorkspaces(this.wsFile);
  }

  /** Ghi chú workspace + AIC.md (dự án và người dùng): luôn gửi kèm cho model. */
  wsNotes(): string {
    return [this.ws.notes ? `Ghi chú của workspace "${this.ws.name}":\n${this.ws.notes}` : "", loadMemory()].filter(Boolean).join("\n\n");
  }

  /** Model rẻ để tóm tắt nền: claude:haiku nếu có Claude, không thì executor. */
  cheapRef(): ModelRef {
    // tiết kiệm token Claude trong orchestrator: việc phụ (sổ, tóm tắt, duyệt) chạy bằng executor agy
    if (this.cfg.mode === "orchestrator" && this.cfg.orchBudget === "claude" && this.cfg.executor.startsWith("agy:")) return this.ref(this.cfg.executor);
    try {
      const r = this.ref("claude:haiku");
      if (r.provider.isConfigured()) return r;
    } catch {
      /* không có claude */
    }
    return this.ref(this.cfg.executor);
  }

  /** Ghi token của lượt gọi phụ (cập nhật sổ) vào /usage và /trace. */
  auxUsage(phase: string): (u: Usage, ms: number) => void {
    const model = formatRef(this.cheapRef());
    return (u, ms) => {
      this.usage.add(model, u);
      this.tracer.add({ phase, model, wallMs: ms, inputTokens: u.inputTokens, outputTokens: u.outputTokens, cachedTokens: u.cachedTokens, chars: 0 });
    };
  }

  /** Sổ nhiệm vụ của phiên (tạo khi cần). */
  ledger(): Ledger {
    return (this.session.ledger ??= emptyLedger());
  }

  /**
   * Chuẩn bị ngữ cảnh cho model sắp trả lời:
   *  - hội thoại (nguyên văn nếu ngắn, tóm tắt + tin gần nhất nếu dài),
   *  - gói bàn giao từ sổ nhiệm vụ: ràng buộc nguyên văn, quyết định, file, code gần nhất.
   * Đổi model mà sổ chưa cập nhật phần mới: cập nhật ngay bằng model nhỏ trước khi bàn giao.
   */
  async handoff(label: string, history: ChatMessage[]): Promise<{ h: Handoff; switched: boolean; packet: string }> {
    if (this.summaryJob) {
      const end = this.busy("Đang cập nhật sổ nhiệm vụ");
      await this.summaryJob.catch(() => {});
      end();
    }
    const l = this.ledger();
    scanConstraints(l, history);
    const prev = this.session.lastModel;
    const switched = Boolean(prev && prev !== label && history.length > 1);
    if (switched && history.length - l.upto >= 3 && history.length >= 4) {
      const end = this.busy("Đang bàn giao ngữ cảnh", formatRef(this.cheapRef()));
      try {
        await updateLedger(l, history.slice(0, -1), this.cheapRef(), this.auxUsage("Bàn giao: cập nhật sổ"));
      } catch {
        /* vẫn bàn giao bằng phần heuristic */
      }
      end();
    }
    const h = buildHandoff(this.session, history);
    const packet =
      isEmptyLedger(l) && !switched
        ? ""
        : renderPacket(l, { code: h.summarized ? latestCode(history) : undefined, from: switched ? prev : undefined });
    if (switched) {
      const kept = [l.constraints.length && `${l.constraints.length} ràng buộc`, l.decisions.length && `${l.decisions.length} quyết định`]
        .filter(Boolean)
        .join(", ");
      this.note(
        `↪ ${prev} → ${label} · mang theo ${h.summarized ? "tóm tắt + " : ""}${h.recent} tin gần nhất${kept ? ` + sổ nhiệm vụ (${kept})` : ""} (~${fmtNum(h.tokens + Math.ceil(packet.length / 4))} token)`,
      );
    }
    return { h, switched, packet };
  }

  /** Sau mỗi lượt: lưu phiên, tóm tắt nền nếu hội thoại đã dài. */
  afterTurn(label: string): void {
    this.session.lastModel = label;
    this.save();
    this.kickSummary();
    this.emit({ type: "history" });
  }

  /** Tóm tắt chạy nền nếu hội thoại đã dài (sau mỗi lượt, khi mở lại phiên). */
  kickSummary(): void {
    if (this.summaryJob) return;
    const l = this.ledger();
    scanConstraints(l, this.history);
    const fresh = this.history.slice(l.upto);
    const freshChars = fresh.reduce((a, m) => a + m.content.length, 0);
    // Sổ nhiệm vụ: cập nhật nền mỗi ~3 lượt hoặc khi có nhiều nội dung mới (model nhỏ, chỉ trả phần thay đổi).
    const ledgerDue = this.history.length >= 4 && (fresh.length >= 6 || freshChars > 8000);
    const summaryDue = needsSummary(this.session, this.history);
    if (!ledgerDue && !summaryDue) return;
    const ref = this.cheapRef();
    const hist = this.history.slice();
    this.summaryJob = (async () => {
      if (ledgerDue) await updateLedger(l, hist, ref, this.auxUsage("Cập nhật sổ (nền)")).catch(() => false);
      if (summaryDue) await updateSummary(this.session, hist, ref).catch(() => {});
    })()
      .then(() => this.save())
      .catch(() => {})
      .finally(() => (this.summaryJob = undefined));
  }

  /** Model đang dùng theo chế độ (để hiện % hạn mức). */
  modelsInUse(): string[] {
    if (this.cfg.mode === "chat") return [this.cfg.model];
    if (this.cfg.mode === "agent") return [this.agentModel()];
    return [this.leadActive() ? formatRef(this.leadRef()) : this.cfg.planner, this.cfg.executor];
  }

  /** Token theo nền tảng của lượt gần nhất (hoặc lượt đang chạy). */
  turnTokenData(): TurnTokens[] {
    const by = new Map<string, TurnTokens>();
    for (const e of this.tracer.last) {
      const p = e.model.startsWith("claude:") ? "Claude" : e.model.startsWith("agy:") ? "agy" : e.model.split(":")[0]!;
      const v = by.get(p) ?? { provider: p, input: 0, output: 0, cached: 0 };
      v.input += e.inputTokens;
      v.output += e.outputTokens;
      v.cached += e.cachedTokens ?? 0;
      by.set(p, v);
    }
    return [...by.values()];
  }

  /** Model cho agent: model chat nếu là Claude, không thì claude:sonnet (agy chưa hỗ trợ xin phép từng thao tác). */
  agentModel(): string {
    return this.cfg.model.startsWith("claude:") ? this.cfg.model : "claude:sonnet";
  }

  /** Effort của một vai: riêng vai đó → effort chung (/effort) → undefined (mặc định của CLI). */
  effortOf(role: EffortRole): Effort | undefined {
    return this.cfg.efforts?.[role] ?? this.cfg.effort;
  }

  /** Effort cho một lần gọi model: đoán vai theo model đang gọi (executor/planner/chat). */
  effortForRef(ref: ModelRef): Effort | undefined {
    const s = formatRef(ref);
    if (this.cfg.mode === "orchestrator") {
      if (s === this.cfg.executor) return this.effortOf("executor");
      if (s === this.cfg.planner || s === formatRef(this.leadRef())) return this.effortOf("planner");
    }
    if (s === this.cfg.model) return this.effortOf("model");
    return this.cfg.effort;
  }

  setEffort(role: EffortRole, e: Effort | undefined): void {
    const m = { ...(this.cfg.efforts ?? {}) };
    if (e) m[role] = e;
    else delete m[role];
    this.cfg.efforts = Object.keys(m).length ? m : undefined;
  }

  effortSummary(): string {
    const row = (r: EffortRole) => {
      const own = this.cfg.efforts?.[r];
      const def = r === "review" ? "low" : r === "planner" && this.leadActive() ? ((this.cfg.orchBudget ?? "claude") === "claude" ? "low" : "medium") : "auto";
      return `  ${ROLE_NAME[r].padEnd(9)} ${c.bold(own ?? this.cfg.effort ?? def)}${own ? "" : c.gray(this.cfg.effort ? " (chung)" : " (mặc định)")}`;
    };
    return [`Effort (--effort gửi cho claude -p):`, ...EFFORT_ROLES.map(row), c.gray(`  /effort [vai] ${EFFORTS.join("|")}|auto · agy: mức nằm trong tên model`)].join("\n");
  }

  setModel(key: "model" | "planner" | "executor", spec: string): string {
    const r = this.ref(spec);
    this.cfg[key] = formatRef(r);
    if (key !== "model") this.cfg.preset = undefined; // đã chỉnh tay, không còn khớp preset
    this.saveCfg();
    const warn = r.provider.isConfigured() ? "" : c.yellow(` (chưa cấu hình: ${r.provider.authHint()})`);
    return `${key} → ${this.cfg[key]}${warn}`;
  }

  ref(spec: string): ModelRef {
    return this.registry.resolve(spec);
  }

  /** Tải sẵn danh sách model để gợi ý khi gõ. */
  warmModels(): void {
    this.modelsP = this.registry.allModels().then((m) => (this.modelCache = m)).catch(() => this.modelCache);
  }

  /** Skill + lệnh tuỳ chỉnh + plugin (quét lại tối đa mỗi 5 giây). */
  private extAt = 0;
  private extList: Invocable[] = [];
  exts(): Invocable[] {
    if (Date.now() - this.extAt > 5000) {
      try {
        this.extList = listInvocables(this.cfg);
      } catch {
        this.extList = [];
      }
      this.extAt = Date.now();
    }
    return this.extList;
  }
  refreshExts(): void {
    this.extAt = 0;
  }

  /** Bắt đầu hội thoại mới trong workspace hiện tại. */
  clearSession(): void {
    this.history = [];
    this.session = newSession(process.cwd(), this.ws.name);
    this.lastRun = undefined;
    this.agentAllow.clear();
    this.tracer.begin();
    this.emit({ type: "history" });
  }

  loadSession(s: Session): string {
    this.session = s;
    this.history = s.history;
    this.kickSummary();
    this.emit({ type: "history" });
    return c.gray(`  ⎿ Đã mở lại phiên "${s.title}" (${s.history.length} tin) · /clear để bắt đầu mới`);
  }

  /** Chuyển sang workspace: cd vào thư mục của nó, áp model/chế độ riêng, mở phiên gần nhất (nếu resume). */
  useWorkspace(name: string, resume = true): string {
    const ws = this.wsFile.list[name];
    if (!ws) return c.yellow(`Không có workspace ${name}. Tạo: /ws new ${name}`);
    if (this.history.length) this.save();
    this.wsFile.current = name;
    this.saveWs();
    const g = loadConfig();
    for (const k of WS_KEYS) (this.cfg as any)[k] = ws[k] ?? g[k];
    let warn = "";
    if (ws.dir) {
      if (dirOk(ws.dir)) process.chdir(ws.dir);
      else warn = c.yellow(` (không thấy thư mục ${ws.dir})`);
    }
    this.ws = ws;
    this.agentAllow.clear();
    this.lastRun = undefined;
    this.refreshExts();
    const last = resume ? listSessions(name === "default" ? process.cwd() : undefined, name)[0] : undefined;
    let tail = "";
    if (last) {
      this.session = last;
      this.history = last.history;
      this.kickSummary();
      tail = c.gray(`\n  ⎿ tiếp tục phiên "${last.title}" (${last.history.length} tin, ${timeAgo(last.updated)}) · /clear để bắt đầu mới`);
    } else {
      this.session = newSession(process.cwd(), name);
      this.history = [];
    }
    this.emit({ type: "state" });
    this.emit({ type: "history" });
    const own = WS_KEYS.filter((k) => ws[k] !== undefined).map((k) => `${k} ${ws[k]}`);
    return `${c.green("●")} Workspace ${c.bold(name)} ${c.gray(`· ${shortPath(process.cwd())}${own.length ? " · " + own.join(" · ") : ""}`)}${warn}${tail}`;
  }

  /** Áp preset orchestrator. */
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
    this.saveCfg();
    return `Orchestrator → ${c.bold(name)}: ${this.cfg.planner} lập kế hoạch → ${this.cfg.executor} thực thi` +
      `${p.review ? ", có duyệt lại" : ""}. Đã chuyển sang chế độ orchestrator.`;
  }

  /** /orchestrator style|budget|lead <giá trị>: trả chuỗi kết quả, hoặc undefined nếu không phải các lệnh này. */
  orchestratorSetting(arg: string): string | undefined {
    if (arg.startsWith("style")) {
      const v = arg.slice(5).trim();
      if (v === "lead" || v === "pipeline") {
        this.cfg.orchStyle = v;
        this.saveCfg();
      } else if (v) return c.yellow("Dùng /orchestrator style lead | pipeline");
      return `Kiểu orchestrator: ${c.bold(this.cfg.orchStyle)} ${c.gray(
        this.cfg.orchStyle === "lead"
          ? "· planner dẫn dắt trong 1 phiên liên tục, tự viết câu trả lời, giao việc dài cho executor"
          : "· planner lập kế hoạch → executor làm từng bước → duyệt",
      )}`;
    }
    if (arg.startsWith("budget")) {
      const v = arg.slice(6).trim();
      if (v === "eco" || v === "claude" || v === "balanced" || v === "quality") {
        this.cfg.orchBudget = v;
        this.saveCfg();
      } else if (v) return c.yellow("Dùng /orchestrator budget eco | claude | balanced | quality");
      const b = this.cfg.orchBudget ?? "claude";
      const desc = {
        eco: "agy (executor) dẫn dắt và tự viết, chỉ hỏi Claude Sonnet khi quyết định khó (tối đa 2 lần) và Haiku duyệt code dài",
        claude: "tiết kiệm token Claude: lead Haiku (việc thường) / Sonnet (việc khó), effort low, giao helper mọi phần viết > 8 dòng, kiểm cú pháp code trên máy, duyệt bằng executor khi có ràng buộc",
        balanced: "lead Sonnet (planner Opus) effort medium, Haiku duyệt khi có code hoặc ràng buộc",
        quality: "lead = planner, effort medium, Haiku duyệt mọi câu trả lời dài (như 0.11)",
      }[b];
      return `Mức dùng Claude: ${c.bold(b)} ${c.gray("· " + desc)}`;
    }
    if (arg.startsWith("lead")) {
      const v = arg.slice(4).trim();
      if (v) {
        this.cfg.leadModel = v === "auto" || v === "planner" ? v : formatRef(this.ref(v));
        this.saveCfg();
      }
      return `Model dẫn dắt (kiểu lead): ${c.bold(this.cfg.leadModel)} → ${formatRef(this.leadRef())} ${c.gray("· /orchestrator lead auto|planner|provider:model (auto: planner Opus thì dùng Sonnet cho đỡ hạn mức)")}`;
    }
    return undefined;
  }

  status(): string {
    const prov = this.registry.providers
      .map((p) => `  ${p.displayName}: ${p.isConfigured() ? c.green("đã cấu hình") : c.yellow("chưa cấu hình, " + p.authHint())}`)
      .join("\n");
    return [
      `Workspace: ${c.bold(this.ws.name)} · ${shortPath(process.cwd())}${this.ws.notes ? c.gray(" · có ghi chú") : ""}`,
      `Chế độ:   ${c.bold(this.cfg.mode)}`,
      `Chat:     ${this.cfg.model}`,
      `Agent:    ${this.agentModel()} · ${this.cfg.agentPerm === "edit" ? "tự sửa file" : this.cfg.agentPerm === "plan" ? "lập kế hoạch" : "hỏi trước khi sửa"}` +
        (this.cfg.permissions?.allow.length || this.cfg.permissions?.deny.length ? c.gray(` · luật: ${this.cfg.permissions.allow.length} allow, ${this.cfg.permissions.deny.length} deny`) : "") +
        (this.addDirs.length ? c.gray(` · thêm ${this.addDirs.length} thư mục`) : ""),
      `Style:    ${this.cfg.style} · dự phòng ${this.cfg.fallback} · thông báo ${this.cfg.notify ? `≥${this.cfg.notifyAfter}s` : "tắt"}${this.cfg.statusLine ? " · statusline" : ""}`,
      `Orchestrator${this.cfg.preset ? ` (preset ${c.bold(this.cfg.preset)})` : ""}:`,
      `  Kiểu:     ${this.leadActive() ? `lead (${this.leadLabel()} dẫn dắt, giao việc cho executor · mức ${this.cfg.orchBudget ?? "claude"})` : "pipeline"} ${c.gray("· /orchestrator style lead|pipeline · budget claude|balanced|quality")}`,
      `  Planner:  ${this.cfg.planner}`,
      `  Executor: ${this.cfg.executor}`,
      `  Review:   ${this.cfg.review ? "bật" : "tắt"} · tối đa ${this.cfg.maxSteps} bước` +
        (this.cfg.plannerNotes ? `\n  Chỉ dẫn:  ${this.cfg.plannerNotes}` : ""),
      `Nền tảng:\n${prov}`,
    ].join("\n");
  }

  contextReport(): string {
    const t = this.contextTokens();
    const limit = 200_000;
    const pct = Math.min(1, t / limit);
    const bar = "█".repeat(Math.round(pct * 30)).padEnd(30, "░");
    return `Ngữ cảnh: ${c.orange(bar)} ~${fmtNum(t)} token (${this.history.length} tin)\n` +
      c.gray(`  Mỗi lượt gửi lại toàn bộ ngữ cảnh. agy tự nạp thêm ~17k token (phần lớn được cache). Gõ /compact để tóm tắt.`);
  }

  // ───────────── chạy một lượt ─────────────

  private turnSeq = 0;
  /** Đang có lượt chạy. */
  get running(): boolean {
    return Boolean(this.abort);
  }

  /** Chạy fn như một lượt: có thể dừng (stop()), phát turn-start/turn-end, bắt lỗi. Trả về ok. */
  async runTurn(fn: () => Promise<void>, prompt = ""): Promise<{ ok: boolean; aborted: boolean; error?: string; ms: number }> {
    this.turnImages = [];
    const ac = (this.abort = new AbortController());
    const turnId = `t${++this.turnSeq}`;
    const t0 = Date.now();
    this.emit({ type: "turn-start", turnId, mode: this.cfg.mode, prompt });
    let ok = true;
    let error: string | undefined;
    try {
      await fn();
    } catch (e) {
      ok = false;
      error = (e as Error).message;
      this.blockAbort();
    } finally {
      this.abort = undefined;
    }
    const r = { ok, aborted: ac.signal.aborted, error: ac.signal.aborted ? undefined : error, ms: Date.now() - t0 };
    this.emit({ type: "turn-end", turnId, ...r });
    return r;
  }

  /** Dừng lượt đang chạy. */
  stop(): void {
    this.abort?.abort();
  }

  /**
   * Gửi một câu hỏi thường (không phải lệnh /, !): hook UserPromptSubmit/SessionStart/Stop, điểm khôi phục, chạy theo chế độ.
   * runner: CLI bọc thêm phím Esc/Ctrl+C và dòng cuối lượt.
   */
  async submit(line: string, runner: (fn: () => Promise<void>) => Promise<unknown> = (fn) => this.runTurn(fn, line)): Promise<void> {
    if (this.cfg.hooks) {
      if (!this.sessionStarted) {
        this.sessionStarted = true;
        const st = await runHooks(this.cfg.hooks, "SessionStart", { session_id: this.session.id, source: "startup" });
        if (st.context) this.hookContext.push(st.context);
      }
      const h = await runHooks(this.cfg.hooks, "UserPromptSubmit", { session_id: this.session.id, prompt: line });
      if (h.blocked) {
        this.note(`⎿ Hook chặn câu hỏi: ${h.blocked}`, "warn");
        return;
      }
      if (h.context) this.hookContext.push(h.context);
    }
    this.cps().begin(this.history.length, line, this.cfg.mode);
    this.lastPrompt = line;
    await runner(() => this.runByMode(line));
    if (this.cfg.hooks?.Stop) {
      const last = [...this.history].reverse().find((m) => m.role === "assistant");
      await runHooks(this.cfg.hooks, "Stop", { session_id: this.session.id, prompt: line, last_assistant_message: last?.content ?? "" });
    }
  }

  /** Gửi một prompt theo chế độ đang dùng. */
  runByMode(text: string): Promise<void> {
    return this.cfg.mode === "chat" ? this.chat(text) : this.cfg.mode === "agent" ? this.agent(text) : this.orchestrate(text);
  }

  /**
   * Gọi skill hoặc lệnh tuỳ chỉnh: đưa nội dung vào prompt rồi chạy (không tự bọc lượt).
   * Skill/lệnh thường cần chạy script, đọc file và dựa vào hook của plugin (SessionStart…).
   * Chat/orchestrator gọi model không có tool, nên lượt này chạy bằng agent (claude có tool, hỏi trước khi chạy lệnh/sửa file),
   * nạp plugin bằng --plugin-dir để Claude Code tự chạy hook của plugin, và cho đọc thư mục skill.
   */
  async runSkill(it: Invocable, args: string): Promise<void> {
    const claudeOk = this.registry.providers.some((p) => p.id === "claude" && p.isConfigured());
    if (!claudeOk) return this.runByMode(buildInvocation(it, args, false));
    if (this.cfg.mode !== "agent")
      this.note(`⎿ Skill cần chạy lệnh/đọc file: lượt này chạy ở chế độ agent (${this.agentModel()}, hỏi trước khi chạy lệnh hoặc sửa file)`);
    const prompt = buildInvocation(it, args, true);
    const dir = it.kind === "skill" ? it.dir : dirname(it.file);
    return this.agent(prompt, { pluginDirs: it.pluginRoot ? [it.pluginRoot] : [], addDirs: [it.pluginRoot ?? dir] });
  }

  /**
   * Gọi model, phát sự kiện tiến trình: phase-start, text (lượt final) / phase-status, phase-end.
   * Trong khối orchestrator, mỗi lượt là một dòng (step).
   */
  async runModel(phase: Phase, ref: ModelRef, req: ChatRequest): Promise<ChatResult> {
    let model = formatRef(ref);
    // Câu trả lời cuối của orchestrator: thu gọn khối tiến trình trước khi hiện chữ.
    if (this.block && phase.final) this.collapseBlock();
    const inBlock = Boolean(this.block);
    const key = phase.key ?? phase.label;
    const show = phase.final;
    if (inBlock) {
      this.stepAdd(key, phase.label);
      this.stepSet(key, { state: "run", meta: model });
    }
    this.emit({ type: "phase-start", key, label: phase.label, model, kind: phase.kind, final: show, header: phase.header !== false, spin: phase.spin ?? phase.label, inBlock });
    const t0 = Date.now();
    let first: number | undefined;
    let chars = 0;
    let streamed = false;
    const onText = (d: string) => {
      if (first === undefined) first = Date.now() - t0;
      chars += d.length;
      if (show) {
        streamed = true;
        this.streamedFinal = true;
        this.emit({ type: "text", key, delta: d });
      } else if (inBlock) this.stepSet(key, { meta: `${model} · ${fmtNum(chars)} ký tự` });
      else this.emit({ type: "phase-status", key, status: `${fmtNum(chars)} ký tự` });
    };
    const onStatus = (st: string) => (inBlock ? this.stepSet(key, { meta: `${model} · ${st}` }) : this.emit({ type: "phase-status", key, status: st }));
    let res: ChatResult;
    try {
      // Hết hạn mức (số liệu từ CLI): chuyển ngay sang model dự phòng thay vì chờ lỗi.
      const fb = this.fallbackFor(model);
      const left = quotaLeft(model);
      if (fb && left !== undefined && left <= 0.01) {
        this.note(`↪ ${model} đã hết hạn mức · dùng ${formatRef(fb)}`, "warn");
        ref = fb;
        req = { ...req, model: fb.model };
      }
      try {
        res = await ref.provider.chat({ ...req, effort: req.effort ?? this.effortForRef(ref), onText, onStatus });
      } catch (e) {
        const fb2 = this.fallbackFor(formatRef(ref));
        if (!fb2 || this.abort?.signal.aborted || chars > 0 || !LIMIT_RE.test((e as Error).message)) throw e;
        this.emit({ type: "phase-status", key, status: `chuyển sang ${formatRef(fb2)}` });
        this.note(`↪ ${formatRef(ref)}: ${(e as Error).message.replace(/^[\s\S]*?thoát với mã \d+:\s*/, "").slice(0, 100)} · thử lại bằng ${formatRef(fb2)}`, "warn");
        ref = fb2;
        res = await ref.provider.chat({ ...req, model: fb2.model, effort: req.effort ?? this.cfg.effort, onText, onStatus });
      }
    } catch (e) {
      if (inBlock) this.stepSet(key, { state: "fail" });
      this.emit({ type: "phase-end", key, label: phase.label, model, kind: phase.kind, ms: Date.now() - t0, ok: false, streamed, final: show, inBlock });
      throw e;
    }
    const wall = Date.now() - t0;
    model = formatRef(ref);
    this.usage.add(model, res.usage);
    this.tracer.add({
      phase: phase.label.length > 40 ? phase.label.slice(0, 39) + "…" : phase.label,
      model,
      wallMs: wall,
      firstTokenMs: first,
      apiMs: res.apiMs,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      cachedTokens: res.usage.cachedTokens,
      chars,
    });
    const tokens = `in ${fmtNum(res.usage.inputTokens)} · out ${fmtNum(res.usage.outputTokens)}`;
    this.runLog.push({ title: phase.label, meta: `${model} · ${fmtSec(wall)} · ${tokens}`, body: res.text });
    if (inBlock)
      this.stepSet(key, { state: "done", meta: this.cfg.verbose || key.startsWith("d:") ? `${model.replace(/^(claude|agy):/, "")} · ${tokens}` : model });
    if (!streamed && show && res.text) this.streamedFinal = true; // provider không stream: giao diện hiện cả khối từ text
    this.emit({ type: "phase-end", key, label: phase.label, model, kind: phase.kind, ms: wall, usage: res.usage, ok: true, streamed, final: show, inBlock, text: res.text });
    return res;
  }

  /** Model dự phòng cho model đang lỗi/hết hạn mức (khác nền tảng), hoặc undefined. */
  fallbackFor(model: string): ModelRef | undefined {
    const f = this.cfg.fallback ?? "auto";
    if (f === "off") return undefined;
    const prov = model.split(":")[0];
    const cands = f === "auto" ? [this.cfg.executor, this.cfg.planner, this.cfg.model, prov === "claude" ? "agy:gemini-pro-orchestrator" : "claude:sonnet"] : [f];
    for (const cnd of cands) {
      try {
        const r = this.ref(cnd);
        if (formatRef(r) !== model && (f !== "auto" || r.provider.id !== prov) && r.provider.isConfigured()) return r;
      } catch {
        /* bỏ */
      }
    }
    return undefined;
  }

  // ───────────── chat ─────────────

  async chat(input: string): Promise<void> {
    const r = this.ref(this.cfg.model);
    const label = formatRef(r);
    const content = this.prepare(input);
    this.history.push(this.turnImages.length ? { role: "user", content, images: this.turnImages } : { role: "user", content });
    try {
      const { h, switched, packet } = await this.handoff(label, this.history);
      const lastMsg = h.messages[h.messages.length - 1];
      if (this.turnImages.length && lastMsg && !lastMsg.images) h.messages[h.messages.length - 1] = { ...lastMsg, images: this.turnImages };
      this.tracer.begin();
      const system = [SYSTEM_PROMPT, stylePrompt(this.cfg.style), this.wsNotes(), switched ? HANDOFF_NOTE : "", packet].filter(Boolean).join("\n\n");
      const res = await this.runModel({ kind: "step", label: "Trả lời", final: true, header: false }, r, {
        model: r.model,
        system,
        messages: h.messages,
        signal: this.abort?.signal,
      });
      // Vừa đổi model mà có ràng buộc: luôn soát lại theo từng ràng buộc (kiểm tra model mới đã hiểu đúng).
      const final = await this.selfCheck(input, res.text, r, h.messages, switched && this.ledger().constraints.length > 0, system);
      this.history.push({ role: "assistant", content: final, model: label });
      this.afterTurn(label);
    } catch (e) {
      this.history.pop(); // bỏ câu hỏi lỗi để lịch sử luân phiên user/assistant
      throw e;
    }
  }

  /**
   * Chat: tự soát câu trả lời bằng model nhỏ (claude:haiku). Chỉ viết lại khi người soát thấy lỗi thật.
   * auto: chỉ soát khi có code hoặc trả lời dài; on: luôn soát; off: không.
   */
  async selfCheck(question: string, answer: string, ref: ModelRef, messages: ChatMessage[], force = false, system?: string): Promise<string> {
    const mode = this.cfg.chatReview;
    if (mode === "off" || !answer.trim()) return answer;
    if (mode === "auto" && !force && !(/```/.test(answer) || answer.length > 1500)) return answer;
    const rules = constraintList(this.session.ledger);
    const checker = this.cheapRef();
    const t0 = Date.now();
    const rev = await this.runModel({ kind: "review", label: "Tự soát câu trả lời", spin: "Đang tự soát", final: false }, checker, {
      model: checker.model,
      system: REVIEW_SYSTEM,
      messages: [
        {
          role: "user",
          content:
            (rules ? `Ràng buộc người dùng đã đặt từ trước (kiểm TỪNG cái; vi phạm cái nào cũng là chưa đạt, ghi "Vi phạm [Cx]: …"):\n${rules}\n\n` : "") +
            `Yêu cầu của người dùng:\n${question}\n\nCâu trả lời cần duyệt:\n${answer.slice(0, 24000)}`,
        },
      ],
      maxTokens: 1024,
      effort: this.cfg.efforts?.review ?? "low", // chỉ chấm điểm: không cần suy nghĩ dài
      signal: this.abort?.signal,
    });
    const r = parseReview(rev.text);
    const who = formatRef(checker).replace(/^(claude|agy):/, "");
    if (r.pass || r.skipped || !r.issues.length) {
      this.note(`⎿ Đã tự soát (${who}): ${reviewLine(r)} · ${fmtSec(Date.now() - t0)}`);
      return answer;
    }
    this.note(`⎿ Tự soát (${who}): ${reviewLine(r)} · ${r.issues.slice(0, 3).join("; ")}`, "warn");
    const fixed = await this.runModel({ kind: "fix", label: "Bản đã sửa", final: true }, ref, {
      model: ref.model,
      system: system ?? [SYSTEM_PROMPT, stylePrompt(this.cfg.style), this.wsNotes()].filter(Boolean).join("\n"),
      messages: [
        ...messages,
        { role: "assistant", content: answer },
        {
          role: "user",
          content: `Người duyệt thấy câu trả lời trên có vấn đề:\n${r.issues.map((i) => "- " + i).join("\n")}\n${r.fix ? "Cách sửa: " + r.fix + "\n" : ""}Hãy viết lại bản hoàn chỉnh đã sửa (không nhắc đến việc duyệt).`,
        },
      ],
      signal: this.abort?.signal,
    });
    return fixed.text.trim() || answer;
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
    this.session.summary = undefined;
    this.save();
    this.emit({ type: "history" });
    return `Đã tóm tắt: ngữ cảnh ~${fmtNum(before)} → ~${fmtNum(this.contextTokens())} token.`;
  }

  /** /btw: hỏi nhanh bên lề, không lưu vào hội thoại. */
  async btw(q: string): Promise<void> {
    const r = this.ref(this.cfg.mode === "orchestrator" ? this.cfg.executor : this.cfg.model);
    const h = buildHandoff(this.session, [...this.history, { role: "user", content: q }]);
    this.note(`(bên lề · không lưu vào hội thoại)`);
    await this.runModel({ kind: "step", label: "Bên lề", final: true, header: false }, r, {
      model: r.model,
      system: [SYSTEM_PROMPT, "Đây là câu hỏi bên lề: trả lời thật ngắn.", this.wsNotes()].filter(Boolean).join("\n\n"),
      messages: h.messages,
      signal: this.abort?.signal,
    });
  }

  // ───────────── agent ─────────────

  /** Xin phép một thao tác của agent (giao diện trả lời bằng answer(id, once|always|rule|deny)). */
  async askPermission(tool: string, input: any): Promise<Decision> {
    const rule = suggestRule(tool, input);
    const v = await this.request<Decision>(
      (id) => ({ type: "permission", id, tool, title: stripAnsi(toolTitle(tool, input, process.cwd())), preview: toolPreview(tool, input).map(stripAnsi), input, rule }),
      "deny",
    );
    if (v === "rule") {
      const p = (this.cfg.permissions ??= { allow: [], deny: [] });
      if (!p.allow.includes(rule)) p.allow.push(rule);
      this.saveCfg();
      this.note(`⎿ Đã lưu luật allow ${rule} · /permissions để xem/xoá`);
    }
    return ["once", "always", "rule", "deny"].includes(v) ? v : "deny";
  }

  /** Chế độ plan: trình kế hoạch, chờ duyệt (edit | ask | no). */
  async approvePlan(plan: string): Promise<PlanDecision> {
    const v = await this.request<PlanDecision>((id) => ({ type: "plan-approval", id, plan }), "no");
    return ["edit", "ask", "no"].includes(v) ? v : "no";
  }

  async agent(input: string, extra: { pluginDirs?: string[]; addDirs?: string[] } = {}): Promise<void> {
    const prompt = this.prepare(input);
    const model = this.agentModel();
    const label = `agent ${model}`;
    const s = this.session;
    let full = prompt;
    let agentPacket = "";
    if (this.history.length && (!s.agentSessionId || (s.agentUpto ?? 0) < this.history.length)) {
      // Agent (claude) chỉ nhớ các lượt agent của nó: đưa thêm phần hội thoại với model khác.
      const { h, packet } = await this.handoff(label, [...this.history, { role: "user", content: prompt }]);
      agentPacket = packet;
      const since = s.agentSessionId ? this.history.slice(s.agentUpto ?? 0) : undefined;
      const ctx = since
        ? handoffText({ messages: since, summarized: false, recent: since.length, tokens: 0 }, 12000)
        : handoffText({ ...h, messages: h.messages.slice(0, -1) });
      if (ctx)
        full = `${since ? "Trong lúc đó, hội thoại tiếp tục với model khác" : "Ngữ cảnh hội thoại trước đó"}:\n${ctx}\n\n---\nYêu cầu mới:\n${prompt}`;
    }
    if (!this.cfg.model.startsWith("claude:") && !this.warnedAgentModel) {
      this.warnedAgentModel = true;
      this.note(`⎿ Agent dùng Claude (${model}): agy chưa hỗ trợ hỏi phép từng thao tác.`, "warn");
    }
    this.tracer.begin();
    this.emit({ type: "agent-start", model });
    const res = await runAgentTurn({
      model: model.replace(/^claude:/, ""),
      prompt: full,
      cwd: process.cwd(),
      perm: this.cfg.agentPerm,
      resume: this.session.agentSessionId,
      alwaysAllow: this.agentAllow,
      signal: this.abort?.signal,
      ask: (t, i) => this.askPermission(t, i),
      system: [stylePrompt(this.cfg.style), this.wsNotes(), skillIndex(this.exts()), agentPacket].filter(Boolean).join("\n\n"),
      stats: this.cfg.verbose,
      effort: this.effortOf("model"),
      rules: this.cfg.permissions,
      onBeforeEdit: (p) => this.cps().backup(p),
      approvePlan: (p) => this.approvePlan(p),
      addDirs: [...this.addDirs, ...(extra.addDirs ?? []), ...new Set(this.turnImages.map((p) => dirname(p)))],
      images: this.turnImages,
      pluginDirs: extra.pluginDirs,
      quiet: !this.agentInline,
      onEvent: (e) => {
        if (e.type === "text") this.emit({ type: "agent-text", delta: e.delta });
        else if (e.type === "text-end") this.emit({ type: "agent-text-end" });
        else if (e.type === "status") this.emit({ type: "agent-status", status: e.status });
        else this.emit(e);
      },
    });
    if (res.perm !== this.cfg.agentPerm) {
      this.cfg.agentPerm = res.perm;
      this.saveCfg();
      this.note(`⎿ Agent → ${res.perm === "edit" ? "tự sửa file" : "hỏi trước khi sửa"} (đã duyệt kế hoạch)`);
    }
    if (res.log.length)
      this.lastRun = { title: `Agent · ${prompt.replace(/\s+/g, " ").slice(0, 60)}`, sections: [...res.log, { title: "Câu trả lời", body: res.text }] };
    this.usage.add(model, res.usage);
    this.tracer.add({
      phase: "Agent",
      model,
      wallMs: res.wallMs,
      apiMs: res.apiMs,
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      cachedTokens: res.usage.cachedTokens,
      chars: res.text.length,
    });
    if (res.sessionId) this.session.agentSessionId = res.sessionId;
    // Ghi lại thao tác (file đã sửa, lệnh đã chạy) để model khác biết agent đã làm gì.
    const acts = res.log.map((x) => x.title).filter((t) => /^(Edit|Write|MultiEdit|Bash)\(/.test(t));
    for (const t of acts) {
      const m = t.match(/^(Edit|Write|MultiEdit)\((.+)\)$/);
      if (m) addArtifact(this.ledger(), m[2]!, "agent đã sửa");
    }
    const actNote = acts.length ? `\n\n_(Agent đã thực hiện: ${[...new Set(acts)].slice(0, 12).join("; ")})_` : "";
    this.history.push(
      this.turnImages.length ? { role: "user", content: prompt, images: this.turnImages } : { role: "user", content: prompt },
      { role: "assistant", content: res.text + actNote, model: label },
    );
    this.session.agentUpto = this.history.length;
    this.afterTurn(label);
  }

  // ───────────── orchestrator ─────────────

  async orchestrate(task: string): Promise<void> {
    task = this.prepare(task);
    if (this.cfg.orchStyle !== "pipeline" && this.cfg.orchBudget === "eco") {
      try {
        return await this.ecoOrchestrate(task);
      } catch (e) {
        if (this.abort?.signal.aborted) throw e;
        this.note(`⎿ Eco lỗi: ${(e as Error).message.slice(0, 140)} · chạy lại kiểu pipeline`, "warn");
      }
    }
    if (this.cfg.orchStyle !== "pipeline" && this.cfg.orchBudget !== "eco") {
      if (this.leadRef().provider.id === "claude") {
        try {
          return await this.leadOrchestrate(task);
        } catch (e) {
          if (this.abort?.signal.aborted) throw e;
          // lead lỗi (từ chối, quá tải…): chạy lại bằng pipeline để vẫn có câu trả lời
          this.note(`⎿ Lead lỗi: ${(e as Error).message.slice(0, 140)} · chạy lại kiểu pipeline`, "warn");
        }
      }
      if (!this.warnedLead) {
        this.warnedLead = true;
        this.note("⎿ Kiểu lead cần planner là Claude (phiên liên tục qua claude -p); planner hiện là agy nên dùng kiểu pipeline.");
      }
    }
    const planner = this.ref(this.cfg.planner);
    const executor = this.ref(this.cfg.executor);
    const label = `orchestrator ${formatRef(planner)} → ${formatRef(executor)}`;
    const { h, switched, packet } = await this.handoff(label, [...this.history, { role: "user", content: task }]);
    const ctx = handoffText({ ...h, messages: h.messages.slice(0, -1) });
    const short = (r: ModelRef) => formatRef(r).replace(/^(claude|agy):/, "");
    this.tracer.begin();
    this.runLog = [];
    this.streamedFinal = false;
    let plan: Plan | undefined;
    this.blockStart(`Orchestrator · ${short(planner)} → ${short(executor)}`);
    this.stepAdd("plan", "Lập kế hoạch");
    const saveRun = (answer?: string) => {
      const sections: Section[] = [];
      if (plan)
        sections.push({
          title: `Kế hoạch · ${plan.steps.length} bước`,
          meta: this.runLog[0]?.meta,
          body:
            (plan.goal ? `**Mục tiêu:** ${plan.goal}\n\n` : "") +
            (plan.notes ? `**Ghi chú cho executor:** ${plan.notes}\n\n` : "") +
            plan.steps.map((s) => `${s.id}. **${s.title}** — ${s.instruction}`).join("\n"),
          open: true,
        });
      sections.push(...this.runLog.slice(plan ? 1 : 0));
      if (answer) sections.push({ title: "Câu trả lời cuối", body: answer });
      this.lastRun = { title: `Orchestrator · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
    };
    let res;
    let planN = 0;
    try {
      res = await runOrchestrated(task, ctx, {
        planner,
        executor,
        run: (phase, ref, req) => this.runModel(phase, ref, req),
        review: this.cfg.review,
        rounds: this.cfg.reviewRounds,
        skipPlan: isSimpleTask(task),
        maxSteps: this.cfg.maxSteps,
        plannerNotes: this.cfg.plannerNotes,
        context: [stylePrompt(this.cfg.style), this.wsNotes(), switched ? HANDOFF_NOTE : ""].filter(Boolean).join("\n"),
        packet,
        constraints: constraintList(this.session.ledger),
        onNotes: (notes) => addAssumptions(this.ledger(), notes),
        signal: this.abort?.signal,
        onPlan: (p) => {
          planN++;
          if (!plan) this.stepSet("plan", { state: "done", meta: isSimpleTask(task) ? "việc đơn giản, bỏ qua" : undefined });
          plan = p;
          const tag = planN === 1 ? "" : `#${planN - 1}`;
          for (const st of p.steps) this.stepAdd(`step${tag}:${st.id}`, stepLabel(st, p.steps.length));
        },
        onReview: (key, _round, r) => {
          this.stepSet(key, { state: r.pass ? "done" : "fail", meta: reviewLine(r) });
          const log = this.runLog[this.runLog.length - 1];
          if (log) log.body = reviewMarkdown(r);
        },
      });
    } catch (e) {
      this.blockAbort();
      saveRun();
      throw e;
    }
    const done = res.reviews.filter((r) => !r.skipped);
    const last = done[done.length - 1];
    const note = !this.cfg.review
      ? "không duyệt"
      : !last
        ? "ngắn, không cần duyệt"
        : last.pass
          ? `${res.fixes ? `sửa ${res.fixes} lần → ` : ""}đạt ${last.score}/10`
          : `sau ${res.fixes} lần sửa vẫn chưa đạt (tốt nhất ${Math.max(...done.map((r) => r.score))}/10)`;
    this.collapseBlock(`kế hoạch ${plan?.steps.length ?? 1} bước · ${note}`);
    if (!this.streamedFinal) this.emit({ type: "answer", text: res.answer });
    if (last && !last.pass && last.issues.length) this.note(`⎿ Người duyệt còn lưu ý: ${last.issues.slice(0, 2).join("; ")}`, "warn");
    saveRun(res.answer);
    this.history.push(this.userMsg(task), { role: "assistant", content: res.answer, model: label });
    this.afterTurn(label);
    if (this.cfg.verbose) this.note(`⎿ tổng ${fmtSec(this.tracer.totalMs())}`);
  }

  /** Orchestrator đang chạy kiểu lead (cần lead là Claude). */
  leadActive(): boolean {
    try {
      return this.cfg.orchStyle !== "pipeline" && this.leadRef().provider.id === "claude";
    } catch {
      return false;
    }
  }

  /**
   * Kiểu eco: executor (agy) dẫn dắt trong một hội thoại agy liên tục và tự viết hết.
   * Chỉ gọi Claude khi agy xin tư vấn quyết định khó (khối aic-consult) và để duyệt code dài (đạt/không đạt).
   */
  async ecoOrchestrate(task: string): Promise<void> {
    const lead = this.ref(this.cfg.executor);
    const lm = formatRef(lead);
    const p = this.ref(this.cfg.planner);
    const advisor = p.provider.id === "claude" && /opus/i.test(p.model) ? this.ref("claude:sonnet") : p;
    const am = formatRef(advisor);
    const label = `orchestrator eco ${lm} (+${am})`;
    const short = (m: string) => m.replace(/^(claude|agy):/, "");
    const s = this.session;
    const maxConsult = 2;
    const l = this.ledger();
    scanConstraints(l, [...this.history, { role: "user", content: task }]);
    const constraints = constraintList(s.ledger);
    let resume = s.eco && s.eco.model === lm ? s.eco : undefined;
    let first: string;
    if (resume) {
      const since = this.history.slice(resume.upto);
      first =
        (since.length ? `Trong lúc đó hội thoại tiếp tục với model khác:\n${handoffText({ messages: since, summarized: false, recent: since.length, tokens: 0 }, 12000)}\n\n---\n` : "") +
        `Yêu cầu mới của người dùng:\n${task}`;
    } else {
      const { h, packet } = await this.handoff(label, [...this.history, { role: "user", content: task }]);
      const ctx = handoffText({ ...h, messages: h.messages.slice(0, -1) });
      first = [packet, ctx ? `Ngữ cảnh hội thoại trước đó:\n${ctx}` : "", `Yêu cầu của người dùng:\n${task}`].filter(Boolean).join("\n\n");
    }
    if (constraints) first = `RÀNG BUỘC của người dùng (bắt buộc tuân thủ):\n${constraints}\n\n${first}`;
    const system = [ECO_SYSTEM.replace("{N}", String(maxConsult)), stylePrompt(this.cfg.style), this.wsNotes(), this.cfg.plannerNotes ? `Chỉ dẫn thêm từ người dùng: ${this.cfg.plannerNotes}` : ""]
      .filter(Boolean)
      .join("\n\n");

    this.tracer.begin();
    this.runLog = [];
    this.streamedFinal = false;
    this.blockStart(`Orchestrator eco · ${short(lm)} dẫn · ${short(am)} tư vấn`);
    const sections: Section[] = [];
    let turn = 0;
    const leadTurn = async (content: string, what: string): Promise<string> => {
      turn++;
      const conv = s.eco && s.eco.model === lm ? s.eco : undefined;
      const r = await this.runModel({ kind: "step", key: `eco:${turn}`, label: `${short(lm)}: ${what}`, spin: "Đang làm", final: false }, lead, {
        model: lead.model,
        system: conv ? undefined : system,
        messages: [{ role: "user", content }],
        resume: conv?.conv,
        prevTotals: conv?.totals,
        signal: this.abort?.signal,
      });
      if (r.sessionId) s.eco = { conv: r.sessionId, model: lm, totals: r.totals, upto: s.eco?.upto ?? this.history.length };
      const sp = splitNotes(r.text);
      if (sp.notes.length) addAssumptions(l, sp.notes);
      sections.push({ title: `${short(lm)} · lượt ${turn}`, meta: this.runLog[this.runLog.length - 1]?.meta, body: sp.text });
      return sp.text;
    };
    let answer = "";
    let consulted = 0;
    let note = "";
    try {
      if (!resume) s.eco = undefined;
      answer = await leadTurn(first, "làm việc");
      for (;;) {
        const qs = parseConsults(answer);
        if (!qs.length) break;
        const parts: string[] = [];
        for (const q of qs) {
          if (consulted >= maxConsult) {
            parts.push(`<consult-result>Hết lượt hỏi; tự quyết định.</consult-result>`);
            continue;
          }
          consulted++;
          const r = await this.runModel({ kind: "step", key: `consult:${consulted}`, label: `↳ hỏi ${short(am)}: ${q.question.replace(/\s+/g, " ").slice(0, 80)}`, spin: "Đang hỏi chuyên gia", final: false }, advisor, {
            model: advisor.model,
            system: "Bạn là chuyên gia tư vấn cho một model khác. Trả lời thẳng quyết định và lý do then chốt, tối đa 150 từ, không viết code dài.",
            messages: [{ role: "user", content: (constraints ? `Ràng buộc của người dùng:\n${constraints}\n\n` : "") + `Câu hỏi: ${q.question}\n\nDữ kiện:\n${q.context}` }],
            effort: "low",
            signal: this.abort?.signal,
          });
          sections.push({ title: `Hỏi ${am}`, meta: this.runLog[this.runLog.length - 1]?.meta, body: `**Hỏi:** ${q.question}\n\n${r.text}` });
          parts.push(`<consult-result>\n${r.text.trim()}\n</consult-result>`);
        }
        answer = await leadTurn(parts.join("\n\n") + "\n\nViết tiếp và hoàn thành câu trả lời cuối.", "viết tiếp theo lời khuyên");
      }
      // Code dài: Haiku duyệt đạt/không đạt; kiểm cú pháp trên máy trước.
      for (let round = 1; round <= this.cfg.reviewRounds; round++) {
        const ck = checkCode(answer);
        let issues = ck.issues.map((i) => `khối ${i.block} (${i.lang}) lỗi cú pháp: ${i.error}`);
        if (!issues.length && this.cfg.review && codeLines(answer) >= 25) {
          const gate = this.haikuOr(lead);
          const rv = await this.runModel({ kind: "review", key: `review:${round}`, label: `Duyệt lần ${round}`, spin: "Đang duyệt", final: false }, gate, {
            model: gate.model,
            system: REVIEW_SHORT,
            messages: [{ role: "user", content: (constraints ? `RÀNG BUỘC:\n${constraints}\n\n` : "") + `Yêu cầu:\n${task}\n\nCâu trả lời:\n${answer.slice(0, 24000)}` }],
            maxTokens: 400,
            effort: this.cfg.efforts?.review ?? "low",
            signal: this.abort?.signal,
          });
          const r = parseReview(rv.text);
          this.stepSet(`review:${round}`, { state: r.pass ? "done" : "fail", meta: reviewLine(r) });
          sections.push({ title: `Duyệt lần ${round}`, body: reviewMarkdown(r) });
          note = r.skipped ? "" : r.pass ? `đạt ${r.score}/10` : `chưa đạt ${r.score}/10`;
          if (!r.pass && !r.skipped) issues = r.issues.length ? r.issues : ["chưa đạt"];
        } else if (ck.checked) this.stepAdd(`check:${round}`, ck.issues.length ? `Kiểm cú pháp: ${ck.issues.length} lỗi` : `Kiểm cú pháp ${ck.checked} khối code`, ck.issues.length ? "fail" : "done");
        if (!issues.length) break;
        answer = await leadTurn(`Người kiểm tra thấy vấn đề:\n${issues.map((i) => `- ${i}`).join("\n")}\nSửa và viết lại BẢN HOÀN CHỈNH câu trả lời cuối (không nhắc việc kiểm tra).`, `sửa ${issues.length} vấn đề`);
      }
      answer = answer.replace(/```aic-consult[\s\S]*?```/g, "").trim();
    } catch (e) {
      this.blockAbort();
      this.lastRun = { title: `Orchestrator eco · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
      throw e;
    }
    this.collapseBlock(`eco ${turn} lượt · hỏi Claude ${consulted} lần${note ? " · " + note : ""}`);
    this.emit({ type: "answer", text: answer });
    sections.push({ title: "Câu trả lời cuối", body: answer });
    this.lastRun = { title: `Orchestrator eco · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
    this.history.push(this.userMsg(task), { role: "assistant", content: answer, model: label });
    if (s.eco) s.eco.upto = this.history.length;
    this.afterTurn(label);
    if (this.cfg.verbose) this.note(`⎿ tổng ${fmtSec(this.tracer.totalMs())}`);
  }

  /** claude:haiku nếu dùng được, không thì model dự phòng. */
  haikuOr(alt: ModelRef): ModelRef {
    try {
      const r = this.ref("claude:haiku");
      if (r.provider.isConfigured()) return r;
    } catch {
      /* không có claude */
    }
    return alt;
  }

  /** Tên lead hiển thị: chế độ tiết kiệm tự chọn Haiku/Sonnet theo độ khó. */
  leadLabel(): string {
    if (this.cfg.orchBudget === "eco") return `${this.cfg.executor} (eco, hỏi Claude khi khó)`;
    const p = this.ref(this.cfg.planner);
    if ((this.cfg.leadModel ?? "auto") === "auto" && (this.cfg.orchBudget ?? "claude") === "claude" && p.provider.id === "claude" && /opus|sonnet/i.test(p.model))
      return "claude:haiku/sonnet (tự chọn)";
    return formatRef(this.leadRef());
  }

  /** Model dẫn dắt của kiểu lead: auto = planner, riêng Opus thì dùng Sonnet (đỡ hạn mức 5h; Opus vẫn dùng khi đặt rõ). */
  leadRef(task?: string): ModelRef {
    const v = this.cfg.leadModel ?? "auto";
    if (v !== "auto" && v !== "planner") return this.ref(v);
    const p = this.ref(this.cfg.planner);
    const budget = this.cfg.orchBudget ?? "claude";
    if (v === "planner" || budget === "quality" || p.provider.id !== "claude") return p;
    const strong = /opus|sonnet/i.test(p.model);
    if (budget === "balanced") return /opus/i.test(p.model) ? this.ref("claude:sonnet") : p;
    // tiết kiệm: việc thường → Haiku dẫn; việc cần suy luận → Sonnet (không vượt planner)
    if (!strong) return p;
    if (task === undefined) return this.ref("claude:sonnet");
    if (isComplexTask(task)) return /opus/i.test(p.model) ? this.ref("claude:sonnet") : p;
    // đang có phiên lead mạnh hơn thì nối tiếp (rẻ nhờ cache, giữ liền mạch)
    const cur = this.session.lead?.model;
    if (cur && /sonnet|opus/.test(cur)) return this.ref(cur);
    return this.ref("claude:haiku");
  }

  /**
   * Orchestrator kiểu lead: planner (Claude) giữ cả nhiệm vụ trong một phiên liên tục, tự suy nghĩ và viết câu trả lời,
   * giao việc dài cho executor (helper) qua khối aic-delegate. Helper (agy) cũng nối tiếp cuộc hội thoại của nó.
   */
  async leadOrchestrate(task: string): Promise<void> {
    const planner = this.leadRef(task);
    const saving = (this.cfg.orchBudget ?? "claude") === "claude";
    const helper = this.ref(this.cfg.executor);
    const pm = formatRef(planner);
    const hm = formatRef(helper);
    const label = `orchestrator ${pm} → ${hm}`;
    const short = (m: string) => m.replace(/^(claude|agy):/, "");
    const s = this.session;
    const maxRounds = Math.max(1, Math.min(this.cfg.maxSteps, 6));
    const system = [
      leadSystem(hm, maxRounds, saving),
      stylePrompt(this.cfg.style),
      this.wsNotes(),
      this.cfg.plannerNotes ? `Chỉ dẫn thêm từ người dùng: ${this.cfg.plannerNotes}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    // Nối tiếp phiên lead nếu cùng model; không thì bàn giao (tóm tắt + sổ nhiệm vụ) như các chế độ khác.
    const l = this.ledger();
    scanConstraints(l, [...this.history, { role: "user", content: task }]);
    let resume = s.lead && s.lead.model === pm ? s.lead : undefined;
    const freshFirst = async (): Promise<string> => {
      const { h, packet } = await this.handoff(label, [...this.history, { role: "user", content: task }]);
      const ctx = handoffText({ ...h, messages: h.messages.slice(0, -1) });
      return [packet, ctx ? `Ngữ cảnh hội thoại trước đó:\n${ctx}` : "", `Yêu cầu của người dùng:\n${task}`].filter(Boolean).join("\n\n");
    };
    let first: string;
    if (resume) {
      const since = this.history.slice(resume.upto);
      first =
        (since.length
          ? `Trong lúc đó hội thoại tiếp tục với model khác:\n${handoffText({ messages: since, summarized: false, recent: since.length, tokens: 0 }, 12000)}\n\n---\n`
          : "") + `Yêu cầu mới của người dùng:\n${task}`;
    } else first = await freshFirst();

    this.tracer.begin();
    this.runLog = [];
    this.streamedFinal = false;
    this.blockStart(`Orchestrator · lead ${short(pm)} · helper ${short(hm)}`);
    const sections: Section[] = [];
    const results = new Map<number, string>();
    const notesFor = new Map<number, string[]>();
    const constraints = constraintList(s.ledger);
    let turnNo = 0;
    let delegated = 0;
    let leadChars = 0;

    const mkSession = (res?: typeof resume) =>
      new LeadSession({
        model: planner.model,
        system,
        resume: res?.id,
        cwd: res?.cwd ?? leadCwd(false),
        // lead suy nghĩ nhiều lượt trong một phiên: mặc định medium (tiết kiệm: low) cho đỡ token (đặt /effort để đổi)
        effort: this.cfg.efforts?.planner ?? this.cfg.effort ?? (saving ? "low" : "medium"),
        maxOutput: saving ? 4000 : undefined,
        signal: this.abort?.signal,
        onText: (d) => {
          leadChars += d.length;
          this.stepSet(`lead:${turnNo}`, { meta: `${pm} · ${fmtNum(leadChars)} ký tự` });
        },
      });
    let sess = mkSession(resume);

    /** Một lượt của lead: hiện dòng "lead suy nghĩ", ghi token/thời gian. */
    const leadTurn = async (content: string, what: string): Promise<LeadTurn> => {
      turnNo++;
      leadChars = 0;
      const key = `lead:${turnNo}`;
      this.stepAdd(key, `${short(pm)}: ${what}`, "run");
      this.stepSet(key, { meta: pm });
      let t: LeadTurn;
      try {
        t = await sess.send(content);
      } catch (e) {
        // phiên cũ không mở lại được (thư mục tạm bị dọn…): bắt đầu phiên mới có bàn giao đầy đủ
        if (turnNo === 1 && resume && !this.abort?.signal.aborted) {
          sess.close();
          resume = undefined;
          s.lead = undefined;
          sess = mkSession();
          t = await sess.send(await freshFirst());
        } else {
          this.stepSet(key, { state: "fail" });
          throw e;
        }
      }
      const { thought, list } = parseDelegations(t.text, delegated + 1);
      const line = (list.length ? thought : "viết câu trả lời").split("\n").find((x) => x.trim()) ?? what;
      const tokens = `in ${fmtNum(t.usage.inputTokens)} · cache ${fmtNum(t.usage.cachedTokens ?? 0)} · out ${fmtNum(t.usage.outputTokens)}`;
      this.stepSet(key, { state: "done", label: `${short(pm)}: ${line.replace(/\s+/g, " ").slice(0, 90)}`, meta: this.cfg.verbose ? tokens : `out ${fmtNum(t.usage.outputTokens)}` });
      this.usage.add(pm, t.usage);
      this.tracer.add({
        phase: `Lead ${turnNo}`,
        model: pm,
        wallMs: t.wallMs,
        apiMs: t.apiMs,
        inputTokens: t.usage.inputTokens,
        outputTokens: t.usage.outputTokens,
        cachedTokens: t.usage.cachedTokens,
        chars: t.text.length,
      });
      sections.push({ title: `Lead · lượt ${turnNo}`, meta: `${pm} · ${fmtSec(t.wallMs)} · ${tokens}`, body: t.text });
      return t;
    };

    /** Chạy các khối giao việc cho tới khi lead viết câu trả lời cuối. */
    const drive = async (t: LeadTurn): Promise<LeadTurn> => {
      for (let round = 1; ; round++) {
        const { list } = parseDelegations(t.text, delegated + 1);
        if (!list.length) {
          const more = parseMore(t.text).filter((n) => results.has(n));
          if (!more.length || round > maxRounds + 2) return t;
          t = await leadTurn(more.map((n) => `<helper-result n="${n}" full>\n${results.get(n)}\n</helper-result>`).join("\n\n") + "\n\nLàm tiếp.", "xem đủ kết quả helper");
          continue;
        }
        if (round > maxRounds) {
          t = await leadTurn("Đã hết số vòng giao việc. Tự hoàn thành phần còn lại và viết câu trả lời cuối ngay, không giao thêm.", "chốt câu trả lời");
          if (parseDelegations(t.text, delegated + 1).list.length) t = { ...t, text: t.text.replace(/```aic-delegate[\s\S]*?```/g, "").trim() };
          return t;
        }
        delegated += list.length;
        const parts: string[] = [];
        for (const d of list) {
          const key = `d:${d.n}`;
          const prevConv = s.helper && s.helper.model === hm ? s.helper.conv : undefined;
          let text: string;
          try {
            const r = await this.runModel(
              { kind: "step", key, label: `↳ ${short(hm)}: ${d.task.replace(/\s+/g, " ").slice(0, 80)}`, spin: "Helper đang làm", final: false },
              helper,
              {
                model: helper.model,
                messages: [{ role: "user", content: helperBrief(d, constraints) }],
                resume: prevConv,
                prevTotals: prevConv ? s.helper?.totals : undefined,
                signal: this.abort?.signal,
              },
            );
            if (r.sessionId) s.helper = { conv: r.sessionId, model: hm, totals: r.totals };
            const sp = splitNotes(r.text);
            if (sp.notes.length) addAssumptions(l, sp.notes);
            text = sp.text;
            notesFor.set(d.n, sp.notes);
          } catch (e) {
            if (this.abort?.signal.aborted) throw e;
            text = `LỖI: helper không chạy được (${(e as Error).message.slice(0, 200)}). Hãy tự làm phần này.`;
          }
          results.set(d.n, text);
          const nn = notesFor.get(d.n) ?? [];
          sections.push({ title: `Giao việc #${d.n} → ${hm}`, meta: this.runLog[this.runLog.length - 1]?.meta, body: `**Việc:** ${d.task}\n\n**Kết quả:**\n\n${text}` });
          parts.push(
            `<helper-result n="${d.n}">\n${helperView(d.n, text, saving ? 3500 : 40000)}\n</helper-result>` +
              (nn.length ? `\n(Helper tự giả định: ${nn.join("; ")})` : ""),
          );
        }
        t = await leadTurn(parts.join("\n\n") + "\n\nKiểm tra kết quả rồi làm tiếp: giao thêm nếu cần, hoặc viết câu trả lời cuối.", "kiểm tra kết quả helper");
      }
    };

    let answer = "";
    let note = "";
    try {
      let t = await drive(await leadTurn(first, "suy nghĩ"));
      answer = expandHelperRefs(t.text, results);
      // Cửa cuối. Code: kiểm cú pháp thật trên máy (không tốn token); lỗi thì lead giao sửa trong phiên.
      for (let fixRound = 1; fixRound <= this.cfg.reviewRounds; fixRound++) {
        const ck = checkCode(answer);
        if (!ck.issues.length) {
          if (ck.checked) this.stepAdd(`check:${fixRound}`, `Kiểm cú pháp ${ck.checked} khối code`, "done");
          break;
        }
        this.stepAdd(`check:${fixRound}`, `Kiểm cú pháp: ${ck.issues.length} lỗi`, "fail");
        sections.push({ title: `Kiểm cú pháp lần ${fixRound}`, body: ck.issues.map((i) => `- Khối ${i.block} (${i.lang}): ${i.error}`).join("\n") });
        t = await drive(
          await leadTurn(
            `Kiểm cú pháp trên máy báo lỗi trong câu trả lời:\n${ck.issues.map((i) => `- khối ${i.block} (${i.lang}): ${i.error}`).join("\n")}\nSửa (giao helper nếu phần dài) rồi viết lại câu trả lời cuối.`,
            `sửa lỗi cú pháp (${ck.issues.length})`,
          ),
        );
        answer = expandHelperRefs(t.text, results);
      }
      // Người duyệt độc lập: quality = như 0.11; balanced = khi có code/ràng buộc; tiết kiệm = chỉ khi code dài (≥ 25 dòng), Haiku trả đạt/không đạt + lỗi ngắn.
      const budget = this.cfg.orchBudget ?? "claude";
      const hasCode = /```/.test(answer);
      const needGate =
        this.cfg.review &&
        reviewWorthy(answer) &&
        (budget === "quality" ? true : budget === "balanced" ? hasCode || !!constraints : codeLines(answer) >= 25);
      if (needGate) {
        let best = { answer, score: -1 };
        for (let round = 1; ; round++) {
          const key = `review:${round}`;
          const gate = saving ? this.haikuOr(helper) : this.cheapRef();
          const rv = await this.runModel({ kind: "review", key, label: `Duyệt lần ${round}`, spin: "Đang duyệt kết quả", final: false }, gate, {
            model: gate.model,
            system: saving ? REVIEW_SHORT : REVIEW_SYSTEM,
            messages: [
              {
                role: "user",
                content: (constraints ? `RÀNG BUỘC của người dùng (kiểm từng cái):\n${constraints}\n\n` : "") + `Yêu cầu của người dùng:\n${task}\n\nCâu trả lời cần duyệt:\n${answer.slice(0, 24000)}`,
              },
            ],
            maxTokens: 1024,
            effort: this.cfg.efforts?.review ?? "low",
            signal: this.abort?.signal,
          });
          const r = parseReview(rv.text);
          this.stepSet(key, { state: r.pass ? "done" : "fail", meta: reviewLine(r) });
          sections.push({ title: `Duyệt lần ${round}`, body: reviewMarkdown(r) });
          const prev = best.score;
          if (r.score > best.score) best = { answer, score: r.score };
          note = r.skipped ? "" : r.pass ? `đạt ${r.score}/10` : `chưa đạt ${r.score}/10`;
          if (r.pass || r.skipped || round > this.cfg.reviewRounds || (round > 1 && r.score <= prev)) {
            if (!r.pass && !r.skipped) {
              answer = best.answer;
              if (r.issues.length) note += ` · còn lưu ý: ${r.issues.slice(0, 1).join("")}`;
            }
            break;
          }
          t = await drive(
            await leadTurn(
              `Người duyệt độc lập chấm ${r.score}/10. Vấn đề:\n${r.issues.map((i) => `- ${i}`).join("\n") || "- (không nêu)"}\nCách sửa: ${r.fix || "sửa các vấn đề trên"}\n\nViết lại BẢN HOÀN CHỈNH câu trả lời cuối (giao helper nếu cần).`,
              `sửa theo người duyệt (${r.issues.length} vấn đề)`,
            ),
          );
          answer = expandHelperRefs(t.text, results);
        }
      }
    } catch (e) {
      sess.close();
      this.blockAbort();
      this.lastRun = { title: `Orchestrator · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
      throw e;
    }
    sess.close();
    const turns = turnNo;
    this.collapseBlock(`lead ${turns} lượt · giao ${delegated} việc${note ? " · " + note : ""}`);
    this.emit({ type: "answer", text: answer });
    sections.push({ title: "Câu trả lời cuối", body: answer });
    this.lastRun = { title: `Orchestrator · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
    this.history.push(this.userMsg(task), { role: "assistant", content: answer, model: label });
    if (sess.sessionId) s.lead = { id: sess.sessionId, model: pm, cwd: resume?.cwd ?? leadCwd(false), upto: this.history.length };
    this.afterTurn(label);
    if (this.cfg.verbose) this.note(`⎿ tổng ${fmtSec(this.tracer.totalMs())}`);
  }
}

/** Thư mục cấu hình (để giao diện hiện). */
export { CONFIG_DIR };
