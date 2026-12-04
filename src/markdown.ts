import { c, cols, displayWidth, isTTY, out } from "./ui.js";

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

function renderTable(rows: string[]): string {
  const cells = rows
    .filter((r) => !isSepLine(r))
    .map((r) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((x) => inline(x.trim())));
  const n = Math.max(...cells.map((r) => r.length));
  const widths = Array.from({ length: n }, (_, i) => Math.max(1, ...cells.map((r) => displayWidth(r[i] ?? ""))));
  // co cột nếu bảng rộng hơn màn hình
  const maxTotal = cols() - (n * 3 + 1);
  while (widths.reduce((a, b) => a + b, 0) > maxTotal && Math.max(...widths) > 8) {
    const i = widths.indexOf(Math.max(...widths));
    widths[i]!--;
  }
  const pad = (s: string, w: number) => {
    const dw = displayWidth(s);
    if (dw <= w) return s + " ".repeat(w - dw);
    // cắt bớt (đơn giản, bỏ màu)
    let plain = s.replace(/\x1b\[[0-9;]*m/g, "");
    while (displayWidth(plain) > w - 1) plain = plain.slice(0, -1);
    return plain + "…";
  };
  const line = (l: string, m: string, r: string) => c.gray(l + widths.map((w) => "─".repeat(w + 2)).join(m) + r);
  const row = (r: string[], head = false) =>
    c.gray("│") + widths.map((w, i) => " " + (head ? c.bold(pad(r[i] ?? "", w)) : pad(r[i] ?? "", w)) + " ").join(c.gray("│")) + c.gray("│");
  const outLines = [line("┌", "┬", "┐"), row(cells[0] ?? [], true)];
  if (cells.length > 1) outLines.push(line("├", "┼", "┤"));
  for (const r of cells.slice(1)) outLines.push(row(r));
  outLines.push(line("└", "┴", "┘"));
  return outLines.join("\n");
}

/** Hiển thị một dòng markdown (không phải bảng/code). */
function renderLine(l: string): string {
  if (!isTTY) return l;
  let m: RegExpMatchArray | null;
  if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
    const t = inline(m[2]!);
    return m[1]!.length === 1 ? c.bold(c.underline(t)) : c.bold(t);
  }
  if (/^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/.test(l)) return c.gray("─".repeat(Math.min(cols() - 2, 60)));
  if ((m = l.match(/^(\s*)[-*+]\s+\[( |x|X)\]\s+(.*)$/))) return `${m[1]}${m[2] === " " ? "☐" : c.green("☑")} ${inline(m[3]!)}`;
  if ((m = l.match(/^(\s*)[-*+]\s+(.*)$/))) return `${m[1]}${c.gray("•")} ${inline(m[2]!)}`;
  if ((m = l.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) return `${m[1]}${c.gray(m[2] + ".")} ${inline(m[3]!)}`;
  if ((m = l.match(/^\s*>\s?(.*)$/))) return c.gray("▎ ") + c.italic(inline(m[1]!));
  return inline(l);
}

/**
 * Hiển thị markdown theo luồng: chữ hiện ngay khi model đang viết,
 * mỗi dòng được vẽ lại có định dạng khi viết xong. Bảng hiện khi xong cả bảng,
 * code block có viền và hiện từng dòng.
 */
export class MarkdownStream {
  private buf = "";
  private partialShown = ""; // phần dòng dở dang đã in thô
  private inCode = false;
  private table: string[] = [];
  private indent: string;
  private rest: string;

  /** first: tiền tố cho dòng đầu tiên (ví dụ "⏺ "), các dòng sau dùng indent. */
  constructor(indent = "", first?: string) {
    this.rest = indent;
    this.indent = first ?? indent;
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
      this.write(c.gray("╰─"));
      this.inCode = false;
    }
  }

  private clearPartial(): void {
    if (!this.partialShown) return;
    if (isTTY) {
      const w = displayWidth(this.indent + this.partialShown);
      const rows = Math.max(1, Math.ceil(w / cols()));
      out((rows > 1 ? `\x1b[${rows - 1}A` : "") + "\r\x1b[J");
    } else out("\n");
    this.partialShown = "";
  }

  private showPartial(): void {
    if (!isTTY || this.table.length || !this.buf) return;
    // chỉ in thô phần mới; phần cũ đã có trên màn hình
    const add = this.buf.slice(this.partialShown.length);
    if (!add) return;
    if (!this.partialShown) out(this.indent + (this.inCode ? c.gray("│ ") : ""));
    out(this.inCode ? add : add);
    this.partialShown = this.buf;
  }

  private write(s: string): void {
    out(s.split("\n").map((l, i) => (i === 0 ? this.indent : this.rest) + l).join("\n") + "\n");
    this.indent = this.rest;
  }

  private flushTable(): void {
    if (!this.table.length) return;
    const t = this.table;
    this.table = [];
    this.write(renderTable(t));
  }

  private completeLine(line: string): void {
    this.clearPartial();
    if (/^\s*```/.test(line)) {
      this.flushTable();
      if (!this.inCode) {
        const lang = line.trim().slice(3).trim();
        this.write(c.gray("╭─" + (lang ? ` ${lang} ` : "")));
        this.inCode = true;
      } else {
        this.write(c.gray("╰─"));
        this.inCode = false;
      }
      return;
    }
    if (this.inCode) {
      this.write(c.gray("│ ") + c.cyan(line));
      return;
    }
    if (isTableLine(line)) {
      this.table.push(line);
      return;
    }
    this.flushTable();
    this.write(renderLine(line));
  }
}

/** Hiển thị cả một đoạn markdown. */
export function renderMarkdown(text: string, indent = ""): void {
  const s = new MarkdownStream(indent);
  s.push(text);
  s.end();
}
