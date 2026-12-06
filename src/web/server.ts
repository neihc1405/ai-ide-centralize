import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize, resolve as resolvePath } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { VERSION } from "../engine.js";
import { Commands } from "../cmds.js";
import { acceptWs, type WsConn } from "./ws.js";
import { listSessions, timeAgo, wsOf } from "../session.js";
import { dirOk, slugWs, wsForDir } from "../workspace.js";
import { formatRef } from "../providers/registry.js";
import { onQuotaChange, quotaReport, quotaSnapshot, refreshAgy } from "../quota.js";
import { killChildren } from "../providers/subprocess.js";
import { listFiles } from "../files.js";
import { COMMANDS, fuzzyScore, modelHint, ROLE_NAME } from "../commands.js";
import { allPresets, CONFIG_DIR, EFFORTS, type Effort, type EffortRole, type Mode } from "../config.js";
import { fetchSource, knownMarketplaces, listPlugins, readMarketplace, shortDesc } from "../extensions.js";
import { customStyles } from "../styles.js";
import { emptyLedger, dropEntry, ledgerMarkdown, pinConstraint } from "../ledger.js";
import { friendlyError } from "../errors.js";
import { stripAnsi } from "../ui.js";
import type { EngineEvent } from "../events.js";

/**
 * aic web: giao diện web chạy trên máy (localhost). Một tiến trình Node: HTTP (trang tĩnh + vài API đọc)
 * và WebSocket (lệnh từ trình duyệt, sự kiện từ engine). Dùng chung phiên/workspace/cấu hình với CLI.
 *
 * Bảo mật: mặc định chỉ nghe 127.0.0.1; mỗi lần chạy sinh token ngẫu nhiên, mở bằng URL có ?token=…,
 * server đổi sang cookie HttpOnly; mọi API và WebSocket cần cookie đúng, Host đúng và (WebSocket) Origin đúng.
 */

/** Lệnh / có trên web (update/exit/statusline là việc của terminal). */
const WEB_COMMANDS = new Set([
  "help", "model", "planner", "executor", "mode", "effort", "orchestrator", "orch", "review", "rounds", "steps", "notes", "style",
  "verbose", "status", "usage", "cost", "context", "compact", "btw", "clear", "new", "ws", "workspace", "resume", "ledger", "trace",
  "permissions", "add-dir", "fallback", "skills", "plugin", "rewind", "init", "export", "copy", "doctor", "hooks", "notify", "models",
  "keys", "expand",
]);

/** Ảnh dán/kéo vào ô chat được lưu ở đây (ngoài thư mục dự án). */
const UPLOAD_DIR = join(CONFIG_DIR, "uploads");
const IMG_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const MAX_IMAGE = 10 * 1024 * 1024;
/** Đường dẫn nằm trong thư mục ảnh tải lên (chặn đọc file tuỳ ý). */
const inUploads = (p: string): boolean => {
  try {
    const real = realpathSync(p);
    const base = realpathSync(UPLOAD_DIR);
    return real.startsWith(base + "/") || real.startsWith(base + "\\");
  } catch {
    return false;
  }
};

