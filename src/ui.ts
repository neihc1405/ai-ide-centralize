const enabled = process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (code: string, close = "0") => (s: string) => (enabled ? `\x1b[${code}m${s}\x1b[${close}m` : s);

export const c = {
  dim: wrap("2", "22"),
  bold: wrap("1", "22"),
  italic: wrap("3", "23"),
  underline: wrap("4", "24"),
  strike: wrap("9", "29"),
  red: wrap("31", "39"),
  green: wrap("32", "39"),
  yellow: wrap("33", "39"),
  blue: wrap("34", "39"),
  magenta: wrap("35", "39"),
  cyan: wrap("36", "39"),
  gray: wrap("90", "39"),
  orange: wrap("38;5;173", "39"),
};

export const isTTY = Boolean(process.stdout.isTTY);
export const out = (s: string) => process.stdout.write(s);

/** Dòng phụ hiện dưới spinner/khối tiến trình khi model đang chạy (hạn mức, token lượt này). App gán. */
export const live: { status?: (width: number) => string } = {};

/** Bỏ mã màu ANSI. */
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

// Ký hiệu trong khối 2300–27FF hiển thị dạng emoji (rộng 2); các ký hiệu khác như ✻ ● ⎿ rộng 1.
const WIDE_SYMBOLS = new Set<number>([
  0x231a, 0x231b, 0x23e9, 0x23ea, 0x23eb, 0x23ec, 0x23f0, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615,
  ...Array.from({ length: 12 }, (_, i) => 0x2648 + i),
  0x267f, 0x2693, 0x26a1, 0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26d4, 0x26ea, 0x26f2,
  0x26f3, 0x26f5, 0x26fa, 0x26fd, 0x2705, 0x270a, 0x270b, 0x2728, 0x274c, 0x274e, 0x2753, 0x2754, 0x2755,
  0x2757, 0x2795, 0x2796, 0x2797, 0x27b0, 0x27bf,
]);

/** Cắt chuỗi cho vừa w cột (bỏ màu nếu phải cắt). */
export function fit(s: string, w: number): string {
  if (displayWidth(s) <= w) return s;
  let r = "";
  for (const ch of stripAnsi(s)) {
    if (displayWidth(r + ch) > w - 1) break;
    r += ch;
  }
  return r + "…";
}

/** Độ rộng hiển thị trên terminal (dấu tiếng Việt tổ hợp = 0, CJK/emoji = 2). */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s).normalize("NFC")) {
    const cp = ch.codePointAt(0)!;
    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) continue;
    if ((cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) continue;
    if (
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      WIDE_SYMBOLS.has(cp)
    )
      w += 2;
    else w += 1;
  }
  return w;
}

export const cols = () => (process.stdout.columns && process.stdout.columns > 20 ? process.stdout.columns : 100);

/** "1234" → "1.2k" */
export const fmtNum = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n));
export const fmtSec = (ms: number) => (ms / 1000).toFixed(1) + "s";

const TOKEN_RE = /\x1b\[[0-9;?]*[A-Za-z]|[\s\S]/gu;

/** Cắt chuỗi (giữ mã màu) thành phần đầu rộng ≤ w cột và phần còn lại. */
export function splitWidth(s: string, w: number): [string, string] {
  let head = "";
  let width = 0;
  let i = 0;
  for (const m of s.matchAll(TOKEN_RE)) {
    const t = m[0];
    if (t.startsWith("\x1b[")) {
      head += t;
    } else {
      const tw = displayWidth(t);
      if (width + tw > w && width > 0) break;
      head += t;
      width += tw;
    }
    i = m.index! + t.length;
  }
  return [head, s.slice(i)];
}

/** Ngắt dòng theo từ cho vừa w cột (giữ mã màu, từ quá dài thì cắt cứng). */
export function wrapText(s: string, w: number): string[] {
  if (w < 8 || displayWidth(s) <= w) return [s];
  const lines: string[] = [];
  let cur = "";
  let curW = 0;
  for (const tok of s.split(/( +)/)) {
    if (!tok) continue;
    const tw = displayWidth(tok);
    if (/^ +$/.test(tok)) {
      if (curW === 0) continue;
      if (curW + tw < w) {
        cur += tok;
        curW += tw;
      } else {
        lines.push(cur);
        cur = "";
        curW = 0;
      }
      continue;
    }
    if (curW + tw <= w) {
      cur += tok;
      curW += tw;
      continue;
    }
    if (curW > 0) {
      lines.push(cur.replace(/ +$/, ""));
      cur = "";
      curW = 0;
    }
    let t = tok;
    while (displayWidth(t) > w) {
      const [a, b] = splitWidth(t, w);
      lines.push(a);
      t = b;
    }
    cur = t;
    curW = displayWidth(t);
  }
  if (cur || !lines.length) lines.push(cur.replace(/ +$/, ""));
  return lines;
}

/** Câu người dùng vừa gửi: dải nền xám nhạt "❯ …" kín bề ngang, như Claude Code. */
export function promptBar(text: string): string {
  const w = cols();
  const rows: string[] = [];
  text.split("\n").forEach((line, li) => {
    let rest = line;
    let first = true;
    do {
      const prefix = li === 0 && first ? "❯ " : "  ";
      const [a, b] = splitWidth(rest, w - 3);
      rows.push(prefix + a);
      rest = b;
      first = false;
    } while (rest);
  });
  if (!enabled) return rows.join("\n");
  return rows.map((r) => `\x1b[48;5;237m\x1b[38;5;252m${r}${" ".repeat(Math.max(0, w - displayWidth(r)))}\x1b[0m`).join("\n");
}

/** "12:10 SA" kiểu đồng hồ ngắn. */
export const clock = (d = new Date()) => d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

const DONE_VERBS = ["Đã nghĩ", "Đã nghiền ngẫm", "Đã cân nhắc", "Đã xử lý", "Đã ủ ý", "Đã mài giũa", "Đã xâu chuỗi", "Đã động não"];

/** Dòng cuối lượt: "✻ Đã nghĩ 4.2s · xong lúc 12:10". */
export function turnFooter(ms: number, extra = ""): string {
  const verb = DONE_VERBS[Math.floor(Math.random() * DONE_VERBS.length)]!;
  const s = ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
  return c.gray(`✻ ${verb} ${s} · xong lúc ${clock()}${extra ? " · " + extra : ""}`);
}
