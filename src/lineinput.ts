import * as readline from "node:readline/promises";
import { c, cols, displayWidth, fit, promptBar, stripAnsi } from "./ui.js";

export interface Suggestion {
  /** Toàn bộ dòng sẽ được điền khi chọn, ví dụ "/model claude:haiku". */
  value: string;
  /** Chữ hiển thị (mặc định = value). */
  label?: string;
  desc?: string;
}

export interface LineInputOptions {
  prompt: string;
  history: string[];
  suggest: (line: string) => Suggestion[];
  /** Chữ mờ trong ô nhập khi chưa gõ gì. */
  placeholder?: string;
  /** Các dòng trạng thái dưới ô nhập (chế độ, model, hạn mức); "\n" để tách dòng. */
  status?: () => string;
  /** Shift+Tab khi không có gợi ý: đổi chế độ. */
  onShiftTab?: () => void;
  /** Chữ điền sẵn (giữ lại dòng đang gõ sau khi mở Ctrl+O, hoặc chữ gõ trước khi model trả lời xong). */
  prefill?: string;
  /** Sau khi Enter: thay ô nhập bằng dải "❯ câu hỏi" (mặc định có). */
  echo?: boolean;
  /** Vẽ lại dòng trạng thái định kỳ (ms), ví dụ để đếm ngược giờ hồi hạn mức. */
  refreshEvery?: number;
  /** Đăng ký nhận báo thay đổi (hạn mức mới) để vẽ lại ngay; trả hàm huỷ. */
  subscribe?: (cb: () => void) => () => void;
  /** Gõ "?" ở ô trống: hiện bảng phím tắt này. */
  shortcuts?: string[];
}

/** Kết quả đọc dòng: chữ, hoặc tín hiệu Ctrl+C / Ctrl+D / Ctrl+O. */
export type LineResult = string | { signal: "interrupt" | "eof" | "expand" | "rewind"; line?: string };

const MAX_SHOWN = 8;

/**
 * Ô nhập kiểu Claude Code:
 *   ────────────────
 *   ❯ chữ đang gõ (chữ mờ gợi ý khi trống)
 *   ────────────────
 *   ⏵⏵ chế độ · model (shift+tab đổi)
 *   trạng thái phụ · hạn mức
 *   gợi ý lệnh…
 *  - gõ "/" để thấy danh sách lệnh, Tab để điền / chuyển gợi ý
 *  - ↑/↓: lịch sử · Ctrl+R: tìm trong lịch sử (gõ để lọc, Tab để chọn)
 */
