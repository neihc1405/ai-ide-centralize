import { live, c, cols, fit, fmtSec, isTTY, out } from "./ui.js";

export type ItemState = "wait" | "run" | "done" | "fail";

export interface BlockItem {
  key: string;
  label: string;
  state: ItemState;
  t0?: number;
  ms?: number;
  /** Chữ phụ (model, số ký tự…). */
  meta?: string;
}

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

/**
 * Khối tiến trình sống kiểu Claude Code: một dòng cho mỗi bước, cập nhật tại chỗ
 * (○ chờ · ✻ đang chạy · ✓ xong · ✗ lỗi). Xong thì thu gọn còn một dòng.
 */
export class LiveBlock {
  items: BlockItem[] = [];
  private drawn = 0;
  private timer?: NodeJS.Timeout;
  private frame = 0;
  readonly t0 = Date.now();
  private active = false;

  constructor(private title: string, private hint = "esc để dừng") {}

  start(): this {
    this.active = true;
    if (isTTY) {
      this.render();
      this.timer = setInterval(() => this.render(), 120);
    } else out(`● ${this.title}\n`);
    return this;
  }

  get(key: string): BlockItem | undefined {
    return this.items.find((i) => i.key === key);
  }

  add(key: string, label: string, state: ItemState = "wait"): BlockItem {
    let it = this.get(key);
    if (!it) {
      it = { key, label, state };
      this.items.push(it);
    }
    if (state === "run") it.t0 = Date.now();
    this.render();
    return it;
  }

  set(key: string, patch: Partial<BlockItem>): void {
    const it = this.get(key);
    if (!it) return;
    if (patch.state === "run" && it.state !== "run") it.t0 = Date.now();
    if ((patch.state === "done" || patch.state === "fail") && it.t0) it.ms = Date.now() - it.t0;
    Object.assign(it, patch);
    if (!isTTY && (patch.state === "done" || patch.state === "fail"))
      out(`  ${patch.state === "done" ? "✓" : "✗"} ${it.label}${it.ms ? ` (${fmtSec(it.ms)})` : ""}\n`);
    this.render();
  }

  private line(it: BlockItem, first: boolean): string {
    const icon =
      it.state === "done" ? c.green("✓") : it.state === "fail" ? c.red("✗") : it.state === "run" ? c.orange(FRAMES[this.frame]!) : c.gray("○");
    const ms = it.state === "run" && it.t0 ? Date.now() - it.t0 : it.ms;
    const meta = [it.meta, ms !== undefined ? fmtSec(ms) : ""].filter(Boolean).join(" · ");
    const label = it.state === "wait" ? c.gray(it.label) : it.state === "run" ? c.bold(it.label) : it.label;
    return fit(`${c.gray(first ? "  ⎿ " : "    ")}${icon} ${label}${meta ? c.gray(`  ${meta}`) : ""}`, cols() - 1);
  }

  private erase(): void {
    if (this.drawn) out(`\x1b[${this.drawn}A\r\x1b[J`);
    this.drawn = 0;
  }

  private render(): void {
    if (!isTTY || !this.active) return;
    this.frame = (this.frame + 1) % FRAMES.length;
    const running = this.items.some((i) => i.state === "run");
    const head = fit(
      `${running ? "●" : c.green("●")} ${c.bold(this.title)} ${c.gray(`· ${fmtSec(Date.now() - this.t0)} · ${this.hint}`)}`,
      cols() - 1,
    );
    const lines = [head, ...this.items.map((it, i) => this.line(it, i === 0))];
    const extra = live.status?.(cols() - 5);
    if (extra) lines.push(fit(c.gray("    ") + extra, cols() - 1));
    this.erase();
    out(lines.join("\n") + "\n");
    this.drawn = lines.length;
  }

  /** Dừng cập nhật; thu gọn thành một dòng (hoặc giữ nguyên khối khi lỗi). */
  finish(summary?: string): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (!this.active) return;
    this.render();
    this.active = false;
    if (summary !== undefined && isTTY) {
      this.erase();
      out(summary + "\n");
    } else if (summary !== undefined) out(summary + "\n");
    this.drawn = 0;
  }
}
