import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { CONFIG_DIR, type Config } from "./config.js";
import { parseFrontmatter } from "./frontmatter.js";

/**
 * Skill, lệnh tuỳ chỉnh và plugin — cùng định dạng với Claude Code nên dùng lại được:
 *  - skill:  thư mục có SKILL.md (frontmatter name, description)
 *  - lệnh:   file .md trong commands/ (frontmatter description, argument-hint; $ARGUMENTS, $1…)
 *  - plugin: thư mục có .claude-plugin/plugin.json (hoặc plugin.json) chứa skills/ và commands/
 *  - marketplace: repo có .claude-plugin/marketplace.json liệt kê nhiều plugin
 * Skill/lệnh được đưa vào prompt dưới dạng chữ, nên chạy được với cả Claude lẫn Gemini (agy).
 */

export const SKILLS_DIR = join(CONFIG_DIR, "skills");
export const COMMANDS_DIR = join(CONFIG_DIR, "commands");
export const PLUGINS_DIR = join(CONFIG_DIR, "plugins");
const CLAUDE_DIR = join(homedir(), ".claude");

export interface Skill {
  kind: "skill";
  name: string;
  description: string;
  dir: string;
  file: string;
  /** Nguồn: "aic", "dự án", "claude", tên plugin… */
  origin: string;
  pluginRoot?: string;
}

export interface CustomCommand {
  kind: "command";
  name: string;
  description: string;
  file: string;
  origin: string;
  argHint?: string;
  pluginRoot?: string;
}

export type Invocable = Skill | CustomCommand;

export interface PluginInfo {
  /** Khoá trong cfg.plugins: tên plugin aic, hoặc "claude:<tên@marketplace>" cho plugin của Claude Code. */
  key: string;
  name: string;
  description: string;
  version?: string;
  root: string;
  from: "aic" | "claude";
  enabled: boolean;
  skills: Skill[];
  commands: CustomCommand[];
  /** Thành phần aic chưa dùng được (hooks, agents, MCP). */
  unsupported: string[];
}

const readText = (f: string) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const readJson = (f: string): any => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return undefined;
  }
};
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const SKIP = new Set([".git", "node_modules", "dist", "build", "__pycache__", ".venv"]);

/** Tìm các thư mục chứa SKILL.md trong root (sâu tối đa `depth` cấp). */
export function findSkillDirs(root: string, depth = 3): string[] {
  if (!isDir(root)) return [];
  if (existsSync(join(root, "SKILL.md"))) return [root];
  const found: string[] = [];
  const walk = (d: string, lvl: number) => {
    let ents: string[] = [];
    try {
      ents = readdirSync(d);
    } catch {
      return;
    }
    for (const e of ents.sort()) {
      if (SKIP.has(e) || e.startsWith(".")) continue;
      const p = join(d, e);
      if (!isDir(p)) continue;
      if (existsSync(join(p, "SKILL.md"))) found.push(p);
      else if (lvl < depth) walk(p, lvl + 1);
    }
  };
  walk(root, 1);
  return found;
}

function loadSkill(dir: string, origin: string, pluginRoot?: string): Skill {
  const file = join(dir, "SKILL.md");
  const { data, body } = parseFrontmatter(readText(file));
  const firstLine = body.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
  return {
    kind: "skill",
    name: (data.name || basename(dir)).trim().replace(/\s+/g, "-"),
    description: data.description || firstLine,
    dir,
    file,
    origin,
    pluginRoot,
  };
}

function loadCommands(root: string, origin: string, pluginRoot?: string, prefix = ""): CustomCommand[] {
  if (!isDir(root)) return [];
  const outL: CustomCommand[] = [];
  for (const e of readdirSync(root).sort()) {
    const p = join(root, e);
    if (isDir(p) && !SKIP.has(e)) outL.push(...loadCommands(p, origin, pluginRoot, `${prefix}${e}:`));
    else if (e.endsWith(".md") && !/^readme\.md$/i.test(e)) outL.push(loadCommand(p, origin, pluginRoot, prefix));
  }
  return outL;
}

