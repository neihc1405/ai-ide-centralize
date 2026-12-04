import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR } from "./config.js";

/**
 * Điểm khôi phục (checkpoint) kiểu Claude Code: mỗi câu hỏi tạo một điểm; trước khi agent sửa/ghi file,
 * aic chép lại nội dung cũ của file đó (một lần cho mỗi điểm). /rewind (hoặc Esc Esc) quay về trước một câu:
 * cắt hội thoại và/hoặc trả file về như cũ. Lệnh shell (Bash) tự sửa file thì không theo dõi được.
 */
export interface Checkpoint {
  /** Số tin trong history lúc bắt đầu câu hỏi này. */
  turn: number;
  at: string;
  prompt: string;
  mode: string;
  /** Đường dẫn tuyệt đối → nội dung trước lần sửa đầu tiên trong lượt (null = file chưa tồn tại). */
  files: Record<string, string | null>;
  /** File quá lớn, không sao lưu. */
  skipped?: string[];
}

const MAX_FILE = 2 * 1024 * 1024;
const DIR = join(CONFIG_DIR, "checkpoints");

export class Checkpoints {
  list: Checkpoint[] = [];
  constructor(readonly sid: string) {
    try {
      const f = join(DIR, `${sid}.json`);
      if (existsSync(f)) this.list = JSON.parse(readFileSync(f, "utf8"));
    } catch {
      this.list = [];
    }
  }

  begin(turn: number, prompt: string, mode: string): void {
    // câu hỏi trước bị lỗi (history không tăng): ghi đè điểm cùng vị trí nhưng giữ file đã sao lưu
    const last = this.list[this.list.length - 1];
    if (last && last.turn === turn && !Object.keys(last.files).length) this.list.pop();
    this.list = this.list.filter((c) => c.turn <= turn);
    this.list.push({ turn, at: new Date().toISOString(), prompt, mode, files: {} });
    this.save();
  }

  /** Gọi ngay trước khi file bị sửa/ghi. */
  backup(path: string): void {
    const cp = this.list[this.list.length - 1];
    if (!cp || path in cp.files || cp.skipped?.includes(path)) return;
    try {
      if (!existsSync(path)) cp.files[path] = null;
      else if (statSync(path).size > MAX_FILE) (cp.skipped ??= []).push(path);
      else cp.files[path] = readFileSync(path, "utf8");
    } catch {
      (cp.skipped ??= []).push(path);
    }
    this.save();
  }

  save(): void {
    try {
      mkdirSync(DIR, { recursive: true });
      writeFileSync(join(DIR, `${this.sid}.json`), JSON.stringify(this.list));
    } catch {
      /* bỏ qua */
    }
  }

  /** Các file sẽ bị trả lại nếu quay về điểm i. */
  filesFrom(i: number): string[] {
    return [...new Set(this.list.slice(i).flatMap((c) => Object.keys(c.files)))];
  }

  /** Trả file về trạng thái trước điểm i (bản sao lưu sớm nhất của mỗi file thắng). */
  restoreFiles(i: number): { restored: string[]; removed: string[]; failed: string[] } {
    const orig = new Map<string, string | null>();
    for (const cp of this.list.slice(i)) for (const [p, v] of Object.entries(cp.files)) if (!orig.has(p)) orig.set(p, v);
    const r = { restored: [] as string[], removed: [] as string[], failed: [] as string[] };
    for (const [p, v] of orig) {
      try {
        if (v === null) {
          if (existsSync(p)) {
            unlinkSync(p);
            r.removed.push(p);
          }
        } else {
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, v);
          r.restored.push(p);
        }
      } catch {
        r.failed.push(p);
      }
    }
    return r;
  }

  /** Bỏ điểm i trở về sau. */
  truncate(i: number): void {
    this.list = this.list.slice(0, i);
    this.save();
  }
}