interface Client {
  ws: WsConn;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

function flag(args: string[], ...names: string[]): string | undefined {
  for (const n of names) {
    const i = args.indexOf(n);
    if (i >= 0) return args[i + 1];
  }
  return undefined;
}

const isLoopback = (h: string) => h === "127.0.0.1" || h === "localhost" || h === "::1";

export async function startWeb(args: string[]): Promise<void> {
  const host = flag(args, "--host") ?? "127.0.0.1";
  const portArg = flag(args, "--port", "-p");
  let port = portArg ? Number(portArg) : 4545;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Cổng không hợp lệ: ${portArg}`);
  const noOpen = args.includes("--no-open");
  const uiDir = fileURLToPath(new URL("../webui/", import.meta.url));
  if (!existsSync(join(uiDir, "index.html"))) throw new Error(`Chưa có giao diện web đã build (${uiDir}). Chạy: npm run build`);

  const token = randomBytes(24).toString("base64url");
  const engine = new Commands();
  engine.agentInline = false;
  const wsArg = flag(args, "-w", "--workspace");
  if (wsArg) {
    const name = slugWs(wsArg);
    if (!engine.wsFile.list[name]) {
      engine.wsFile.list[name] = { name, dir: process.cwd(), created: new Date().toISOString() };
      engine.saveWs();
    }
    engine.useWorkspace(name, true);
  } else engine.useWorkspace(wsForDir(engine.wsFile, process.cwd())?.name ?? "default", true);
  engine.warmModels();
  void refreshAgy(true);

  const clients = new Set<Client>();
  /** Sự kiện của lượt đang chạy (gửi lại cho trình duyệt mở sau). */
  let turnEvents: EngineEvent[] = [];
  const send = (cl: Client, msg: unknown) => cl.ws.send(JSON.stringify(msg));
  const broadcast = (msg: unknown) => {
    const s = JSON.stringify(msg);
    for (const cl of clients) cl.ws.send(s);
  };

  const messages = () =>
    engine.history.map((m) => ({ role: m.role, content: m.content, model: m.model, ...(m.images?.length ? { images: m.images } : {}) }));
  const state = () => ({
    version: VERSION,
    cwd: process.cwd(),
    home: homedir(),
    mode: engine.cfg.mode,
    agentPerm: engine.cfg.agentPerm,
    model: engine.cfg.model,
    planner: engine.cfg.planner,
    executor: engine.cfg.executor,
    agentModel: engine.agentModel(),
    leadActive: engine.leadActive(),
    leadLabel: (() => {
      try {
        return engine.leadLabel();
      } catch {
        return engine.cfg.planner;
      }
    })(),
    orchStyle: engine.cfg.orchStyle,
    orchBudget: engine.cfg.orchBudget ?? "claude",
    effort: engine.cfg.effort ?? null,
    efforts: engine.cfg.efforts ?? {},
    style: engine.cfg.style,
    notify: engine.cfg.notify,
    notifyAfter: engine.cfg.notifyAfter,
    review: engine.cfg.review,
    chatReview: engine.cfg.chatReview,
    workspace: { name: engine.ws.name, dir: engine.ws.dir ?? null, notes: engine.ws.notes ?? null },
    workspaces: Object.values(engine.wsFile.list).map((w) => ({ name: w.name, dir: w.dir ?? null })),
    session: { id: engine.session.id, title: engine.session.title, workspace: wsOf(engine.session), count: engine.history.length },
    running: engine.running,
    waiting: engine.waitingIds(),
    providers: engine.registry.providers.map((p) => ({ id: p.id, name: p.displayName, configured: p.isConfigured() })),
    modelsInUse: engine.modelsInUse(),
    contextTokens: engine.contextTokens(),
    turnTokens: engine.turnTokenData(),
    quota: quotaSnapshot(),
    now: Date.now(),
  });

  let stateTimer: NodeJS.Timeout | undefined;
  const pushState = () => {
    if (stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = undefined;
      broadcast({ type: "state", state: state() });
    }, 60);
  };
  const pushHistory = () => broadcast({ type: "history", sessionId: engine.session.id, messages: messages() });

  engine.on((ev) => {
    if (ev.type === "turn-start") turnEvents = [];
    if (turnEvents.length < 20000) turnEvents.push(ev);
    broadcast({ type: "event", ev });
    if (ev.type === "history") pushHistory();
    if (["state", "usage", "turn-start", "turn-end", "history", "permission", "plan-approval", "request-done"].includes(ev.type)) pushState();
    if (ev.type === "turn-end") turnEvents = [];
  });
  onQuotaChange(pushState);
  const agyTimer = setInterval(() => {
    if (clients.size) void refreshAgy();
  }, 60_000);
  agyTimer.unref();

  // ───────────── lệnh / trên web ─────────────

  /** Chạy một việc như một lượt (có thể dừng). Từ chối nếu đang có lượt khác. */
  const turn = (fn: () => Promise<void>, prompt: string): string | undefined => {
    if (engine.running) return "Đang chạy một lượt. Chờ xong hoặc bấm Dừng.";
    void engine.runTurn(fn, prompt);
    return undefined;
  };

  const runShell = (cmd: string): Promise<string> =>
    new Promise((res) => {
      const child = spawn(process.env.SHELL || "/bin/sh", ["-c", cmd], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      const t = setTimeout(() => child.kill("SIGTERM"), 120_000);
      child.stdout.on("data", (d: Buffer) => (buf += d.toString()));
      child.stderr.on("data", (d: Buffer) => (buf += d.toString()));
      child.on("close", (code) => {
        clearTimeout(t);
        const clipped = buf.length > 20000 ? buf.slice(0, 20000) + "\n…(đã cắt bớt)" : buf;
        engine.pending.push(`$ ${cmd}\n${clipped}\n(thoát mã ${code})`);
        res("```\n$ " + cmd + "\n" + clipped.trimEnd() + "\n```\n_thoát mã " + code + " · kết quả được gửi kèm câu hỏi tiếp theo_");
      });
      child.on("error", (e) => {
        clearTimeout(t);
        res(`Lỗi: ${e.message}`);
      });
    });

  const webHelp = () =>
    "**Lệnh trên web** (gõ `/` để xem gợi ý):\n\n" +
    COMMANDS.filter((c) => WEB_COMMANDS.has(c.name.slice(1)))
      .map((c) => `- \`${c.name}${c.args ? " " + c.args : ""}\` — ${c.desc}`)
      .join("\n") +
    "\n- `/tên-skill [yêu cầu]` — gọi skill\n- `!lệnh` — chạy lệnh shell, kết quả gửi kèm câu hỏi tiếp theo\n\n" +
    "Phím tắt: Enter gửi · Shift+Enter xuống dòng · Esc dừng · ↑↓ câu đã gửi · dán/kéo ảnh vào ô chat. " +
    "`/update`, `/exit`, `/statusline` là lệnh của terminal (dùng CLI `aic`).";