function loadCommand(file: string, origin: string, pluginRoot?: string, prefix = ""): CustomCommand {
  const { data, body } = parseFrontmatter(readText(file));
  const firstLine = body.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
  return {
    kind: "command",
    name: prefix + basename(file, ".md"),
    description: data.description || firstLine.slice(0, 120),
    argHint: data["argument-hint"],
    file,
    origin,
    pluginRoot,
  };
}

/** Đọc manifest plugin (Claude Code: .claude-plugin/plugin.json). */
function pluginManifest(root: string): any {
  return readJson(join(root, ".aic-plugin.json")) ?? readJson(join(root, ".claude-plugin", "plugin.json")) ?? readJson(join(root, "plugin.json")) ?? {};
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []);

function describePlugin(root: string, key: string, from: "aic" | "claude", enabled: boolean, fallbackName: string): PluginInfo {
  const m = pluginManifest(root);
  const name = String(m.name ?? fallbackName);
  const skillRoots = asList(m.skills).length ? asList(m.skills).map((p) => resolve(root, p)) : [join(root, "skills")];
  const skills = skillRoots.flatMap((r) => findSkillDirs(r)).map((d) => loadSkill(d, name, root));
  const cmdPaths = asList(m.commands).length ? asList(m.commands).map((p) => resolve(root, p)) : [join(root, "commands")];
  const commands = cmdPaths.flatMap((p) =>
    p.endsWith(".md") && existsSync(p) ? [loadCommand(p, name, root)] : loadCommands(p, name, root),
  );
  const unsupported: string[] = [];
  if (existsSync(join(root, "hooks")) || m.hooks) unsupported.push("hooks");
  if (existsSync(join(root, "agents")) || m.agents) unsupported.push("agents");
  if (existsSync(join(root, ".mcp.json")) || m.mcpServers) unsupported.push("MCP");
  return { key, name, description: String(m.description ?? ""), version: m.version, root, from, enabled, skills, commands, unsupported };
}

/** Plugin đã cài bằng aic + (tuỳ chọn) plugin đã cài trong Claude Code. */
export function listPlugins(cfg: Config): PluginInfo[] {
  const res: PluginInfo[] = [];
  if (isDir(PLUGINS_DIR)) {
    for (const e of readdirSync(PLUGINS_DIR).sort()) {
      const root = join(PLUGINS_DIR, e);
      if (!isDir(root)) continue;
      res.push(describePlugin(root, e, "aic", cfg.plugins[e]?.enabled !== false, e));
    }
  }
  if (cfg.claudeCompat) {
    const inst = readJson(join(CLAUDE_DIR, "plugins", "installed_plugins.json"));
    const settings = readJson(join(CLAUDE_DIR, "settings.json")) ?? {};
    for (const [id, arr] of Object.entries<any>(inst?.plugins ?? {})) {
      const entry = Array.isArray(arr) ? arr[0] : arr;
      const root = entry?.installPath;
      if (!root || !isDir(root)) continue;
      if (settings.enabledPlugins && settings.enabledPlugins[id] === false) continue;
      const key = `claude:${id}`;
      res.push(describePlugin(root, key, "claude", cfg.plugins[key]?.enabled !== false, id.split("@")[0]!));
    }
  }
  return res;
}

/**
 * Tất cả skill và lệnh dùng được, theo thứ tự ưu tiên: dự án → aic → plugin → Claude Code.
 * Trùng tên: cái sau được đổi thành "<nguồn>:<tên>".
 */
export function listInvocables(cfg: Config, cwd = process.cwd()): Invocable[] {
  const items: Invocable[] = [];
  const skillRoots: [string, string][] = [
    [join(cwd, ".aic", "skills"), "dự án"],
    [SKILLS_DIR, "aic"],
  ];
  const cmdRoots: [string, string][] = [
    [join(cwd, ".aic", "commands"), "dự án"],
    [COMMANDS_DIR, "aic"],
  ];
  if (cfg.claudeCompat) {
    skillRoots.push([join(cwd, ".claude", "skills"), "dự án (.claude)"], [join(CLAUDE_DIR, "skills"), "claude"]);
    cmdRoots.push([join(cwd, ".claude", "commands"), "dự án (.claude)"], [join(CLAUDE_DIR, "commands"), "claude"]);
  }
  for (const [r, o] of skillRoots) for (const d of findSkillDirs(r)) items.push(loadSkill(d, o));
  for (const [r, o] of cmdRoots) items.push(...loadCommands(r, o));
  for (const p of listPlugins(cfg)) if (p.enabled) items.push(...p.skills, ...p.commands);

  const seen = new Set<string>();
  const uniq: Invocable[] = [];
  for (const it of items) {
    let n = it.name;
    if (seen.has(n)) n = `${it.origin.replace(/\s.*$/, "")}:${it.name}`;
    if (seen.has(n)) continue;
    seen.add(n);
    uniq.push({ ...it, name: n });
  }
  return uniq;
}

