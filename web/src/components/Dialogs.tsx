import { useEffect } from "react";
import { Markdown } from "../md";
import type { Item } from "../types";

const VERB: Record<string, string> = { Bash: "Chạy lệnh", Write: "Tạo/ghi file", Edit: "Sửa file", MultiEdit: "Sửa file", NotebookEdit: "Sửa notebook" };

/** Hộp xin phép (agent dùng tool) hoặc duyệt kế hoạch (agent chế độ plan). */
export function AskDialog({ item, onAnswer }: { item: Extract<Item, { kind: "permission" | "plan" }>; onAnswer: (v: string) => void }) {
  const opts =
    item.kind === "permission"
      ? [
          { v: "once", label: "Cho phép", hint: "chỉ lần này", main: true },
          { v: "always", label: `Luôn cho phép ${item.tool}`, hint: "trong phiên này" },
          { v: "rule", label: item.rule && item.rule !== item.tool ? `Luôn cho phép ${item.rule}` : `Luôn cho phép ${item.tool} (mọi phiên)`, hint: "lưu vào luật allow" },
          { v: "deny", label: "Từ chối", hint: "bảo Claude làm cách khác", danger: true },
        ]
      : [
          { v: "edit", label: "Làm theo, tự sửa file", hint: "chạy lệnh vẫn hỏi", main: true },
          { v: "ask", label: "Làm theo, hỏi trước mỗi lần sửa", hint: "" },
          { v: "no", label: "Chưa, lập kế hoạch tiếp", hint: "gõ góp ý ở câu sau", danger: true },
        ];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const n = Number(e.key);
      if (n >= 1 && n <= opts.length) {
        e.preventDefault();
        onAnswer(opts[n - 1]!.v);
      } else if (e.key === "Escape") {
        e.preventDefault();
        onAnswer(item.kind === "permission" ? "deny" : "no");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className="modal-scrim" role="dialog" aria-modal="true" aria-labelledby="ask-title">
      <div className="modal">
        {item.kind === "permission" ? (
          <>
            <div className="modal-kicker">Claude xin phép</div>
            <h2 id="ask-title">{VERB[item.tool] ?? item.tool}</h2>
            <code className="ask-target">{item.title}</code>
            {item.preview.length > 0 && (
              <pre className="preview">
                {item.preview.map((l, i) => (
                  <div key={i} className={l.startsWith("+ ") ? "add" : l.startsWith("- ") ? "del" : l.startsWith("$ ") ? "cmd" : "ctx"}>
                    {l}
                  </div>
                ))}
              </pre>
            )}
          </>
        ) : (
          <>
            <div className="modal-kicker">Agent · chế độ lập kế hoạch</div>
            <h2 id="ask-title">Kế hoạch đề xuất</h2>
            <div className="plan-body">
              <Markdown text={item.plan || "(trống)"} />
            </div>
          </>
        )}
        <div className="modal-actions">
          {opts.map((o, i) => (
            <button key={o.v} className={"opt" + (o.main ? " primary" : "") + (o.danger ? " danger" : "")} onClick={() => onAnswer(o.v)} autoFocus={o.main}>
              <span className="kbd">{i + 1}</span>
              <span className="opt-label">{o.label}</span>
              {o.hint && <span className="opt-hint">{o.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