  async function webCommand(line: string): Promise<string | undefined> {
    const [cmd = "", ...rest] = line.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    const clean = (s: string) => stripAnsi(s);
    switch (cmd) {
      case "help":
      case "h":
        return webHelp();
      case "model":
      case "planner":
      case "executor": {
        if (!arg) return `${cmd}: **${engine.cfg[cmd]}** · chọn bằng menu model ở thanh trên, hoặc \`/${cmd} provider:model [effort]\``;
        const [m0, eff] = arg.split(/\s+/);
        let r = clean(engine.setModel(cmd, m0!));
        if (eff) {
          const e = eff.toLowerCase();
          if (e !== "auto" && !(EFFORTS as string[]).includes(e)) return `Effort không hợp lệ: ${eff}`;
          engine.setEffort(cmd === "model" ? "model" : cmd, e === "auto" ? undefined : (e as Effort));
          engine.saveCfg();
          r += ` · effort ${e}`;
        }
        return r;
      }
      case "mode": {
        const m = arg === "orch" ? "orchestrator" : arg;
        if (m !== "chat" && m !== "orchestrator" && m !== "agent") return "Dùng /mode chat | orch | agent";
        engine.cfg.mode = m;
        engine.saveCfg();
        return `Chế độ → ${m}`;
      }
      case "effort": {
        const ROLE: Record<string, EffortRole> = { chat: "model", model: "model", agent: "model", planner: "planner", lead: "planner", executor: "executor", helper: "executor", review: "review", reviewer: "review" };
        const parts = arg.toLowerCase().split(/\s+/).filter(Boolean);
        const role = parts[0] && ROLE[parts[0]] ? ROLE[parts.shift()!] : undefined;
        const v = parts[0];
        if (!v) return "```\n" + clean(engine.effortSummary()) + "\n```";
        if (!(v === "auto" || v === "default" || (EFFORTS as string[]).includes(v))) return `Dùng /effort [chat|planner|executor|review] ${EFFORTS.join("|")}|auto`;
        const e = v === "auto" || v === "default" ? undefined : (v as Effort);
        if (role) engine.setEffort(role, e);
        else engine.cfg.effort = e;
        engine.saveCfg();
        return role ? `Effort ${ROLE_NAME[role]} → ${e ?? "auto"}` : `Effort chung → ${e ?? "auto (mặc định của CLI)"}`;
      }
      case "orchestrator":
      case "o": {
        if (!arg)
          return (
            "**Orchestrator** · " +
            (engine.leadActive() ? `kiểu lead (${engine.leadLabel()}) → helper ${engine.cfg.executor}` : `pipeline ${engine.cfg.planner} → ${engine.cfg.executor}`) +
            ` · budget ${engine.cfg.orchBudget ?? "claude"}\n\nPreset: ${Object.keys(allPresets(engine.cfg)).map((n) => "`" + n + "`").join(", ")}\n\n` +
            "Dùng `/orchestrator style lead|pipeline`, `/orchestrator budget eco|claude|balanced|quality`, `/orchestrator lead auto|planner|provider:model`, `/orchestrator <preset>`"
          );
        const s = engine.orchestratorSetting(arg);
        if (s !== undefined) return clean(s);
        if (arg.startsWith("planner ") || arg.startsWith("executor ")) return webCommand("/" + arg);
        return clean(engine.applyPreset(arg));
      }
      case "orch":
        if (!arg) return webCommand("/orchestrator");
        return turn(() => engine.orchestrate(arg), arg);
      case "review":
        if (arg === "on" || arg === "off" || arg === "auto") {
          engine.cfg.review = arg !== "off";
          engine.cfg.chatReview = arg;
          engine.cfg.preset = undefined;
          engine.saveCfg();
        } else if (arg) return "Dùng /review on | off | auto";
        return `Duyệt kết quả: orchestrator **${engine.cfg.review ? `bật (sửa tối đa ${engine.cfg.reviewRounds} lần)` : "tắt"}** · chat **${engine.cfg.chatReview}**`;
      case "rounds": {
        const n = parseInt(arg, 10);
        if (!(n >= 0 && n <= 5)) return `Dùng /rounds <0-5> (đang là ${engine.cfg.reviewRounds})`;
        engine.cfg.reviewRounds = n;
        engine.saveCfg();
        return `Số lần sửa tối đa khi chưa đạt → ${n}`;
      }
      case "steps": {
        const n = parseInt(arg, 10);
        if (!(n > 0)) return "Dùng /steps <số>";
        engine.cfg.maxSteps = n;
        engine.cfg.preset = undefined;
        engine.saveCfg();
        return `Số bước tối đa → ${n}`;
      }
      case "notes":
        engine.cfg.plannerNotes = arg || undefined;
        engine.cfg.preset = undefined;
        engine.saveCfg();
        return arg ? `Chỉ dẫn cho planner → ${arg}` : "Đã xoá chỉ dẫn cho planner.";
      case "style": {
        const customs = customStyles();
        const cs = customs.find((x) => x.name.toLowerCase() === arg.toLowerCase());
        if (arg === "ngan" || arg === "vua" || arg === "chi-tiet" || cs) {
          engine.cfg.style = cs ? cs.name : (arg as any);
          engine.saveCfg();
          return `Phong cách trả lời → ${engine.cfg.style}`;
        }
        return `Phong cách: **${engine.cfg.style}** · dùng /style ngan | vua | chi-tiet${customs.length ? " | " + customs.map((x) => x.name).join(" | ") : ""}`;
      }
      case "verbose":
        engine.cfg.verbose = arg !== "off";
        engine.saveCfg();
        return `Hiện kết quả từng bước → ${engine.cfg.verbose ? "bật" : "tắt"}`;
      case "status":
        return "```\n" + clean(engine.status()) + "\n```";
      case "usage":
      case "cost":
        await refreshAgy(true);
        return "```\n" + clean(quotaReport(engine.modelsInUse())) + "\n\n" + clean(engine.usage.report()) + "\n```";
      case "context":
        return "```\n" + clean(engine.contextReport()) + "\n```";
      case "trace":
        return "```\n" + clean(engine.tracer.report()) + "\n```";
      case "compact":
        return turn(async () => engine.note(await engine.compact(), "ok"), line);
      case "btw":
        if (!arg) return "Dùng /btw <câu hỏi>";
        return turn(() => engine.btw(arg), arg);
      case "clear":
      case "new":
        if (engine.running) return "Đang chạy một lượt.";
        engine.clearSession();
        return undefined;
      case "ws":
      case "workspace":
      case "workspaces": {
        const sub = arg.split(/\s+/)[0] ?? "";
        if (engine.running && sub && !["list", "ls", "info", "show"].includes(sub)) return "Đang chạy một lượt.";
        return clean(await engine.workspaceCommand(arg));
      }
      case "resume":
        return "Chọn phiên ở thanh bên trái (danh sách phiên của workspace).";
      case "ledger":
      case "so": {
        const [sub = "", ...r] = arg.split(/\s+/);
        const rest2 = r.join(" ").trim();
        const l = engine.ledger();
        if (sub === "pin" && rest2) {
          pinConstraint(l, rest2);
          engine.save();
          return `Đã ghim ràng buộc: ${rest2}`;
        }
        if (sub === "drop" && rest2) {
          const ok = dropEntry(l, rest2);
          engine.save();
          return ok ? `Đã bỏ ${rest2}` : `Không thấy ${rest2} trong sổ.`;
        }
        if (sub === "clear") {
          engine.session.ledger = emptyLedger();
          engine.save();
          return "Đã xoá sổ nhiệm vụ của phiên này.";
        }
        return ledgerMarkdown(l) + "\n\n_/ledger pin <câu> · /ledger drop <C2|chữ> · /ledger clear_";
      }
      case "permissions":
      case "perm": {
        const [sub0 = "", ...pr] = arg.split(/\s+/);
        const rule = pr.join(" ").trim();
        const p = (engine.cfg.permissions ??= { allow: [], deny: [] });
        if ((sub0 === "allow" || sub0 === "deny") && rule) {
          if (!/^[A-Za-z_]+(\(.*\))?$/.test(rule)) return "Luật dạng Tool hoặc Tool(mẫu), ví dụ Bash(npm test:*)";
          const other = sub0 === "allow" ? p.deny : p.allow;
          if (other.includes(rule)) other.splice(other.indexOf(rule), 1);
          if (!p[sub0].includes(rule)) p[sub0].push(rule);
          engine.saveCfg();
        } else if (sub0 === "remove" && rule) {
          p.allow = p.allow.filter((x) => x !== rule);
          p.deny = p.deny.filter((x) => x !== rule);
          engine.saveCfg();
        } else if (sub0 === "ask" || sub0 === "edit" || sub0 === "plan") {
          engine.cfg.agentPerm = sub0;
          engine.cfg.mode = "agent";
          engine.saveCfg();
          return `Agent → ${sub0 === "ask" ? "hỏi trước khi sửa" : sub0 === "edit" ? "tự sửa file" : "lập kế hoạch (chỉ đọc, duyệt rồi mới sửa)"}`;
        }
        return `**Luật quyền agent** (deny thắng allow)\n\n- allow: ${p.allow.map((r) => "`" + r + "`").join(", ") || "(trống)"}\n- deny: ${p.deny.map((r) => "`" + r + "`").join(", ") || "(trống)"}\n\nQuyền hiện tại: **${engine.cfg.agentPerm}** · /permissions ask|edit|plan · /permissions allow Bash(npm test:*)`;
      }
      case "add-dir": {
        if (!arg) return engine.addDirs.length ? `Thư mục thêm cho agent: ${engine.addDirs.join(", ")}` : "Chưa thêm thư mục nào · /add-dir <thư mục>";
        const d = resolvePath(arg.replace(/^~(?=\/|$)/, homedir()));
        if (!dirOk(d)) return `Không thấy thư mục ${d}`;
        if (!engine.addDirs.includes(d)) engine.addDirs.push(d);
        return `Agent được dùng thêm ${d} (trong lần chạy aic web này)`;
      }
      case "fallback":
        if (arg) {
          engine.cfg.fallback = arg === "auto" || arg === "off" ? arg : formatRef(engine.ref(arg));
          engine.saveCfg();
        }
        return `Model dự phòng: **${engine.cfg.fallback}**`;
      case "skills":
      case "skill": {
        const [sub = "", ...r] = arg.split(/\s+/).filter(Boolean);
        const it = sub ? engine.exts().find((i) => i.name === sub) : undefined;
        if (it) {
          if (engine.running) return "Đang chạy một lượt.";
          engine.emit({ type: "skill", kind: it.kind === "skill" ? "skill" : "command", name: it.name, origin: it.origin });
          return turn(() => engine.runSkill(it, r.join(" ")), line);
        }
        return clean(await engine.skillsCommand(arg));
      }
      case "plugin":
      case "plugins":
        return clean(await engine.pluginCommand(arg));
      case "init":
        return turn(() => engine.initProject(), line);
      case "export":
        if (!arg) return "Bấm **Tải về** trong menu ⋯ của phiên, hoặc gõ `/export <đường-dẫn.md>` để lưu file trên máy.";
        return clean(engine.exportChat(arg));
      case "copy":
        return clean(engine.copyLast(arg));
      case "doctor":
        return "```\n" + clean(await engine.doctor()) + "\n```";
      case "hooks": {
        const hk = engine.cfg.hooks ?? {};
        const rows = Object.entries(hk).flatMap(([ev, gs]) => (gs ?? []).flatMap((g) => g.hooks.map((h) => `- **${ev}** → \`${h.command}\``)));
        return (
          (rows.length ? rows.join("\n") : "Chưa có hook nào.") +
          `\n\nSửa khoá \`hooks\` trong \`${join(CONFIG_DIR, "config.json")}\` (định dạng Claude Code). ` +
          "UserPromptSubmit: exit 2 = chặn, stdout = ngữ cảnh thêm · Stop: sau mỗi lượt · SessionStart: khi mở phiên."
        );
      }
      case "notify": {
        const n = parseInt(arg, 10);
        if (arg === "on" || arg === "off") engine.cfg.notify = arg === "on";
        else if (n > 0) {
          engine.cfg.notify = true;
          engine.cfg.notifyAfter = n;
        } else if (arg && arg !== "test") return "Dùng /notify on | off | <số giây>";
        if (arg && arg !== "test") engine.saveCfg();
        return `Thông báo khi xong: **${engine.cfg.notify ? `bật (lượt ≥ ${engine.cfg.notifyAfter} giây, khi tab không mở)` : "tắt"}**`;
      }
      case "models": {
        const list = await (async () => {
          if (engine.modelCache.length) return engine.modelCache;
          try {
            return await engine.registry.allModels();
          } catch {
            return [];
          }
        })();
        const want = arg === "gemini" ? "agy" : arg;
        return (
          list
            .filter((m) => !want || m.startsWith(want + ":"))
            .map((m) => `- \`${m}\` · ${modelHint(m, m === engine.cfg.model)}`)
            .join("\n") || "Chưa lấy được danh sách model."
        );
      }
      case "keys":
        return (
          "**Phím tắt trên web**\n\n- Enter gửi · Shift+Enter xuống dòng\n- Esc dừng lượt đang chạy\n- ↑ / ↓ ở ô trống: câu đã gửi\n" +
          "- `/` lệnh · `@` file · `!` lệnh shell\n- Dán (Ctrl/⌘+V) hoặc kéo ảnh vào ô chat\n- Hộp xin phép: phím 1–4, Esc = từ chối\n" +
          "- Gửi khi đang chạy: tin được xếp hàng, tự gửi khi lượt xong"
        );
      case "rewind":
      case "checkpoint":
        return "Mở hộp **Quay lại** (nút ↺ trên tin của bạn, hoặc gõ /rewind).";
      case "expand":
      case "details":
        return engine.lastRun ? "Mở **Chi tiết** dưới câu trả lời." : "Chưa có chi tiết của lượt nào.";
      case "statusline":
      case "update":
      case "upgrade":
      case "exit":
      case "quit":
        return `\`/${cmd}\` là lệnh của terminal. Dùng trong CLI \`aic\`.`;
      default: {
        const it = engine.exts().find((i) => i.name === cmd);
        if (it) {
          if (engine.running) return "Đang chạy một lượt.";
          engine.emit({ type: "skill", kind: it.kind === "skill" ? "skill" : "command", name: it.name, origin: it.origin });
          return turn(() => engine.runSkill(it, arg), line);
        }
        return `Không rõ lệnh /${cmd}. Gõ /help.`;
      }
    }
  }

