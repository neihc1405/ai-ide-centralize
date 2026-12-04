import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR, STYLE_PROMPT } from "./config.js";
import { parseFrontmatter } from "./frontmatter.js";

/**
 * Output style tuỳ chỉnh, cùng định dạng Claude Code: file .md có frontmatter name/description,
 * thân file là chỉ dẫn gửi kèm system prompt. Tìm trong:
 *   ~/.ai-centralize/output-styles · ~/.claude/output-styles · <dự án>/.claude/output-styles · <dự án>/.aic/output-styles
 */
export interface OutputStyle {
  name: string;
  description: string;
  prompt: string;
  file: string;
}

export const STYLE_DIR = join(CONFIG_DIR, "output-styles");

export function customStyles(cwd = process.cwd()): OutputStyle[] {
  const dirs = [STYLE_DIR, join(homedir(), ".claude", "output-styles"), join(cwd, ".claude", "output-styles"), join(cwd, ".aic", "output-styles")];
  const found = new Map<string, OutputStyle>();
  for (const d of dirs) {
    let files: string[] = [];
    try {
      files = readdirSync(d).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const { data, body } = parseFrontmatter(readFileSync(join(d, f), "utf8"));
        const name = (data.name || f.replace(/\.md$/, "")).trim();
        if (body.trim()) found.set(name.toLowerCase(), { name, description: data.description ?? "", prompt: body.trim(), file: join(d, f) });
      } catch {
        /* bỏ file hỏng */
      }
    }
  }
  return [...found.values()];
}

/** Chỉ dẫn phong cách cho tên style (có sẵn hoặc tuỳ chỉnh). */
export function stylePrompt(name: string): string {
  if (name in STYLE_PROMPT) return STYLE_PROMPT[name as keyof typeof STYLE_PROMPT];
  const s = customStyles().find((x) => x.name.toLowerCase() === name.toLowerCase());
  return s?.prompt ?? STYLE_PROMPT.ngan;
}

/** Tạo file style mẫu, trả về đường dẫn. */
export function newStyle(name: string): string {
  mkdirSync(STYLE_DIR, { recursive: true });
  const file = join(STYLE_DIR, `${name}.md`);
  if (!existsSync(file))
    writeFileSync(
      file,
      `---\nname: ${name}\ndescription: Mô tả ngắn phong cách này\n---\n\nViết chỉ dẫn cho model ở đây, ví dụ:\n- Trả lời như một mentor: giải thích lý do trước, code sau.\n- Cuối mỗi câu trả lời đưa 1 câu hỏi kiểm tra hiểu bài.\n`,
    );
  return file;
}