function listFilesIn(dir: string, max = 40): string[] {
  const res: string[] = [];
  const walk = (d: string) => {
    let ents: string[] = [];
    try {
      ents = readdirSync(d);
    } catch {
      return;
    }
    for (const e of ents.sort()) {
      if (res.length >= max || SKIP.has(e)) continue;
      const p = join(d, e);
      if (isDir(p)) walk(p);
      else if (e !== "SKILL.md") res.push(relative(dir, p));
    }
  };
  walk(dir);
  return res;
}

const subst = (s: string, it: Invocable) => {
  const root = it.pluginRoot ?? (it.kind === "skill" ? it.dir : dirname(it.file));
  return s
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", root)
    .replaceAll("${CLAUDE_SKILL_DIR}", it.kind === "skill" ? it.dir : root)
    .replaceAll("{baseDir}", it.kind === "skill" ? it.dir : root);
};

/**
 * Prompt khi gọi skill/lệnh. `canRead`: model tự đọc được file (chế độ agent);
 * không thì đính kèm luôn các file .md nhỏ của skill (tối đa ~24 KB).
 */
export function buildInvocation(it: Invocable, args: string, canRead: boolean): string {
  const { body } = parseFrontmatter(readText(it.file));
  if (it.kind === "command") {
    const parts = args.split(/\s+/).filter(Boolean);
    let t = subst(body, it).replaceAll("$ARGUMENTS", args);
    t = t.replace(/\$(\d)/g, (_m, i) => parts[Number(i) - 1] ?? "");
    if (args && !body.includes("$ARGUMENTS") && !/\$\d/.test(body)) t += `\n\n${args}`;
    return t.trim();
  }
  const files = listFilesIn(it.dir);
  let extra = "";
  if (files.length) extra += `\nFile kèm theo skill (trong ${it.dir}):\n${files.map((f) => "- " + f).join("\n")}\n`;
  if (!canRead) {
    let budget = 24_000;
    for (const f of files.filter((f) => /\.(md|txt)$/i.test(f))) {
      const t = readText(join(it.dir, f));
      if (!t || t.length > budget) continue;
      budget -= t.length;
      extra += `\n<file path="${f}">\n${t.trim()}\n</file>\n`;
    }
  }
  return (
    `Hãy làm theo skill "${it.name}" dưới đây.\n\n<skill name="${it.name}" dir="${it.dir}">\n${subst(body, it).trim()}\n</skill>\n` +
    extra +
    `\nYêu cầu: ${args || "áp dụng skill này cho ngữ cảnh hiện tại."}`
  );
}

/** Danh sách skill cho system prompt của agent: model tự đọc SKILL.md khi yêu cầu khớp mô tả (như Claude Code). */
export function skillIndex(items: Invocable[]): string {
  const skills = items.filter((i): i is Skill => i.kind === "skill").slice(0, 60);
  if (!skills.length) return "";
  return (
    "Các skill có sẵn. Khi yêu cầu khớp mô tả của skill, dùng Read đọc file SKILL.md của skill đó rồi làm theo:\n" +
    skills.map((s) => `- ${s.name}: ${s.description.slice(0, 200)} (${s.file})`).join("\n")
  );
}

// ───────────── tải về / cài đặt ─────────────

export interface Fetched {
  dir: string;
  label: string;
  cleanup: () => void;
}

/**
 * Lấy nguồn: đường dẫn trên máy, owner/repo[/đường/dẫn], URL GitHub (kể cả /tree/<nhánh>/<đường dẫn>) hoặc URL git.
 * Repo được clone nông vào thư mục tạm.
 */
