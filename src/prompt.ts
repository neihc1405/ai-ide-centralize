import { emitKeypressEvents } from "node:readline";
import { c, cols, displayWidth } from "./ui.js";

/** Một gợi ý trong menu dưới ô nhập. */
export interface Suggestion {
  /** Toàn bộ nội dung ô nhập sau khi chọn. */
  value: string;
  /** Vị trí con trỏ sau khi chọn (mặc định: cuối). */
  caret?: number;
  label: string;
  desc?: string;
  /** Enter trên gợi ý này thì chạy luôn (lệnh không cần tham số). */
  run?: boolean;
}

export interface PromptOptions {
  /** Lịch sử, mới nhất trước. */
  history: string[];
  suggest: (text: string, caret: number) => Suggestion[];
  /** Dòng dưới ô nhập: trái (chế độ/phím tắt) và phải (model). */
  footer: () => { left: string; right: string };
  /** Shift+Tab: đổi chế độ. */
  onShiftTab?: () => void;
  /** Các dòng hiện khi gõ "?" lúc ô nhập trống. */
  shortcuts: string[];
  placeholder?: string;
}

const MAX_MENU = 8;
const PASTE_INLINE_MAX_LINES = 3;

/**
 * Ô nhập kiểu Claude Code: khung bo tròn, menu gợi ý ngay dưới (/ lệnh, @ file),
 * nhiều dòng (\ + Enter, Option+Enter, Ctrl+J), dán nhiều dòng thành [Đã dán …],
 * ↑/↓ lịch sử, Shift+Tab đổi chế độ, Esc Esc xoá, Ctrl+C hai lần để thoát, "?" xem phím tắt.
 * Trả về null nếu thoát (Ctrl+C hai lần hoặc Ctrl+D khi trống).
 */
