import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { spawnSync } from "node:child_process";
import { Engine, VERSION } from "./engine.js";
import { shortPath } from "./banner.js";
import { listSessions, moveSessions, timeAgo, wsOf } from "./session.js";
import { slugWs, WS_KEYS, type Workspace } from "./workspace.js";
import { findCommand } from "./providers/subprocess.js";
import { formatRef } from "./providers/registry.js";
import { c, cols, fmtNum, stripAnsi } from "./ui.js";
import { quotaLine, refreshAgy } from "./quota.js";
import { CONFIG_DIR, loadConfig } from "./config.js";
import {
  fetchSource, findSkillDirs, installPlugin, installSkillDirs, knownMarketplaces,
  listPlugins, pluginSource, readMarketplace, removePlugin, removeSkill, scaffoldSkill, shortDesc,
  type Invocable, type MarketEntry,
} from "./extensions.js";

export interface ChoiceItem {
  label: string;
  value: string;
  hint?: string;
}

/**
 * Lệnh quản lý (skill, plugin, marketplace, workspace, init, export, doctor…) dùng chung cho CLI và web.
 * Không phụ thuộc terminal: chỗ cần hỏi người dùng gọi choose/ask (mặc định không hỏi được → trả danh sách/hướng dẫn);
 * CLI ghi đè bằng bộ chọn trong terminal.
 */
export class Commands extends Engine {
  /** Có hỏi người dùng tương tác được không (CLI trong terminal). */
  interactive = false;

  /** Chọn một mục. Mặc định (web/không tương tác): không chọn được. */
  async choose(_title: string, _items: ChoiceItem[], _def?: string, _opts?: { allowCustom?: boolean }): Promise<string | undefined> {
    return undefined;
  }

  /** Hỏi một câu. Mặc định trả giá trị mặc định. */
  async ask(_q: string, def = ""): Promise<string> {
    return def;
  }

  /** In một dòng tiến trình (CLI: in thẳng; web: thành ghi chú). */
  say(s: string): void {
    const t = stripAnsi(s).replace(/\n+$/, "");
    if (t.trim()) this.note(t);
  }

  /** Khối markdown: web trả về nguyên văn; CLI ghi đè để vẽ ra terminal (trả ""). */
  mdBlock(md: string): string {
    return md;
  }

  /** Gọi skill/lệnh tuỳ chỉnh như một lượt. */
  async invoke(it: Invocable, args: string): Promise<void> {
    this.emit({ type: "skill", kind: it.kind === "skill" ? "skill" : "command", name: it.name, origin: it.origin });
    await this.runTurn(() => this.runSkill(it, args), `/${it.name} ${args}`.trim());
  }

  async skillsMenu(): Promise<string> {
    return this.skillsList();
  }

  async pluginMenu(): Promise<string> {
    return this.pluginList();
  }

