import type { Interface as ReadlineInterface } from "node:readline";
import { emitKeypressEvents } from "node:readline";
import { c } from "./ui.js";

/** Mô tả một lệnh / để hiện gợi ý và hoàn thành bằng Tab. */
export interface CommandSpec {
  name: string;
  args?: string;
  desc: string;
  aliases?: string[];
  /** Giá trị gợi ý cho tham số (vd. danh sách model). */
  values?: () => string[];
}

export interface Suggestion {
  /** Chữ sẽ điền vào khi chọn. */
  insert: string;
  label: string;
  desc?: string;
}

const MAX = 8;

/** Tính gợi ý cho dòng đang gõ. */
export function suggest(line: string, cmds: CommandSpec[]): Suggestion[] {
  if (!line.startsWith("/")) return [];
  const sp = line.indexOf(" ");
  if (sp < 0) {
    const q = line.slice(1).toLowerCase();
    return cmds
      .filter((cmd) => cmd.name.startsWith(q) || cmd.aliases?.some((a) => a.startsWith(q)))
      .map((cmd) => ({ insert: `/${cmd.name}${cmd.args ? " " : ""}`, label: `/${cmd.name}${cmd.args ? " " + cmd.args : ""}`, desc: cmd.desc }));
  }
  const name = line.slice(1, sp).toLowerCase();
  const cmd = cmds.find((x) => x.name === name || x.aliases?.includes(name));
  if (!cmd?.values) return [];
  const q = line.slice(sp + 1).toLowerCase();
  const vals = cmd.values();
  const starts = vals.filter((v) => v.toLowerCase().startsWith(q));
  const contains = vals.filter((v) => !v.toLowerCase().startsWith(q) && v.toLowerCase().includes(q));
  return [...starts, ...contains].map((v) => ({ insert: `/${cmd.name} ${v}`, label: v }));
}

/** Completer cho readline (Tab). */
export function makeCompleter(cmds: CommandSpec[]) {
  return (line: string): [string[], string] => {
    // readline chỉ chèn phần đuôi, nên chỉ trả các gợi ý bắt đầu bằng dòng đang gõ
    const hits = suggest(line, cmds)
      .map((s) => s.insert)
      .filter((s) => s.startsWith(line));
    return [hits, line];
  };
}

/**
 * Vẽ gợi ý ngay bên dưới dòng đang gõ (giống Claude Code): gõ "/" là thấy danh sách lệnh,
 * gõ "/model " là thấy danh sách model. Khi gõ chữ thường thì hiện 1 dòng nhắc gửi tới đâu.
 */
export function attachLiveHints(
  rl: ReadlineInterface,
  output: NodeJS.WriteStream,
  cmds: CommandSpec[],
  footer: (line: string) => string,
): () => void {
  const input = process.stdin;
  emitKeypressEvents(input);
  let shown = 0;
  let pending = false;
  let closed = false;

  const clear = () => {
    if (!shown) return;
    // lưu con trỏ, xuống 1 dòng, xoá từ đó trở xuống, trả con trỏ
    output.write("\x1b7\x1b[1B\r\x1b[0J\x1b8");
    shown = 0;
  };

  const draw = () => {
    pending = false;
    if (closed) return;
    const line = rl.line;
    if (rl.cursor !== line.length) return clear();
    const cols = output.columns || 80;
    const fit = (s: string) => (s.length > cols - 1 ? s.slice(0, cols - 2) + "…" : s);
    const rows: string[] = [];
    const list = suggest(line, cmds);
    if (list.length) {
      const w = Math.min(28, Math.max(...list.slice(0, MAX).map((s) => s.label.length)) + 2);
      for (const s of list.slice(0, MAX)) {
        const text = s.desc ? s.label.padEnd(w) + s.desc : s.label;
        rows.push(c.cyan("  " + fit(text).slice(0, cols - 3)));
      }
      if (list.length > MAX) rows.push(c.dim(`  … còn ${list.length - MAX} mục, gõ tiếp để lọc`));
      rows.push(c.dim("  Tab: điền gợi ý"));
    } else {
      const f = footer(line);
      if (f) rows.push(c.dim(fit(f)));
    }
    if (!rows.length) return clear();
    const pos = rl.getCursorPos();
    let buf = "";
    for (const r of rows) buf += "\r\n\x1b[2K" + r;
    buf += "\x1b[0J" + `\x1b[${rows.length}A\r` + (pos.cols > 0 ? `\x1b[${pos.cols}C` : "");
    output.write(buf);
    shown = rows.length;
  };

  const onKey = (_s: string | undefined, key: { name?: string } | undefined) => {
    if (closed) return;
    if (key?.name === "return" || key?.name === "enter") {
      // readline đã xuống dòng: xoá phần gợi ý còn lại bên dưới
      output.write("\x1b[0J");
      shown = 0;
      return;
    }
    if (!pending) {
      pending = true;
      setImmediate(draw);
    }
  };
  input.on("keypress", onKey);
  setImmediate(draw);

  return () => {
    clear();
    closed = true;
    input.off("keypress", onKey);
  };
}
