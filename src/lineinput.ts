import * as readline from "node:readline/promises";
import { c, cols, fit } from "./ui.js";

export interface Suggestion {
  /** Toàn bộ dòng sẽ được điền khi chọn, ví dụ "/model claude:haiku". */
  value: string;
  /** Chữ hiển thị (mặc định = value). */
  label?: string;
  desc?: string;
}

export interface LineInputOptions {
  prompt: string;
  history: string[];
  suggest: (line: string) => Suggestion[];
  /** Dòng gợi ý khi chưa gõ gì. */
  emptyHint?: string;
  /** Dòng trạng thái dưới ô nhập (chế độ, model, ngữ cảnh). */
  status?: () => string;
  /** Shift+Tab khi không có gợi ý: đổi chế độ. */
  onShiftTab?: () => void;
  /** Chữ điền sẵn (giữ lại dòng đang gõ sau khi mở Ctrl+O). */
  prefill?: string;
}

/** Kết quả đọc dòng: chữ, hoặc tín hiệu Ctrl+C / Ctrl+D. */
export type LineResult = string | { signal: "interrupt" | "eof" | "expand"; line?: string };

const MAX_SHOWN = 8;

/**
 * Đọc một dòng với gợi ý hiện ngay bên dưới khi gõ (giống Claude Code):
 *  - gõ "/" để thấy danh sách lệnh, gõ tiếp để lọc
 *  - Tab: điền gợi ý đang chọn; Tab tiếp để chuyển sang gợi ý kế
 *  - ↑/↓: lịch sử (như shell)
 * Trả về null nếu người dùng bấm Ctrl+C hoặc Ctrl+D.
 */
export async function readLine(o: LineInputOptions): Promise<LineResult> {
  const stdin = process.stdin;
  const stdout = process.stdout;
  const rl = readline.createInterface({
    input: stdin,
    output: stdout,
    terminal: true,
    history: o.history.slice(),
    historySize: 200,
    completer: (line: string): [string[], string] => [[], line], // Tab do mình tự xử lý
  });

  let drawn = 0;
  let closed = false;
  let tabBase: string | null = null;
  let tabIdx = -1;

  const render = (sel = -1) => {
    if (closed) return;
    const line = rl.line ?? "";
    const base = tabBase ?? line;
    const list = o.suggest(base).slice(0, 50);
    const lines: string[] = [c.gray("─".repeat(cols()))];
    if (o.status) lines.push(fit(o.status(), cols() - 1));
    if (!line && o.emptyHint) lines.push(c.dim(fit(o.emptyHint, cols() - 1)));
    else if (list.length) {
      const start = Math.max(0, Math.min(sel, list.length - MAX_SHOWN));
      for (let i = start; i < Math.min(list.length, start + MAX_SHOWN); i++) {
        const s = list[i]!;
        const label = (s.label ?? s.value).padEnd(28);
        const desc = s.desc ? c.dim(s.desc) : "";
        lines.push(fit(i === sel ? c.cyan(`> ${label}`) + " " + desc : `  ${label} ${desc}`, cols() - 1));
      }
      if (list.length > MAX_SHOWN) lines.push(c.dim(`  … ${list.length} gợi ý · Tab để chọn`));
      else if (sel < 0) lines.push(c.dim("  Tab để điền"));
    }
    if (lines.length === 0 && drawn === 0) return;
    const k = Math.max(lines.length, 1);
    const col = rl.getCursorPos().cols;
    let s = "\n".repeat(k) + `\x1b[${k}A` + `\x1b[${col + 1}G` + "\x1b7"; // đủ chỗ phía dưới, lưu con trỏ
    s += "\x1b[1B\r\x1b[J"; // xuống dòng dưới, xoá phần cũ
    s += lines.join("\r\n");
    s += "\x1b8"; // về lại chỗ đang gõ
    stdout.write(s);
    drawn = lines.length;
  };

  let saved = "";
  const onKey = (_str: string | undefined, key: { name?: string; ctrl?: boolean; shift?: boolean } = {}) => {
    if (key.name === "return" || key.name === "enter") return;
    if (key.ctrl && key.name === "o") {
      // Ctrl+O: mở chi tiết lượt vừa rồi, giữ lại chữ đang gõ
      saved = rl.line ?? "";
      signal = "expand";
      rl.close();
      return;
    }
    if (key.name === "tab") {
      if (tabBase === null) tabBase = rl.line ?? "";
      const list = o.suggest(tabBase);
      if (list.length === 0) {
        tabBase = null;
        if (key.shift) o.onShiftTab?.();
        return render();
      }
      tabIdx = key.shift ? (tabIdx - 1 + list.length) % list.length : (tabIdx + 1) % list.length;
      const v = list[tabIdx]!.value;
      rl.write(null, { ctrl: true, name: "e" });
      rl.write(null, { ctrl: true, name: "u" });
      rl.write(v);
      return render(tabIdx);
    }
    tabBase = null;
    tabIdx = -1;
    render();
  };

  let signal: "interrupt" | "eof" | "expand" | null = null;
  rl.on("SIGINT", () => {
    if (rl.line) {
      // Ctrl+C khi đang gõ: xoá dòng, giống shell
      rl.write(null, { ctrl: true, name: "e" });
      rl.write(null, { ctrl: true, name: "u" });
      render();
      return;
    }
    signal = "interrupt";
    rl.close();
  });
  rl.on("close", () => {
    if (!signal && !closed) signal = "eof";
  });
  // readline xử lý phím trước, mình vẽ gợi ý sau
  const listener = (str: string, key: any) => setImmediate(() => onKey(str, key));
  stdin.on("keypress", listener);

  try {
    const p = rl.question(o.prompt);
    p.catch(() => {});
    const closedP = new Promise<null>((r) => rl.once("close", () => r(null)));
    if (o.prefill) rl.write(o.prefill);
    setImmediate(() => render());
    const line = await Promise.race([p, closedP]);
    closed = true;
    if (line === null) return signal === "expand" ? { signal, line: saved } : { signal: signal ?? "eof" };
    return line;
  } catch {
    return { signal: signal ?? "eof" };
  } finally {
    closed = true;
    stdin.off("keypress", listener);
    rl.close();
    stdout.write("\r\x1b[J"); // xoá phần gợi ý còn sót
  }
}
