import { c, cols, displayWidth, isTTY, out, splitWidth, stripAnsi, wrapText } from "./ui.js";

/** Định dạng inline: **đậm**, *nghiêng*, `code`, [chữ](link). */
export function inline(s: string): string {
  if (!isTTY) return s;
  const codes: string[] = [];
  s = s.replace(/`([^`]+)`/g, (_m, code) => {
    codes.push(c.cyan(code));
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s
    .replace(/\*\*([^*]+)\*\*/g, (_m, t) => c.bold(t))
    .replace(/__([^_]+)__/g, (_m, t) => c.bold(t))
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,:;!?]|$)/g, (_m, p, t) => p + c.italic(t))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t) => c.underline(c.blue(t)))
    .replace(/~~([^~]+)~~/g, (_m, t) => c.dim(t));
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => codes[Number(i)]!);
}

const isTableLine = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isSepLine = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);

/** Dòng đầu có tiền tố `first`, các dòng ngắt sau thụt bằng `rest` (thẳng hàng với chữ). */
function hang(first: string, rest: string, text: string, width: number): string[] {
  const lines = wrapText(text, Math.max(10, width - displayWidth(first)));
  return lines.map((l, i) => (i === 0 ? first : rest) + l);
}

/**
 * Bảng vừa màn hình: cột rộng quá thì co lại và ngắt chữ trong ô (không cắt mất chữ);
 * quá nhiều cột thì chuyển sang dạng danh sách "tên cột: giá trị".
 */
function renderTable(rows: string[], width: number): string[] {
  const cells = rows
    .filter((r) => !isSepLine(r))
    .map((r) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((x) => inline(x.trim())));
  const n = Math.max(...cells.map((r) => r.length));
  for (const r of cells) while (r.length < n) r.push("");
  const natural = Array.from({ length: n }, (_, i) => Math.max(1, ...cells.map((r) => displayWidth(r[i]!))));
  const avail = width - (n * 3 + 1);
  const MIN = 6;
  const widths = natural.slice();
  while (widths.reduce((a, b) => a + b, 0) > avail) {
    const max = Math.max(...widths);
    if (max <= MIN) break;
    widths[widths.indexOf(max)]!--;
  }
  if (widths.reduce((a, b) => a + b, 0) > avail && cells.length > 1) {
    // Dạng danh sách: mỗi hàng một khối.
    const head = cells[0]!;
    const outL: string[] = [];
    for (const r of cells.slice(1)) {
      outL.push(...hang(c.gray("▸ "), "  ", c.bold(stripAnsi(r[0]!)), width));
      for (let i = 1; i < n; i++) if (r[i]) outL.push(...hang(`  ${c.gray(stripAnsi(head[i] ?? "") + ":")} `, "    ", r[i]!, width));
    }
    return outL;
  }
  const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - displayWidth(s)));
  const line = (l: string, m: string, r: string) => c.gray(l + widths.map((w) => "─".repeat(w + 2)).join(m) + r);
  const rowLines = (r: string[], head: boolean) => {
    const parts = r.map((cell, i) => wrapText(cell, widths[i]!));
    const h = Math.max(...parts.map((p) => p.length));
    const res: string[] = [];
    for (let k = 0; k < h; k++)
      res.push(
        c.gray("│") +
          widths.map((w, i) => " " + (head ? c.bold(pad(parts[i]![k] ?? "", w)) : pad(parts[i]![k] ?? "", w)) + " ").join(c.gray("│")) +
          c.gray("│"),
      );
    return res;
  };
  const headLines = rowLines(cells[0]!, true);
  const body = cells.slice(1).map((r) => rowLines(r, false));
  const outL = [line("┌", "┬", "┐"), ...headLines];
  if (body.length) outL.push(line("├", "┼", "┤"));
  body.forEach((b, i) => {
    outL.push(...b);
    if (i < body.length - 1) outL.push(line("├", "┼", "┤"));
  });
  outL.push(line("└", "┴", "┘"));
  return outL;
}

/** Hiển thị một dòng markdown (không phải bảng/code), đã ngắt dòng theo `width`. */
function renderLine(l: string, width: number): string[] {
  if (!isTTY) return [l];
  let m: RegExpMatchArray | null;
  if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
    const style = m[1]!.length === 1 ? (s: string) => c.bold(c.underline(s)) : c.bold;
    return wrapText(inline(m[2]!), width).map(style);
  }
  if (/^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/.test(l)) return [c.gray("─".repeat(Math.min(width, 60)))];
  if ((m = l.match(/^(\s*)[-*+]\s+\[( |x|X)\]\s+(.*)$/))) {
    const box = m[2] === " " ? "☐ " : c.green("☑ ");
    return hang(m[1]! + box, m[1]! + "  ", inline(m[3]!), width);
  }
  if ((m = l.match(/^(\s*)[-*+]\s+(.*)$/))) return hang(`${m[1]}${c.gray("•")} `, m[1]! + "  ", inline(m[2]!), width);
  if ((m = l.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) {
    const num = `${m[2]}. `;
    return hang(m[1]! + c.gray(num), m[1]! + " ".repeat(num.length), inline(m[3]!), width);
  }
  if ((m = l.match(/^\s*>\s?(.*)$/))) return hang(c.gray("▎ "), c.gray("▎ "), c.italic(inline(m[1]!)), width);
  const lead = l.match(/^\s*/)![0];
  return hang(lead, lead, inline(l.slice(lead.length)), width);
}

/**
 * Hiển thị markdown theo luồng: chữ hiện ngay khi model đang viết,
 * mỗi dòng được vẽ lại có định dạng (và ngắt dòng thẳng hàng) khi viết xong.
 * Bảng hiện khi xong cả bảng, code block có viền. Nhiều dòng trống liên tiếp gộp thành một.
 */
export class MarkdownStream {
  private buf = "";
  private partialShown = ""; // phần dòng dở dang đã in thô
  private partialPrefix = ""; // tiền tố đã in trước phần dở dang ("│ " trong code)
  private inCode = false;
  private codeNo = 0;
  private table: string[] = [];
  private indent: string;
  private rest: string;
  private lastBlank = true;
  /** Dòng trống chờ in: chỉ in khi còn nội dung phía sau (không để trống ở cuối câu trả lời). */
  private pendingBlank = false;

  private sink: (s: string) => void;
  private live: boolean;

  /**
   * first: tiền tố cho dòng đầu tiên (ví dụ "● "), các dòng sau dùng indent.
   * sink: nơi ghi (mặc định màn hình); có sink riêng thì không hiện chữ dở dang.
   */
  constructor(indent = "", first?: string, sink?: (s: string) => void, private maxW = 140) {
    this.rest = indent;
    this.indent = first ?? indent;
    this.sink = sink ?? out;
    this.live = !sink && isTTY;
  }

  /** Chữ thường: dùng gần hết bề ngang (tối đa 140 cột). */
  private width(): number {
    return Math.min(cols() - displayWidth(this.rest) - 1, this.maxW);
  }

  /** Bảng và code: dùng hết bề ngang. */
  private fullWidth(): number {
    return cols() - displayWidth(this.rest) - 1;
  }

  push(text: string): void {
    this.buf += text;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      this.completeLine(line);
    }
    this.showPartial();
  }

  end(): void {
    if (this.buf) {
      const l = this.buf;
      this.buf = "";
      this.completeLine(l);
    }
    this.flushTable();
    if (this.inCode) {
      this.write([c.gray("╰─")]);
      this.inCode = false;
    }
  }

  private clearPartial(): void {
    if (!this.partialShown) return;
    if (this.live) {
      const w = displayWidth(this.indent + this.partialPrefix + this.partialShown);
      const rows = Math.max(1, Math.ceil(w / cols()));
      this.sink((rows > 1 ? `\x1b[${rows - 1}A` : "") + "\r\x1b[J");
    } else this.sink("\n");
    this.partialShown = "";
  }

  private showPartial(): void {
    if (!this.live || this.table.length || !this.buf || this.hidden || this.buf.trimStart().startsWith("<")) return;
    if (!this.inCode && !this.buf.trim()) return;
    // chỉ in thô phần mới; phần cũ đã có trên màn hình
    const add = this.buf.slice(this.partialShown.length);
    if (!add) return;
    if (!this.partialShown) {
      this.flushBlank();
      this.partialPrefix = this.inCode ? "│ " : "";
      this.sink(this.indent + (this.inCode ? c.gray("│ ") : ""));
    }
    this.sink(add);
    this.partialShown = this.buf;
  }

  private flushBlank(): void {
    if (!this.pendingBlank) return;
    this.pendingBlank = false;
    this.sink("\n");
  }

  private write(lines: string[]): void {
    this.flushBlank();
    for (const l of lines) {
      this.sink(this.indent + l + "\n");
      this.indent = this.rest;
    }
  }

  private flushTable(): void {
    if (!this.table.length) return;
    const t = this.table;
    this.table = [];
    this.write(renderTable(t, this.fullWidth()));
    this.lastBlank = false;
  }

  /** Đang trong khối <aic-notes> (ghi chú nội bộ của executor): không hiện. */
  private hidden = false;

  private completeLine(line: string): void {
    this.clearPartial();
    if (/^\s*<aic-notes>/i.test(line)) {
      this.hidden = !/<\/aic-notes>/i.test(line);
      return;
    }
    if (this.hidden) {
      if (/<\/aic-notes>/i.test(line)) this.hidden = false;
      return;
    }
    if (/^\s*```/.test(line)) {
      this.flushTable();
      if (!this.inCode) {
        const lang = line.trim().slice(3).trim();
        this.write([c.gray("╭─" + (lang ? ` ${lang} ` : ""))]);
        this.inCode = true;
      } else {
        this.codeNo++;
        this.write([c.gray(`╰─ chép: /copy code ${this.codeNo}`)]);
        this.inCode = false;
      }
      this.lastBlank = false;
      return;
    }
    if (this.inCode) {
      const w = this.fullWidth() - 2;
      let rest = line.replace(/\t/g, "  ");
      const parts: string[] = [];
      do {
        const [a, b] = splitWidth(rest, w);
        parts.push(a);
        rest = b;
      } while (rest);
      this.write(parts.map((p, i) => c.gray(i === 0 ? "│ " : "┆ ") + c.cyan(p)));
      return;
    }
    if (isTableLine(line)) {
      this.table.push(line);
      return;
    }
    this.flushTable();
    if (!line.trim()) {
      if (!this.lastBlank) this.pendingBlank = true;
      this.lastBlank = true;
      return;
    }
    this.lastBlank = false;
    this.write(renderLine(line.trimEnd(), this.width()));
  }
}

/** Hiển thị cả một đoạn markdown. */
export function renderMarkdown(text: string, indent = "", first?: string): void {
  const s = new MarkdownStream(indent, first);
  s.push(text.trim() + "\n");
  s.end();
}

/** Markdown → các dòng đã định dạng (dùng cho trình xem chi tiết). */
export function renderMarkdownLines(text: string, indent = "", maxW = 140): string[] {
  let buf = "";
  const s = new MarkdownStream(indent, undefined, (t) => (buf += t), maxW);
  s.push(text.trim() + "\n");
  s.end();
  return buf.replace(/\n$/, "").split("\n");
}