export function fetchSource(src: string, cwd = process.cwd()): Fetched {
  const local = resolve(cwd, src.replace(/^~(?=\/|$)/, homedir()));
  if (existsSync(local)) return { dir: local, label: local, cleanup: () => {} };

  let url = "";
  let ref = "";
  let sub = "";
  let m: RegExpMatchArray | null;
  if ((m = src.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.*))?)?\/?$/))) {
    url = `https://github.com/${m[1]}/${m[2]}.git`;
    ref = m[3] ?? "";
    sub = m[4] ?? "";
  } else if ((m = src.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(.+))?$/)) && !src.startsWith(".")) {
    url = `https://github.com/${m[1]}/${m[2]}.git`;
    sub = m[3] ?? "";
  } else if (/^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(src)) {
    url = src;
  } else throw new Error(`Không hiểu nguồn "${src}". Dùng đường dẫn, owner/repo hoặc URL git.`);

  const tmp = mkdtempSync(join(tmpdir(), "aic-src-"));
  const args = ["clone", "--quiet", "--depth", "1", ...(ref ? ["--branch", ref] : []), url, tmp + "/repo"];
  const r = spawnSync("git", args, {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  });
  const cleanup = () => rmSync(tmp, { recursive: true, force: true });
  if (r.status !== 0) {
    cleanup();
    throw new Error(`git clone ${url} lỗi: ${(r.stderr || r.error?.message || "").trim().split("\n").pop()}`);
  }
  const dir = join(tmp, "repo", sub);
  if (!existsSync(dir)) {
    cleanup();
    throw new Error(`Không thấy ${sub} trong ${url}`);
  }
  return { dir, label: url + (sub ? `/${sub}` : ""), cleanup };
}

const copyDir = (from: string, to: string) => {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, filter: (p) => !/(^|[\\/])\.git([\\/]|$)/.test(relative(from, p)) });
};

/** Cài skill vào ~/.ai-centralize/skills (hoặc .aic/skills của dự án). Trả về tên đã cài. */
export function installSkillDirs(dirs: string[], project: boolean, cwd = process.cwd()): string[] {
  const target = project ? join(cwd, ".aic", "skills") : SKILLS_DIR;
  return dirs.map((d) => {
    const s = loadSkill(d, "");
    copyDir(d, join(target, s.name));
    return s.name;
  });
}

/** Tạo khung một skill mới. */
export function scaffoldSkill(name: string, project: boolean, cwd = process.cwd()): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "skill-moi";
  const dir = join(project ? join(cwd, ".aic", "skills") : SKILLS_DIR, slug);
  if (existsSync(join(dir, "SKILL.md"))) throw new Error(`Đã có skill ${slug} ở ${dir}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${slug}\ndescription: Mô tả ngắn skill làm gì và khi nào nên dùng (model dựa vào dòng này để chọn skill).\n---\n\n` +
      `# ${slug}\n\n## Khi nào dùng\n\n- …\n\n## Cách làm\n\n1. …\n2. …\n\n## Ví dụ\n\n…\n`,
  );
  return join(dir, "SKILL.md");
}

/** Xoá skill do aic quản lý (không đụng skill của Claude Code hay plugin). */
export function removeSkill(name: string, cwd = process.cwd()): string | undefined {
  for (const root of [join(cwd, ".aic", "skills"), SKILLS_DIR]) {
    for (const d of findSkillDirs(root)) {
      if (loadSkill(d, "").name === name || basename(d) === name) {
        rmSync(d, { recursive: true, force: true });
        return d;
      }
    }
  }
  return undefined;
}

export interface MarketEntry {
  name: string;
  description: string;
  source: any;
  skills?: string[];
  commands?: string[];
  version?: string;
}

