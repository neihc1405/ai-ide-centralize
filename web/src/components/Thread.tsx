import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { copyText, Markdown } from "../md";
import { fmtNum, fmtSec, shortModel } from "../run";
import type { Item, Msg, Run, State, Step, SysCard, TurnTokens } from "../types";

function useTick(on: boolean, ms = 250) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [on, ms]);
}

const Spin = () => <span className="spin" aria-hidden />;

function StepIcon({ s }: { s: Step["state"] }) {
  if (s === "run") return <Spin />;
  if (s === "done") return <span className="ic ok">✓</span>;
  if (s === "fail") return <span className="ic bad">✗</span>;
  return <span className="ic wait">○</span>;
}

function BlockView({ it }: { it: Extract<Item, { kind: "block" }> }) {
  const [open, setOpen] = useState(!it.ended);
  useEffect(() => {
    if (it.ended) setOpen(Boolean(it.failed));
  }, [it.ended, it.failed]);
  useTick(!it.ended, 200);
  const running = !it.ended;
  const now = Date.now();
  return (
    <div className={"block" + (it.failed ? " failed" : "")}>
      <button className="block-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {running ? <Spin /> : it.failed ? <span className="ic bad">●</span> : <span className="ic ok">●</span>}
        <span className="block-title">{it.ended && it.summary ? "Orchestrator" : it.title}</span>
        <span className="muted">
          {it.ended && it.summary ? `· ${it.summary}` : ""} · {fmtSec(it.ms ?? now - it.t0)}
        </span>
        <span className="chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <ul className="steps">
          {it.ended && it.summary && <li className="step muted small">{it.title}</li>}
          {it.steps.map((s) => (
            <li key={s.key} className={"step " + s.state}>
              <StepIcon s={s.state} />
              <span className="step-label">{s.label}</span>
              <span className="muted">
                {[s.meta, s.state === "run" && s.t0 ? fmtSec(now - s.t0) : s.ms !== undefined ? fmtSec(s.ms) : ""].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Thay đổi của tool sửa file, dạng dòng +/- (Edit, MultiEdit, Write). */
function toolDiff(name: string, input: any): string[] | undefined {
  if (!input || typeof input !== "object") return undefined;
  const lines = (s: unknown) => String(s ?? "").replace(/\n$/, "").split("\n");
  const pair = (o: any) => [...lines(o.old_string).map((l) => "- " + l), ...lines(o.new_string).map((l) => "+ " + l)];
  if (name === "Edit" && "new_string" in input) return pair(input);
  if (name === "MultiEdit" && Array.isArray(input.edits)) return input.edits.flatMap((e: any, i: number) => [...(i ? ["  ⋯"] : []), ...pair(e)]);
  if (name === "Write" && typeof input.content === "string") return lines(input.content).map((l) => "+ " + l);
  return undefined;
}

function DiffView({ lines }: { lines: string[] }) {
  const max = 400;
  return (
    <pre className="diff">
      {lines.slice(0, max).map((l, i) => (
        <div key={i} className={l.startsWith("+ ") ? "add" : l.startsWith("- ") ? "del" : "ctx"}>
          {l}
        </div>
      ))}
      {lines.length > max && <div className="ctx">… +{lines.length - max} dòng</div>}
    </pre>
  );
}

function ToolView({ it }: { it: Extract<Item, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const m = it.title.match(/^(\w+)\(([\s\S]*)\)$/);
  const diff = toolDiff(it.name, it.input);
  const add = diff?.filter((l) => l.startsWith("+ ")).length ?? 0;
  const del = diff?.filter((l) => l.startsWith("- ")).length ?? 0;
  return (
    <div className={"tool " + it.state}>
      <button className="tool-head" onClick={() => setOpen((v) => !v)} aria-expanded={open} disabled={!it.output && !diff}>
        {it.state === "start" ? <Spin /> : it.state === "error" ? <span className="ic bad">●</span> : <span className="ic ok">●</span>}
        <span className="tool-name">{m ? m[1] : it.name}</span>
        <code className="tool-arg">{m ? m[2] : ""}</code>
        {diff && (
          <span className="diffstat">
            <span className="add">+{add}</span> <span className="del">−{del}</span>
          </span>
        )}
        {(it.output !== undefined || diff) && <span className="chev">{open ? "▾" : "▸"}</span>}
      </button>
      {!open && it.output && <div className="tool-sum">⎿ {firstLine(it.output)}</div>}
      {open && diff && <DiffView lines={diff} />}
      {open && it.output && !(diff && it.state === "done") && <pre className="tool-out">{it.output}</pre>}
    </div>
  );
}

const firstLine = (s: string) => {
  const lines = s.split("\n").filter((l) => l.trim());
  return (lines[0] ?? "").slice(0, 160) + (lines.length > 1 ? ` … +${lines.length - 1} dòng` : "");
};

function Todos({ items }: { items: { content: string; status: string; activeForm?: string }[] }) {
  return (
    <div className="todos">
      <div className="todos-head">Danh sách việc</div>
      {items.map((t, i) => (
        <div key={i} className={"todo " + t.status}>
          <span className="box">{t.status === "completed" ? "☒" : t.status === "in_progress" ? "◼" : "☐"}</span>
          <span>{t.status === "in_progress" ? t.activeForm || t.content : t.content}</span>
        </div>
      ))}
    </div>
  );
}

function PhaseView({ it }: { it: Extract<Item, { kind: "phase" }> }) {
  useTick(!it.done, 200);
  const el = Date.now() - it.t0;
  if (it.final && it.text)
    return (
      <div className="phase-final">
        {it.header && (
          <div className="phase-head">
            ● <b>{it.label}</b> <span className="muted">({shortModel(it.model)})</span>
          </div>
        )}
        <Markdown text={it.text} className={it.done ? "" : "streaming"} />
      </div>
    );
  if (!it.done)
    return (
      <div className="working">
        <Spin /> <span className="shimmer">{it.spin}…</span>{" "}
        <span className="muted">
          ({[shortModel(it.model), fmtSec(el), it.status].filter(Boolean).join(" · ")})
        </span>
      </div>
    );
  if (it.pkind === "review" || it.final) return null;
  return (
    <div className="line muted">
      <span className={"ic " + (it.ok ? "ok" : "bad")}>●</span> {it.label} ({shortModel(it.model)} · {fmtSec(it.ms ?? 0)})
    </div>
  );
}

function ItemView({ it, live }: { it: Item; live: boolean }) {
  switch (it.kind) {
    case "note":
      return <div className={"note " + it.tone}>{it.text}</div>;
    case "skill":
      return (
        <div className="line">
          <span className="chip">{it.what}</span> <b>/{it.name}</b> <span className="muted">({it.origin})</span>
        </div>
      );
    case "busy":
      return it.done ? null : (
        <div className="working">
          <Spin /> <span className="shimmer">{it.label}…</span> {it.model && <span className="muted">({shortModel(it.model)})</span>}
        </div>
      );
    case "block":
      return <BlockView it={it} />;
    case "phase":
      return live || !it.final ? <PhaseView it={it} /> : null;
    case "answer":
      return live ? <Markdown text={it.text} /> : null;
    case "agent-text":
      return live ? <Markdown text={it.text} className={it.open ? "streaming" : ""} /> : null;
    case "tool":
      return <ToolView it={it} />;
    case "todos":
      return <Todos items={it.items} />;
    case "permission":
      return (
        <div className="note info">
          {it.answered ? "⎿ " : "⏳ "}
          {it.answered ? `Đã trả lời: ${it.title}` : `Chờ bạn cho phép: ${it.title}`}
        </div>
      );
    case "plan":
      return <div className="note info">{it.answered ? "⎿ Đã duyệt kế hoạch" : "⏳ Chờ bạn duyệt kế hoạch"}</div>;
  }
}

export function Tokens({ t, ms }: { t: TurnTokens[]; ms?: number }) {
  if (!t.length && ms === undefined) return null;
  return (
    <div className="tokens">
      {t.map((x) => (
        <span key={x.provider} title={`${x.provider}: vào ${x.input}, cache ${x.cached}, ra ${x.output}`}>
          <b>{x.provider}</b> ↑{fmtNum(x.input)}
          {x.cached ? <span className="muted">+{fmtNum(x.cached)} cache</span> : null} ↓{fmtNum(x.output)}
        </span>
      ))}
      {ms !== undefined && <span className="muted">{fmtSec(ms)}</span>}
    </div>
  );
}

function RunView({ run }: { run: Run }) {
  useTick(!run.done, 500);
  const hasAnswer = run.items.some((i) => (i.kind === "phase" && i.final && i.text) || i.kind === "answer" || i.kind === "agent-text");
  const working = !run.done && !run.items.some((i) => (i.kind === "phase" && !i.done) || (i.kind === "busy" && !i.done) || (i.kind === "block" && !i.ended) || (i.kind === "tool" && i.state === "start"));
  return (
    <>
      {run.prompt && !run.prompt.startsWith("/") && <UserBubble text={run.prompt} />}
      <div className="assistant">
        <div className="run">
          {run.items.map((it, i) => (
            <ItemView key={i} it={it} live />
          ))}
          {working && (
            <div className="working">
              <Spin /> <span className="shimmer">{run.mode === "agent" ? "Đang làm" : "Đang suy nghĩ"}…</span> <span className="muted">({fmtSec(Date.now() - run.t0)})</span>
            </div>
          )}
          {run.done && !run.ok && (
            <div className={"note " + (run.aborted ? "warn" : "error")}>{run.aborted ? "⎿ Đã dừng theo yêu cầu" : `✗ ${run.error ?? "Lỗi"}`}</div>
          )}
          {run.done && !hasAnswer && run.ok && !run.items.length && <div className="note info">Xong.</div>}
        </div>
        <Tokens t={run.tokens} ms={run.done ? run.ms : undefined} />
      </div>
    </>
  );
}

const IMG_LINE = /\n*\[Ảnh đính kèm: [^\]\n]+\]/g;

function UserBubble({ text, images, onRewind }: { text: string; images?: string[]; onRewind?: () => void }) {
  text = text.replace(IMG_LINE, "").trimEnd();
  const long = text.length > 700 || text.split("\n").length > 14;
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  return (
    <div className="user-row">
      {onRewind && (
        <button className="rewind-btn" onClick={onRewind} title="Quay lại trước câu này" aria-label="Quay lại trước câu này">
          ↺
        </button>
      )}
      <div className={"bubble" + (long && !open ? " clipped" : "")}>
        {images && images.length > 0 && (
          <div className="bubble-imgs">
            {images.map((p) => (
              <button key={p} className="img-thumb" onClick={() => setZoom(p)} title="Xem ảnh">
                <img src={`/api/upload?p=${encodeURIComponent(p)}`} alt="Ảnh đính kèm" loading="lazy" />
              </button>
            ))}
          </div>
        )}
        {zoom && (
          <div className="modal-scrim" onClick={() => setZoom(null)} role="dialog" aria-label="Ảnh">
            <img className="img-zoom" src={`/api/upload?p=${encodeURIComponent(zoom)}`} alt="Ảnh đính kèm" />
          </div>
        )}
        {long && !open ? text.split("\n").slice(0, 8).join("\n").slice(0, 500) + "…" : text}
        {long && (
          <button className="link small more" onClick={() => setOpen((v) => !v)}>
            {open ? "Thu gọn" : "Xem đầy đủ"}
          </button>
        )}
      </div>
    </div>
  );
}

function Details({ run }: { run: Run }) {
  const shown = run.items.filter((i) => i.kind === "block" || i.kind === "tool" || i.kind === "todos" || i.kind === "skill" || (i.kind === "note" && i.tone !== "info"));
  const notes = run.items.filter((i) => i.kind === "note" && i.tone === "info");
  const [open, setOpen] = useState(false);
  if (!shown.length && !notes.length) return null;
  const tools = run.items.filter((i) => i.kind === "tool").length;
  return (
    <div className="details">
      {shown.filter((i) => i.kind === "block").map((it, i) => <ItemView key={"b" + i} it={it} live={false} />)}
      {(tools > 0 || notes.length > 0) && (
        <button className="link small" onClick={() => setOpen((v) => !v)}>
          {open ? "Ẩn chi tiết" : `Chi tiết${tools ? ` · ${tools} thao tác` : ""}${notes.length ? ` · ${notes.length} ghi chú` : ""}`}
        </button>
      )}
      {open && (
        <div className="run">
          {run.items.filter((i) => i.kind !== "block").map((it, i) => (
            <ItemView key={i} it={it} live={false} />
          ))}
        </div>
      )}
    </div>
  );
}

function AssistantMsg({ m, run }: { m: Msg; run?: Run }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="assistant">
      {run && <Details run={run} />}
      <Markdown text={m.content} />
      <div className="msg-foot">
        {m.model && <span className="muted">{m.model.replace(/claude:|agy:/g, "")}</span>}
        <button className="link small" onClick={() => copyText(m.content).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1200)))}>
          {copied ? "Đã chép ✓" : "Sao chép"}
        </button>
        {run && <Tokens t={run.tokens} ms={run.ms} />}
      </div>
    </div>
  );
}

function Card({ c }: { c: SysCard }) {
  if (c.cmd)
    return (
      <div className="user-row">
        <div className="bubble cmd">{c.cmd}</div>
      </div>
    );
  return (
    <div className={"sys-card" + (c.ok ? "" : " bad")}>
      <Markdown text={c.text} />
    </div>
  );
}

function Welcome({ state, onSend }: { state: State | null; onSend: (t: string) => void }) {
  const tips = [
    ["Giải thích async/await trong JavaScript bằng ví dụ ngắn", "Chat"],
    ["/status", "Xem cấu hình"],
    ["/usage", "Hạn mức gói"],
    ["/help", "Các lệnh trên web"],
  ];
  return (
    <div className="welcome">
      <div className="welcome-logo">◉</div>
      <h1>Hôm nay bạn cần gì?</h1>
      <p className="muted">
        {state ? (
          <>
            Workspace <b>{state.workspace.name}</b> · {state.cwd.replace(state.home, "~")} · chế độ <b>{state.mode}</b>
          </>
        ) : (
          "Đang kết nối…"
        )}
      </p>
      <div className="tips">
        {tips.map(([t, d]) => (
          <button key={t} className="tip" onClick={() => onSend(t!)}>
            <span>{t}</span>
            <span className="muted small">{d}</span>
          </button>
        ))}
      </div>
      <p className="muted small">Gõ / để xem lệnh · @ để đính kèm file · Shift+Enter xuống dòng</p>
    </div>
  );
}

export function Thread(p: {
  messages: Msg[];
  sessionId: string;
  run?: Run;
  attached: Record<string, Run>;
  cards: SysCard[];
  state: State | null;
  onAnswer: (id: string, v: string) => void;
  onSend: (t: string) => void;
  onRewind: (turn: number) => void;
  running: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shown = p.run && !p.run.done ? p.messages.slice(0, p.run.base) : p.messages;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const onScroll = () => {
    const el = ref.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };
  const rows: ReactNode[] = [];
  const cardsAt = (n: number) => p.cards.filter((c) => c.after === n).map((c) => <Card key={"c" + c.id} c={c} />);
  rows.push(...cardsAt(0));
  shown.forEach((m, i) => {
    rows.push(
      m.role === "user" ? (
        <UserBubble key={"m" + i} text={m.content} images={m.images} onRewind={p.running ? undefined : () => p.onRewind(i)} />
      ) : (
        <AssistantMsg key={"m" + i} m={m} run={p.attached[`${p.sessionId}:${i}`]} />
      ),
    );
    rows.push(...cardsAt(i + 1));
  });
  const later = p.cards.filter((c) => c.after > shown.length);
  const empty = !shown.length && !p.run && !p.cards.length;
  return (
    <div className="thread" ref={ref} onScroll={onScroll}>
      <div className="thread-inner">
        {empty ? <Welcome state={p.state} onSend={p.onSend} /> : rows}
        {p.run && <RunView run={p.run} />}
        {later.map((c) => (
          <Card key={"l" + c.id} c={c} />
        ))}
      </div>
    </div>
  );
}
