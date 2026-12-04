import { homedir } from "node:os";
import { c, cols, displayWidth, fit } from "./ui.js";

export const VERSION = "0.4.0";

/** Màn chào có khung: tên, phiên bản, thư mục, model, trạng thái đăng nhập. */
export function banner(lines: string[]): string {
  const width = Math.min(cols() - 2, 78);
  const inner = width - 4;
  const pad = (s: string) => {
    s = fit(s, inner);
    const w = displayWidth(s);
    return s + " ".repeat(Math.max(0, inner - w));
  };
  const out = [c.orange("╭" + "─".repeat(width - 2) + "╮")];
  for (const l of lines) out.push(c.orange("│") + " " + pad(l) + " " + c.orange("│"));
  out.push(c.orange("╰" + "─".repeat(width - 2) + "╯"));
  return out.join("\n");
}

export const shortPath = (p: string) => (p.startsWith(homedir()) ? "~" + p.slice(homedir().length) : p);
