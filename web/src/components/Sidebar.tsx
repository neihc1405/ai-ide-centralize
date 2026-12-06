import { useEffect, useState } from "react";
import type { Quota, QuotaWindow, SessionInfo, State } from "../types";

function until(ms: number | undefined, now: number): string {
  if (!ms) return "";
  const d = ms - now;
  if (d <= 0) return "đã hồi";
  const m = Math.floor(d / 60_000);
  if (m < 60) return `hồi sau ${Math.max(1, m)} phút`;
  const h = Math.floor(m / 60);
  if (h >= 24) return `hồi sau ${Math.floor(h / 24)} ngày ${h % 24} giờ`;
  return `hồi sau ${h} giờ ${String(m % 60).padStart(2, "0")} phút`;
}

function Bar({ name, w, now }: { name: string; w?: QuotaWindow; now: number }) {
  const pct = w && !w.disabled ? Math.round(w.left * 100) : undefined;
  const cls = pct === undefined ? "na" : pct >= 50 ? "ok" : pct >= 20 ? "mid" : "low";
  return (
    <div className="qbar">
      <div className="qbar-top">
        <span>{name}</span>
        <span className={"qpct " + cls}>{pct === undefined ? (w?.disabled ? "—" : "?") : `${pct}%`}</span>
      </div>
      <div className="qtrack">
        <div className={"qfill " + cls} style={{ width: `${pct ?? 0}%` }} />
      </div>
      <div className="qreset">{w && !w.disabled ? until(w.resetsAt, now) : w?.disabled ? "không áp dụng" : "chưa có số liệu"}</div>
    </div>
  );
}

function QuotaGroup({ q, label, now }: { q?: Quota; label: string; now: number }) {
  return (
    <div className="qgroup">
      <div className="qlabel">{label}</div>
      {q ? (
        <>
          <Bar name="5 giờ" w={q.five} now={now} />
          <Bar name="Tuần" w={q.week} now={now} />
        </>
      ) : (
        <div className="qreset">Chưa có số liệu (sau lượt gọi đầu tiên)</div>
      )}
    </div>
  );
}

export function QuotaPanel({ state, onRefresh }: { state: State | null; onRefresh: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const q = state?.quota ?? {};
  return (
    <div className="quota">
      <div className="quota-head">
        <span>Hạn mức gói còn lại</span>
        <button className="link" onClick={onRefresh} title="Lấy lại số liệu (agy usage)">
          làm mới
        </button>
      </div>
      <QuotaGroup q={q.claude} label="Claude" now={now} />
      <QuotaGroup q={q["agy:gemini"]} label="Gemini" now={now} />
    </div>
  );
}

export function Sidebar(p: {
  open: boolean;
  state: State | null;
  sessions: SessionInfo[];
  current: string;
  running: boolean;
  onClose: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onWorkspace: (name: string) => void;
  onRefreshQuota: () => void;
}) {
  const [q, setQ] = useState("");
  const st = p.state;
  const list = p.sessions.filter((s) => !q || s.title.toLowerCase().includes(q.toLowerCase()));
  const curInList = p.sessions.some((s) => s.id === p.current);
  return (
    <>
      <div className={"scrim" + (p.open ? " show" : "")} onClick={p.onClose} />
      <aside className={"sidebar" + (p.open ? " open" : "")}>
        <div className="brand">
          <span className="logo" aria-hidden>
            ◉
          </span>
          <span className="brand-name">aic</span>
          <span className="brand-ver">{st ? "v" + st.version : ""}</span>
        </div>
        <button className="new-chat" onClick={p.onNew} disabled={p.running}>
          <span>＋</span> Phiên mới
        </button>
        <label className="field">
          <span className="field-label">Workspace</span>
          <select value={st?.workspace.name ?? ""} disabled={p.running} onChange={(e) => p.onWorkspace(e.target.value)}>
            {(st?.workspaces ?? []).map((w) => (
              <option key={w.name} value={w.name}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <div className="ws-dir" title={st?.cwd}>
          {st ? st.cwd.replace(st.home, "~") : ""}
        </div>
        <input className="search" placeholder="Tìm phiên…" value={q} onChange={(e) => setQ(e.target.value)} />
        <nav className="sessions">
          {!curInList && st && st.session.count === 0 && (
            <div className="session active">
              <div className="s-title">Phiên mới</div>
              <div className="s-meta">chưa có tin nhắn</div>
            </div>
          )}
          {list.map((s) => (
            <button key={s.id} className={"session" + (s.id === p.current ? " active" : "")} disabled={p.running && s.id !== p.current} onClick={() => p.onOpen(s.id)} title={s.title}>
              <div className="s-title">{s.title}</div>
              <div className="s-meta">
                {s.ago} · {s.count} tin
              </div>
            </button>
          ))}
          {!list.length && <div className="empty">Chưa có phiên nào trong workspace này.</div>}
        </nav>
        <QuotaPanel state={st} onRefresh={p.onRefreshQuota} />
      </aside>
    </>
  );
}
