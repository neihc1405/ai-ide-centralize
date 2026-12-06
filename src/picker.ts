import { emitKeypressEvents } from "node:readline";
import { c, fit } from "./ui.js";

/**
 * Bộ chọn trong terminal: ↑/↓ để di chuyển, gõ chữ để lọc, Enter để chọn, Esc để huỷ.
 * Nếu bộ lọc không khớp mục nào, Enter dùng luôn chữ đã gõ (để nhập model tuỳ ý).
 * Trả về undefined nếu huỷ.
 */
export type PickItem = string | { label: string; value: string; hint?: string };

export async function pick(
  title: string,
  rawItems: PickItem[],
  current?: string,
  opts: { allowCustom?: boolean } = {},
): Promise<string | undefined> {
  const allowCustom = opts.allowCustom ?? true;
  const all = rawItems.map((i) => (typeof i === "string" ? { label: i, value: i, hint: undefined } : i));
  const items = all.map((i) => i.value);
  const stdin = process.stdin;
  const stdout = process.stdout;
  if (!stdin.isTTY) throw new Error("Bộ chọn cần terminal tương tác.");

  const PAGE = 12;
  let filter = "";
  let idx = Math.max(0, current ? items.indexOf(current) : 0);
  let drawn = 0;

  const labelOf = (v: string) => all.find((i) => i.value === v)!;
  const visible = () =>
    items.filter((v) => {
      const it = labelOf(v);
      return (it.label + " " + (it.hint ?? "")).toLowerCase().includes(filter.toLowerCase());
    });

  const render = () => {
    const list = visible();
    if (idx >= list.length) idx = Math.max(0, list.length - 1);
    const start = Math.min(Math.max(0, idx - Math.floor(PAGE / 2)), Math.max(0, list.length - PAGE));
    const lines: string[] = [];
    lines.push(c.bold(title) + c.dim("  ↑/↓ chọn · gõ để lọc · Enter xác nhận · Esc huỷ"));
    lines.push(`  lọc: ${filter}${c.dim("▏")}`);
    if (list.length === 0)
      lines.push(c.yellow(allowCustom ? `  không khớp; Enter để dùng "${filter}"` : "  không khớp"));
    for (let i = start; i < Math.min(list.length, start + PAGE); i++) {
      const it = labelOf(list[i]!);
      const mark = it.value === current ? c.green(" (đang dùng)") : "";
      const hint = it.hint ? c.dim("  " + it.hint) : "";
      lines.push((i === idx ? c.cyan(`> ${it.label}`) : `  ${it.label}`) + mark + hint);
    }
    if (list.length > PAGE) lines.push(c.dim(`  … ${list.length} mục`));
    // xoá khung cũ rồi vẽ lại
    if (drawn > 0) stdout.write(`\x1b[${drawn}A`);
    const w = Math.max(20, (stdout.columns || 80) - 1);
    // cắt vừa bề ngang: dòng tự xuống hàng làm đếm sai số dòng khi vẽ lại
    stdout.write("\x1b[0J" + lines.map((l) => fit(l, w)).join("\n") + "\n");
    drawn = lines.length;
  };

  emitKeypressEvents(stdin);
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  render();

  return new Promise((resolve) => {
    const done = (value: string | undefined) => {
      stdin.off("keypress", onKey);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      if (drawn > 0) stdout.write(`\x1b[${drawn}A\x1b[0J`);
      const shown = value ? (all.find((i) => i.value === value)?.label ?? value) : "";
      stdout.write(value ? `${title}: ${c.green(shown)}\n` : c.dim(`${title}: đã huỷ\n`));
      resolve(value);
    };
    const onKey = (str: string | undefined, key: { name?: string; ctrl?: boolean; meta?: boolean }) => {
      const list = visible();
      if (key.name === "escape" || (key.ctrl && key.name === "c")) return done(undefined);
      if (key.name === "return" || key.name === "enter") return done(list[idx] ?? (allowCustom ? filter.trim() || undefined : undefined));
      if (key.name === "up") idx = (idx - 1 + Math.max(1, list.length)) % Math.max(1, list.length);
      else if (key.name === "down") idx = (idx + 1) % Math.max(1, list.length);
      else if (key.name === "pageup") idx = Math.max(0, idx - PAGE);
      else if (key.name === "pagedown") idx = Math.min(list.length - 1, idx + PAGE);
      else if (key.name === "backspace") {
        filter = filter.slice(0, -1);
        idx = 0;
      } else if (str && !key.ctrl && !key.meta && str >= " ") {
        filter += str;
        idx = 0;
      }
      render();
    };
    stdin.on("keypress", onKey);
  });
}
