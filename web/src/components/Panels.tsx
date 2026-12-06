import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Conn } from "../conn";
import { Markdown } from "../md";

/** Khung hộp thoại chung: tiêu đề, nút đóng, Esc để đóng, thân cuộn được. */
export function Modal(p: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; tabs?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        p.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div
      className="modal-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={p.title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) p.onClose();
      }}
    >
      <div className={"modal panel" + (p.wide ? " wide" : "")}>
        <div className="panel-head">
          <h2>{p.title}</h2>
          <button className="icon-btn" onClick={p.onClose} aria-label="Đóng" title="Đóng (Esc)">
            ✕
          </button>
        </div>
        {p.tabs}
        <div className="panel-body">{p.children}</div>
      </div>
    </div>
  );
}

function Tabs<T extends string>(p: { tabs: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="panel-tabs" role="tablist">
      {p.tabs.map(([v, label]) => (
        <button key={v} role="tab" aria-selected={p.value === v} className={p.value === v ? "on" : ""} onClick={() => p.onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Gọi lệnh / qua WebSocket, trả về chữ kết quả; hiện kết quả/lỗi ngắn trong hộp. */
function useRunner(conn: Conn, after?: () => void) {
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const run = useCallback(
    async (cmd: string, label = cmd) => {
      setBusy(label);
      setMsg(null);
      try {
        const t = await conn.request<string>({ type: "send", text: cmd }, 300_000);
        setMsg({ text: t, ok: true });
        return t;
      } catch (e) {
        setMsg({ text: (e as Error).message, ok: false });
        return undefined;
      } finally {
        setBusy("");
        after?.();
      }
    },
    [conn, after],
  );
  const view = (busy || msg) && (
    <div className={"panel-msg" + (msg && !msg.ok ? " bad" : "")}>
      {busy ? (
        <span>
          <span className="spin" aria-hidden /> {busy}…
        </span>
      ) : (
        <Markdown text={msg!.text} />
      )}
      {!busy && (
        <button className="link small" onClick={() => setMsg(null)}>
          Ẩn
        </button>
      )}
    </div>
  );
  return { run, busy, view };
}

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "vừa xong";
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return `${Math.floor(s / 86400)} ngày trước`;
};
const short = (s: string, n = 90) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

// ───────────── Quay lại (rewind) ─────────────

interface RewindPoint {
  i: number;
  turn: number;
  prompt: string;
  at: string;
  mode: string;
  files: string[];
}

export function RewindDialog(p: { conn: Conn; turn?: number; onClose: () => void; onDone: (text: string, prompt: string | null) => void; cwd: string }) {
  const [list, setList] = useState<RewindPoint[] | null>(null);
  const [sel, setSel] = useState<RewindPoint | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<RewindPoint[]>("/api/rewind")
      .then((l) => {
        setList(l);
        if (p.turn !== undefined) setSel(l.find((x) => x.turn === p.turn) ?? null);
      })
      .catch((e) => setErr(String(e)));
  }, [p.turn]);
  const rel = (f: string) => (f.startsWith(p.cwd + "/") ? f.slice(p.cwd.length + 1) : f);
  const go = async (action: "both" | "conv" | "code") => {
    if (!sel) return;
    setBusy(true);
    try {
      const r = await p.conn.request<{ text: string; prompt: string | null }>({ type: "rewind", i: sel.i, action });
      p.onDone(r.text, r.prompt);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title="Quay lại trước một câu hỏi" onClose={p.onClose}>
      {err && <div className="panel-msg bad">{err}</div>}
      {!list ? (
        <p className="muted">Đang tải…</p>
      ) : !list.length ? (
        <p className="muted">Chưa có câu hỏi nào để quay lại.</p>
      ) : !sel ? (
        <>
          <p className="muted small">Chọn câu hỏi: hội thoại sẽ trở về như trước câu đó (câu cũ được điền lại để sửa). File agent đã sửa có thể trả lại.</p>
          <ul className="pick-list">
            {list.map((x) => (
              <li key={x.i}>
                <button onClick={() => setSel(x)}>
                  <span className="pl-main">{short(x.prompt)}</span>
                  <span className="pl-sub muted small">
                    {ago(x.at)} · {x.mode}
                    {x.files.length ? ` · ${x.files.length} file agent đã sửa từ đây` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <div className="rewind-target">
            <div className="muted small">Quay về trước câu</div>
            <div className="rt-prompt">{short(sel.prompt, 240)}</div>
            <div className="muted small">
              {ago(sel.at)} · {sel.mode}
            </div>
          </div>
          {sel.files.length > 0 && (
            <div className="rewind-files">
              <div className="small">File agent đã sửa từ câu này ({sel.files.length}):</div>
              <ul>
                {sel.files.slice(0, 12).map((f) => (
                  <li key={f}>
                    <code>{rel(f)}</code>
                  </li>
                ))}
                {sel.files.length > 12 && <li className="muted">… +{sel.files.length - 12} file</li>}
              </ul>
            </div>
          )}
          <div className="modal-actions">
            {sel.files.length > 0 ? (
              <>
                <button className="opt primary" disabled={busy} onClick={() => go("both")}>
                  <span className="opt-label">Hội thoại và code</span>
                  <span className="opt-hint">trả file về như trước câu này</span>
                </button>
                <button className="opt" disabled={busy} onClick={() => go("conv")}>
                  <span className="opt-label">Chỉ hội thoại</span>
                  <span className="opt-hint">giữ nguyên file</span>
                </button>
                <button className="opt" disabled={busy} onClick={() => go("code")}>
                  <span className="opt-label">Chỉ code</span>
                  <span className="opt-hint">giữ nguyên hội thoại</span>
                </button>
              </>
            ) : (
              <button className="opt primary" disabled={busy} onClick={() => go("conv")}>
                <span className="opt-label">Quay lại</span>
                <span className="opt-hint">bỏ câu này và các câu sau</span>
              </button>
            )}
            <button className="opt" disabled={busy} onClick={() => setSel(null)}>
              <span className="opt-label">Chọn câu khác</span>
            </button>
          </div>
          <p className="muted small">Thay đổi do lệnh shell (Bash) không được theo dõi.</p>
        </>
      )}
    </Modal>
  );
}

// ───────────── Chi tiết lượt cuối ─────────────

export function DetailsDialog(p: { onClose: () => void }) {
  const [d, setD] = useState<{ title: string; sections: { title: string; body: string }[] } | null | undefined>(undefined);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  useEffect(() => {
    api<typeof d>("/api/details").then(setD).catch(() => setD(null));
  }, []);
  return (
    <Modal title={d?.title ?? "Chi tiết lượt cuối"} onClose={p.onClose} wide>
      {d === undefined ? (
        <p className="muted">Đang tải…</p>
      ) : !d ? (
        <p className="muted">Chưa có chi tiết của lượt nào (orchestrator, agent, skill mới có).</p>
      ) : (
        <div className="sections">
          {d.sections.map((s, i) => (
            <div key={i} className="section">
              <button className="section-head" onClick={() => setOpen((o) => ({ ...o, [i]: !o[i] }))} aria-expanded={!!open[i]}>
                <span className="chev">{open[i] ? "▾" : "▸"}</span> {s.title}
                <span className="muted small"> · {s.body.split("\n").length} dòng</span>
              </button>
              {open[i] && (
                <div className="section-body">
                  <Markdown text={s.body} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ───────────── Cài đặt ─────────────

interface Settings {
  style: string;
  styles: string[];
  review: string;
  orchReview: boolean;
  reviewRounds: number;
  maxSteps: number;
  plannerNotes: string;
  fallback: string;
  verbose: boolean;
  notify: boolean;
  notifyAfter: number;
  permissions: { allow: string[]; deny: string[] };
  hooks: { event: string; command: string }[];
  configFile: string;
  addDirs: string[];
  workspace: { name: string; dir: string | null; notes: string };
  workspaces: { name: string; dir: string | null; notes: string; sessions: number }[];
}

type SetTab = "general" | "perm" | "ws" | "hooks";

export function SettingsDialog(p: { conn: Conn; tab?: SetTab; onClose: () => void; agentPerm: string }) {
  const [tab, setTab] = useState<SetTab>(p.tab ?? "general");
  const [s, setS] = useState<Settings | null>(null);
  const load = useCallback(() => {
    api<Settings>("/api/settings").then(setS).catch(() => {});
  }, []);
  useEffect(load, [load]);
  const { run, busy, view } = useRunner(p.conn, load);
  const [rule, setRule] = useState("");
  const [notes, setNotes] = useState<string | null>(null);
  const [wsNotes, setWsNotes] = useState<string | null>(null);
  const [newWs, setNewWs] = useState({ name: "", dir: "" });
  const [rename, setRename] = useState("");
  const [dir, setDir] = useState("");
  const [addDir, setAddDir] = useState("");
  const [confirmDel, setConfirmDel] = useState("");

  const tabs = (
    <Tabs<SetTab>
      tabs={[
        ["general", "Chung"],
        ["perm", "Quyền agent"],
        ["ws", "Workspace"],
        ["hooks", "Hook"],
      ]}
      value={tab}
      onChange={setTab}
    />
  );
  if (!s)
    return (
      <Modal title="Cài đặt" onClose={p.onClose} tabs={tabs}>
        <p className="muted">Đang tải…</p>
      </Modal>
    );
  const dis = Boolean(busy);
  return (
    <Modal title="Cài đặt" onClose={p.onClose} tabs={tabs} wide>
      {view}
      {tab === "general" && (
        <div className="form">
          <label className="row">
            <span>Độ dài câu trả lời</span>
            <select value={s.style} disabled={dis} onChange={(e) => run(`/style ${e.target.value}`)}>
              {s.styles.map((x) => (
                <option key={x} value={x}>
                  {x === "ngan" ? "Ngắn gọn" : x === "vua" ? "Vừa" : x === "chi-tiet" ? "Chi tiết" : x}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            <span>
              Tự soát câu trả lời chat
              <small className="muted">auto: chỉ khi có code hoặc dài</small>
            </span>
            <select value={s.orchReview ? s.review : "off"} disabled={dis} onChange={(e) => run(`/review ${e.target.value}`)}>
              <option value="on">Luôn soát</option>
              <option value="auto">Tự động</option>
              <option value="off">Tắt</option>
            </select>
          </label>
          <label className="row">
            <span>
              Số lần sửa khi chưa đạt
              <small className="muted">orchestrator, 0–5</small>
            </span>
            <input type="number" min={0} max={5} defaultValue={s.reviewRounds} disabled={dis} onBlur={(e) => Number(e.target.value) !== s.reviewRounds && run(`/rounds ${e.target.value}`)} />
          </label>
          <label className="row">
            <span>
              Số bước tối đa
              <small className="muted">kiểu pipeline</small>
            </span>
            <input type="number" min={1} max={12} defaultValue={s.maxSteps} disabled={dis} onBlur={(e) => Number(e.target.value) !== s.maxSteps && run(`/steps ${e.target.value}`)} />
          </label>
          <label className="row">
            <span>
              Model dự phòng
              <small className="muted">khi hết hạn mức hoặc quá tải</small>
            </span>
            <input defaultValue={s.fallback} disabled={dis} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== s.fallback && run(`/fallback ${e.target.value.trim()}`)} />
          </label>
          <label className="row check">
            <span>Hiện kết quả từng bước (verbose)</span>
            <input type="checkbox" checked={s.verbose} disabled={dis} onChange={(e) => run(`/verbose ${e.target.checked ? "on" : "off"}`)} />
          </label>
          <label className="row check">
            <span>
              Thông báo khi lượt chạy xong
              <small className="muted">khi tab đang ẩn, lượt ≥ {s.notifyAfter} giây</small>
            </span>
            <input
              type="checkbox"
              checked={s.notify}
              disabled={dis}
              onChange={(e) => {
                if (e.target.checked && "Notification" in window && Notification.permission === "default") void Notification.requestPermission();
                run(`/notify ${e.target.checked ? "on" : "off"}`);
              }}
            />
          </label>
          {s.notify && (
            <label className="row">
              <span>Chỉ báo khi lượt dài hơn (giây)</span>
              <input type="number" min={1} defaultValue={s.notifyAfter} disabled={dis} onBlur={(e) => Number(e.target.value) !== s.notifyAfter && run(`/notify ${e.target.value}`)} />
            </label>
          )}
          <div className="col">
            <span>
              Chỉ dẫn thêm cho planner/lead <small className="muted">(orchestrator)</small>
            </span>
            <textarea rows={3} value={notes ?? s.plannerNotes} disabled={dis} onChange={(e) => setNotes(e.target.value)} placeholder="Ví dụ: luôn viết test kèm theo" />
            {notes !== null && notes !== s.plannerNotes && (
              <div className="btns">
                <button className="btn" onClick={() => run(`/notes ${notes}`).then(() => setNotes(null))}>
                  Lưu
                </button>
                <button className="btn ghost" onClick={() => setNotes(null)}>
                  Huỷ
                </button>
              </div>
            )}
          </div>
          <div className="col">
            <span>
              Thư mục thêm cho agent <small className="muted">(trong lần chạy aic web này)</small>
            </span>
            {s.addDirs.length > 0 && (
              <ul className="chips">
                {s.addDirs.map((d) => (
                  <li key={d}>
                    <code>{d}</code>
                  </li>
                ))}
              </ul>
            )}
            <div className="inline">
              <input value={addDir} onChange={(e) => setAddDir(e.target.value)} placeholder="~/du-an-khac" />
              <button className="btn" disabled={!addDir.trim() || dis} onClick={() => run(`/add-dir ${addDir.trim()}`).then(() => setAddDir(""))}>
                Thêm
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === "perm" && (
        <div className="form">
          <label className="row">
            <span>Agent sửa file</span>
            <select value={p.agentPerm} disabled={dis} onChange={(e) => run(`/permissions ${e.target.value}`)}>
              <option value="ask">Hỏi trước khi sửa</option>
              <option value="edit">Tự sửa file (chạy lệnh vẫn hỏi)</option>
              <option value="plan">Lập kế hoạch, duyệt rồi mới sửa</option>
            </select>
          </label>
          <p className="muted small">
            Luật dạng <code>Tool</code> hoặc <code>Tool(mẫu)</code>, ví dụ <code>Bash(npm test:*)</code>, <code>Edit(src/**)</code>. Luật chặn thắng luật cho phép.
          </p>
          {(["allow", "deny"] as const).map((k) => (
            <div key={k} className="col">
              <span>{k === "allow" ? "Luôn cho phép" : "Luôn chặn"}</span>
              {s.permissions[k].length ? (
                <ul className="chips">
                  {s.permissions[k].map((r) => (
                    <li key={r} className={k}>
                      <code>{r}</code>
                      <button className="x" title="Xoá luật" disabled={dis} onClick={() => run(`/permissions remove ${r}`)}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="muted small">(trống)</span>
              )}
            </div>
          ))}
          <div className="inline">
            <input value={rule} onChange={(e) => setRule(e.target.value)} placeholder="Bash(npm test:*)" aria-label="Luật mới" />
            <button className="btn" disabled={!rule.trim() || dis} onClick={() => run(`/permissions allow ${rule.trim()}`).then(() => setRule(""))}>
              Cho phép
            </button>
            <button className="btn danger" disabled={!rule.trim() || dis} onClick={() => run(`/permissions deny ${rule.trim()}`).then(() => setRule(""))}>
              Chặn
            </button>
          </div>
        </div>
      )}

      {tab === "ws" && (
        <div className="form">
          <ul className="pick-list">
            {s.workspaces.map((w) => (
              <li key={w.name} className={w.name === s.workspace.name ? "on" : ""}>
                <button disabled={dis || w.name === s.workspace.name} onClick={() => run(`/ws switch ${w.name}`)}>
                  <span className="pl-main">
                    {w.name === s.workspace.name ? "● " : ""}
                    {w.name}
                  </span>
                  <span className="pl-sub muted small">
                    {w.dir ?? "(thư mục đang đứng)"} · {w.sessions} phiên{w.notes ? " · có ghi chú" : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <h3>Workspace {s.workspace.name}</h3>
          {s.workspace.name !== "default" && (
            <div className="inline">
              <input value={rename} onChange={(e) => setRename(e.target.value)} placeholder="Tên mới" aria-label="Tên mới" />
              <button className="btn" disabled={!rename.trim() || dis} onClick={() => run(`/ws rename ${s.workspace.name} ${rename.trim()}`).then(() => setRename(""))}>
                Đổi tên
              </button>
            </div>
          )}
          <div className="inline">
            <input value={dir} onChange={(e) => setDir(e.target.value)} placeholder={s.workspace.dir ?? "Thư mục làm việc"} aria-label="Thư mục làm việc" />
            <button className="btn" disabled={!dir.trim() || dis} onClick={() => run(`/ws dir ${dir.trim()}`).then(() => setDir(""))}>
              Đổi thư mục
            </button>
          </div>
          <div className="col">
            <span>
              Ghi chú luôn gửi kèm cho model <small className="muted">(workspace này)</small>
            </span>
            <textarea rows={3} value={wsNotes ?? s.workspace.notes} onChange={(e) => setWsNotes(e.target.value)} placeholder="Ví dụ: dự án dùng Python 3.12, test bằng pytest" />
            {wsNotes !== null && wsNotes !== s.workspace.notes && (
              <div className="btns">
                <button className="btn" onClick={() => run(`/ws notes ${wsNotes}`).then(() => setWsNotes(null))}>
                  Lưu ghi chú
                </button>
                <button className="btn ghost" onClick={() => setWsNotes(null)}>
                  Huỷ
                </button>
              </div>
            )}
          </div>
          {s.workspace.name !== "default" &&
            (confirmDel === s.workspace.name ? (
              <div className="confirm">
                <span>Xoá workspace {s.workspace.name}? Phiên chuyển về default, thư mục không bị đụng tới.</span>
                <button className="btn danger" onClick={() => run(`/ws delete ${s.workspace.name} --yes`).then(() => setConfirmDel(""))}>
                  Xoá
                </button>
                <button className="btn ghost" onClick={() => setConfirmDel("")}>
                  Huỷ
                </button>
              </div>
            ) : (
              <button className="btn danger ghost" disabled={dis} onClick={() => setConfirmDel(s.workspace.name)}>
                Xoá workspace này…
              </button>
            ))}
          <h3>Tạo workspace mới</h3>
          <div className="inline">
            <input value={newWs.name} onChange={(e) => setNewWs({ ...newWs, name: e.target.value })} placeholder="Tên" aria-label="Tên workspace" />
            <input value={newWs.dir} onChange={(e) => setNewWs({ ...newWs, dir: e.target.value })} placeholder="Thư mục (trống = thư mục đang đứng)" aria-label="Thư mục" />
            <button className="btn" disabled={!newWs.name.trim() || dis} onClick={() => run(`/ws new ${newWs.name.trim()} ${newWs.dir.trim()}`.trim()).then(() => setNewWs({ name: "", dir: "" }))}>
              Tạo
            </button>
          </div>
        </div>
      )}

      {tab === "hooks" && (
        <div className="form">
          {s.hooks.length ? (
            <ul className="hook-list">
              {s.hooks.map((h, i) => (
                <li key={i}>
                  <b>{h.event}</b> → <code>{h.command}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Chưa có hook nào.</p>
          )}
          <p className="small">
            Sửa khoá <code>hooks</code> trong <code>{s.configFile}</code> (định dạng Claude Code), rồi mở lại <code>aic web</code>.
          </p>
          <pre className="code-sample">{`{"hooks": {
  "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "…"}]}],
  "Stop": [...], "SessionStart": [...]
}}`}</pre>
          <p className="muted small">UserPromptSubmit: exit 2 = chặn câu hỏi, stdout = ngữ cảnh thêm · Stop: sau mỗi lượt · PreToolUse/PostToolUse: đặt trong .claude/settings.json (claude tự chạy).</p>
        </div>
      )}
    </Modal>
  );
}

// ───────────── Skill & Plugin ─────────────

interface ExtItem {
  name: string;
  kind: string;
  origin: string;
  description: string;
  file: string;
}
interface Plugin {
  key: string;
  name: string;
  description: string;
  version: string | null;
  from: "aic" | "claude";
  enabled: boolean;
  skills: string[];
  commands: string[];
  unsupported: string[];
}
interface Exts {
  plugins: Plugin[];
  marketplaces: { name: string; source: string; from: "aic" | "claude" }[];
  items: ExtItem[];
}
type ExtTab = "skills" | "plugins" | "market";

export function ExtensionsDialog(p: { conn: Conn; tab?: ExtTab; onClose: () => void; onUse: (text: string) => void; onChanged: () => void }) {
  const [tab, setTab] = useState<ExtTab>(p.tab ?? "skills");
  const [d, setD] = useState<Exts | null>(null);
  const load = useCallback(() => {
    api<Exts>("/api/extensions").then(setD).catch(() => {});
    p.onChanged();
  }, [p]);
  useEffect(() => {
    api<Exts>("/api/extensions").then(setD).catch(() => {});
  }, []);
  const { run, busy, view } = useRunner(p.conn, load);
  const [q, setQ] = useState("");
  const [src, setSrc] = useState("");
  const [project, setProject] = useState(false);
  const [newName, setNewName] = useState("");
  const [psrc, setPsrc] = useState("");
  const [msrc, setMsrc] = useState("");
  const [browse, setBrowse] = useState<{ name: string; plugins: { name: string; description: string; installed: boolean }[] } | null>(null);
  const [browseErr, setBrowseErr] = useState("");
  const [loadingMk, setLoadingMk] = useState("");
  const [confirm, setConfirm] = useState("");
  const [shown, setShown] = useState<{ name: string; text: string } | null>(null);
  const dis = Boolean(busy);

  const tabs = (
    <Tabs<ExtTab>
      tabs={[
        ["skills", `Skill & lệnh${d ? ` (${d.items.length})` : ""}`],
        ["plugins", `Plugin${d ? ` (${d.plugins.length})` : ""}`],
        ["market", "Marketplace"],
      ]}
      value={tab}
      onChange={setTab}
    />
  );

  const openMarket = async (name: string) => {
    setLoadingMk(name);
    setBrowseErr("");
    setBrowse(null);
    try {
      setBrowse(await api(`/api/marketplace?name=${encodeURIComponent(name)}`));
    } catch {
      setBrowseErr(`Không tải được marketplace ${name}.`);
    } finally {
      setLoadingMk("");
    }
  };

  const groups = new Map<string, ExtItem[]>();
  for (const it of d?.items ?? []) {
    if (q && !(it.name + " " + it.description).toLowerCase().includes(q.toLowerCase())) continue;
    groups.set(it.origin, [...(groups.get(it.origin) ?? []), it]);
  }

  return (
    <Modal title="Skill & Plugin" onClose={p.onClose} tabs={tabs} wide>
      {view}
      {!d ? (
        <p className="muted">Đang tải…</p>
      ) : tab === "skills" ? (
        <div className="form">
          {shown && (
            <div className="skill-view">
              <div className="inline">
                <b>/{shown.name}</b>
                <button className="link small" onClick={() => setShown(null)}>
                  Đóng
                </button>
              </div>
              <Markdown text={shown.text} />
            </div>
          )}
          <input className="search" placeholder="Tìm skill…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tìm skill" />
          {!d.items.length && <p className="muted">Chưa có skill nào. Cài từ GitHub ở dưới, ví dụ anthropics/skills.</p>}
          {[...groups].map(([origin, items]) => (
            <div key={origin} className="ext-group">
              <div className="ext-origin">
                {origin} <span className="muted">· {items.length}</span>
              </div>
              <ul className="ext-list">
                {items.map((it) => (
                  <li key={it.origin + it.name}>
                    <div className="ext-main">
                      <code>/{it.name}</code>
                      {it.kind === "command" && <span className="tag">lệnh</span>}
                      <span className="muted small ext-desc">{short(it.description, 140)}</span>
                    </div>
                    <div className="ext-btns">
                      <button className="btn" onClick={() => (p.onUse(`/${it.name} `), p.onClose())}>
                        Dùng
                      </button>
                      {it.kind === "skill" && (
                        <button
                          className="btn ghost"
                          disabled={dis}
                          onClick={async () => {
                            const t = await run(`/skills show ${it.name}`, `Mở ${it.name}`);
                            if (t) setShown({ name: it.name, text: t });
                          }}
                        >
                          Xem
                        </button>
                      )}
                      {it.kind === "skill" &&
                        (it.origin === "aic" || it.origin === "dự án") &&
                        (confirm === "s:" + it.name ? (
                          <>
                            <button className="btn danger" onClick={() => run(`/skills remove ${it.name}`).then(() => setConfirm(""))}>
                              Xoá thật
                            </button>
                            <button className="btn ghost" onClick={() => setConfirm("")}>
                              Huỷ
                            </button>
                          </>
                        ) : (
                          <button className="btn ghost danger" disabled={dis} onClick={() => setConfirm("s:" + it.name)}>
                            Xoá
                          </button>
                        ))}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <h3>Cài skill</h3>
          <div className="inline">
            <input value={src} onChange={(e) => setSrc(e.target.value)} placeholder="owner/repo[/đường/dẫn] · URL GitHub · thư mục" aria-label="Nguồn skill" />
            <label className="check-inline small">
              <input type="checkbox" checked={project} onChange={(e) => setProject(e.target.checked)} /> chỉ dự án này
            </label>
            <button className="btn" disabled={!src.trim() || dis} onClick={() => run(`/skills add ${src.trim()}${project ? " --project" : ""}`, `Đang tải ${src.trim()}`).then(() => setSrc(""))}>
              Cài
            </button>
          </div>
          <h3>Tạo skill mới</h3>
          <div className="inline">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="ten-skill" aria-label="Tên skill mới" />
            <button className="btn" disabled={!newName.trim() || dis} onClick={() => run(`/skills new ${newName.trim()}${project ? " --project" : ""}`).then(() => setNewName(""))}>
              Tạo khung SKILL.md
            </button>
          </div>
        </div>
      ) : tab === "plugins" ? (
        <div className="form">
          {!d.plugins.length && <p className="muted">Chưa có plugin nào. Cài từ marketplace hoặc GitHub.</p>}
          <ul className="ext-list">
            {d.plugins.map((pl) => (
              <li key={pl.key}>
                <div className="ext-main">
                  <b>{pl.name}</b>
                  {pl.version && <span className="muted small"> v{pl.version}</span>}
                  {pl.from === "claude" && <span className="tag">Claude Code</span>}
                  {!pl.enabled && <span className="tag off">đang tắt</span>}
                  <span className="muted small ext-desc">
                    {short(pl.description, 140)}
                    {pl.description ? " · " : ""}
                    {pl.skills.length} skill · {pl.commands.length} lệnh
                    {pl.unsupported.length ? ` · aic chưa dùng: ${pl.unsupported.join(", ")}` : ""}
                  </span>
                </div>
                <div className="ext-btns">
                  <label className="switch" title={pl.enabled ? "Tắt" : "Bật"}>
                    <input type="checkbox" checked={pl.enabled} disabled={dis} onChange={(e) => run(`/plugin ${e.target.checked ? "enable" : "disable"} ${pl.key}`)} />
                    <span>{pl.enabled ? "Bật" : "Tắt"}</span>
                  </label>
                  {pl.from === "aic" && (
                    <>
                      <button className="btn ghost" disabled={dis} onClick={() => run(`/plugin update ${pl.key}`, `Cập nhật ${pl.name}`)}>
                        Cập nhật
                      </button>
                      {confirm === "p:" + pl.key ? (
                        <>
                          <button className="btn danger" onClick={() => run(`/plugin remove ${pl.key}`).then(() => setConfirm(""))}>
                            Gỡ thật
                          </button>
                          <button className="btn ghost" onClick={() => setConfirm("")}>
                            Huỷ
                          </button>
                        </>
                      ) : (
                        <button className="btn ghost danger" disabled={dis} onClick={() => setConfirm("p:" + pl.key)}>
                          Gỡ
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <h3>Cài plugin từ nguồn</h3>
          <div className="inline">
            <input value={psrc} onChange={(e) => setPsrc(e.target.value)} placeholder="owner/repo · URL · thư mục · tên@marketplace" aria-label="Nguồn plugin" />
            <button className="btn" disabled={!psrc.trim() || dis} onClick={() => run(`/plugin install ${psrc.trim()}`, `Đang cài ${psrc.trim()}`).then(() => setPsrc(""))}>
              Cài
            </button>
          </div>
          <p className="muted small">Nguồn là một marketplace (nhiều plugin): thêm ở tab Marketplace rồi chọn plugin để cài.</p>
        </div>
      ) : (
        <div className="form">
          <ul className="ext-list">
            {d.marketplaces.map((m) => (
              <li key={m.name}>
                <div className="ext-main">
                  <b>{m.name}</b>
                  {m.from === "claude" && <span className="tag">Claude Code</span>}
                  <span className="muted small ext-desc">{m.source}</span>
                </div>
                <div className="ext-btns">
                  <button className="btn" disabled={!!loadingMk} onClick={() => openMarket(m.name)}>
                    {loadingMk === m.name ? "Đang tải…" : "Xem plugin"}
                  </button>
                  {m.from === "aic" && (
                    <button className="btn ghost danger" disabled={dis} onClick={() => run(`/plugin marketplace remove ${m.name}`)}>
                      Bỏ
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {!d.marketplaces.length && <p className="muted">Chưa có marketplace. Thêm ở dưới, ví dụ anthropics/skills.</p>}
          {browseErr && <div className="panel-msg bad">{browseErr}</div>}
          {browse && (
            <div className="market">
              <h3>
                {browse.name} · {browse.plugins.length} plugin
              </h3>
              <ul className="ext-list">
                {browse.plugins.map((e) => (
                  <li key={e.name}>
                    <div className="ext-main">
                      <b>{e.name}</b>
                      {e.installed && <span className="tag ok">đã cài</span>}
                      <span className="muted small ext-desc">{short(e.description, 160)}</span>
                    </div>
                    <div className="ext-btns">
                      <button
                        className="btn"
                        disabled={dis}
                        onClick={() => run(`/plugin install ${e.name}@${browse.name}`, `Đang cài ${e.name}`).then(() => openMarket(browse.name))}
                      >
                        {e.installed ? "Cài lại" : "Cài"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <h3>Thêm marketplace</h3>
          <div className="inline">
            <input value={msrc} onChange={(e) => setMsrc(e.target.value)} placeholder="owner/repo có .claude-plugin/marketplace.json" aria-label="Nguồn marketplace" />
            <button className="btn" disabled={!msrc.trim() || dis} onClick={() => run(`/plugin marketplace add ${msrc.trim()}`, `Đang kiểm tra ${msrc.trim()}`).then(() => setMsrc(""))}>
              Thêm
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
