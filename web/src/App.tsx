import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Conn } from "./conn";
import { applyEvent, newRun, pendingAsk } from "./run";
import type { Command, EngineEvent, Msg, Run, SessionInfo, State, SysCard } from "./types";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Thread } from "./components/Thread";
import { Composer } from "./components/Composer";
import { AskDialog } from "./components/Dialogs";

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

  // ───── sự kiện: gom theo khung hình để chữ stream mượt ─────
  const queue = useRef<EngineEvent[]>([]);
  const frame = useRef(0);
  const flush = useCallback(() => {
    frame.current = 0;
    const evs = queue.current;
    queue.current = [];
    let r = runRef.current;
    for (const ev of evs) {
      if (ev.type === "turn-start") r = newRun(ev, msgsRef.current.length);
      else if (r) r = applyEvent(r, ev);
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

  const send = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      if (t.startsWith("/") || t.startsWith("!")) setCards((cs) => [...cs, { id: ++cardSeq.current, after: msgsRef.current.length, text: "", ok: true, cmd: t }]);
      if (t === "/clear" || t === "/new") setCards([]);
      conn.send({ type: "send", text: t });
      if (t.startsWith("/")) setTimeout(loadCommands, 500);
    },
    [conn, loadCommands],
  );
  const setCfg = useCallback((key: string, value: string, role?: string) => conn.send({ type: "set", key, value, role }), [conn]);

  const ask = pendingAsk(run);
  const running = Boolean(state?.running || (run && !run.done));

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
        <TopBar state={state} models={models} status={status} onToggleSidebar={() => setSidebar((v) => !v)} setCfg={setCfg} onReloadModels={loadModels} />
        <Thread messages={messages} sessionId={sessionId} run={run} attached={attached} cards={cards} state={state} onAnswer={(id, v) => conn.send({ type: "answer", id, value: v })} onSend={send} />
        <Composer running={running} disabled={status !== "open"} commands={commands} onSend={send} onStop={() => conn.send({ type: "abort" })} state={state} />
      </main>
      {ask && <AskDialog item={ask} onAnswer={(v) => conn.send({ type: "answer", id: ask.id, value: v })} />}
    </div>
  );
}
