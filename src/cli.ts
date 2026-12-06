#!/usr/bin/env node
import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { allPresets, BUILTIN_PRESETS, loadConfig, saveConfig, STYLE_PROMPT, type Config, type OrchPreset, type Style } from "./config.js";
import { readLine, type Suggestion } from "./lineinput.js";
import { emitKeypressEvents } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { banner, shortPath, VERSION } from "./banner.js";
import { expandMentions, listFiles } from "./files.js";
import { listSessions, moveSessions, newSession, saveSession, timeAgo, wsOf, type Session } from "./session.js";
import { dirOk, loadWorkspaces, saveWorkspaces, slugWs, WS_KEYS, wsForDir, type Workspace } from "./workspace.js";
import { buildHandoff, HANDOFF_NOTE, handoffText, needsSummary, updateSummary, type Handoff } from "./context.js";
import { LiveBlock } from "./liveblock.js";
import { showSections, type Section } from "./viewer.js";
import { findCommand, killChildren } from "./providers/subprocess.js";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import * as rlp from "node:readline/promises";
import { codeLines, parseReview, REVIEW_SHORT, REVIEW_SYSTEM, reviewLine, reviewMarkdown, reviewWorthy, runOrchestrated, stepLabel, type Phase, type Plan } from "./orchestrator.js";

/** Câu hỏi ngắn, không phải việc viết/sửa/thiết kế: bỏ bước lập kế hoạch (đỡ 1 lượt model mạnh). */
function isSimpleTask(task: string): boolean {
  const t = task.trim();
  if (t.length > 90 || t.includes("\n") || t.includes("```")) return false;
  return !/(viết|tạo|code|script|hàm|class|so sánh|phân tích|thiết kế|kế hoạch|refactor|sửa|tối ưu|triển khai|deploy|các bước|hướng dẫn|giải thích chi tiết|write|build|implement|design|compare|fix)/i.test(t);
}
/** Bảng phím tắt (gõ "?" ở ô trống, hoặc /keys). */
const SHORTCUTS = [
  "/          danh sách lệnh",
  "@file      đính kèm file/thư mục",
  "!lệnh      chạy shell, kết quả vào ngữ cảnh",
  "\\ + Enter  xuống dòng",
  "↑ ↓        chọn gợi ý (khi có) / lịch sử",
  "Enter Tab  lấy gợi ý đang chọn · Esc đóng",
  "Ctrl+R     tìm trong lịch sử",
  "Shift+Tab  đổi chế độ chat/orch/agent",
  "Esc        dừng model đang trả lời",
  "Esc Esc    quay lại câu trước (rewind)",
  "Ctrl+O     xem chi tiết lượt vừa rồi",
  "Ctrl+C ×2  thoát (hoặc gõ exit)",
  "/usage     hạn mức · /usage live",
  "/model     đổi model · /help đủ lệnh",
];

/** Việc cần suy luận nhiều (phân tích, thiết kế, gỡ lỗi…): lead dùng model mạnh hơn khi tiết kiệm token Claude. */
export function isComplexTask(task: string): boolean {
  const t = task.trim();
  if (t.length > 600) return true;
  if ((t.match(/(^|\n)\s*(\d+[.)]|[-*•])\s/g) ?? []).length >= 4) return true;
  return /(so sánh|phân tích|thiết kế|kiến trúc|đánh giá|chiến lược|tối ưu|gỡ lỗi|debug|nguyên nhân|vì sao|tại sao|refactor|trade-?off|đánh đổi|chọn giữa|migrat|bảo mật|security|hiệu năng|performance|compare|design|architect|analy[sz]|root cause)/i.test(t);
}
import { MarkdownStream, renderMarkdown } from "./markdown.js";
import { Spinner } from "./spinner.js";
import { Tracer } from "./trace.js";
import { Registry, formatRef, type ModelRef } from "./providers/registry.js";
import type { ChatMessage, ChatRequest, ChatResult, Usage } from "./providers/types.js";
import { pick } from "./picker.js";
import { c, clock, cols, fit, fmtNum, fmtSec, live, out, promptBar, stripAnsi, turnFooter } from "./ui.js";
import { onQuotaChange, quotaLeft, quotaLine, quotaReport, refreshAgy } from "./quota.js";
import { Checkpoints } from "./checkpoint.js";
import { ECO_SYSTEM, expandHelperRefs, helperBrief, parseConsults, helperView, leadCwd, LeadSession, leadSystem, parseDelegations, parseMore, type LeadTurn } from "./lead.js";
import { checkCode } from "./codecheck.js";
import { formatError } from "./errors.js";
import { customStyles, newStyle, stylePrompt } from "./styles.js";
import { suggestRule } from "./permrules.js";
import { notify, runCommand, runHooks } from "./hooks.js";
import { loadMemory } from "./memory.js";
import {
  addArtifact, addAssumptions, constraintList, dropEntry, emptyLedger, isEmptyLedger, latestCode, ledgerMarkdown,
  pinConstraint, renderPacket, scanConstraints, splitNotes, updateLedger, type Ledger,
} from "./ledger.js";
import { CONFIG_DIR, EFFORT_ROLES, EFFORTS, type Effort, type EffortRole } from "./config.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { UsageTracker } from "./usage.js";
import { runAgentTurn, toolPreview, toolTitle, type Decision, type PlanDecision } from "./agent.js";
import { runInstaller, updateNotice } from "./update.js";
import {
  buildInvocation, fetchSource, findSkillDirs, installPlugin, installSkillDirs, knownMarketplaces, listInvocables,
  listPlugins, pluginSource, readMarketplace, removePlugin, removeSkill, scaffoldSkill, shortDesc, skillIndex,
  type Invocable, type MarketEntry,
} from "./extensions.js";
import { readFileSync } from "node:fs";

