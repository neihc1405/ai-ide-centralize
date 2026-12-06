import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../conn";
import type { Command, State } from "../types";

interface Sug {
  value: string;
  label: string;
  desc: string;
}

/** Ô nhập: Enter gửi, Shift+Enter xuống dòng, gợi ý lệnh / và file @, nút Dừng khi đang chạy. */
export function Composer(p: { running: boolean; disabled: boolean; commands: Command[]; onSend: (t: string) => void; onStop: () => void; state: State | null }) {
  const [text, setText] = useState("");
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
    const t = text.trim();
    if (!t || p.disabled) return;
    if (p.running && !t.startsWith("/")) return;
    p.onSend(t);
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
      ? "Đang trả lời… (Esc để dừng)"
      : p.state?.mode === "agent"
        ? "Giao việc cho agent · / lệnh · @ file"
        : p.state?.mode === "orchestrator"
          ? "Nhiệm vụ cho orchestrator · / lệnh · @ file"
          : "Hỏi gì đó · / lệnh · @ file · ! shell";

  return (
    <div className="composer-wrap">
      <div className="composer">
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
          onBlur={() => setTimeout(() => setSugs([]), 150)}
          aria-label="Nhập câu hỏi"
        />
        <div className="composer-actions">
          <span className="muted small hint">Enter gửi · Shift+Enter xuống dòng</span>
          {p.running ? (
            <button className="stop" onClick={p.onStop} title="Dừng (Esc)">
              <span className="sq" /> Dừng
            </button>
          ) : (
            <button className="send" onClick={submit} disabled={!text.trim() || p.disabled} title="Gửi (Enter)">
              ↑
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
