import { c, cols, displayWidth, fmtNum, fmtSec, isTTY, live, out } from "./ui.js";

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

/** Động từ ngẫu nhiên cho spinner khi chat, như "Pondering…" của Claude Code. */
const VERBS = [
  "Đang suy nghĩ", "Đang nghiền ngẫm", "Đang cân nhắc", "Đang phân tích", "Đang soạn câu trả lời",
  "Đang động não", "Đang tổng hợp", "Đang tra cứu", "Đang xâu chuỗi", "Đang mài giũa",
];
export const randomVerb = () => VERBS[Math.floor(Math.random() * VERBS.length)]!;

/** Cắt chuỗi thô cho vừa w cột. */
function fit(s: string, w: number): string {
  if (displayWidth(s) <= w) return s;
  let r = "";
  for (const ch of s) {
    if (displayWidth(r + ch) > w - 1) break;
    r += ch;
  }
  return r + "…";
}

/**
 * Dòng trạng thái kiểu Claude Code: "✻ Đang suy nghĩ… (claude:opus · 4.2s · ↓ 1.2k tokens · esc để dừng)".
 * Tự đếm giây. hide()/show() để nhường chỗ khi in chữ, succeed()/fail() để kết thúc.
 */
export class Spinner {
  private timer?: NodeJS.Timeout;
  private frame = 0;
  private t0 = Date.now();
  private detail = "";
  private tokens = 0;
  private visible = false;
  private twoLines = false;

  constructor(private label: string, private meta = "") {}

  start(): this {
    this.t0 = Date.now();
    if (!isTTY) {
      out(c.gray(`… ${this.label}${this.meta ? ` (${this.meta})` : ""}\n`));
      return this;
    }
    this.show();
    return this;
  }

  elapsed(): number {
    return Date.now() - this.t0;
  }

  /** Cập nhật phần phụ, ví dụ tool đang chạy. */
  set(detail: string): void {
    this.detail = detail;
  }

  /** Số token ra (ước lượng) đã nhận. */
  setTokens(n: number): void {
    this.tokens = n;
  }

  show(): void {
    if (!isTTY || this.visible) return;
    this.visible = true;
    this.render();
    this.timer = setInterval(() => this.render(), 120);
  }

  /** Xoá dòng spinner (để in chữ), vẫn đếm giờ. */
  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    if (this.timer) clearInterval(this.timer);
    out(this.twoLines ? "\r\x1b[2K\n\x1b[2K\x1b[1A\r" : "\r\x1b[2K");
    this.twoLines = false;
  }

  /** Giữ tên cũ cho tương thích. */
  clear(): void {
    this.hide();
  }

  private render(): void {
    if (!this.visible) return;
    this.frame = (this.frame + 1) % FRAMES.length;
    const info = [
      this.meta,
      fmtSec(this.elapsed()),
      this.tokens ? `↓ ${fmtNum(this.tokens)} tokens` : "",
      this.detail,
      "esc để dừng",
    ].filter(Boolean).join(" · ");
    const head = `${this.label}… `;
    const line = fit(`${head}(${info})`, cols() - 3);
    const colored = line.startsWith(head) ? c.orange(head) + c.gray(line.slice(head.length)) : c.orange(line);
    // dòng phụ (hạn mức, token lượt này) ngay dưới spinner
    const extra = live.status?.(cols() - 5);
    if (extra) {
      out(`\r\x1b[2K${c.orange(FRAMES[this.frame]!)} ${colored}\n\x1b[2K    ${extra}\x1b[1A\r`);
      this.twoLines = true;
    } else out(`\r\x1b[2K${c.orange(FRAMES[this.frame]!)} ${colored}`);
  }

  private finish(mark: string, text: string, info: string): void {
    this.hide();
    out(`${mark} ${text}${info ? " " + c.gray(`(${info})`) : ""}\n`);
  }

  succeed(text = this.label, info = fmtSec(this.elapsed())): void {
    this.finish(c.green("●"), text, info);
  }

  fail(text = this.label, info = fmtSec(this.elapsed())): void {
    this.finish(c.red("●"), text, info);
  }
}
