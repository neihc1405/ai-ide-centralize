import { useEffect, useRef, useState } from "react";
import type { Model } from "../App";
import type { Mode, State } from "../types";
import { fmtNum } from "../run";

const EFFORTS = ["auto", "low", "medium", "high", "xhigh", "max"];

function ModelSelect({ label, value, models, onChange, claudeOnly }: { label: string; value: string; models: Model[]; onChange: (v: string) => void; claudeOnly?: boolean }) {
  const list = models.filter((m) => !claudeOnly || m.id.startsWith("claude:"));
  const has = list.some((m) => m.id === value);
  return (
    <label className="pick">
      <span className="pick-label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} title={value}>
        {!has && <option value={value}>{value}</option>}
        {list.map((m) => (
          <option key={m.id} value={m.id} title={m.hint}>
            {m.id}
          </option>
        ))}
      </select>
    </label>
  );
}

function EffortSelect({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  return (
    <label className="pick small">
      <span className="pick-label">{label}</span>
      <select value={value ?? "auto"} onChange={(e) => onChange(e.target.value)}>
        {EFFORTS.map((e) => (
          <option key={e} value={e}>
            {e}
          </option>
        ))}
      </select>
    </label>
  );
}

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "chat", label: "Chat", hint: "Một model trả lời" },
  { id: "orchestrator", label: "Orchestrator", hint: "Model mạnh dẫn dắt, model rẻ làm phần dài" },
  { id: "agent", label: "Agent", hint: "Claude đọc/sửa file, chạy lệnh (có hỏi)" },
];

export type MenuAction = "settings" | "perm" | "ws" | "skills" | "plugins" | "rewind" | "details" | "export" | "init" | "doctor" | "usage" | "help";

/** Mục menu ⋯: [hành động, nhãn, tắt khi đang chạy]. */
const MENU: ([MenuAction, string, boolean] | "-")[] = [
  ["settings", "Cài đặt", false],
  ["perm", "Quyền agent", false],
  ["ws", "Workspace", false],
  ["skills", "Skill & lệnh", false],
  ["plugins", "Plugin & marketplace", false],
  "-",
  ["rewind", "Quay lại câu trước…", true],
  ["details", "Chi tiết lượt cuối", false],
  ["export", "Tải hội thoại (.md)", false],
  "-",
  ["init", "Tạo/cập nhật AIC.md", true],
  ["doctor", "Kiểm tra môi trường", false],
  ["usage", "Hạn mức & token", false],
  ["help", "Lệnh & phím tắt", false],
];

export function TopBar(p: {
  state: State | null;
  models: Model[];
  status: "connecting" | "open" | "closed";
  onToggleSidebar: () => void;
  setCfg: (key: string, value: string, role?: string) => void;
  onReloadModels: () => void;
  onMenu: (action: MenuAction) => void;
}) {
  const s = p.state;
  const busy = Boolean(s?.running);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);
  const pick = (a: MenuAction) => {
    setMenu(false);
    p.onMenu(a);
  };
  return (
    <header className="topbar">
      <button className="icon-btn" onClick={p.onToggleSidebar} aria-label="Thanh bên" title="Thanh bên">
        ☰
      </button>
      <div className="modes" role="tablist" aria-label="Chế độ">
        {MODES.map((m) => (
          <button key={m.id} role="tab" aria-selected={s?.mode === m.id} className={"mode" + (s?.mode === m.id ? " on" : "")} title={m.hint} disabled={!s || busy} onClick={() => p.setCfg("mode", m.id)}>
            {m.label}
          </button>
        ))}
      </div>
      {s && (
        <div className="pickers" onFocus={() => !p.models.length && p.onReloadModels()}>
          {s.mode === "chat" && (
            <>
              <ModelSelect label="Model" value={s.model} models={p.models} onChange={(v) => p.setCfg("model", v)} />
              {s.model.startsWith("claude:") && <EffortSelect label="Effort" value={s.efforts.model} onChange={(v) => p.setCfg("effort", v, "model")} />}
            </>
          )}
          {s.mode === "orchestrator" && (
            <>
              <ModelSelect label={s.leadActive ? "Lead / planner" : "Planner"} value={s.planner} models={p.models} onChange={(v) => p.setCfg("planner", v)} />
              {s.planner.startsWith("claude:") && <EffortSelect label="Effort" value={s.efforts.planner} onChange={(v) => p.setCfg("effort", v, "planner")} />}
              <ModelSelect label={s.leadActive ? "Helper" : "Executor"} value={s.executor} models={p.models} onChange={(v) => p.setCfg("executor", v)} />
              <label className="pick small">
                <span className="pick-label">Mức Claude</span>
                <select value={s.orchBudget} onChange={(e) => p.setCfg("orchBudget", e.target.value)}>
                  <option value="eco">eco</option>
                  <option value="claude">tiết kiệm</option>
                  <option value="balanced">cân bằng</option>
                  <option value="quality">chất lượng</option>
                </select>
              </label>
            </>
          )}
          {s.mode === "agent" && (
            <>
              <ModelSelect label="Model" value={s.agentModel} models={p.models} claudeOnly onChange={(v) => p.setCfg("model", v)} />
              <EffortSelect label="Effort" value={s.efforts.model} onChange={(v) => p.setCfg("effort", v, "model")} />
              <label className="pick small">
                <span className="pick-label">Quyền</span>
                <select value={s.agentPerm} onChange={(e) => p.setCfg("agentPerm", e.target.value)}>
                  <option value="ask">Hỏi trước khi sửa</option>
                  <option value="edit">Tự sửa file</option>
                  <option value="plan">Lập kế hoạch</option>
                </select>
              </label>
            </>
          )}
        </div>
      )}
      <div className="top-right">
        {s && s.contextTokens > 0 && <span className="ctx" title="Ước lượng token ngữ cảnh của hội thoại">~{fmtNum(s.contextTokens)} token</span>}
        <div className="menu-wrap" ref={menuRef}>
          <button className="icon-btn" onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} aria-label="Thêm" title="Cài đặt, skill, plugin…">
            ⋯
          </button>
          {menu && (
            <ul className="menu" role="menu">
              {MENU.map((m, i) =>
                m === "-" ? (
                  <li key={"sep" + i} className="sep" role="separator" />
                ) : (
                  <li key={m[0]} role="none">
                    <button role="menuitem" disabled={busy && m[2]} onClick={() => pick(m[0])}>
                      {m[1]}
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
        </div>
        <span className={"dot " + p.status} title={p.status === "open" ? "Đã kết nối" : p.status === "connecting" ? "Đang kết nối…" : "Mất kết nối, đang thử lại…"} />
      </div>
    </header>
  );
}