  // ───────────── tin nhắn từ trình duyệt ─────────────

  async function onMessage(cl: Client, raw: string): Promise<void> {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    const reply = (text: string, ok = true) => send(cl, { type: "result", reqId: m.reqId, ok, text });
    try {
      switch (m.type) {
        case "send": {
          const text = String(m.text ?? "").trim();
          if (!text) return;
          if (text.startsWith("/")) {
            const r = await webCommand(text);
            if (r !== undefined) reply(r);
            pushState();
            return;
          }
          if (text.startsWith("!")) {
            if (engine.running) return reply("Đang chạy một lượt.", false);
            return reply(await runShell(text.slice(1).trim()));
          }
          if (engine.running) return reply("Đang chạy một lượt. Chờ xong hoặc bấm Dừng.", false);
          const imgs = Array.isArray(m.images) ? m.images.map(String).filter(inUploads) : [];
          engine.nextImages = imgs;
          void engine.submit(text);
          return;
        }
        case "abort":
          engine.stop();
          return;
        case "answer":
          engine.answer(String(m.id), String(m.value));
          return;
        case "set": {
          const k = String(m.key);
          const v = m.value;
          if (k === "mode" && ["chat", "orchestrator", "agent"].includes(v)) engine.cfg.mode = v as Mode;
          else if (k === "agentPerm" && ["ask", "edit", "plan"].includes(v)) {
            engine.cfg.agentPerm = v;
            engine.cfg.mode = "agent";
          } else if (k === "model" || k === "planner" || k === "executor") {
            engine.setModel(k, String(v));
          } else if (k === "effort") {
            const role = String(m.role) as EffortRole;
            if (!["model", "planner", "executor", "review"].includes(role)) return reply("Vai không hợp lệ", false);
            engine.setEffort(role, v === "auto" || !v ? undefined : (v as Effort));
          } else if (k === "orchBudget" && ["eco", "claude", "balanced", "quality"].includes(v)) engine.cfg.orchBudget = v;
          else if (k === "orchStyle" && ["lead", "pipeline"].includes(v)) engine.cfg.orchStyle = v;
          else if (k === "style") engine.cfg.style = v;
          else return reply(`Không đổi được ${k}`, false);
          engine.saveCfg();
          return;
        }
        case "use-workspace":
          if (engine.running) return reply("Đang chạy một lượt.", false);
          reply(stripAnsi(engine.useWorkspace(String(m.name))));
          return;
        case "new-session":
          if (engine.running) return reply("Đang chạy một lượt.", false);
          engine.clearSession();
          pushState();
          return;
        case "open-session": {
          if (engine.running) return reply("Đang chạy một lượt.", false);
          const s = listSessions().find((x) => x.id === String(m.id));
          if (!s) return reply("Không thấy phiên.", false);
          if (wsOf(s) !== engine.ws.name && engine.wsFile.list[wsOf(s)]) engine.useWorkspace(wsOf(s), false);
          engine.loadSession(s);
          pushState();
          return;
        }
        case "upload": {
          const ext = IMG_EXT[String(m.mime)];
          if (!ext) return reply("Chỉ nhận ảnh PNG, JPEG, GIF, WebP.", false);
          const buf = Buffer.from(String(m.data ?? ""), "base64");
          if (!buf.length || buf.length > MAX_IMAGE) return reply("Ảnh trống hoặc lớn hơn 10 MB.", false);
          const dir = join(UPLOAD_DIR, new Date().toISOString().slice(0, 7));
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}.${ext}`);
          writeFileSync(file, buf);
          send(cl, { type: "data", reqId: m.reqId, data: { path: file, size: buf.length } });
          return;
        }
        case "rewind": {
          if (engine.running) return reply("Đang chạy một lượt.", false);
          const action = ["both", "conv", "code"].includes(m.action) ? m.action : "conv";
          const r = engine.rewindTo(Number(m.i), action);
          const rel = (f: string) => (f.startsWith(process.cwd() + "/") ? f.slice(process.cwd().length + 1) : f);
          const lines = [
            ...r.restored.map((f) => `- trả lại \`${rel(f)}\``),
            ...r.removed.map((f) => `- xoá file agent tạo: \`${rel(f)}\``),
            ...r.failed.map((f) => `- **không khôi phục được** \`${rel(f)}\``),
            ...(r.skipped.length ? [`- file quá lớn, không có bản sao lưu: ${r.skipped.map(rel).join(", ")}`] : []),
          ];
          send(cl, {
            type: "data",
            reqId: m.reqId,
            data: {
              prompt: r.prompt ?? null,
              text:
                (r.prompt !== undefined ? `Đã quay về trước câu "${r.prompt.replace(/\s+/g, " ").slice(0, 60)}" (${engine.history.length} tin).` : "Đã khôi phục file.") +
                (lines.length ? "\n\n" + lines.join("\n") : "") +
                (action !== "conv" ? "\n\n_Thay đổi do lệnh shell (Bash) không được theo dõi._" : ""),
            },
          });
          pushHistory();
          pushState();
          return;
        }
        case "refresh-quota":
          await refreshAgy(true);
          pushState();
          return;
      }
    } catch (e) {
      const f = friendlyError((e as Error).message);
      reply(`${f.what}${f.fix ? "\n\n" + f.fix : ""}`, false);
    }
  }

  // ───────────── HTTP ─────────────

  const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `${host}:${port}`]);
  const cookieName = () => `aic_web_${port}`;
  const tokenOk = (t?: string) => {
    if (!t) return false;
    const a = Buffer.from(t);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const cookieToken = (req: IncomingMessage) => {
    const c = req.headers.cookie ?? "";
    const m = c.split(/;\s*/).find((x) => x.startsWith(cookieName() + "="));
    return m ? decodeURIComponent(m.slice(cookieName().length + 1)) : undefined;
  };
  const hostOk = (req: IncomingMessage) => allowedHosts().has(String(req.headers.host ?? ""));
  const SEC = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  };
  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { ...SEC, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const denied = (res: ServerResponse) => {
    res.writeHead(401, { ...SEC, "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>aic web</title><body style="font-family:system-ui;padding:40px;max-width:560px">` +
        `<h2>Cần mã truy cập</h2><p>Mở đúng đường dẫn có <code>?token=…</code> mà lệnh <code>aic web</code> in ra trong terminal.</p></body>`,
    );
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!hostOk(req)) {
      res.writeHead(403, SEC);
      return res.end("Host không hợp lệ");
    }
    const qtok = url.searchParams.get("token");
    if (qtok !== null) {
      if (!tokenOk(qtok)) return denied(res);
      res.writeHead(302, {
        ...SEC,
        "Set-Cookie": `${cookieName()}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`,
        Location: "/",
      });
      return res.end();
    }
    if (!tokenOk(cookieToken(req))) return denied(res);
    if (req.method !== "GET") {
      res.writeHead(405, SEC);
      return res.end();
    }
    const p = url.pathname;
    if (p === "/api/state") return json(res, 200, state());
    if (p === "/api/sessions") {
      const all = url.searchParams.get("all") === "1";
      const ws = url.searchParams.get("ws") ?? engine.ws.name;
      const list = listSessions(undefined, all ? undefined : ws)
        .slice(0, 200)
        .map((s) => ({ id: s.id, title: s.title || "(không tên)", updated: s.updated, ago: timeAgo(s.updated), count: s.history.length, workspace: wsOf(s), cwd: s.cwd }));
      return json(res, 200, list);
    }
    if (p === "/api/messages") return json(res, 200, { sessionId: engine.session.id, messages: messages() });
    if (p === "/api/files") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const files = listFiles()
        .map((f) => ({ f, s: fuzzyScore(q, f) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.f.length - b.f.length)
        .slice(0, 30)
        .map((x) => x.f);
      return json(res, 200, files);
    }
    if (p === "/api/commands") {
      const builtin = COMMANDS.filter((c) => WEB_COMMANDS.has(c.name.slice(1))).map((c) => ({ name: c.name, args: c.args ?? "", desc: c.desc, kind: "builtin" }));
      const ext = engine.exts().map((i) => ({ name: "/" + i.name, args: "[yêu cầu]", desc: `${i.kind === "skill" ? "skill" : "lệnh"} · ${shortDesc(i.description, 70)}`, kind: i.kind }));
      return json(res, 200, [...builtin, ...ext]);
    }
    if (p === "/api/models") {
      const fallback = engine.registry.providers.filter((x) => x.isConfigured()).flatMap((x) => x.suggestedModels.map((m) => `${x.id}:${m}`));
      const list = engine.modelCache.length ? engine.modelCache : fallback;
      return json(res, 200, list.map((m) => ({ id: m, hint: modelHint(m, false) })));
    }
    if (p === "/api/details") return json(res, 200, engine.lastRun ?? null);
    if (p === "/api/rewind") return json(res, 200, engine.rewindPoints().reverse());
    if (p === "/api/upload") {
      const f = url.searchParams.get("p") ?? "";
      if (!inUploads(f) || !existsSync(f)) {
        res.writeHead(404, SEC);
        return res.end();
      }
      const ext = extname(f).toLowerCase();
      const type = ext === ".png" ? "image/png" : ext === ".gif" ? "image/gif" : ext === ".webp" ? "image/webp" : "image/jpeg";
      res.writeHead(200, { ...SEC, "Content-Type": type, "Cache-Control": "private, max-age=86400" });
      return res.end(readFileSync(f));
    }
    if (p === "/api/export") {
      const md = [
        `# Hội thoại aic · ${engine.ws.name} · ${new Date().toLocaleString("vi-VN")}`,
        "",
        ...engine.history.map((m) => `## ${m.role === "user" ? "❯ Bạn" : "● Trợ lý"}\n\n${m.content}\n`),
      ].join("\n");
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
      res.writeHead(200, {
        ...SEC,
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="aic-${engine.ws.name}-${stamp}.md"`,
        "Cache-Control": "no-store",
      });
      return res.end(md);
    }
    if (p === "/api/extensions") {
      const plugins = listPlugins(engine.cfg).map((x) => ({
        key: x.key,
        name: x.name,
        description: x.description,
        version: x.version ?? null,
        from: x.from,
        enabled: x.enabled,
        skills: x.skills.map((i) => i.name),
        commands: x.commands.map((i) => i.name),
        unsupported: x.unsupported,
      }));
      const items = engine.exts().map((i) => ({ name: i.name, kind: i.kind, origin: i.origin, description: i.description, file: i.file }));
      return json(res, 200, { plugins, marketplaces: knownMarketplaces(engine.cfg), items });
    }
    if (p === "/api/marketplace") {
      const mk = knownMarketplaces(engine.cfg).find((m) => m.name === url.searchParams.get("name"));
      if (!mk) return json(res, 404, { error: "Không có marketplace này" });
      let f: ReturnType<typeof fetchSource> | undefined;
      try {
        f = fetchSource(mk.source);
        const m = readMarketplace(f.dir);
        const installed = new Set(listPlugins(engine.cfg).map((x) => x.name));
        return json(res, 200, {
          name: mk.name,
          plugins: (m?.plugins ?? []).map((e) => ({ name: e.name, description: e.description ?? "", version: e.version ?? null, installed: installed.has(e.name) })),
        });
      } catch (e) {
        return json(res, 500, { error: (e as Error).message });
      } finally {
        f?.cleanup();
      }
    }
    if (p === "/api/settings") {
      const cfg = engine.cfg;
      return json(res, 200, {
        style: cfg.style,
        styles: ["ngan", "vua", "chi-tiet", ...customStyles().map((x) => x.name)],
        review: cfg.chatReview,
        orchReview: cfg.review,
        reviewRounds: cfg.reviewRounds,
        maxSteps: cfg.maxSteps,
        plannerNotes: cfg.plannerNotes ?? "",
        fallback: cfg.fallback,
        verbose: cfg.verbose,
        notify: cfg.notify,
        notifyAfter: cfg.notifyAfter,
        permissions: cfg.permissions ?? { allow: [], deny: [] },
        hooks: Object.entries(cfg.hooks ?? {}).flatMap(([ev, gs]) => (gs ?? []).flatMap((g) => g.hooks.map((h) => ({ event: ev, command: h.command })))),
        configFile: join(CONFIG_DIR, "config.json"),
        addDirs: engine.addDirs,
        workspace: { name: engine.ws.name, dir: engine.ws.dir ?? null, notes: engine.ws.notes ?? "" },
        workspaces: Object.values(engine.wsFile.list).map((w) => ({
          name: w.name,
          dir: w.dir ?? null,
          notes: w.notes ?? "",
          sessions: listSessions(undefined, w.name).length,
        })),
      });
    }
    // trang tĩnh
    const rel = p === "/" ? "index.html" : decodeURIComponent(p.slice(1));
    const file = normalize(join(uiDir, rel));
    if (!file.startsWith(normalize(uiDir)) || !existsSync(file) || !statSync(file).isFile()) {
      // SPA: đường dẫn lạ → index.html
      const idx = join(uiDir, "index.html");
      res.writeHead(200, { ...SEC, "Content-Type": MIME[".html"], "Cache-Control": "no-store" });
      return res.end(readFileSync(idx));
    }
    res.writeHead(200, {
      ...SEC,
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      "Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-store",
    });
    res.end(readFileSync(file));
  });

  server.on("upgrade", (req, sock) => {
    const url = new URL(req.url ?? "/", "http://x");
    const origin = String(req.headers.origin ?? "");
    const originOk = [...allowedHosts()].some((h) => origin === `http://${h}`);
    if (url.pathname !== "/ws" || !hostOk(req) || !originOk || !tokenOk(cookieToken(req))) {
      sock.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const ws = acceptWs(req, sock);
    if (!ws) return;
    const cl: Client = { ws };
    clients.add(cl);
    ws.onClose = () => clients.delete(cl);
    ws.onMessage = (t) => void onMessage(cl, t);
    send(cl, { type: "hello", state: state(), sessionId: engine.session.id, messages: messages(), turnEvents });
  });

  // cổng bận: thử cổng kế tiếp (khi không chỉ định --port)
  await new Promise<void>((resolve, reject) => {
    let tries = 0;
    const listen = () => server.listen(port, host);
    server.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && !portArg && tries++ < 20) {
        port++;
        listen();
      } else reject(e);
    });
    server.on("listening", () => resolve());
    listen();
  });

  const shownHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  const url = `http://${shownHost}:${port}/?token=${token}`;
  const b = (s: string) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[22m` : s);
  const g = (s: string) => (process.stdout.isTTY ? `\x1b[90m${s}\x1b[39m` : s);
  process.stdout.write(
    `\n${b("aic web")} ${g("v" + VERSION)} · workspace ${engine.ws.name} · ${process.cwd()}\n` +
      `  Mở: ${b(url)}\n` +
      g(`  Chỉ nghe ${host}:${port} · mã truy cập đổi mỗi lần chạy · Ctrl+C để tắt\n`),
  );
  if (!isLoopback(host))
    process.stdout.write(
      `\x1b[33m  ⚠ Đang nghe trên ${host}: máy khác trong mạng có thể truy cập nếu biết mã. Không mở ra Internet; dùng Tailscale hoặc SSH tunnel.\x1b[39m\n`,
    );
  if (!noOpen) openBrowser(url);

  const shutdown = () => {
    engine.stop();
    killChildren();
    if (engine.history.length) engine.save();
    for (const cl of clients) cl.ws.close(1001);
    server.close();
    process.stdout.write(g("\n  Đã tắt aic web\n"));
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
}

function openBrowser(url: string): void {
  try {
    const [cmd, args] =
      process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
    const ch = spawn(cmd as string, args as string[], { stdio: "ignore", detached: true });
    ch.on("error", () => {});
    ch.unref();
  } catch {
    /* không mở được: người dùng tự mở URL */
  }
}