  async workspaceMenu(): Promise<string> {
    return this.workspaceList();
  }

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
        return this.mdBlock(readFileSync(it.file, "utf8")) + c.gray(`\n  ⎿ ${it.file}`);
      }
      case "list":
      case "ls":
        return this.skillsList();
      case "":
        if (!this.interactive) return this.skillsList();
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

  async skillsAdd(src: string, names: string[], project: boolean): Promise<string> {
    this.say(c.gray(`  ⎿ Đang tải ${src}…\n`));
    const f = fetchSource(src);
    try {
      let dirs = findSkillDirs(f.dir, 4);
      if (!dirs.length) return c.yellow(`Không thấy SKILL.md nào trong ${f.label}. Nếu là plugin, dùng /plugin install ${src}`);
      const nameOf = (d: string) => d.split(/[\\/]/).pop()!;
      if (names.length) dirs = dirs.filter((d) => names.includes(nameOf(d)));
      else if (dirs.length > 1 && this.interactive) {
        const v = await this.choose(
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

  async pluginCommand(arg: string): Promise<string> {
    const [sub = "", ...rest] = arg.split(/\s+/).filter(Boolean);
    const find = (n?: string) => listPlugins(this.cfg).find((p) => p.key === n || p.name === n);
    switch (sub) {
      case "install":
      case "add":
      case "i":
        if (!rest[0]) return this.interactive ? this.pluginBrowse() : c.yellow("Dùng /plugin install <owner/repo | URL | đường dẫn | tên@marketplace> [tên-plugin]");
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
        if (!this.interactive) return this.pluginList();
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

  /** Chọn marketplace rồi chọn plugin để cài. */
  async pluginBrowse(): Promise<string> {
    const mks = knownMarketplaces(this.cfg);
    if (!mks.length) return `Chưa có marketplace. Thêm: ${c.bold("/plugin marketplace add anthropics/skills")}`;
    const v =
      mks.length === 1
        ? mks[0]!.name
        : await this.choose("Marketplace", mks.map((m) => ({ label: m.name, value: m.name, hint: (m.from === "claude" ? "Claude Code · " : "") + m.source })), undefined, { allowCustom: false });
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
    this.say(c.gray(`  ⎿ Đang tải ${src}…\n`));
    const f = fetchSource(src);
    try {
      const mk = readMarketplace(f.dir);
      let entries: MarketEntry[] | undefined;
      if (mk) {
        entries = mk.plugins;
        if (entryName) entries = entries.filter((e) => e.name === entryName);
        else if (this.interactive) {
          const installed = new Set(listPlugins(this.cfg).map((p) => p.name));
          const v = await this.choose(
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
      this.say(c.gray(`  ⎿ Đang kiểm tra ${src}…\n`));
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

  async workspaceCommand(arg: string): Promise<string> {
    const [sub = "", ...rest] = arg.split(/\s+/).filter(Boolean);
    const f = this.wsFile;
    const expand = (p: string) => resolvePath(p.replace(/^~(?=\/|$)/, homedir()));
    switch (sub) {
      case "":
        return this.interactive ? this.workspaceMenu() : this.workspaceList();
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
          if (!this.interactive) return c.yellow(`Thêm --yes để xác nhận xoá workspace ${name}`);
          const ok = await this.choose(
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
    this.say(`${c.green("●")} ${old ? "Đã cập nhật" : "Đã tạo"} ${c.bold("AIC.md")} ${c.gray(`(${body.split("\n").length} dòng · luôn gửi kèm cho model trong thư mục này)`)}\n`);
    this.say(this.mdBlock(body.split("\n").slice(0, 12).join("\n") + (body.split("\n").length > 12 ? "\n…" : "")));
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
        // Windows: .cmd (npm.cmd) phải chạy qua shell từ Node 20.12+.
        const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15000, shell: process.platform === "win32" && /\.cmd$/i.test(cmd) });
        return r.status === 0 ? (r.stdout || r.stderr).trim().split("\n")[0] : undefined;
      } catch {
        return undefined;
      }
    };
    const lines = [c.bold(`aic ${VERSION} · node ${process.version} · ${process.platform}`)];
    // Cùng các mục trình cài (install.sh / install.ps1) kiểm tra, kèm lệnh cài khi thiếu.
    const win = process.platform === "win32";
    const mac = process.platform === "darwin";
    const nodeMajor = parseInt(process.versions.node.split(".")[0] ?? "0", 10);
    lines.push(
      `${ok(nodeMajor >= 20)} Node.js ${process.version}` +
        (nodeMajor >= 20 ? "" : c.yellow(` · cần >= 20: ${win ? "winget install OpenJS.NodeJS.LTS" : mac ? "brew install node" : "nvm install --lts"}`)),
    );
    const npmV = ver(win ? "npm.cmd" : "npm", ["-v"]);
    lines.push(`${ok(!!npmV)} npm${npmV ? c.gray(" · " + npmV) : c.yellow(" · chưa có (đi kèm Node.js)")}`);
    const gitV = ver("git", ["--version"]);
    lines.push(
      `${gitV ? c.green("✓") : c.gray("○")} git${gitV ? c.gray(" · " + gitV.replace(/^git version /, "")) : c.gray(` · không bắt buộc, cần cho aic update nhanh: ${win ? "winget install Git.Git" : mac ? "xcode-select --install" : "sudo apt-get install -y git"}`)}`,
    );
    for (const p of this.registry.providers) {
      const found = p.isConfigured();
      const bin = findCommand(p.id === "claude" ? process.env.AIC_CLAUDE_BIN ?? "claude" : process.env.AIC_AGY_BIN ?? "agy") ?? p.id;
      const v = found ? ver(bin, ["--version"]) : undefined;
      let login = "";
      if (found && p.id === "claude") {
        // Chỉ hỏi trạng thái qua CLI (claude auth status), không đọc token.
        try {
          const r = spawnSync(bin, ["auth", "status"], { encoding: "utf8", timeout: 15000, shell: win && /\.cmd$/i.test(bin) });
          if (/"loggedIn"\s*:\s*true/.test(r.stdout ?? "")) login = c.gray(" · đã đăng nhập");
          else if (/"loggedIn"\s*:\s*false/.test(r.stdout ?? "")) login = c.yellow(" · chưa đăng nhập: chạy claude rồi /login");
        } catch {
          /* bản claude cũ không có auth status */
        }
      }
      const install = p.id === "claude" ? (win ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash") : p.authHint();
      lines.push(`${ok(found)} ${p.displayName}${v ? c.gray(" · " + v) : ""}${login}${found ? "" : c.yellow(" · " + install)}`);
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

  // ───────────── rewind ─────────────

  /** Các điểm quay lại được (mỗi câu hỏi đã gửi), cũ trước. */
  rewindPoints(): { i: number; turn: number; prompt: string; at: string; mode: string; files: string[] }[] {
    const cps = this.cps();
    return cps.list
      .map((cp, i) => ({ cp, i }))
      .filter(({ cp }) => cp.turn < this.history.length || Object.keys(cp.files).length)
      .map(({ cp, i }) => ({ i, turn: cp.turn, prompt: cp.prompt, at: cp.at, mode: cp.mode, files: cps.filesFrom(i) }));
  }

  /**
   * Quay lại trước câu hỏi thứ i: "both" = hội thoại và file, "conv" = chỉ hội thoại, "code" = chỉ file.
   * Trả danh sách file đã khôi phục/xoá/lỗi; prompt = câu cũ (để điền lại ô nhập) khi có quay hội thoại.
   */
  rewindTo(i: number, action: "both" | "conv" | "code"): { restored: string[]; removed: string[]; failed: string[]; skipped: string[]; prompt?: string } {
    const cps = this.cps();
    const cp = cps.list[i];
    if (!cp) throw new Error("Không có điểm quay lại này.");
    const res = { restored: [] as string[], removed: [] as string[], failed: [] as string[], skipped: [] as string[], prompt: undefined as string | undefined };
    if (action === "both" || action === "code") {
      const r = cps.restoreFiles(i);
      res.restored = r.restored;
      res.removed = r.removed;
      res.failed = r.failed;
      res.skipped = cps.list.slice(i).flatMap((x) => x.skipped ?? []);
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
      res.prompt = cp.prompt;
      this.emit({ type: "history" });
    }
    cps.truncate(i);
    return res;
  }
}