export async function readLine(o: LineInputOptions): Promise<LineResult> {
  const stdin = process.stdin;
  const stdout = process.stdout;
  const W = () => cols();
  stdout.write(c.gray("─".repeat(W())) + "\n");
  const rl = readline.createInterface({
    input: stdin,
    output: stdout,
    terminal: true,
    history: o.history.slice(),
    historySize: 500,
    completer: (line: string): [string[], string] => [[], line], // Tab do mình tự xử lý
  });

  let closed = false;
  let tabBase: string | null = null;
  let tabIdx = -1;
  let placeholderShown = false;
  let histMode = false;
  /** Gợi ý đang được tô (↑/↓ khi danh sách đang mở); -1 = chưa chọn. */
  let hl = -1;
  /** Esc đóng danh sách gợi ý cho tới khi dòng thay đổi. */
  let dismissed: string | null = null;

  const histSuggest = (q: string): Suggestion[] => {
    const ql = q.toLowerCase();
    const seen = new Set<string>();
    return o.history
      .filter((h) => (!ql || h.toLowerCase().includes(ql)) && !seen.has(h) && Boolean(seen.add(h)))
      .map((h) => ({ value: h, label: h.replace(/\s+/g, " ") }));
  };
  const source = (l: string) => (histMode ? histSuggest(l) : o.suggest(l));

  /** Danh sách gợi ý đang hiện (cùng điều kiện với render). */
  const visibleList = (): Suggestion[] => {
    const line = rl.line ?? "";
    if (line === "?" || (dismissed !== null && dismissed === line && !histMode)) return [];
    if (!line && !histMode) return [];
    return source(tabBase ?? line).slice(0, 50);
  };

  const render = (sel = hl) => {
    if (closed) return;
    const line = rl.line ?? "";
    const base = tabBase ?? line;
    const list = dismissed !== null && dismissed === line && !histMode ? [] : source(base).slice(0, 50);
    const w = W() - 1;
    const lines: string[] = [c.gray("─".repeat(W()))];
    if (o.status) for (const s of o.status().split("\n")) lines.push(fit(s, w));
    if (histMode) lines.push(c.orange(fit(`  ctrl+r tìm lịch sử: "${base}" · Tab chọn · Esc thôi`, w)));
    if (line === "?" && o.shortcuts?.length && !histMode) {
      // bảng phím tắt 2 cột (1 cột khi hẹp)
      const sc = o.shortcuts;
      const colW = Math.max(...sc.map((x) => displayWidth(x))) + 3;
      if (w >= colW * 2 + 2) {
        const half = Math.ceil(sc.length / 2);
        for (let i = 0; i < half; i++) lines.push(fit(c.gray("  " + (sc[i] ?? "").padEnd(colW) + (sc[i + half] ?? "")), w));
      } else for (const x of sc) lines.push(fit(c.gray("  " + x), w));
      lines.push(c.dim("  Xoá dấu ? để gõ tiếp"));
    }
    if (list.length && (line || histMode) && line !== "?") {
      const start = Math.max(0, Math.min(sel, list.length - MAX_SHOWN));
      for (let i = start; i < Math.min(list.length, start + MAX_SHOWN); i++) {
        const s = list[i]!;
        const label = histMode ? fit(s.label ?? s.value, w - 4) : (s.label ?? s.value).padEnd(28);
        const desc = s.desc ? c.dim(s.desc) : "";
        lines.push(fit(i === sel ? c.cyan(`❯ ${label}`) + " " + desc : `  ${label} ${desc}`, w));
      }
      if (list.length > MAX_SHOWN) lines.push(c.dim(`  … ${list.length} gợi ý · ↑↓ chọn · Enter/Tab điền · Esc đóng`));
      else if (!histMode) lines.push(c.dim("  ↑↓ chọn · Enter/Tab điền · Esc đóng"));
    }
    const k = lines.length;
    const col = rl.getCursorPos().cols;
    let s = "\n".repeat(k) + `\x1b[${k}A` + `\x1b[${col + 1}G` + "\x1b7"; // đủ chỗ phía dưới, lưu con trỏ
    if (!line && o.placeholder && !histMode) {
      // về chỗ gõ rồi lưu lại lần nữa (một số terminal coi lưu/khôi phục là ngăn xếp)
      s += c.dim(fit(o.placeholder, Math.max(4, W() - col - 2))) + "\x1b8\x1b7";
      placeholderShown = true;
    } else if (placeholderShown) {
      s += "\x1b[K"; // xoá chữ mờ còn sót sau ký tự vừa gõ
      placeholderShown = false;
    }
    s += "\x1b[1B\r\x1b[J"; // xuống dòng dưới, xoá phần cũ
    s += lines.join("\r\n");
    s += "\x1b8"; // về lại chỗ đang gõ
    stdout.write(s);
  };

  const fill = (v: string) => {
    rl.write(null, { ctrl: true, name: "e" });
    rl.write(null, { ctrl: true, name: "u" });
    rl.write(v);
  };
  // ↑/↓/Enter/Esc khi danh sách gợi ý đang mở: xử lý trước readline (không lật lịch sử)
  // Node gọi phương thức nội bộ Symbol(_ttyWrite) chứ không phải rl._ttyWrite → bọc cả hai
  const rlAny = rl as unknown as Record<string | symbol, any>;
  let ttyKey: string | symbol = "_ttyWrite";
  for (let p = Object.getPrototypeOf(rl); p; p = Object.getPrototypeOf(p)) {
    const sym = Object.getOwnPropertySymbols(p).find((x) => x.description === "_ttyWrite");
    if (sym) {
      ttyKey = sym;
      break;
    }
  }
  const origTty = (rlAny[ttyKey] as (s: string, key: any) => void).bind(rl);
  const passArrow = (str: string, key: any) => {
    origTty(str, key); // ↑/↓ khi danh sách đóng: lật lịch sử như cũ
    dismissed = rl.line ?? ""; // dòng lấy từ lịch sử: không bật danh sách để ↑/↓ tiếp tục lật lịch sử
    hl = -1;
    render();
  };
  const ttyWrite = (str: string, key: any = {}) => {
    const list = closed ? [] : visibleList();
    if (list.length && key.name === "escape" && !histMode) {
      // Esc (Node báo kèm meta) đóng danh sách gợi ý
      dismissed = rl.line ?? "";
      hl = -1;
      tabBase = null;
      tabIdx = -1;
      return render();
    }
    if (list.length && !key.ctrl && !key.meta) {
      if (key.name === "up" || key.name === "down") {
        const n = list.length;
        hl = key.name === "down" ? (hl + 1) % n : hl <= 0 ? n - 1 : hl - 1;
        return render(hl);
      }
      if ((key.name === "return" || key.name === "enter") && hl >= 0 && list[hl]) {
        const v = list[hl]!.value;
        const wasHist = histMode;
        histMode = false;
        tabBase = null;
        tabIdx = -1;
        hl = -1;
        fill(v);
        // lệnh cần tham số (kết thúc bằng dấu cách) hoặc đường dẫn @: điền rồi gõ tiếp; còn lại chạy luôn
        if (!wasHist && (v.endsWith(" ") || v.endsWith("/"))) return render();
        return origTty(str, key);
      }
    }
    if ((key.name === "up" || key.name === "down") && !key.ctrl && !key.meta && !histMode && !closed) return passArrow(str, key);
    return origTty(str, key);
  };
  rlAny[ttyKey] = ttyWrite;
  rlAny._ttyWrite = ttyWrite;

  let saved = "";
  let signal: "interrupt" | "eof" | "expand" | "rewind" | null = null;
  let lastEsc = 0;
  const onKey = (_str: string | undefined, key: { name?: string; ctrl?: boolean; shift?: boolean } = {}) => {
    if (closed) return;
    if (key.name === "return" || key.name === "enter") return;
    if (key.ctrl && key.name === "o") {
      // Ctrl+O: mở chi tiết lượt vừa rồi, giữ lại chữ đang gõ
      saved = rl.line ?? "";
      signal = "expand";
      rl.close();
      return;
    }
    if (key.ctrl && key.name === "r") {
      histMode = true;
      tabBase = null;
      tabIdx = -1;
      return render();
    }
    if (key.name === "escape" && !histMode && !(rl.line ?? "")) {
      // Esc Esc ở ô trống: quay lại câu trước (/rewind)
      if (Date.now() - lastEsc < 800) {
        signal = "rewind";
        rl.close();
        return;
      }
      lastEsc = Date.now();
      return;
    }
    if (key.name === "escape" && histMode) {
      histMode = false;
      tabBase = null;
      tabIdx = -1;
      return render();
    }
    if (key.name === "up" || key.name === "down") return; // đã xử lý ở _ttyWrite (hoặc readline lật lịch sử)
    if (key.name === "tab") {
      if (tabBase === null) {
        tabBase = rl.line ?? "";
        if (hl >= 0) tabIdx = hl - 1; // tiếp từ gợi ý đang tô
      }
      const list = source(tabBase);
      if (list.length === 0) {
        tabBase = null;
        if (key.shift) o.onShiftTab?.();
        return render();
      }
      tabIdx = key.shift ? (tabIdx - 1 + list.length) % list.length : (tabIdx + 1) % list.length;
      const v = list[tabIdx]!.value;
      fill(v);
      hl = tabIdx;
      return render(tabIdx);
    }
    if (key.name === "escape") return;
    tabBase = null;
    tabIdx = -1;
    hl = -1;
    if (dismissed !== null && dismissed !== (rl.line ?? "")) dismissed = null;
    render();
  };

  rl.on("SIGINT", () => {
    if (rl.line || histMode) {
      // Ctrl+C khi đang gõ: xoá dòng, giống shell
      histMode = false;
      rl.write(null, { ctrl: true, name: "e" });
      rl.write(null, { ctrl: true, name: "u" });
      render();
      return;
    }
    signal = "interrupt";
    rl.close();
  });
  rl.on("close", () => {
    if (!signal && !closed) signal = "eof";
  });
  // readline xử lý phím trước, mình vẽ gợi ý sau
  const listener = (str: string, key: any) => setImmediate(() => onKey(str, key));
  stdin.on("keypress", listener);

  const promptW = displayWidth(stripAnsi(o.prompt));
  let typed = "";
  let cursorAt = 0;
  /** Xoá cả ô nhập (vạch trên, dòng nhập, phần dưới); con trỏ về đầu vạch trên. */
  const clearBox = (submitted: string | null) => {
    if (!stdout.isTTY) return;
    const rows = Math.max(1, Math.ceil((promptW + displayWidth(submitted ?? typed)) / W()));
    // Enter: readline đã xuống dòng → con trỏ ở dưới dòng nhập; đóng (Ctrl+C/D/O): con trỏ vẫn trên dòng nhập.
    const up = submitted !== null ? rows + 1 : 1 + Math.floor((promptW + cursorAt) / W());
    stdout.write(`\r\x1b[${up}A\x1b[J`);
  };
  // nhớ chữ/vị trí con trỏ trước khi readline xoá khi đóng
  const track = () => {
    typed = rl.line ?? "";
    cursorAt = rl.getCursorPos().cols + rl.getCursorPos().rows * W() - promptW;
  };
  stdin.on("keypress", track);

  // vẽ lại định kỳ / khi hạn mức đổi (chỉ khi không đang chọn gợi ý)
  const repaint = () => {
    if (!closed && tabIdx < 0) render();
  };
  const tick = o.refreshEvery ? setInterval(repaint, o.refreshEvery) : undefined;
  const unsub = o.subscribe?.(() => setImmediate(repaint));

  let result: LineResult = { signal: "eof" };
  try {
    const p = rl.question(o.prompt);
    p.catch(() => {});
    const closedP = new Promise<null>((r) => rl.once("close", () => r(null)));
    if (o.prefill) rl.write(o.prefill);
    track();
    setImmediate(() => render());
    const line = await Promise.race([p, closedP]);
    closed = true;
    stdout.write("\r\x1b[J");
    if (line === null) {
      clearBox(null);
      result = signal === "expand" ? { signal, line: saved } : { signal: signal ?? "eof" };
    } else {
      clearBox(line);
      if (o.echo !== false && line.trim()) stdout.write(promptBar(line) + "\n");
      result = line;
    }
  } catch {
    result = { signal: signal ?? "eof" };
  } finally {
    closed = true;
    if (tick) clearInterval(tick);
    unsub?.();
    stdin.off("keypress", listener);
    stdin.off("keypress", track);
    rl.close();
  }
  return result;
}