/** Đọc marketplace.json nếu thư mục là một marketplace. */
export function readMarketplace(dir: string): { name: string; plugins: MarketEntry[] } | undefined {
  const m = readJson(join(dir, ".claude-plugin", "marketplace.json")) ?? readJson(join(dir, "marketplace.json"));
  if (!m || !Array.isArray(m.plugins)) return undefined;
  return {
    name: String(m.name ?? basename(dir)),
    plugins: m.plugins.map((p: any) => ({
      name: String(p.name),
      description: String(p.description ?? ""),
      source: p.source ?? "./",
      skills: p.skills ? asList(p.skills) : undefined,
      commands: p.commands ? asList(p.commands) : undefined,
      version: p.version,
    })),
  };
}

/** Marketplace đã biết: của aic (cfg.marketplaces) + của Claude Code (đã tải sẵn trên máy). */
export function knownMarketplaces(cfg: Config): { name: string; source: string; from: "aic" | "claude" }[] {
  const res: { name: string; source: string; from: "aic" | "claude" }[] = Object.entries(cfg.marketplaces).map(([name, source]) => ({
    name,
    source,
    from: "aic" as const,
  }));
  if (cfg.claudeCompat) {
    const known = readJson(join(CLAUDE_DIR, "plugins", "known_marketplaces.json")) ?? {};
    for (const [name, v] of Object.entries<any>(known)) {
      if (res.some((r) => r.name === name)) continue;
      if (v?.installLocation && isDir(v.installLocation)) res.push({ name, source: v.installLocation, from: "claude" });
    }
  }
  return res;
}

/**
 * Cài một plugin vào ~/.ai-centralize/plugins/<tên>.
 * `entry`: mục trong marketplace (nguồn tương đối, github hoặc url); không có thì `dir` chính là plugin.
 */
export function installPlugin(dir: string, sourceLabel: string, entry?: MarketEntry): { name: string; info: PluginInfo } {
  let pdir = dir;
  let extra: Fetched | undefined;
  if (entry) {
    const s = entry.source;
    if (typeof s === "string") pdir = resolve(dir, s);
    else if (s?.source === "github" && s.repo) extra = fetchSource(`${s.repo}${s.path ? "/" + s.path : ""}`);
    else if ((s?.source === "url" || s?.source === "git") && s.url) extra = fetchSource(s.url);
    else if (s?.path) pdir = resolve(dir, s.path);
    if (extra) pdir = extra.dir;
  }
  try {
    const m = pluginManifest(pdir);
    const name = String(entry?.name ?? m.name ?? basename(pdir.replace(/[\\/]+$/, ""))).replace(/[^\w.-]+/g, "-");
    const dest = join(PLUGINS_DIR, name);
    if (entry?.skills || entry?.commands) {
      // Mục marketplace liệt kê sẵn skill/lệnh (strict: false): chỉ chép những phần đó.
      rmSync(dest, { recursive: true, force: true });
      for (const p of entry.skills ?? []) for (const d of findSkillDirs(resolve(pdir, p))) copyDir(d, join(dest, "skills", basename(d)));
      for (const p of entry.commands ?? []) {
        const f = resolve(pdir, p);
        if (isDir(f)) copyDir(f, join(dest, "commands", basename(f)));
        else if (existsSync(f)) copyDir(f, join(dest, "commands", basename(f)));
      }
      mkdirSync(dest, { recursive: true });
    } else copyDir(pdir, dest);
    writeFileSync(
      join(dest, ".aic-plugin.json"),
      JSON.stringify(
        {
          name,
          description: entry?.description || m.description || "",
          version: entry?.version ?? m.version,
          source: sourceLabel,
          ...(entry?.skills || entry?.commands ? {} : { skills: m.skills, commands: m.commands }),
        },
        null,
        2,
      ),
    );
    return { name, info: describePlugin(dest, name, "aic", true, name) };
  } finally {
    extra?.cleanup();
  }
}

export function removePlugin(name: string): boolean {
  const d = join(PLUGINS_DIR, name);
  if (!isDir(d)) return false;
  rmSync(d, { recursive: true, force: true });
  return true;
}

/** Nguồn đã dùng để cài (để cập nhật lại). */
export function pluginSource(name: string): { source: string; entry?: string } | undefined {
  const m = readJson(join(PLUGINS_DIR, name, ".aic-plugin.json"));
  if (!m?.source) return undefined;
  const [source, entry] = String(m.source).split("#");
  return { source: source!, entry };
}

export const shortDesc = (s: string, n = 70) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