export function readPrompt(o: PromptOptions): Promise<string | null> {
  const stdin = process.stdin;
  const stdout = process.stdout;
  emitKeypressEvents(stdin);
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write("\x1b[?2004h"); // bật bracketed paste

  let chars: string[] = [];
  let caret = 0;
  let histIdx = -1;
  let draft: string[] = [];
  let menuSel = 0;
  let menuOff = false; // Esc đóng menu đến khi gõ tiếp
  let showHelp = false;
  let message = "";
  let messageTimer: NodeJS.Timeout | undefined;
  let lastEsc = 0;
  let lastCtrlC = 0;
  let pasting = false;
  let pasteBuf = "";
  const pastes = new Map<string, string>();
  let cursorLine = 0; // dòng (tính từ đỉnh khung) mà con trỏ đang đứng
  let drawn = false;

  const text = () => chars.join("");
  const setText = (s: string, cur?: number) => {
    chars = Array.from(s);
    caret = cur === undefined ? chars.length : Math.min(chars.length, Array.from(s.slice(0, cur)).length);
  };
  const insert = (s: string) => {
    const a = Array.from(s);
    chars.splice(caret, 0, ...a);
    caret += a.length;
  };
  const flash = (m: string, ms = 1500) => {
    message = m;
    if (messageTimer) clearTimeout(messageTimer);
    messageTimer = setTimeout(() => {
      message = "";
      render();
    }, ms);
  };

  const menu = (): Suggestion[] => {
    if (menuOff || showHelp) return [];
    const caretStr = chars.slice(0, caret).join("").length;
    return o.suggest(text(), caretStr);
  };

  const modeOf = () => {
    const t = text();
    if (t.startsWith("!")) return "bash";
    if (t.startsWith("#")) return "memory";
    return "normal";
  };

  const render = () => {
    // chừa 1 cột cuối để terminal không tự xuống dòng
    const W = Math.max(30, cols()) - 1;
    const avail = W - 5;
    const mode = modeOf();
    const border = mode === "bash" ? c.magenta : mode === "memory" ? c.blue : c.gray;
    const sym = mode === "bash" ? c.magenta("!") : mode === "memory" ? c.blue("#") : ">";

    // xếp chữ thành các hàng hiển thị, nhớ vị trí con trỏ
    const rows: { s: string; w: number }[] = [{ s: "", w: 0 }];
    let cr = 0;
    let cc = 0;
    const startIdx = mode === "normal" ? 0 : 1; // ẩn ký tự ! / # đầu (đã hiện ở dấu nhắc)
    for (let i = 0; i <= chars.length; i++) {
      if (i === Math.max(caret, startIdx)) {
        cr = rows.length - 1;
        cc = rows[rows.length - 1]!.w;
      }
      if (i === chars.length) break;
      if (i < startIdx) continue;
      const ch = chars[i]!;
      if (ch === "\n") {
        rows.push({ s: "", w: 0 });
        continue;
      }
      const cw = displayWidth(ch);
      let row = rows[rows.length - 1]!;
      if (row.w + cw > avail) {
        row = { s: "", w: 0 };
        rows.push(row);
        if (i === caret) {
          cr = rows.length - 1;
          cc = 0;
        }
      }
      row.s += ch;
      row.w += cw;
    }

    const lines: string[] = [];
    lines.push(border("╭" + "─".repeat(W - 2) + "╮"));
    const empty = chars.length === 0;
    rows.forEach((r, i) => {
      let body = r.s;
      let w = r.w;
      if (empty && i === 0 && o.placeholder) {
        const ph = o.placeholder.length > avail - 1 ? o.placeholder.slice(0, avail - 2) + "…" : o.placeholder;
        body = c.dim(ph);
        w = displayWidth(ph);
      }
      lines.push(border("│") + " " + (i === 0 ? sym : " ") + " " + body + " ".repeat(Math.max(0, avail - w)) + border("│"));
    });
    lines.push(border("╰" + "─".repeat(W - 2) + "╯"));

    const items = menu();
    if (menuSel >= items.length) menuSel = Math.max(0, items.length - 1);
    if (items.length) {
      const start = Math.max(0, Math.min(menuSel - MAX_MENU + 1, items.length - MAX_MENU));
      const labelW = Math.min(36, Math.max(...items.map((s) => displayWidth(s.label))) + 2);
      for (let i = start; i < Math.min(items.length, start + MAX_MENU); i++) {
        const s = items[i]!;
        const lab = s.label + " ".repeat(Math.max(1, labelW - displayWidth(s.label)));
        const desc = s.desc ?? "";
        const room = W - 4 - labelW;
        const d = displayWidth(desc) > room ? desc.slice(0, Math.max(0, room - 1)) + "…" : desc;
        lines.push(i === menuSel ? "  " + c.cyan(lab) + c.cyan(d) : "  " + lab + c.gray(d));
      }
      if (items.length > MAX_MENU) lines.push(c.gray(`  … ${items.length} mục · ↑/↓ chọn · Tab/Enter để dùng`));
    } else if (showHelp) {
      for (const l of o.shortcuts) lines.push(c.gray("  " + l));
    } else {
      const f = o.footer();
      let left = message ? c.yellow(message) : mode === "bash" ? c.magenta("! chế độ lệnh shell") : mode === "memory" ? c.blue("# ghi nhớ (lưu vào AIC.md)") : f.left;
      const gap = W - 2 - displayWidth(left) - displayWidth(f.right);
      lines.push("  " + left + (gap > 1 ? " ".repeat(gap - 1) + f.right : ""));
    }

    let s = "\x1b[?25l";
    if (drawn && cursorLine > 0) s += `\x1b[${cursorLine}A`;
    s += "\r\x1b[J" + lines.join("\r\n");
    // đưa con trỏ về chỗ đang gõ
    const target = 1 + cr;
    const up = lines.length - 1 - target;
    if (up > 0) s += `\x1b[${up}A`;
    s += `\r\x1b[${4 + cc}C\x1b[?25h`;
    stdout.write(s);
    cursorLine = target;
    drawn = true;
  };

  const erase = () => {
    let s = "";
    if (drawn && cursorLine > 0) s += `\x1b[${cursorLine}A`;
    stdout.write(s + "\r\x1b[J");
    drawn = false;
    cursorLine = 0;
  };

  /** Dòng logic (theo \n) chứa con trỏ: [đầu, cuối). */
  const lineBounds = (pos: number): [number, number] => {
    let a = pos;
    while (a > 0 && chars[a - 1] !== "\n") a--;
    let b = pos;
    while (b < chars.length && chars[b] !== "\n") b++;
    return [a, b];
  };

  const isWord = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
  const wordLeft = () => {
    let i = caret;
    while (i > 0 && !isWord(chars[i - 1])) i--;
    while (i > 0 && isWord(chars[i - 1])) i--;
    return i;
  };
  const wordRight = () => {
    let i = caret;
    while (i < chars.length && !isWord(chars[i])) i++;
    while (i < chars.length && isWord(chars[i])) i++;
    return i;
  };

  const expandPastes = (s: string) => s.replace(/\[Đã dán #\d+ \+\d+ dòng\]/g, (m) => pastes.get(m) ?? m);

  return new Promise((resolve) => {
    const finish = (v: string | null) => {
      stdin.off("keypress", onKey);
      process.stdout.off("resize", render);
      if (messageTimer) clearTimeout(messageTimer);
      erase();
      stdout.write("\x1b[?2004l");
      stdin.setRawMode(wasRaw);
      stdin.pause();
      resolve(v);
    };

    const accept = (s: Suggestion) => {
      setText(s.value, s.caret);
      menuSel = 0;
    };

    const onKey = (str: string | undefined, key: any = {}) => {
      const name: string | undefined = key.name;

      // ---- dán ----
      if (name === "paste-start") {
        pasting = true;
        pasteBuf = "";
        return;
      }
      if (name === "paste-end") {
        pasting = false;
        const t = pasteBuf.replace(/\r\n?/g, "\n");
        const n = t.split("\n").length;
        if (n > PASTE_INLINE_MAX_LINES) {
          const tag = `[Đã dán #${pastes.size + 1} +${n} dòng]`;
          pastes.set(tag, t);
          insert(tag);
        } else insert(t);
        menuOff = false;
        return render();
      }
      if (pasting) {
        pasteBuf += name === "return" || name === "enter" ? "\n" : (str ?? "");
        return;
      }

      const items = menu();

      // ---- thoát / huỷ ----
      if (key.ctrl && name === "c") {
        if (chars.length) {
          setText("");
          showHelp = false;
          return render();
        }
        if (Date.now() - lastCtrlC < 1500) return finish(null);
        lastCtrlC = Date.now();
        flash("Nhấn Ctrl+C lần nữa để thoát");
        return render();
      }
      if (key.ctrl && name === "d") {
        if (!chars.length) return finish(null);
        if (caret < chars.length) chars.splice(caret, 1);
        return render();
      }
      if (name === "escape") {
        if (showHelp) showHelp = false;
        else if (items.length) menuOff = true;
        else if (chars.length && Date.now() - lastEsc < 600) setText("");
        else if (chars.length) flash("Nhấn Esc lần nữa để xoá", 600);
        lastEsc = Date.now();
        return render();
      }

      // ---- gửi / xuống dòng ----
      if (name === "return" && !key.meta && !key.shift) {
        if (items.length) {
          const s = items[menuSel]!;
          accept(s);
          if (!s.run) {
            menuOff = false;
            return render();
          }
        }
        const t = text();
        if (t.endsWith("\\")) {
          chars.splice(caret - 1, 1);
          caret--;
          insert("\n");
          return render();
        }
        if (!t.trim()) return render();
        return finish(expandPastes(t));
      }
      if (name === "enter" || (name === "return" && (key.meta || key.shift)) || (key.ctrl && name === "j")) {
        insert("\n");
        return render();
      }

      // ---- menu / chế độ ----
      if (name === "tab" && key.shift) {
        o.onShiftTab?.();
        return render();
      }
      if (name === "tab") {
        if (items.length) {
          accept(items[menuSel]!);
          menuOff = false;
        }
        return render();
      }
      if (name === "up") {
        if (items.length) {
          menuSel = (menuSel - 1 + items.length) % items.length;
          return render();
        }
        const [a] = lineBounds(caret);
        if (a > 0) {
          const col = caret - a;
          const [pa] = lineBounds(a - 1);
          caret = Math.min(pa + col, a - 1);
          return render();
        }
        if (histIdx + 1 < o.history.length) {
          if (histIdx === -1) draft = chars.slice();
          histIdx++;
          setText(o.history[histIdx]!);
        }
        return render();
      }
      if (name === "down") {
        if (items.length) {
          menuSel = (menuSel + 1) % items.length;
          return render();
        }
        const [, b] = lineBounds(caret);
        if (b < chars.length) {
          const [a] = lineBounds(caret);
          const col = caret - a;
          const [, nb] = lineBounds(b + 1);
          caret = Math.min(b + 1 + col, nb);
          return render();
        }
        if (histIdx >= 0) {
          histIdx--;
          if (histIdx === -1) {
            chars = draft;
            caret = chars.length;
          } else setText(o.history[histIdx]!);
        }
        return render();
      }

      // ---- di chuyển / sửa ----
      if (key.ctrl && name === "l") {
        stdout.write("\x1b[2J\x1b[H");
        drawn = false;
        cursorLine = 0;
        return render();
      }
      if ((key.meta && name === "b") || ((key.meta || key.ctrl) && name === "left")) caret = wordLeft();
      else if ((key.meta && name === "f") || ((key.meta || key.ctrl) && name === "right")) caret = wordRight();
      else if (name === "left") caret = Math.max(0, caret - 1);
      else if (name === "right") caret = Math.min(chars.length, caret + 1);
      else if (name === "home" || (key.ctrl && name === "a")) caret = lineBounds(caret)[0];
      else if (name === "end" || (key.ctrl && name === "e")) caret = lineBounds(caret)[1];
      else if (key.ctrl && name === "u") {
        const [a] = lineBounds(caret);
        chars.splice(a, caret - a);
        caret = a;
      } else if (key.ctrl && name === "k") {
        const [, b] = lineBounds(caret);
        chars.splice(caret, b - caret);
      } else if ((key.ctrl && name === "w") || (key.meta && name === "backspace")) {
        const a = wordLeft();
        chars.splice(a, caret - a);
        caret = a;
      } else if (name === "backspace") {
        if (caret > 0) {
          // xoá cả nhãn [Đã dán …] một lần
          const before = chars.slice(0, caret).join("");
          const m = before.match(/\[Đã dán #\d+ \+\d+ dòng\]$/);
          const n = m ? Array.from(m[0]).length : 1;
          chars.splice(caret - n, n);
          caret -= n;
        }
      } else if (name === "delete") {
        if (caret < chars.length) chars.splice(caret, 1);
      } else if (str === "?" && chars.length === 0 && !showHelp) {
        showHelp = true;
        return render();
      } else if (str && !key.ctrl && !key.meta && (str >= " " || str.length > 1)) {
        showHelp = false;
        insert(str.replace(/\r\n?/g, "\n"));
        histIdx = -1;
        menuOff = false;
        menuSel = 0;
      } else return;
      return render();
    };

    stdin.on("keypress", onKey);
    process.stdout.on("resize", render);
    render();
  });
}

/** Hộp chào mừng kiểu Claude Code. */
export function welcomeBox(title: string, lines: string[]): string {
  const W = Math.min(Math.max(30, cols()) - 2, 72);
  const row = (s: string) => {
    const w = displayWidth(s);
    return c.orange("│") + " " + s + " ".repeat(Math.max(0, W - 3 - w)) + c.orange("│");
  };
  return [
    c.orange("╭" + "─".repeat(W - 2) + "╮"),
    row(title),
    ...lines.map(row),
    c.orange("╰" + "─".repeat(W - 2) + "╯"),
  ].join("\n");
}
