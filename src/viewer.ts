import { emitKeypressEvents } from "node:readline";
import { renderMarkdownLines } from "./markdown.js";
import { c, cols, fit } from "./ui.js";

export interface Section {
  title: string;
  meta?: string;
  body: string;
  open?: boolean;
}

/**
 * Trình xem chi tiết toàn màn hình (màn hình phụ, thoát là trả lại nguyên trạng):
 * ↑/↓ chọn mục · Enter/Space mở/thu gọn · a mở/thu gọn tất cả · PgUp/PgDn, j/k cuộn · q/Esc/Ctrl+O đóng.
 */
export function showSections(title: string, sections: Section[]): Promise<void> {
  const stdin = process.stdin;
  const stdout = process.stdout;
  if (!stdin.isTTY || !sections.length) return Promise.resolve();
  emitKeypressEvents(stdin);
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write("\x1b[?1049h\x1b[?25l");

  let sel = 0;
  let scroll = 0;
  const cache = new Map<number, string[]>();
  const bodyOf = (i: number) => {
    if (!cache.has(i)) cache.set(i, renderMarkdownLines(sections[i]!.body || "(trống)", "    ", Math.max(40, cols() - 6)));
    return cache.get(i)!;
  };

  const build = () => {
    const lines: string[] = [];
    const heads: number[] = [];
    sections.forEach((s, i) => {
      heads.push(lines.length);
      const mark = s.open ? "▾" : "▸";
      const cur = i === sel;
      lines.push(fit(`${cur ? c.cyan("❯") : " "} ${c.gray(mark)} ${cur ? c.bold(c.cyan(s.title)) : c.bold(s.title)}${s.meta ? c.gray("  " + s.meta) : ""}`, cols() - 1));
      if (s.open) lines.push(...bodyOf(i), "");
    });
    return { lines, heads };
  };

  const render = (snap = true) => {
    const rows = stdout.rows || 30;
    const h = rows - 3;
    const { lines, heads } = build();
    const top = heads[sel]!;
    if (snap && top < scroll) scroll = top;
    if (snap && top >= scroll + h) scroll = top - h + 1;
    scroll = Math.max(0, Math.min(scroll, Math.max(0, lines.length - h)));
    const view = lines.slice(scroll, scroll + h);
    const pct = lines.length > h ? ` · ${Math.round(((scroll + view.length) / lines.length) * 100)}%` : "";
    stdout.write(
      "\x1b[H\x1b[2J" +
        fit(`${c.orange("✻")} ${c.bold(title)}${c.gray(pct)}`, cols() - 1) +
        "\r\n" +
        c.gray("─".repeat(cols() - 1)) +
        "\r\n" +
        view.join("\r\n") +
        `\x1b[${rows};1H` +
        c.gray(fit("↑↓ chọn · enter mở/thu gọn · a tất cả · pgup/pgdn j/k cuộn · q/esc/ctrl+o đóng", cols() - 1)),
    );
  };

  return new Promise((resolve) => {
    const done = () => {
      stdin.off("keypress", onKey);
      stdout.off("resize", onResize);
      stdout.write("\x1b[?25h\x1b[?1049l");
      stdin.setRawMode(wasRaw);
      stdin.pause();
      resolve();
    };
    const onResize = () => {
      cache.clear();
      render();
    };
    const onKey = (_s: string, key: { name?: string; ctrl?: boolean; sequence?: string } = {}) => {
      const rows = stdout.rows || 30;
      if (key.name === "q" || key.name === "escape" || (key.ctrl && (key.name === "o" || key.name === "c"))) return done();
      if (key.name === "up") sel = Math.max(0, sel - 1);
      else if (key.name === "down") sel = Math.min(sections.length - 1, sel + 1);
      else if (key.name === "return" || key.name === "space" || key.name === "right" || key.name === "left") {
        const s = sections[sel]!;
        s.open = key.name === "right" ? true : key.name === "left" ? false : !s.open;
      } else if (key.name === "a") {
        const open = !sections.every((s) => s.open);
        for (const s of sections) s.open = open;
      } else if (key.name === "pagedown" || key.name === "j") scroll += key.name === "j" ? 1 : rows - 4;
      else if (key.name === "pageup" || key.name === "k") scroll = Math.max(0, scroll - (key.name === "k" ? 1 : rows - 4));
      else if (key.name === "home") (sel = 0), (scroll = 0);
      else if (key.name === "end") sel = sections.length - 1;
      else return;
      // cuộn tay: chọn mục đang ở đầu màn hình
      if (key.name === "pagedown" || key.name === "pageup" || key.name === "j" || key.name === "k") {
        const { heads } = build();
        let i = 0;
        for (let k = 0; k < heads.length; k++) if (heads[k]! <= scroll) i = k;
        sel = i;
        render(false);
        return;
      }
      render();
    };
    stdin.on("keypress", onKey);
    stdout.on("resize", onResize);
    render();
  });
}
