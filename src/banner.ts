import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { c, cols, fit } from "./ui.js";

/** Phiên bản lấy từ package.json (một nguồn duy nhất, aic update so sánh với bản trên GitHub). */
export const VERSION: string = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  } catch {
    return "0.0.0";
  }
})();

/** Logo pixel nhỏ (một "trung tâm" nối nhiều model). */
const LOGO = [" ▗▆▆▖ ", "▐█▘▝█▌", " ▝▀▀▘ "];

/** Đầu trang gọn như Claude Code: logo bên trái, 3 dòng bên phải (tên + phiên bản, model, thư mục). */
export function banner(lines: string[]): string {
  const w = cols() - 9;
  return LOGO.map((l, i) => `${c.orange(l)}  ${fit(lines[i] ?? "", w)}`)
    .concat(lines.slice(3).map((l) => " ".repeat(8) + fit(l, w)))
    .join("\n");
}

export const shortPath = (p: string) => (p.startsWith(homedir()) ? "~" + p.slice(homedir().length) : p);
