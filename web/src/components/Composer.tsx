import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { api } from "../conn";
import type { Command, State } from "../types";

interface Sug {
  value: string;
  label: string;
  desc: string;
}

export interface Attach {
  id: number;
  name: string;
  url: string;
  path?: string;
  error?: string;
}
export interface Queued {
  id: number;
  text: string;
  images: string[];
}

const IMG_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
let attachSeq = 0;

/**
 * Ô nhập: Enter gửi, Shift+Enter xuống dòng, gợi ý lệnh / và file @, dán/kéo ảnh, nút Dừng khi đang chạy.
 * Gửi khi đang chạy: tin được xếp hàng (App gửi khi lượt xong).
 */
export function Composer(p: {
  running: boolean;
  disabled: boolean;
  commands: Command[];
  onSend: (t: string, images: string[]) => void;
  onStop: () => void;
  state: State | null;
  onUpload: (name: string, mime: string, data: string) => Promise<string>;
  queue: Queued[];
  onUnqueue: (id: number) => void;
  prefill?: { text: string; n: number };
}) {
  const [text, setText] = useState("");
  const [atts, setAtts] = useState<Attach[]>([]);
  const [drag, setDrag] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.prefill) {
      setText(p.prefill.text);
      requestAnimationFrame(() => ta.current?.focus());
    }
  }, [p.prefill]);

  const addFiles = (files: File[]) => {
    for (const f of files) {
      if (!IMG_TYPES.includes(f.type)) continue;
      const id = ++attachSeq;
      const r = new FileReader();
      r.onload = () => {
        const url = String(r.result);
        if (f.size > 10 * 1024 * 1024) {
          setAtts((a) => [...a, { id, name: f.name, url, error: "lớn hơn 10 MB" }]);
          return;
        }
        setAtts((a) => [...a, { id, name: f.name || "anh.png", url }]);
        p.onUpload(f.name || "anh.png", f.type, url.slice(url.indexOf(",") + 1))
          .then((path) => setAtts((a) => a.map((x) => (x.id === id ? { ...x, path } : x))))
          .catch((e: Error) => setAtts((a) => a.map((x) => (x.id === id ? { ...x, error: e.message } : x))));
      };
      r.readAsDataURL(f);
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files].filter((f) => IMG_TYPES.includes(f.type));
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    setDrag(false);
    const files = [...e.dataTransfer.files].filter((f) => IMG_TYPES.includes(f.type));
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  };
  const uploading = atts.some((a) => !a.path && !a.error);
  const [sugs, setSugs] = useState<Sug[]>([]);
  const [sel, setSel] = useState(0);
  const [hist] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("aic-history") ?? "[]");
    } catch {
      return [];
    }
  });
  const hpos = useRef(-1);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileReq = useRef(0);

  // tự giãn chiều cao
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 260) + "px";
  }, [text]);
  useEffect(() => {
    if (!p.running) ta.current?.focus();
  }, [p.running]);

  const compute = (v: string, caret: number) => {
    const before = v.slice(0, caret);
    const at = before.match(/(^|\s)@([^\s]*)$/);
    if (at) {
      const q = at[2]!;
      const head = before.slice(0, before.length - q.length - 1);
      const id = ++fileReq.current;
      api<string[]>(`/api/files?q=${encodeURIComponent(q)}`)
        .then((files) => {
          if (id !== fileReq.current) return;
          setSugs(files.map((f) => ({ value: `${head}@${f}${f.endsWith("/") ? "" : " "}${v.slice(caret)}`, label: "@" + f, desc: f.endsWith("/") ? "thư mục" : "" })));
          setSel(0);
        })
        .catch(() => setSugs([]));
      return;
    }
    fileReq.current++;
    if (v.startsWith("/") && !v.includes(" ") && !v.includes("\n")) {
      const q = v.toLowerCase();
      const list = p.commands
        .filter((c) => c.name.toLowerCase().startsWith(q) || (q.length > 2 && c.name.toLowerCase().includes(q.slice(1))))
        .slice(0, 40)
        .map((c) => ({ value: c.name + (c.args ? " " : ""), label: c.name + (c.args ? " " + c.args : ""), desc: c.desc }));
      setSugs(list);
      setSel(0);
      return;
    }
    setSugs([]);
  };

  const submit = () => {
    const imgs = atts.filter((a) => a.path).map((a) => a.path!);
    const t = text.trim() || (imgs.length ? "Xem ảnh đính kèm." : "");
    if (!t || p.disabled || uploading) return;
    p.onSend(t, imgs);
    setAtts([]);
    if (hist[0] !== t) {
      hist.unshift(t);
      localStorage.setItem("aic-history", JSON.stringify(hist.slice(0, 200)));
    }
    hpos.current = -1;
    setText("");
    setSugs([]);
  };

  const accept = (s: Sug) => {
    setText(s.value);
    setSugs([]);
    requestAnimationFrame(() => {
      const el = ta.current;
      if (el) {
        el.focus();
        el.selectionStart = el.selectionEnd = s.value.length;
      }
      compute(s.value, s.value.length);
    });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (sugs.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSel((i) => (i + 1) % sugs.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSel((i) => (i - 1 + sugs.length) % sugs.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        const s = sugs[sel];
        // lệnh đã gõ đủ (không cần tham số): Enter gửi luôn
        if (e.key === "Enter" && s && s.value.trim() === text.trim()) {
          e.preventDefault();
          submit();
          return;
        }
        if (s) {
          e.preventDefault();
          accept(s);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSugs([]);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === "Escape" && p.running) {
      e.preventDefault();
      p.onStop();
      return;
    }
    // ↑ ↓ ở ô trống/một dòng: lịch sử câu đã gõ
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !text.includes("\n")) {
      const next = e.key === "ArrowUp" ? Math.min(hist.length - 1, hpos.current + 1) : Math.max(-1, hpos.current - 1);
      if (next === hpos.current || (e.key === "ArrowUp" && text && hpos.current === -1)) return;
      e.preventDefault();
      hpos.current = next;
      setText(next < 0 ? "" : hist[next]!);
    }
  };

  const placeholder = p.disabled
    ? "Đang kết nối tới aic…"
    : p.running
      ? "Đang trả lời… gõ tiếp để xếp hàng · Esc để dừng"
      : p.state?.mode === "agent"
        ? "Giao việc cho agent · / lệnh · @ file"
        : p.state?.mode === "orchestrator"
          ? "Nhiệm vụ cho orchestrator · / lệnh · @ file"
          : "Hỏi gì đó · / lệnh · @ file · ! shell";

  return (
    <div className="composer-wrap">
      {p.queue.length > 0 && (
        <ul className="queue" aria-label="Tin đang chờ gửi">
          {p.queue.map((q, i) => (
            <li key={q.id}>
              <span className="muted small">{i === 0 ? "gửi tiếp theo" : `chờ ${i + 1}`}</span>
              <span className="q-text">
                {q.text}
                {q.images.length ? ` · ${q.images.length} ảnh` : ""}
              </span>
              <button className="x" onClick={() => p.onUnqueue(q.id)} title="Bỏ khỏi hàng chờ" aria-label="Bỏ khỏi hàng chờ">
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div
        className={"composer" + (drag ? " drag" : "")}
        onDragOver={(e) => {
          if ([...e.dataTransfer.items].some((i) => i.kind === "file")) {
            e.preventDefault();
            setDrag(true);
          }
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        {drag && <div className="drop-hint">Thả ảnh vào đây</div>}
        {atts.length > 0 && (
          <div className="atts">
            {atts.map((a) => (
              <div key={a.id} className={"att" + (a.error ? " bad" : a.path ? "" : " up")} title={a.error ? `${a.name}: ${a.error}` : a.name}>
                <img src={a.url} alt={a.name} />
                {!a.path && !a.error && <span className="spin" aria-hidden />}
                {a.error && <span className="att-err">!</span>}
                <button className="x" onClick={() => setAtts((l) => l.filter((x) => x.id !== a.id))} aria-label="Bỏ ảnh">
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {sugs.length > 0 && (
          <ul className="sugs" role="listbox">
            {sugs.map((s, i) => (
              <li
                key={s.label + i}
                role="option"
                aria-selected={i === sel}
                className={i === sel ? "on" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(s);
                }}
                onMouseEnter={() => setSel(i)}
              >
                <span className="sug-label">{s.label}</span>
                <span className="sug-desc">{s.desc}</span>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder}
          disabled={p.disabled}
          onChange={(e) => {
            setText(e.target.value);
            compute(e.target.value, e.target.selectionStart ?? e.target.value.length);
          }}
          onKeyDown={onKey}
          onPaste={onPaste}
          onBlur={() => setTimeout(() => setSugs([]), 150)}
          aria-label="Nhập câu hỏi"
        />
        <div className="composer-actions">
          <button className="icon-btn attach" onClick={() => fileIn.current?.click()} title="Đính kèm ảnh (hoặc dán / kéo thả)" aria-label="Đính kèm ảnh" disabled={p.disabled}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 01-7.8-7.8l8.6-8.6a3.7 3.7 0 015.2 5.2l-8.6 8.6a1.8 1.8 0 01-2.6-2.6l7.9-7.9" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
          <input
            ref={fileIn}
            type="file"
            accept={IMG_TYPES.join(",")}
            multiple
            hidden
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <span className="muted small hint">Enter gửi · Shift+Enter xuống dòng{uploading ? " · đang tải ảnh…" : ""}</span>
          {p.running && (
            <button className="stop" onClick={p.onStop} title="Dừng (Esc)">
              <span className="sq" /> Dừng
            </button>
          )}
          {(!p.running || text.trim() || atts.length > 0) && (
            <button
              className="send"
              onClick={submit}
              disabled={(!text.trim() && !atts.some((a) => a.path)) || p.disabled || uploading}
              title={p.running ? "Xếp hàng, gửi khi lượt xong" : "Gửi (Enter)"}
            >
              ↑
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