const SYSTEM_PROMPT = "Bạn là trợ lý lập trình trong terminal. Trả lời ngắn gọn, chính xác, dùng markdown khi cần.";

/** Danh sách lệnh: dùng cho /help và gợi ý khi gõ. */
const COMMANDS: { name: string; args?: string; desc: string }[] = [
  { name: "/help", desc: "Xem trợ giúp" },
  { name: "/model", args: "[provider:model] [effort]", desc: "Chọn model chat (kèm mức effort tuỳ chọn)" },
  { name: "/orchestrator", desc: "Chọn hoặc tạo cấu hình orchestrator (preset)" },
  { name: "/orch", args: "<nhiệm vụ>", desc: "Chạy 1 nhiệm vụ bằng orchestrator" },
  { name: "/planner", args: "[provider:model] [effort]", desc: "Chọn model lập kế hoạch/dẫn dắt (menu + effort)" },
  { name: "/executor", args: "[provider:model] [effort]", desc: "Chọn model thực thi (menu + effort)" },
  { name: "/mode", args: "[chat|orch|agent]", desc: "Chat thường, orchestrator hay agent" },
  { name: "/permissions", args: "[ask|edit|plan|allow|deny|remove] …", desc: "Quyền agent (hỏi/tự sửa/lập kế hoạch) và luật allow/deny kiểu Claude Code" },
  { name: "/review", args: "on|off|auto", desc: "Duyệt kết quả: orchestrator duyệt + sửa vòng lặp; chat tự soát (auto: khi có code/dài)" },
  { name: "/rounds", args: "<0-5>", desc: "Số lần sửa tối đa khi người duyệt chấm chưa đạt (mặc định 2)" },
  { name: "/steps", args: "<số>", desc: "Số bước tối đa planner được chia" },
  { name: "/notes", args: "<chỉ dẫn>", desc: "Chỉ dẫn thêm cho planner (trống để xoá)" },
  { name: "/models", args: "[claude|agy]", desc: "Liệt kê model" },
  { name: "/status", desc: "Xem cấu hình hiện tại" },
  { name: "/usage", desc: "% hạn mức gói còn lại (5 giờ, tuần) + token đã dùng · /usage live tự cập nhật" },
  { name: "/keys", desc: "Bảng phím tắt (hoặc gõ ? ở ô trống)" },
  { name: "/effort", args: "[chat|planner|executor|review] [low|medium|high|xhigh|max|auto]", desc: "Mức suy nghĩ (--effort) chung hoặc theo vai" },
  { name: "/rewind", desc: "Quay lại trước một câu hỏi: cắt hội thoại và/hoặc trả file agent đã sửa (Esc Esc)" },
  { name: "/btw", args: "<câu hỏi>", desc: "Hỏi nhanh bên lề: dùng ngữ cảnh hiện tại nhưng không lưu vào hội thoại" },
  { name: "/add-dir", args: "<thư mục>", desc: "Cho agent đọc/sửa thêm thư mục ngoài thư mục làm việc" },
  { name: "/fallback", args: "[auto|off|provider:model]", desc: "Model dự phòng khi hết hạn mức/quá tải (auto: nền tảng kia)" },
  { name: "/notify", args: "[on|off|<giây>]", desc: "Báo chuông + thông báo hệ thống khi lượt chạy lâu xong" },
  { name: "/statusline", args: "[lệnh|off]", desc: "Thêm một dòng trạng thái do lệnh shell của bạn in ra (như Claude Code)" },
  { name: "/hooks", desc: "Xem hook đang cấu hình (UserPromptSubmit, Stop, SessionStart)" },
  { name: "/ledger", args: "[pin|drop|update|clear]", desc: "Sổ nhiệm vụ: ràng buộc nguyên văn, quyết định, file… mọi model đều nhận khi bàn giao" },
  { name: "/init", desc: "Phân tích dự án, tạo AIC.md (ghi nhớ dự án luôn gửi kèm)" },
  { name: "/export", args: "[file.md]", desc: "Xuất hội thoại ra file markdown" },
  { name: "/copy", desc: "Chép câu trả lời gần nhất vào clipboard · /copy code [n] chép khối code" },
  { name: "/doctor", desc: "Kiểm tra claude, agy, đăng nhập, hạn mức, thư mục dữ liệu" },
  { name: "/trace", desc: "Thời gian từng giai đoạn của lượt vừa rồi (tìm chỗ chậm)" },
  { name: "/verbose", args: "on|off", desc: "Hiện thêm: thời gian/token mỗi lượt, kết quả từng bước" },
  { name: "/skills", args: "[add|new|remove|show] …", desc: "Xem, gọi, cài (GitHub/đường dẫn), tạo skill" },
  { name: "/plugin", args: "[install|marketplace|enable|disable|update|remove] …", desc: "Cài và quản lý plugin, marketplace" },
  { name: "/style", args: "[ngan|vua|chi-tiet|<style>|new <tên>]", desc: "Độ dài/phong cách trả lời; output style tuỳ chỉnh dạng Claude Code" },
  { name: "/workspace", args: "[new|switch|list|rename|delete|dir|notes|set] …", desc: "Workspace chat riêng (alias /ws)" },
  { name: "/ws", args: "[tên]", desc: "Đổi workspace nhanh" },
  { name: "/expand", desc: "Xem chi tiết từng bước của lượt orchestrator vừa rồi (Ctrl+O)" },
  { name: "/resume", desc: "Mở lại một phiên trò chuyện đã lưu" },
  { name: "/compact", desc: "Tóm tắt hội thoại để giảm ngữ cảnh" },
  { name: "/context", desc: "Ngữ cảnh đang dùng bao nhiêu token" },
  { name: "/cost", desc: "Như /usage" },
  { name: "/clear", desc: "Bắt đầu hội thoại mới" },
  { name: "/update", desc: "Cập nhật aic lên bản mới nhất" },
  { name: "/exit", desc: "Thoát (hoặc gõ exit, quit, :q, Ctrl+D)" },
];

