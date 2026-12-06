import type { EngineEvent, Item, Run, Step } from "./types";

/** Tạo lượt mới từ sự kiện turn-start. */
export function newRun(ev: Extract<EngineEvent, { type: "turn-start" }>, base: number): Run {
  return { turnId: ev.turnId, mode: ev.mode, prompt: ev.prompt, items: [], t0: Date.now(), base, done: false, tokens: [] };
}

const lastOf = <K extends Item["kind"]>(items: Item[], kind: K, pred?: (i: Extract<Item, { kind: K }>) => boolean) => {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === kind && (!pred || pred(it as Extract<Item, { kind: K }>))) return it as Extract<Item, { kind: K }>;
  }
  return undefined;
};

/**
 * Áp một sự kiện vào lượt (bất biến nông: trả đối tượng mới để React vẽ lại).
 * Các sự kiện ngoài lượt (state, history) không xử lý ở đây.
 */
export function applyEvent(run: Run, ev: EngineEvent): Run {
  const r: Run = { ...run, items: run.items.slice() };
  const items = r.items;
  const replace = (old: Item, next: Item) => {
    const i = items.lastIndexOf(old);
    if (i >= 0) items[i] = next;
  };
  switch (ev.type) {
    case "turn-end":
      r.done = true;
      r.ok = ev.ok;
      r.aborted = ev.aborted;
      r.error = ev.error;
      r.ms = ev.ms;
      // đóng mọi thứ còn đang chạy
      r.items = items.map((it) =>
        it.kind === "phase" && !it.done ? { ...it, done: true, ok: ev.ok } : it.kind === "busy" ? { ...it, done: true } : it.kind === "block" && !it.ended ? { ...it, ended: true, failed: !ev.ok } : it,
      );
      return r;
    case "note":
      items.push({ kind: "note", tone: ev.tone, text: ev.text });
      return r;
    case "skill":
      items.push({ kind: "skill", name: ev.name, origin: ev.origin, what: ev.kind === "skill" ? "Skill" : "Lệnh" });
      return r;
    case "busy":
      items.push({ kind: "busy", id: ev.id, label: ev.label, model: ev.model, done: false });
      return r;
    case "busy-end": {
      const b = lastOf(items, "busy", (x) => x.id === ev.id);
      if (b) replace(b, { ...b, done: true });
      return r;
    }
    case "block-start":
      items.push({ kind: "block", title: ev.title, steps: [], t0: Date.now(), ended: false, failed: false });
      return r;
    case "step": {
      const b = lastOf(items, "block", (x) => !x.ended);
      if (!b) return r;
      const steps = b.steps.slice();
      const i = steps.findIndex((s) => s.key === ev.key);
      const now = Date.now();
      if (ev.op === "add") {
        if (i < 0) steps.push({ key: ev.key, label: ev.label ?? ev.key, state: ev.state ?? "wait", t0: ev.state === "run" ? now : undefined });
        else if (ev.state === "run") steps[i] = { ...steps[i]!, state: "run", t0: now };
      } else if (i >= 0) {
        const s: Step = { ...steps[i]! };
        if (ev.state === "run" && s.state !== "run") s.t0 = now;
        if ((ev.state === "done" || ev.state === "fail") && s.t0) s.ms = now - s.t0;
        if (ev.label !== undefined) s.label = ev.label;
        if (ev.state !== undefined) s.state = ev.state;
        if ("meta" in ev) s.meta = ev.meta;
        steps[i] = s;
      }
      replace(b, { ...b, steps });
      return r;
    }
    case "block-end": {
      const b = lastOf(items, "block", (x) => !x.ended);
      if (b) replace(b, { ...b, ended: true, summary: ev.summary, failed: ev.failed && !ev.summary, ms: ev.ms });
      return r;
    }
    case "phase-start":
      if (ev.inBlock) return r; // hiện bằng dòng trong khối
      items.push({ kind: "phase", key: ev.key, label: ev.label, model: ev.model, final: ev.final, header: ev.header, spin: ev.spin, text: "", status: "", done: false, ok: true, t0: Date.now(), pkind: ev.kind });
      return r;
    case "phase-status": {
      const p = lastOf(items, "phase", (x) => x.key === ev.key && !x.done);
      if (p) replace(p, { ...p, status: ev.status });
      return r;
    }
    case "text": {
      const p = lastOf(items, "phase", (x) => x.key === ev.key && !x.done);
      if (p) replace(p, { ...p, text: p.text + ev.delta });
      return r;
    }
    case "phase-end": {
      const p = lastOf(items, "phase", (x) => x.key === ev.key && !x.done);
      if (p) replace(p, { ...p, done: true, ok: ev.ok, ms: ev.ms, model: ev.model, text: p.text || (ev.final && ev.text ? ev.text : "") });
      return r;
    }
    case "answer":
      items.push({ kind: "answer", text: ev.text });
      return r;
    case "agent-text": {
      const last = items[items.length - 1];
      if (last && last.kind === "agent-text" && last.open) items[items.length - 1] = { ...last, text: last.text + ev.delta };
      else items.push({ kind: "agent-text", text: ev.delta, open: true });
      return r;
    }
    case "agent-text-end": {
      const last = lastOf(items, "agent-text", (x) => x.open);
      if (last) replace(last, { ...last, open: false });
      return r;
    }
    case "tool": {
      const t = lastOf(items, "tool", (x) => x.id === ev.id);
      if (t) replace(t, { ...t, state: ev.state, output: ev.output ?? t.output });
      else items.push({ kind: "tool", id: ev.id, name: ev.name, title: ev.title, state: ev.state, output: ev.output, input: ev.input });
      return r;
    }
    case "todos": {
      const last = items[items.length - 1];
      if (last && last.kind === "todos") items[items.length - 1] = { kind: "todos", items: ev.items };
      else items.push({ kind: "todos", items: ev.items });
      return r;
    }
    case "permission":
      items.push({ kind: "permission", id: ev.id, tool: ev.tool, title: ev.title, preview: ev.preview, rule: ev.rule });
      return r;
    case "plan-approval":
      items.push({ kind: "plan", id: ev.id, plan: ev.plan });
      return r;
    case "request-done": {
      const p = lastOf(items, "permission", (x) => x.id === ev.id) ?? lastOf(items, "plan", (x) => x.id === ev.id);
      if (p && !p.answered) replace(p, { ...p, answered: "đã xử lý" } as Item);
      return r;
    }
    case "usage":
      r.tokens = ev.turn;
      return r;
    default:
      return run;
  }
}

/** Câu hỏi (cho phép tool / duyệt kế hoạch) đang chờ trả lời trong lượt. */
export function pendingAsk(run?: Run): Extract<Item, { kind: "permission" | "plan" }> | undefined {
  if (!run || run.done) return undefined;
  for (let i = run.items.length - 1; i >= 0; i--) {
    const it = run.items[i]!;
    if ((it.kind === "permission" || it.kind === "plan") && !it.answered) return it;
  }
  return undefined;
}

export const fmtNum = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n));
export const fmtSec = (ms: number) => (ms / 1000).toFixed(1) + "s";
export const shortModel = (m: string) => m.replace(/^(claude|agy):/, "");
