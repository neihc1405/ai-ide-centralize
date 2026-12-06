import { Marked, type Tokens } from "marked";
import DOMPurify from "dompurify";
import { memo, useMemo, type MouseEvent } from "react";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    code({ text, lang }: Tokens.Code) {
      const l = (lang ?? "").trim().split(/\s+/)[0] ?? "";
      return (
        `<div class="code"><div class="code-head"><span>${esc(l || "code")}</span>` +
        `<button type="button" class="copy" data-copy="1">Sao chép</button></div>` +
        `<pre><code${l ? ` class="language-${esc(l)}"` : ""}>${esc(text)}</code></pre></div>`
      );
    },
    table(token: Tokens.Table) {
      // bọc bảng để cuộn ngang trên màn hẹp
      const head = token.header.map((c) => `<th${c.align ? ` style="text-align:${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</th>`).join("");
      const rows = token.rows
        .map((r) => `<tr>${r.map((c) => `<td${c.align ? ` style="text-align:${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</td>`).join("")}</tr>`)
        .join("");
      return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    },
    link({ href, title, tokens }: Tokens.Link) {
      const text = this.parser.parseInline(tokens);
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ""} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

/** Markdown → HTML an toàn (DOMPurify), khối code có nút sao chép. */
export function renderMd(text: string): string {
  // khối code chưa đóng khi đang stream: đóng tạm để hiện đúng
  const fences = (text.match(/^\s*```/gm) ?? []).length;
  const src = fences % 2 ? text + "\n```" : text;
  const html = marked.parse(src, { async: false }) as string;
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target", "data-copy"] });
}

export async function copyText(t: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

function onClick(e: MouseEvent<HTMLDivElement>) {
  const btn = (e.target as HTMLElement).closest("button[data-copy]") as HTMLButtonElement | null;
  if (!btn) return;
  const code = btn.closest(".code")?.querySelector("code")?.textContent ?? "";
  void copyText(code).then((ok) => {
    btn.textContent = ok ? "Đã chép ✓" : "Lỗi";
    setTimeout(() => (btn.textContent = "Sao chép"), 1400);
  });
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderMd(text), [text]);
  return <div className={"md " + (className ?? "")} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});