const HELP =
  "Lệnh (gõ / để thấy gợi ý, Tab để điền):\n" +
  COMMANDS.map((c) => `  ${(c.name + (c.args ? " " + c.args : "")).padEnd(34)} ${c.desc}`).join("\n") +
  `
Phím tắt: Esc hoặc Ctrl+C khi đang trả lời = dừng · Ctrl+C khi đang gõ = xoá dòng, 2 lần ở dòng trống = thoát
  Thoát: exit · quit · :q · /exit · Ctrl+D (phiên được lưu, mở lại bằng aic -c)
  Ctrl+O = mở chi tiết lượt vừa chạy (các bước orchestrator, kết quả từng tool của agent)
  Ctrl+R = tìm trong lịch sử câu đã gõ (lưu giữa các lần mở) · gõ trong lúc model đang trả lời = xếp hàng, Enter để gửi tiếp
  Shift+Tab = đổi chế độ: chat → orchestrator → agent (hỏi khi sửa) → agent (tự sửa file) → agent (lập kế hoạch) · ↑/↓ = lịch sử · \ rồi Enter = xuống dòng
  Esc Esc (ô trống) = quay lại câu trước để sửa (/rewind), có thể trả cả file agent đã sửa
  @đường/dẫn = đính kèm file · !lệnh = chạy lệnh shell, kết quả đưa vào ngữ cảnh
Skill/plugin: /tên-skill [yêu cầu] để gọi · /skills add owner/repo · /plugin install owner/repo
  Dùng chung định dạng với Claude Code (SKILL.md, commands/*.md, .claude-plugin/); skill trong ~/.claude cũng dùng được.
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
  wsFile = loadWorkspaces();
  ws: Workspace = this.wsFile.list.default!;
  /** Khối tiến trình orchestrator đang chạy. */
  block?: LiveBlock;
  /** Chi tiết lượt orchestrator gần nhất (Ctrl+O). */
  lastRun?: { title: string; sections: Section[] };
  private runLog: Section[] = [];
  private streamedFinal = false;
  private summaryJob?: Promise<void>;
  /** Kết quả lệnh ! chờ gửi kèm câu hỏi tiếp theo. */
  pending: string[] = [];
  /** Ngữ cảnh do hook (UserPromptSubmit, SessionStart) in ra, gửi kèm câu hỏi tiếp theo. */
  hookContext: string[] = [];
  sessionStarted = false;
  /** Thư mục thêm cho agent (/add-dir). */
  addDirs: string[] = [];
  /** Câu hỏi đang chạy (để thông báo khi xong). */
  lastPrompt = "";
  private cpStore?: Checkpoints;
  /** Điểm khôi phục của phiên hiện tại. */
  cps(): Checkpoints {
    if (!this.cpStore || this.cpStore.sid !== this.session.id) this.cpStore = new Checkpoints(this.session.id);
    return this.cpStore;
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
  /** Ghi đè từ tham số dòng lệnh (không lưu). */
  runOnly: Partial<Config> = {};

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

  /**
   * Ngữ cảnh cho lượt mới (tóm tắt chạy + tin gần nhất). Đổi model so với lượt trước thì báo một dòng
   * và trả switched = true để thêm lời dặn "tiếp nối tự nhiên".
   */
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
      const sp = new Spinner("Đang cập nhật sổ nhiệm vụ").start();
      await this.summaryJob.catch(() => {});
      sp.clear();
    }
    const l = this.ledger();
    scanConstraints(l, history);
    const prev = this.session.lastModel;
    const switched = Boolean(prev && prev !== label && history.length > 1);
    if (switched && history.length - l.upto >= 3 && history.length >= 4) {
      const sp = new Spinner("Đang bàn giao ngữ cảnh", formatRef(this.cheapRef())).start();
      try {
        await updateLedger(l, history.slice(0, -1), this.cheapRef(), this.auxUsage("Bàn giao: cập nhật sổ"));
      } catch {
        /* vẫn bàn giao bằng phần heuristic */
      }
      sp.clear();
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
      out(
        c.gray(
          `  ↪ ${prev} → ${label} · mang theo ${h.summarized ? "tóm tắt + " : ""}${h.recent} tin gần nhất${kept ? ` + sổ nhiệm vụ (${kept})` : ""} (~${fmtNum(h.tokens + Math.ceil(packet.length / 4))} token)\n`,
        ),
      );
    }
    return { h, switched, packet };
  }

  /** Sau mỗi lượt: lưu phiên, tóm tắt nền nếu hội thoại đã dài. */
  afterTurn(label: string): void {
    this.session.lastModel = label;
    this.save();
    this.kickSummary();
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

  /** Lưu phiên, dừng tiến trình con, nhắc cách mở lại. */
  shutdown(): void {
    this.block?.finish();
    killChildren();
    if (this.history.length) {
      this.save();
      const w = this.ws.name !== "default" ? ` -w ${this.ws.name}` : "";
      out(c.gray(`\n  Đã lưu phiên · mở lại: `) + c.bold(`aic -c${w}`) + "\n");
    }
  }

  /** Model đang dùng theo chế độ (để hiện % hạn mức). */
  modelsInUse(): string[] {
    if (this.cfg.mode === "chat") return [this.cfg.model];
    if (this.cfg.mode === "agent") return [this.agentModel()];
    return [this.leadActive() ? formatRef(this.leadRef()) : this.cfg.planner, this.cfg.executor];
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

  /** " · effort X" cạnh tên model Claude trên dòng trạng thái (agy: mức nằm trong tên model). */
  effortTag(role: EffortRole, model: string): string {
    if (!model.startsWith("claude:")) return "";
    const e = this.effortOf(role);
    return e ? ` · effort ${e}` : "";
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
          { label: `Có, luôn cho phép ${suggestRule(tool, input)}`, value: "rule", hint: "lưu vào luật allow" },
          { label: "Không, bảo Claude làm cách khác", value: "deny", hint: "Esc" },
        ],
        "once",
        { allowCustom: false },
      );
      if (v === "rule") {
        const r = suggestRule(tool, input);
        const p = (this.cfg.permissions ??= { allow: [], deny: [] });
        if (!p.allow.includes(r)) p.allow.push(r);
        this.saveCfg();
        out(c.gray(`  ⎿ Đã lưu luật allow ${r} · /permissions để xem/xoá\n`));
      }
      return (v as Decision | undefined) ?? "deny";
    } finally {
      this.keysPaused = false;
      // pick() trả terminal về chế độ cũ; bật lại raw để Esc vẫn dừng được
      stdin.setRawMode(true);
      stdin.resume();
    }
  }

  /** Chế độ plan: hiện kế hoạch, hỏi duyệt (giống Claude Code). */
  async approvePlan(plan: string): Promise<PlanDecision> {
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
      out(c.yellow(`  ⎿ Agent dùng Claude (${model}): agy chưa hỗ trợ hỏi phép từng thao tác.\n`));
    }
    this.tracer.begin();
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
      addDirs: [...this.addDirs, ...(extra.addDirs ?? [])],
      pluginDirs: extra.pluginDirs,
    });
    if (res.perm !== this.cfg.agentPerm) {
      this.cfg.agentPerm = res.perm;
      this.saveCfg();
      out(c.gray(`  ⎿ Agent → ${res.perm === "edit" ? "tự sửa file" : "hỏi trước khi sửa"} (đã duyệt kế hoạch)\n`));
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
    this.history.push({ role: "user", content: prompt }, { role: "assistant", content: res.text + actNote, model: label });
    this.session.agentUpto = this.history.length;
    this.afterTurn(label);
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
    this.session = s;
    this.history = s.history;
    this.kickSummary();
    const last = [...s.history].reverse().find((m) => m.role === "assistant");
    if (last) {
      out(c.gray(`  Câu trả lời cuối của phiên:\n`));
      renderMarkdown(last.content.length > 1500 ? last.content.slice(0, 1500) + "\n…" : last.content, "  ", c.gray("● "));
    }
    return c.gray(`  ⎿ Đã mở lại phiên "${s.title}" (${s.history.length} tin) · /clear để bắt đầu mới`);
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
    return `Đã tóm tắt: ngữ cảnh ~${fmtNum(before)} → ~${fmtNum(this.contextTokens())} token.`;
  }

  contextReport(): string {
    const t = this.contextTokens();
    const limit = 200_000;
    const pct = Math.min(1, t / limit);
    const bar = "█".repeat(Math.round(pct * 30)).padEnd(30, "░");
    return `Ngữ cảnh: ${c.orange(bar)} ~${fmtNum(t)} token (${this.history.length} tin)\n` +
      c.gray(`  Mỗi lượt gửi lại toàn bộ ngữ cảnh. agy tự nạp thêm ~17k token (phần lớn được cache). Gõ /compact để tóm tắt.`);
  }
  modelCache: string[] = [];
  tracer = Object.assign(new Tracer(), {
    // agy vừa chạy xong: lấy lại % hạn mức Gemini ngay (agy usage --json, không tốn token)
    onAdd: (e: { model: string }) => void (e.model.startsWith("agy:") && refreshAgy(true)),
  });

  /**
   * Gọi model với hiển thị kiểu Claude Code:
   * spinner + thời gian khi chờ; lượt "final" (hoặc khi /verbose on) hiện chữ theo luồng có định dạng markdown.
   */
  async runModel(phase: Phase, ref: ModelRef, req: ChatRequest): Promise<ChatResult> {
    let model = formatRef(ref);
    // Câu trả lời cuối của orchestrator: thu gọn khối tiến trình trước khi hiện chữ.
    if (this.block && phase.final) this.collapseBlock();
    const block = this.block;
    const key = phase.key ?? phase.label;
    const show = phase.final;
    if (block) {
      block.add(key, phase.label);
      block.set(key, { state: "run", meta: model });
    }
    const sp = block ? undefined : new Spinner(phase.spin ?? phase.label, model).start();
    const t0 = Date.now();
    let first: number | undefined;
    let chars = 0;
    let md: MarkdownStream | undefined;
    const onText = (d: string) => {
      if (first === undefined) first = Date.now() - t0;
      chars += d.length;
      if (show) {
        if (!md) {
          sp?.clear();
          md = this.answerStream(phase, model);
          this.streamedFinal = true;
        }
        md.push(d);
      } else if (block) block.set(key, { meta: `${model} · ${fmtNum(chars)} ký tự` });
      else sp?.set(`${fmtNum(chars)} ký tự`);
    };
    const onStatus = (st: string) => (block ? block.set(key, { meta: `${model} · ${st}` }) : sp?.set(st));
    let res: ChatResult;
    try {
      // Hết hạn mức (số liệu từ CLI): chuyển ngay sang model dự phòng thay vì chờ lỗi.
      const fb = this.fallbackFor(model);
      const left = quotaLeft(model);
      if (fb && left !== undefined && left <= 0.01) {
        out(c.yellow(`  ↪ ${model} đã hết hạn mức · dùng ${formatRef(fb)}\n`));
        ref = fb;
        req = { ...req, model: fb.model };
      }
      try {
        res = await ref.provider.chat({ ...req, effort: req.effort ?? this.effortForRef(ref), onText, onStatus });
      } catch (e) {
        const fb2 = this.fallbackFor(formatRef(ref));
        if (!fb2 || this.abort?.signal.aborted || chars > 0 || !LIMIT_RE.test((e as Error).message)) throw e;
        sp?.set(`chuyển sang ${formatRef(fb2)}`);
        out(c.yellow(`\r\x1b[K  ↪ ${formatRef(ref)}: ${(e as Error).message.replace(/^[\s\S]*?thoát với mã \d+:\s*/, "").slice(0, 100)} · thử lại bằng ${formatRef(fb2)}\n`));
        ref = fb2;
        res = await ref.provider.chat({ ...req, model: fb2.model, effort: req.effort ?? this.cfg.effort, onText, onStatus });
      }
    } catch (e) {
      md?.end();
      if (block) block.set(key, { state: "fail" });
      else sp?.fail(`${phase.label} lỗi`, `${model} · ${fmtSec(Date.now() - t0)}`);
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
    if (block) {
      block.set(key, { state: "done", meta: this.cfg.verbose || key.startsWith("d:") ? `${model.replace(/^(claude|agy):/, "")} · ${tokens}` : model });
      return res;
    }
    if (!md && show && res.text) {
      // provider không stream: hiện cả khối
      sp?.clear();
      md = this.answerStream(phase, model);
      this.streamedFinal = true;
      md.push(res.text);
    }
    if (md) {
      md.end();
      if (this.cfg.verbose) out(c.gray(`  ⎿ ${model} · ${fmtSec(wall)} · ${tokens}`) + "\n");
    } else if (phase.kind === "review") sp?.clear();
    else sp?.succeed(phase.label, this.cfg.verbose ? `${model} · ${fmtSec(wall)} · ${tokens}` : `${model} · ${fmtSec(wall)}`);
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

  /** Thu khối tiến trình orchestrator về một dòng. */
  collapseBlock(note?: string): void {
    const b = this.block;
    if (!b) return;
    this.block = undefined;
    const steps = b.items.filter((i) => i.key.startsWith("step:")).length;
    const failed = b.items.some((i) => i.state === "fail" && !i.key.startsWith("review:"));
    b.finish(
      failed
        ? undefined
        : `${c.green("●")} ${c.bold("Orchestrator")} ${c.gray(`· ${note ?? `kế hoạch ${steps} bước`} · ${fmtSec(Date.now() - b.t0)} · ctrl+o xem từng bước`)}`,
    );
    out("\n");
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

  /** Chỗ hiện câu trả lời: "● chữ…" như Claude Code; có tiêu đề khi là một bước của orchestrator. */
  answerStream(phase: Phase, model: string): MarkdownStream {
    if (phase.header === false) return new MarkdownStream("  ", "●" + " ");
    out(`${"●"} ${c.bold(phase.label)} ${c.gray(`(${model})`)}\n`);
    return new MarkdownStream("  ");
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

  /** Gửi một prompt theo chế độ đang dùng. */
  runByMode(text: string): Promise<void> {
    return this.cfg.mode === "chat" ? this.chat(text) : this.cfg.mode === "agent" ? this.agent(text) : this.orchestrate(text);
  }

  /** Gọi skill hoặc lệnh tuỳ chỉnh: đưa nội dung vào prompt rồi chạy theo chế độ hiện tại. */
  async invoke(it: Invocable, args: string): Promise<void> {
    out(`\n${"●"} ${it.kind === "skill" ? "Skill" : "Lệnh"} ${c.bold(it.name)} ${c.gray(`(${it.origin})`)}\n`);
    // Skill/lệnh thường cần chạy script, đọc file và dựa vào hook của plugin (SessionStart…).
    // Chat/orchestrator gọi model không có tool, nên lượt này chạy bằng agent (claude có tool, hỏi trước khi chạy lệnh/sửa file),
    // nạp plugin bằng --plugin-dir để Claude Code tự chạy hook của plugin, và cho đọc thư mục skill.
    const claudeOk = this.registry.providers.some((p) => p.id === "claude" && p.isConfigured());
    if (!claudeOk) {
      const prompt = buildInvocation(it, args, false);
      await this.withAbort(() => this.runByMode(prompt), true);
      return;
    }
    if (this.cfg.mode !== "agent")
      out(c.gray(`  ⎿ Skill cần chạy lệnh/đọc file: lượt này chạy ở chế độ agent (${this.agentModel()}, hỏi trước khi chạy lệnh hoặc sửa file)\n`));
    const prompt = buildInvocation(it, args, true);
    const dir = it.kind === "skill" ? it.dir : dirname(it.file);
    await this.withAbort(
      () => this.agent(prompt, { pluginDirs: it.pluginRoot ? [it.pluginRoot] : [], addDirs: [it.pluginRoot ?? dir] }),
      true,
    );
  }

  /** Tải sẵn danh sách model để gợi ý khi gõ. */
  warmModels(): void {
    this.modelsP = this.registry.allModels().then((m) => (this.modelCache = m)).catch(() => this.modelCache);
  }
  modelsP?: Promise<string[]>;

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

  ref(spec: string): ModelRef {
    return this.registry.resolve(spec);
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

  setModel(key: "model" | "planner" | "executor", spec: string): string {
    const r = this.ref(spec);
    this.cfg[key] = formatRef(r);
    if (key !== "model") this.cfg.preset = undefined; // đã chỉnh tay, không còn khớp preset
    this.saveCfg();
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
    const label = formatRef(r);
    this.history.push({ role: "user", content: this.prepare(input) });
    try {
      const { h, switched, packet } = await this.handoff(label, this.history);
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
      out(c.gray(`  ⎿ Đã tự soát (${who}): ${reviewLine(r)} · ${fmtSec(Date.now() - t0)}\n`));
      return answer;
    }
    out(c.yellow(`  ⎿ Tự soát (${who}): ${reviewLine(r)}`) + c.gray(` · ${r.issues.slice(0, 3).join("; ")}\n`));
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

  async orchestrate(task: string): Promise<void> {
    task = this.prepare(task);
    if (this.cfg.orchStyle !== "pipeline" && this.cfg.orchBudget === "eco") {
      try {
        return await this.ecoOrchestrate(task);
      } catch (e) {
        if (this.abort?.signal.aborted) throw e;
        out(c.yellow(`  ⎿ Eco lỗi: ${(e as Error).message.slice(0, 140)} · chạy lại kiểu pipeline\n`));
      }
    }
    if (this.cfg.orchStyle !== "pipeline" && this.cfg.orchBudget !== "eco") {
      if (this.leadRef().provider.id === "claude") {
        try {
          return await this.leadOrchestrate(task);
        } catch (e) {
          if (this.abort?.signal.aborted) throw e;
          // lead lỗi (từ chối, quá tải…): chạy lại bằng pipeline để vẫn có câu trả lời
          out(c.yellow(`  ⎿ Lead lỗi: ${(e as Error).message.slice(0, 140)} · chạy lại kiểu pipeline\n`));
        }
      }
      if (!this.warnedLead) {
        this.warnedLead = true;
        out(c.gray("  ⎿ Kiểu lead cần planner là Claude (phiên liên tục qua claude -p); planner hiện là agy nên dùng kiểu pipeline.\n"));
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
    this.block = new LiveBlock(`Orchestrator · ${short(planner)} → ${short(executor)}`).start();
    this.block.add("plan", "Lập kế hoạch");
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
          if (!plan) this.block?.set("plan", { state: "done", meta: isSimpleTask(task) ? "việc đơn giản, bỏ qua" : undefined });
          plan = p;
          const tag = planN === 1 ? "" : `#${planN - 1}`;
          for (const st of p.steps) this.block?.add(`step${tag}:${st.id}`, stepLabel(st, p.steps.length));
        },
        onReview: (key, _round, r) => {
          this.block?.set(key, { state: r.pass ? "done" : "fail", meta: reviewLine(r) });
          const log = this.runLog[this.runLog.length - 1];
          if (log) log.body = reviewMarkdown(r);
        },
      });
    } catch (e) {
      this.block?.finish();
      this.block = undefined;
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
    if (!this.streamedFinal) renderMarkdown(res.answer, "  ", "● ");
    if (last && !last.pass && last.issues.length)
      out(c.yellow(`  ⎿ Người duyệt còn lưu ý: ${last.issues.slice(0, 2).join("; ")}\n`));
    saveRun(res.answer);
    this.history.push({ role: "user", content: task }, { role: "assistant", content: res.answer, model: label });
    this.afterTurn(label);
    if (this.cfg.verbose) out(c.gray(`  ⎿ tổng ${fmtSec(this.tracer.totalMs())}\n`));
  }

  warnedLead = false;

  /** Orchestrator đang chạy kiểu lead (cần lead là Claude). */
  leadActive(): boolean {
    try {
      return this.cfg.orchStyle !== "pipeline" && this.leadRef().provider.id === "claude";
    } catch {
      return false;
    }
  }

  /** Model dẫn dắt của kiểu lead: auto = planner, riêng Opus thì dùng Sonnet (đỡ hạn mức 5h; Opus vẫn dùng khi đặt rõ). */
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
    const block = (this.block = new LiveBlock(`Orchestrator eco · ${short(lm)} dẫn · ${short(am)} tư vấn`).start());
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
          this.block?.set(`review:${round}`, { state: r.pass ? "done" : "fail", meta: reviewLine(r) });
          sections.push({ title: `Duyệt lần ${round}`, body: reviewMarkdown(r) });
          note = r.skipped ? "" : r.pass ? `đạt ${r.score}/10` : `chưa đạt ${r.score}/10`;
          if (!r.pass && !r.skipped) issues = r.issues.length ? r.issues : ["chưa đạt"];
        } else if (ck.checked) block.add(`check:${round}`, ck.issues.length ? `Kiểm cú pháp: ${ck.issues.length} lỗi` : `Kiểm cú pháp ${ck.checked} khối code`, ck.issues.length ? "fail" : "done");
        if (!issues.length) break;
        answer = await leadTurn(`Người kiểm tra thấy vấn đề:\n${issues.map((i) => `- ${i}`).join("\n")}\nSửa và viết lại BẢN HOÀN CHỈNH câu trả lời cuối (không nhắc việc kiểm tra).`, `sửa ${issues.length} vấn đề`);
      }
      answer = answer.replace(/```aic-consult[\s\S]*?```/g, "").trim();
    } catch (e) {
      this.block?.finish();
      this.block = undefined;
      this.lastRun = { title: `Orchestrator eco · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
      throw e;
    }
    this.collapseBlock(`eco ${turn} lượt · hỏi Claude ${consulted} lần${note ? " · " + note : ""}`);
    renderMarkdown(answer, "  ", "● ");
    sections.push({ title: "Câu trả lời cuối", body: answer });
    this.lastRun = { title: `Orchestrator eco · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
    this.history.push({ role: "user", content: task }, { role: "assistant", content: answer, model: label });
    if (s.eco) s.eco.upto = this.history.length;
    this.afterTurn(label);
    if (this.cfg.verbose) out(c.gray(`  ⎿ tổng ${fmtSec(this.tracer.totalMs())}\n`));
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
    const block = (this.block = new LiveBlock(`Orchestrator · lead ${short(pm)} · helper ${short(hm)}`).start());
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
          block.set(`lead:${turnNo}`, { meta: `${pm} · ${fmtNum(leadChars)} ký tự` });
        },
      });
    let sess = mkSession(resume);

    /** Một lượt của lead: hiện dòng "lead suy nghĩ", ghi token/thời gian. */
    const leadTurn = async (content: string, what: string): Promise<LeadTurn> => {
      turnNo++;
      leadChars = 0;
      const key = `lead:${turnNo}`;
      block.add(key, `${short(pm)}: ${what}`, "run");
      block.set(key, { meta: pm });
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
          block.set(key, { state: "fail" });
          throw e;
        }
      }
      const { thought, list } = parseDelegations(t.text, delegated + 1);
      const line = (list.length ? thought : "viết câu trả lời").split("\n").find((x) => x.trim()) ?? what;
      const tokens = `in ${fmtNum(t.usage.inputTokens)} · cache ${fmtNum(t.usage.cachedTokens ?? 0)} · out ${fmtNum(t.usage.outputTokens)}`;
      block.set(key, { state: "done", label: `${short(pm)}: ${line.replace(/\s+/g, " ").slice(0, 90)}`, meta: this.cfg.verbose ? tokens : `out ${fmtNum(t.usage.outputTokens)}` });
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
          if (ck.checked) block.add(`check:${fixRound}`, `Kiểm cú pháp ${ck.checked} khối code`, "done");
          break;
        }
        block.add(`check:${fixRound}`, `Kiểm cú pháp: ${ck.issues.length} lỗi`, "fail");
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
          block.set(key, { state: r.pass ? "done" : "fail", meta: reviewLine(r) });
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
      this.block?.finish();
      this.block = undefined;
      this.lastRun = { title: `Orchestrator · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
      throw e;
    }
    sess.close();
    const turns = turnNo;
    this.collapseBlock(`lead ${turns} lượt · giao ${delegated} việc${note ? " · " + note : ""}`);
    renderMarkdown(answer, "  ", "● ");
    sections.push({ title: "Câu trả lời cuối", body: answer });
    this.lastRun = { title: `Orchestrator · ${task.replace(/\s+/g, " ").slice(0, 60)}`, sections };
    this.history.push({ role: "user", content: task }, { role: "assistant", content: answer, model: label });
    if (sess.sessionId) s.lead = { id: sess.sessionId, model: pm, cwd: resume?.cwd ?? leadCwd(false), upto: this.history.length };
    this.afterTurn(label);
    if (this.cfg.verbose) out(c.gray(`  ⎿ tổng ${fmtSec(this.tracer.totalMs())}\n`));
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
    this.saveCfg();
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
    if (arg === "planner" || arg === "executor") return this.chooseModel(arg, "");
    if (arg.startsWith("planner ") || arg.startsWith("executor ")) {
      const [k, ...rest] = arg.split(/\s+/);
      return this.chooseModel(k as "planner" | "executor", rest.join(" "));
    }
    if (arg.startsWith("effort")) return this.effortCommand(arg.slice(6).trim());
    if (arg.startsWith("lead")) {
      const v = arg.slice(4).trim();
      if (v) {
        this.cfg.leadModel = v === "auto" || v === "planner" ? v : formatRef(this.ref(v));
        this.saveCfg();
      }
      return `Model dẫn dắt (kiểu lead): ${c.bold(this.cfg.leadModel)} → ${formatRef(this.leadRef())} ${c.gray("· /orchestrator lead auto|planner|provider:model (auto: planner Opus thì dùng Sonnet cho đỡ hạn mức)")}`;
    }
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
    const own = WS_KEYS.filter((k) => ws[k] !== undefined).map((k) => `${k} ${ws[k]}`);
    return `${c.green("●")} Workspace ${c.bold(name)} ${c.gray(`· ${shortPath(process.cwd())}${own.length ? " · " + own.join(" · ") : ""}`)}${warn}${tail}`;
  }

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
        this.history = [];
        this.session = newSession(process.cwd(), this.ws.name);
        this.lastRun = undefined;
        this.agentAllow.clear();
        this.tracer.begin();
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
    this.abort = new AbortController();
    const ac = this.abort;
    const t0 = Date.now();
    // Esc / Ctrl+C để dừng; chữ gõ thêm được giữ lại (xếp hàng) thay vì lẫn vào chữ đang hiện
    const onKey = (str: string | undefined, key: { name?: string; ctrl?: boolean; meta?: boolean } = {}) => {
      if (this.keysPaused) return;
      if (key.name === "escape" || (key.ctrl && key.name === "c")) return ac.abort();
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
    let failed = false;
    try {
      await fn();
    } catch (e) {
      failed = true;
      if (ac.signal.aborted) out(c.yellow("\n  ⎿ Đã dừng theo yêu cầu\n"));
      else out("\n" + formatError((e as Error).message));
    } finally {
      this.abort = undefined;
      if (tty) {
        stdin.off("keypress", onKey);
        stdin.setRawMode(false);
        stdin.pause();
      }
    }
    const took = Date.now() - t0;
    if (footer && this.cfg.notify && !ac.signal.aborted && took >= (this.cfg.notifyAfter ?? 30) * 1000)
      notify("aic", `${failed ? "Lỗi" : "Xong"} sau ${fmtSec(took)}: ${this.lastPrompt.replace(/\s+/g, " ").slice(0, 80)}`);
    if (footer && stdout.isTTY) {
      const extra = [failed ? (ac.signal.aborted ? "đã dừng" : "lỗi") : "", this.queue.length ? `${this.queue.length} câu đang xếp hàng` : ""];
      out("\n" + turnFooter(Date.now() - t0, extra.filter(Boolean).join(" · ")) + "\n");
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
    // Hook kiểu Claude Code
    if (this.cfg.hooks) {
      if (!this.sessionStarted) {
        this.sessionStarted = true;
        const st = await runHooks(this.cfg.hooks, "SessionStart", { session_id: this.session.id, source: "startup" });
        if (st.context) this.hookContext.push(st.context);
      }
      const h = await runHooks(this.cfg.hooks, "UserPromptSubmit", { session_id: this.session.id, prompt: line });
      if (h.blocked) {
        out(c.yellow(`  ⎿ Hook chặn câu hỏi: ${h.blocked}\n`));
        return true;
      }
      if (h.context) this.hookContext.push(h.context);
    }
    this.cps().begin(this.history.length, line, this.cfg.mode);
    this.lastPrompt = line;
    await this.withAbort(() => this.runByMode(line), true);
    if (this.cfg.hooks?.Stop) {
      const last = [...this.history].reverse().find((m) => m.role === "assistant");
      await runHooks(this.cfg.hooks, "Stop", { session_id: this.session.id, prompt: line, last_assistant_message: last?.content ?? "" });
    }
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

  /** /btw: hỏi nhanh bên lề, không lưu vào hội thoại. */
  async btw(q: string): Promise<void> {
    const r = this.ref(this.cfg.mode === "orchestrator" ? this.cfg.executor : this.cfg.model);
    const h = buildHandoff(this.session, [...this.history, { role: "user", content: q }]);
    out(c.gray(`  (bên lề · không lưu vào hội thoại)\n`));
    await this.runModel({ kind: "step", label: "Bên lề", final: true, header: false }, r, {
      model: r.model,
      system: [SYSTEM_PROMPT, "Đây là câu hỏi bên lề: trả lời thật ngắn.", this.wsNotes()].filter(Boolean).join("\n\n"),
      messages: h.messages,
      signal: this.abort?.signal,
    });
  }
}

/** Đường dẫn gọn: tương đối thư mục làm việc nếu nằm trong đó. */
const relp = (f: string) => (f.startsWith(process.cwd() + "/") ? f.slice(process.cwd().length + 1) : shortPath(f));

/** Điểm khớp mờ cho gợi ý @file: chuỗi con > đầu tên file > các ký tự theo thứ tự. 0 = không khớp. */
function fuzzyScore(q: string, f: string): number {
  if (!q) return 1;
  const fl = f.toLowerCase();
  const base = fl.slice(fl.lastIndexOf("/", fl.length - 2) + 1);
  if (base.startsWith(q)) return 1000;
  if (fl.startsWith(q)) return 900;
  const i = fl.indexOf(q);
  if (i >= 0) return 800 - Math.min(i, 300) + (base.includes(q) ? 100 : 0);
  let j = 0;
  let score = 400;
  let prev = -1;
  for (let k = 0; k < fl.length && j < q.length; k++)
    if (fl[k] === q[j]) {
      if (prev >= 0 && k !== prev + 1) score -= Math.min(k - prev, 20);
      prev = k;
      j++;
    }
  return j === q.length ? Math.max(1, score) : 0;
}

/** Lỗi hết hạn mức / quá tải: thử lại bằng model dự phòng. */
const LIMIT_RE = /rate.?limit|usage limit|quota|exhaust|overload|529|too many requests|limit reached|resource_exhausted|hết hạn mức/i;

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

const ROLE_NAME: Record<EffortRole, string> = { model: "chat", planner: "planner", executor: "executor", review: "review" };
const EFFORT_HINT: Record<Effort, string> = {
  low: "nhanh, ít token nhất",
  medium: "cân bằng",
  high: "suy nghĩ kỹ hơn, tốn token hơn",
  xhigh: "rất kỹ",
  max: "tối đa, tốn hạn mức nhất",
};

/** Gợi ý ngắn cạnh tên model trong bộ chọn. */
function modelHint(m: string, current: boolean): string {
  const tag = current ? "đang dùng · " : "";
  const id = m.replace(/^\w+:/, "");
  if (m.startsWith("claude:")) {
    if (/opus/.test(id)) return tag + "Claude Opus · mạnh nhất, tốn hạn mức nhất · chọn effort sau";
    if (/sonnet/.test(id)) return tag + "Claude Sonnet · cân bằng · chọn effort sau";
    if (/haiku/.test(id)) return tag + "Claude Haiku · nhanh, rẻ · chọn effort sau";
    return tag + "Claude · chọn effort sau";
  }
  const lvl = id.match(/-(low|medium|high|xhigh|max)$/)?.[1];
  return tag + "Antigravity" + (lvl ? ` · mức ${lvl}` : /orchestrator/.test(id) ? " · orchestrator" : "");
}
