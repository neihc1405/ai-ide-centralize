import { relative } from "node:path";

/**
 * Luật quyền kiểu Claude Code cho chế độ agent: "Tool" hoặc "Tool(mẫu)".
 *  - Bash(npm test:*)  : lệnh bắt đầu bằng "npm test"
 *  - Bash(git status)  : đúng lệnh này; dấu * khớp mọi chuỗi
 *  - Edit(src/**)      : file trong src/ (đường dẫn tương đối thư mục làm việc); Edit/Write/Read
 * deny thắng allow. Luật được lưu trong config.json: permissions.allow / permissions.deny.
 */
export interface PermRules {
  allow: string[];
  deny: string[];
}

const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

function globRe(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*" && glob[i + 1] === "*") {
      re += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (ch === "*") re += "[^/]*";
    else re += esc(ch);
  }
  return new RegExp(`^${re}$`);
}

export function matchRule(rule: string, tool: string, input: any, cwd: string): boolean {
  const m = rule.trim().match(/^([A-Za-z_]+)(?:\((.*)\))?$/);
  if (!m) return false;
  const [, name, spec] = m;
  const editLike = (t: string) => ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(t);
  if (name !== tool && !(name === "Edit" && editLike(tool))) return false;
  if (spec === undefined || spec === "" || spec === "*") return true;
  if (tool === "Bash") {
    const cmd = String(input?.command ?? "").trim();
    if (spec.endsWith(":*")) {
      const p = spec.slice(0, -2).trim();
      return cmd === p || cmd.startsWith(p + " ");
    }
    return new RegExp("^" + spec.split("*").map(esc).join(".*") + "$").test(cmd);
  }
  const p = String(input?.file_path ?? input?.notebook_path ?? input?.path ?? "");
  if (!p) return false;
  const rel = p.startsWith("/") ? relative(cwd, p) : p;
  const s = spec.replace(/^\.\//, "");
  return globRe(s).test(rel) || globRe(s).test(p);
}

/** "allow" | "deny" | undefined (chưa có luật, hỏi người dùng). */
export function checkRules(rules: PermRules | undefined, tool: string, input: any, cwd: string): "allow" | "deny" | undefined {
  if (!rules) return undefined;
  if (rules.deny.some((r) => matchRule(r, tool, input, cwd))) return "deny";
  if (rules.allow.some((r) => matchRule(r, tool, input, cwd))) return "allow";
  return undefined;
}

/** Luật gợi ý khi người dùng chọn "luôn cho phép": Bash(git commit:*), Edit… */
export function suggestRule(tool: string, input: any): string {
  if (tool !== "Bash") return tool;
  const words = String(input?.command ?? "").trim().split(/\s+/);
  const head = words.slice(0, words[1] && /^[a-z][\w-]*$/.test(words[1]) ? 2 : 1).join(" ");
  return `Bash(${head}:*)`;
}
