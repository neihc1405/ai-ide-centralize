import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Conn } from "./conn";
import { applyEvent, newRun, pendingAsk } from "./run";
import type { Command, EngineEvent, Msg, Run, SessionInfo, State, SysCard } from "./types";
import { Sidebar } from "./components/Sidebar";
import { TopBar, type MenuAction } from "./components/TopBar";
import { Thread } from "./components/Thread";
import { Composer, type Queued } from "./components/Composer";
import { AskDialog } from "./components/Dialogs";
import { DetailsDialog, ExtensionsDialog, RewindDialog, SettingsDialog } from "./components/Panels";
import { copyText } from "./md";

type Panel =
  | { kind: "settings"; tab?: "general" | "perm" | "ws" | "hooks" }
  | { kind: "ext"; tab?: "skills" | "plugins" | "market" }
  | { kind: "rewind"; turn?: number }
  | { kind: "details" };

/** Lệnh chỉ có ở giao diện web (mở hộp thoại). */
const CLIENT_COMMANDS: Command[] = [
  { name: "/settings", args: "", desc: "Mở cài đặt (style, quyền agent, workspace, hook…)", kind: "builtin" },
];

let queueSeq = 0;

export interface Model {
  id: string;
  hint: string;
}

/** Ứng dụng: giữ trạng thái từ server, dựng lượt đang chạy từ sự kiện, gửi lệnh qua WebSocket. */
export function App() {
  const conn = useMemo(() => new Conn(), []);
  const [status, setStatus] = useState<"connecting" | "open" | "closed">("connecting");
  const [state, setState] = useState<State | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [run, setRun] = useState<Run | undefined>();
  /** Lượt đã xong gắn với câu trả lời (chỉ số tin) để xem lại các bước. */
  const [attached, setAttached] = useState<Record<string, Run>>({});
  const [cards, setCards] = useState<SysCard[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [commands, setCommands] = useState<Command[]>([]);
  const [sidebar, setSidebar] = useState(() => window.innerWidth > 860);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [pendingQ, setQueue] = useState<Queued[]>([]);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | undefined>();
  const stateRef = useRef<State | null>(null);
  stateRef.current = state;
  useEffect(() => {
    // chuyển qua/lại ngưỡng mobile: tự đóng/mở sidebar cho hợp
    let wide = window.innerWidth > 860;
    const onResize = () => {
      const w = window.innerWidth > 860;
      if (w !== wide) setSidebar(w);
      wide = w;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const msgsRef = useRef<Msg[]>([]);
  const runRef = useRef<Run | undefined>(undefined);
  const sidRef = useRef("");
  const cardSeq = useRef(0);
  msgsRef.current = messages;
  runRef.current = run;
  sidRef.current = sessionId;

  const addCard = useCallback((text: string, ok = true, cmd?: string) => {
    setCards((cs) => [...cs, { id: ++cardSeq.current, after: msgsRef.current.length, text, ok, cmd }]);
  }, []);

  const loadSessions = useCallback((ws?: string) => {
    api<SessionInfo[]>(`/api/sessions${ws ? `?ws=${encodeURIComponent(ws)}` : ""}`).then(setSessions).catch(() => {});
  }, []);
  const loadModels = useCallback(() => {
    api<Model[]>("/api/models").then(setModels).catch(() => {});
  }, []);
  const loadCommands = useCallback(() => {
    api<Command[]>("/api/commands").then(setCommands).catch(() => {});
  }, []);

  /** Thông báo trình duyệt khi lượt dài chạy xong mà tab đang ẩn (theo /notify). */
  const notifyDone = useCallback((ok: boolean, aborted: boolean, ms: number, prompt: string) => {
    const st = stateRef.current;
    if (!st?.notify || !document.hidden || aborted || ms < (st.notifyAfter ?? 30) * 1000) return;
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try {
      new Notification(ok ? "aic · xong" : "aic · lỗi", { body: prompt.replace(/\s+/g, " ").slice(0, 120), tag: "aic-turn" });
    } catch {
      /* trình duyệt chặn */
    }
  }, []);
  /** Vừa gửi một tin (từ hàng chờ) mà server chưa báo bắt đầu lượt: chưa gửi tin kế tiếp. */
  const sendLock = useRef(false);

  // ───── sự kiện: gom theo khung hình để chữ stream mượt ─────
  const queue = useRef<EngineEvent[]>([]);
  const frame = useRef(0);
  const flush = useCallback(() => {
    frame.current = 0;
    const evs = queue.current;
    queue.current = [];
    let r = runRef.current;
    for (const ev of evs) {
      if (ev.type === "turn-start") {
        r = newRun(ev, msgsRef.current.length);
        sendLock.current = false;
      }
      if (ev.type === "turn-end") notifyDone(ev.ok, ev.aborted, ev.ms, r?.prompt ?? "");
      if (ev.type !== "turn-start" && r) r = applyEvent(r, ev);
      if (ev.type === "turn-end" && r) {
        const done = r;
        const n = msgsRef.current.length;
        // gắn chi tiết lượt vào câu trả lời mới (nếu lượt thêm tin vào hội thoại)
        if (done.ok && n > done.base && msgsRef.current[n - 1]?.role === "assistant") {
          setAttached((a) => ({ ...a, [`${sidRef.current}:${n - 1}`]: done }));
          r = undefined;
        } else {
          r = done; // lỗi/dừng/lệnh: giữ hiện ở cuối cho tới lượt sau
        }
      }
    }
    runRef.current = r;
    setRun(r);
  }, []);
  const pushEvent = useCallback(
    (ev: EngineEvent) => {
      queue.current.push(ev);
      if (!frame.current) frame.current = requestAnimationFrame(flush);
    },
    [flush],
  );

  useEffect(() => {
    conn.onStatus = setStatus;
    conn.onMessage = (m) => {
      switch (m.type) {
        case "hello": {
          setState(m.state);
          setMessages(m.messages);
          msgsRef.current = m.messages;
          setSessionId(m.sessionId);
          // lượt đang chạy khi mở trang: dựng lại từ sự kiện đã có
          const evs: EngineEvent[] = m.turnEvents ?? [];
          if (evs.length && evs[0]!.type === "turn-start") {
            let r = newRun(evs[0] as any, Math.max(0, m.messages.length));
            for (const ev of evs.slice(1)) r = applyEvent(r, ev);
            setRun(r);
          } else setRun(undefined);
          loadSessions(m.state.workspace.name);
          loadModels();
          loadCommands();
          break;
        }
        case "state":
          setState(m.state);
          break;
        case "history": {
          if (m.sessionId !== sidRef.current) {
            setAttached({});
            setCards([]);
            if (!runRef.current || runRef.current.done) setRun(undefined);
          }
          setSessionId(m.sessionId);
          sidRef.current = m.sessionId;
          setMessages(m.messages);
          msgsRef.current = m.messages;
          break;
        }
        case "event":
          pushEvent(m.ev);
          break;
        case "result":
          if (m.text) addCard(m.text, m.ok);
          sendLock.current = false;
          break;
      }
    };
    conn.connect();
    return () => conn.close();
  }, [conn, pushEvent, addCard, loadSessions, loadModels, loadCommands]);

  // làm mới danh sách phiên khi hội thoại/workspace đổi
  const wsName = state?.workspace.name;
  useEffect(() => {
    if (wsName) loadSessions(wsName);
  }, [wsName, sessionId, messages.length, loadSessions]);
  // model agy liệt kê chậm: lấy lại sau vài giây
  useEffect(() => {
    const t = setTimeout(loadModels, 8000);
    return () => clearTimeout(t);
  }, [loadModels]);

  /** Lệnh xử lý ngay trên trình duyệt (mở hộp thoại, chép, tải về). Trả true nếu đã xử lý. */
  const clientCommand = useCallback(
    (t: string): boolean => {
      const [cmd = "", ...rest] = t.slice(1).split(/\s+/);
      const arg = rest.join(" ").trim();
      switch (cmd) {
        case "settings":
        case "config":
          setPanel({ kind: "settings" });
          return true;
        case "permissions":
        case "perm":
          if (arg) return false;
          setPanel({ kind: "settings", tab: "perm" });
          return true;
        case "hooks":
          setPanel({ kind: "settings", tab: "hooks" });
          return true;
        case "skills":
        case "skill":
          if (arg) return false;
          setPanel({ kind: "ext", tab: "skills" });
          return true;
        case "plugin":
        case "plugins":
          if (arg) return false;
          setPanel({ kind: "ext", tab: "plugins" });
          return true;
        case "rewind":
        case "checkpoint":
          setPanel({ kind: "rewind" });
          return true;
        case "expand":
        case "details":
          setPanel({ kind: "details" });
          return true;
        case "export":
          if (arg) return false;
          window.location.href = "/api/export";
          return true;
        case "copy": {
          const last = [...msgsRef.current].reverse().find((m) => m.role === "assistant");
          if (!last) {
            addCard("Chưa có câu trả lời nào.", false);
            return true;
          }
          let text = last.content;
          let what = "câu trả lời";
          const m = arg.match(/^code\s*(\d+)?$/);
          if (m) {
            const blocks = [...last.content.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((x) => x[1]!);
            const n = m[1] ? Number(m[1]) : blocks.length;
            if (!blocks[n - 1]) {
              addCard(blocks.length ? `Chỉ có ${blocks.length} khối code.` : "Câu trả lời cuối không có khối code.", false);
              return true;
            }
            text = blocks[n - 1]!;
            what = `khối code ${n}`;
          }
          void copyText(text).then((ok) => addCard(ok ? `Đã chép ${what} (${text.length} ký tự).` : "Trình duyệt không cho chép.", ok));
          return true;
        }
        case "notify":
          if ((arg === "on" || Number(arg) > 0) && "Notification" in window && Notification.permission === "default") void Notification.requestPermission();
          return false;
      }
      return false;
    },
    [addCard],
  );

  const dispatch = useCallback(
    (t: string, images: string[]) => {
      if (t.startsWith("/") || t.startsWith("!")) setCards((cs) => [...cs, { id: ++cardSeq.current, after: msgsRef.current.length, text: "", ok: true, cmd: t }]);
      if (t === "/clear" || t === "/new") setCards([]);
      conn.send({ type: "send", text: t, images });
      if (t.startsWith("/")) setTimeout(loadCommands, 500);
    },
    [conn, loadCommands],
  );

  const send = useCallback(
    (text: string, images: string[] = []) => {
      const t = text.trim();
      if (!t) return;
      if (t.startsWith("/") && clientCommand(t)) return;
      const busy = Boolean(stateRef.current?.running || (runRef.current && !runRef.current.done) || sendLock.current);
      // đang chạy: câu hỏi (và lệnh chạy model) xếp hàng; lệnh xem/cài đặt gửi ngay
      if (busy && (!t.startsWith("/") || /^\/(orch|btw|compact|init)\b/.test(t) || t.startsWith("!"))) {
        setQueue((q) => [...q, { id: ++queueSeq, text: t, images }]);
        return;
      }
      dispatch(t, images);
    },
    [clientCommand, dispatch],
  );
  const setCfg = useCallback((key: string, value: string, role?: string) => conn.send({ type: "set", key, value, role }), [conn]);

  const ask = pendingAsk(run);
  const running = Boolean(state?.running || (run && !run.done));

  // lượt xong: gửi tin kế tiếp trong hàng chờ
  useEffect(() => {
    if (running || status !== "open" || !pendingQ.length || sendLock.current) return;
    const [next, ...rest] = pendingQ;
    setQueue(rest);
    sendLock.current = true;
    setTimeout(() => (sendLock.current = false), 8000);
    dispatch(next!.text, next!.images);
  }, [running, status, pendingQ, dispatch, cards]);

  const upload = useCallback(
    async (_name: string, mime: string, data: string) => (await conn.request<{ path: string }>({ type: "upload", mime, data })).path,
    [conn],
  );

  const onMenu = useCallback(
    (a: MenuAction) => {
      if (a === "settings") setPanel({ kind: "settings" });
      else if (a === "perm") setPanel({ kind: "settings", tab: "perm" });
      else if (a === "ws") setPanel({ kind: "settings", tab: "ws" });
      else if (a === "skills") setPanel({ kind: "ext", tab: "skills" });
      else if (a === "plugins") setPanel({ kind: "ext", tab: "plugins" });
      else if (a === "rewind") setPanel({ kind: "rewind" });
      else if (a === "details") setPanel({ kind: "details" });
      else if (a === "export") window.location.href = "/api/export";
      else send("/" + a);
    },
    [send],
  );
  const allCommands = useMemo(() => [...commands, ...CLIENT_COMMANDS], [commands]);

  return (
    <div className={"app" + (sidebar ? " with-sidebar" : "")}>
      <Sidebar
        open={sidebar}
        state={state}
        sessions={sessions}
        current={sessionId}
        running={running}
        onClose={() => setSidebar(false)}
        onNew={() => {
          conn.send({ type: "new-session" });
          setCards([]);
          if (window.innerWidth <= 860) setSidebar(false);
        }}
        onOpen={(id) => {
          conn.send({ type: "open-session", id });
          if (window.innerWidth <= 860) setSidebar(false);
        }}
        onWorkspace={(name) => conn.send({ type: "use-workspace", name })}
        onRefreshQuota={() => conn.send({ type: "refresh-quota" })}
      />
      <main className="main">
        <TopBar state={state} models={models} status={status} onToggleSidebar={() => setSidebar((v) => !v)} setCfg={setCfg} onReloadModels={loadModels} onMenu={onMenu} />
        <Thread
          messages={messages}
          sessionId={sessionId}
          run={run}
          attached={attached}
          cards={cards}
          state={state}
          running={running}
          onAnswer={(id, v) => conn.send({ type: "answer", id, value: v })}
          onSend={send}
          onRewind={(turn) => setPanel({ kind: "rewind", turn })}
        />
        <Composer
          running={running}
          disabled={status !== "open"}
          commands={allCommands}
          onSend={send}
          onStop={() => {
            setQueue([]);
            conn.send({ type: "abort" });
          }}
          state={state}
          onUpload={upload}
          queue={pendingQ}
          onUnqueue={(id) => setQueue((q) => q.filter((x) => x.id !== id))}
          prefill={prefill}
        />
      </main>
      {ask && <AskDialog item={ask} onAnswer={(v) => conn.send({ type: "answer", id: ask.id, value: v })} />}
      {panel?.kind === "settings" && <SettingsDialog conn={conn} tab={panel.tab} agentPerm={state?.agentPerm ?? "ask"} onClose={() => setPanel(null)} />}
      {panel?.kind === "ext" && (
        <ExtensionsDialog
          conn={conn}
          tab={panel.tab}
          onClose={() => setPanel(null)}
          onUse={(t) => setPrefill({ text: t, n: Date.now() })}
          onChanged={loadCommands}
        />
      )}
      {panel?.kind === "rewind" && (
        <RewindDialog
          conn={conn}
          turn={panel.turn}
          cwd={state?.cwd ?? ""}
          onClose={() => setPanel(null)}
          onDone={(text, prompt) => {
            setPanel(null);
            setAttached({});
            setCards([]);
            addCard(text, true);
            if (prompt) setPrefill({ text: prompt, n: Date.now() });
          }}
        />
      )}
      {panel?.kind === "details" && <DetailsDialog onClose={() => setPanel(null)} />}
    </div>
  );
}
