import type { ModelRef } from "./providers/registry.js";
import type { ChatMessage, Usage } from "./providers/types.js";

/**
 * Sổ nhiệm vụ (task ledger): trạng thái có cấu trúc của cuộc trò chuyện, dùng chung cho mọi model.
 *
 * Vì sao: tóm tắt tự do giữ được "sự kiện" nhưng hay đánh rơi quy tắc, ràng buộc và quyết định ngầm,
 * nên model nhận bàn giao làm sai ý người dùng. Sổ này:
 *  - chép NGUYÊN VĂN ràng buộc của người dùng (bắt được bằng heuristic, không tốn token; model nhỏ chỉ được
 *    đề xuất câu trích, câu trích phải có thật trong tin nhắn của người dùng),
 *  - ghi quyết định đã chốt kèm lý do, sự kiện, tên gọi, file/code, việc còn mở, giả định của executor,
 *  - chỉ cập nhật kiểu thêm/sửa (không viết lại toàn bộ), nên không bị "tóm tắt chồng tóm tắt".
 */

export interface Constraint {
  id: string;
  /** Nguyên văn câu của người dùng. */
  text: string;
  /** Vị trí tin nhắn trong history. */
  from?: number;
  /** Người dùng tự ghim bằng /ledger pin. */
  pinned?: boolean;
}

export interface Ledger {
  /** Yêu cầu đầu tiên của người dùng (nguyên văn, cắt ngắn). */
  firstRequest?: string;
  goal?: string;
  constraints: Constraint[];
  decisions: { text: string; why?: string }[];
  facts: string[];
  glossary: string[];
  artifacts: { name: string; note?: string }[];
  open: string[];
  /** Giả định/khác kế hoạch mà executor tự quyết. */
  assumptions: string[];
  /** Đã xử lý history[0..upto) bằng model nhỏ. */
  upto: number;
  /** Đã quét heuristic history[0..scanned). */
  scanned: number;
}

export const emptyLedger = (): Ledger => ({
  constraints: [], decisions: [], facts: [], glossary: [], artifacts: [], open: [], assumptions: [], upto: 0, scanned: 0,
});

/** Câu có dạng ràng buộc/sở thích: phải, không được, luôn, đừng, chỉ dùng, từ giờ… */
const RULE_RE =
  /(phải|bắt buộc|không được|đừng|chớ|luôn luôn|luôn|chỉ (dùng|được|trả lời|viết)|tránh|cấm|tuyệt đối|nhớ là|từ giờ|từ nay|quy ước|quy tắc|ràng buộc|đã chốt|chốt dùng|ưu tiên|thay vì|bằng tiếng|định dạng|\bmust\b|\bnever\b|\balways\b|don'?t|do not|only use|\bprefer\b|\bavoid\b)/i;

/** Tách câu (giữ nguyên văn). */
function sentences(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, " ") // bỏ code
    .split(/(?<=[.!?。])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8 && s.length <= 400);
}

const norm = (s: string) => s.toLowerCase().normalize("NFC").replace(/\s+/g, " ").trim();

function addConstraint(l: Ledger, text: string, from?: number, pinned = false): boolean {
  const t = text.trim().replace(/\s+/g, " ").slice(0, 300);
  if (!t) return false;
  const n = norm(t);
  if (l.constraints.some((c) => norm(c.text) === n || norm(c.text).includes(n) || n.includes(norm(c.text)))) return false;
  const next = l.constraints.reduce((m, c) => Math.max(m, Number(c.id.slice(1)) || 0), 0) + 1;
  l.constraints.push({ id: `C${next}`, text: t, from, pinned: pinned || undefined });
  if (l.constraints.length > 20) {
    // bỏ ràng buộc cũ nhất không ghim
    const i = l.constraints.findIndex((c) => !c.pinned);
    if (i >= 0) l.constraints.splice(i, 1);
  }
  return true;
}

/** Heuristic, không tốn token: bắt câu ràng buộc trong tin nhắn mới của người dùng. */
export function scanConstraints(l: Ledger, history: ChatMessage[]): number {
  let added = 0;
  for (let i = l.scanned; i < history.length; i++) {
    const m = history[i]!;
    if (m.role !== "user") continue;
    if (!l.firstRequest && !m.content.startsWith("Tóm tắt")) l.firstRequest = m.content.slice(0, 1500);
    // bỏ phần file đính kèm / kết quả lệnh (không phải lời người dùng)
    const own = m.content
      .replace(/\n\nFile đính kèm:[\s\S]*$/, "")
      .replace(/<(file|directory)[\s\S]*?<\/(file|directory)>/g, " ")
      .replace(/^Kết quả lệnh tôi vừa chạy:[\s\S]*?\n\n/, "");
    for (const s of sentences(own)) if (RULE_RE.test(s) && addConstraint(l, s, i)) added++;
  }
  l.scanned = history.length;
  return added;
}

/** Ghim tay một ràng buộc. */
export const pinConstraint = (l: Ledger, text: string) => addConstraint(l, text, undefined, true);

/** Bỏ một mục theo id (C3) hoặc theo chữ. */
export function dropEntry(l: Ledger, key: string): boolean {
  const k = key.trim();
  const before = l.constraints.length + l.decisions.length + l.facts.length;
  l.constraints = l.constraints.filter((c) => c.id.toLowerCase() !== k.toLowerCase() && !(k.length > 3 && norm(c.text).includes(norm(k))));
  if (k.length > 3) {
    l.decisions = l.decisions.filter((d) => !norm(d.text).includes(norm(k)));
    l.facts = l.facts.filter((f) => !norm(f).includes(norm(k)));
  }
  return l.constraints.length + l.decisions.length + l.facts.length < before;
}

/** Thêm giả định của executor (từ khối <aic-notes>). */
export function addAssumptions(l: Ledger, notes: string[]): void {
  for (const n of notes) {
    const t = n.trim().slice(0, 200);
    if (t && !l.assumptions.some((a) => norm(a) === norm(t))) l.assumptions.push(t);
  }
  if (l.assumptions.length > 8) l.assumptions.splice(0, l.assumptions.length - 8);
}

/** Ghi file đã sửa (từ agent) vào artifacts. */
export function addArtifact(l: Ledger, name: string, note?: string): void {
  const a = l.artifacts.find((x) => x.name === name);
  if (a) a.note = note ?? a.note;
  else l.artifacts.push({ name, note });
  if (l.artifacts.length > 15) l.artifacts.shift();
}

export const isEmptyLedger = (l?: Ledger) =>
  !l || (!l.constraints.length && !l.decisions.length && !l.facts.length && !l.artifacts.length && !l.open.length && !l.goal);

/** Khối <aic-notes>…</aic-notes> executor để lại: tách ra khỏi câu trả lời. */
export function splitNotes(text: string): { text: string; notes: string[] } {
  const notes: string[] = [];
  const clean = text.replace(/<aic-notes>([\s\S]*?)(<\/aic-notes>|$)/gi, (_m, body: string) => {
    for (const l of body.split("\n")) {
      const t = l.replace(/^[-*•\s]+/, "").trim();
      if (t && !/^(giả định|khác kế hoạch)\s*:\s*(không|không có|none)?\.?$/i.test(t)) notes.push(t);
    }
    return "";
  });
  return { text: clean.trim(), notes };
}

/** Các khối code gần nhất của trợ lý (nguyên văn), để bàn giao không mất code. */
export function latestCode(history: ChatMessage[], maxBlocks = 2, maxChars = 3000): string[] {
  const blocks: string[] = [];
  for (let i = history.length - 1; i >= 0 && blocks.length < maxBlocks; i--) {
    const m = history[i]!;
    if (m.role !== "assistant") continue;
    const found = [...m.content.matchAll(/```[^\n]*\n[\s\S]*?```/g)].map((x) => x[0]);
    for (let j = found.length - 1; j >= 0 && blocks.length < maxBlocks; j--)
      blocks.push(found[j]!.length > maxChars ? found[j]!.slice(0, maxChars) + "\n…```" : found[j]!);
  }
  return blocks.reverse();
}

/** Danh sách ràng buộc cho người duyệt: kiểm từng cái. */
export function constraintList(l?: Ledger): string {
  if (!l?.constraints.length) return "";
  return l.constraints.map((c) => `[${c.id}] "${c.text}"`).join("\n");
}

/**
 * Gói bàn giao (cùng định dạng cho claude và agy): yêu cầu gốc nguyên văn, ràng buộc nguyên văn,
 * quyết định, sự kiện, tên gọi, file/code, việc còn mở, và (tuỳ chọn) code gần nhất nguyên văn.
 */
export function renderPacket(l: Ledger | undefined, opts: { code?: string[]; from?: string } = {}): string {
  if (!l || (isEmptyLedger(l) && !opts.code?.length)) return "";
  const parts: string[] = ["## Bàn giao ngữ cảnh (aic duy trì; ưu tiên hơn trí nhớ của bạn về cuộc trò chuyện)"];
  if (opts.from) parts.push(`Các lượt trước do ${opts.from} trả lời; bạn tiếp nối như chính mình đã tham gia.`);
  if (l.firstRequest) parts.push(`Yêu cầu ban đầu của người dùng (nguyên văn):\n> ${l.firstRequest.replace(/\n/g, "\n> ").slice(0, 1200)}`);
  if (l.goal) parts.push(`Mục tiêu hiện tại: ${l.goal}`);
  if (l.constraints.length)
    parts.push(
      "Ràng buộc của người dùng (NGUYÊN VĂN, bắt buộc tuân thủ trong mọi câu trả lời, trừ khi người dùng đổi ý):\n" +
        l.constraints.map((c) => `- [${c.id}] "${c.text}"`).join("\n"),
    );
  if (l.decisions.length)
    parts.push("Đã chốt (không đề xuất lại phương án khác trừ khi được hỏi):\n" + l.decisions.map((d) => `- ${d.text}${d.why ? ` (vì ${d.why})` : ""}`).join("\n"));
  if (l.facts.length) parts.push("Thông tin đã xác lập:\n" + l.facts.map((f) => `- ${f}`).join("\n"));
  if (l.glossary.length) parts.push("Tên gọi / thuật ngữ đang dùng:\n" + l.glossary.map((g) => `- ${g}`).join("\n"));
  if (l.artifacts.length) parts.push("File / code / lệnh liên quan:\n" + l.artifacts.map((a) => `- ${a.name}${a.note ? `: ${a.note}` : ""}`).join("\n"));
  if (l.assumptions.length) parts.push("Giả định đã dùng ở các lượt trước:\n" + l.assumptions.map((a) => `- ${a}`).join("\n"));
  if (l.open.length) parts.push("Còn mở / bước tiếp theo:\n" + l.open.map((o) => `- ${o}`).join("\n"));
  if (opts.code?.length) parts.push("Code gần nhất (nguyên văn):\n" + opts.code.join("\n\n"));
  return parts.join("\n\n");
}

/** Hiện cho người dùng (/ledger). */
export function ledgerMarkdown(l?: Ledger): string {
  if (!l || isEmptyLedger(l)) return "_Sổ nhiệm vụ đang trống._ Ràng buộc kiểu \"phải…\", \"không được…\", \"luôn…\" sẽ tự được ghi lại; hoặc `/ledger pin <câu>`.";
  const sec = (t: string, xs: string[]) => (xs.length ? `**${t}**\n${xs.map((x) => `- ${x}`).join("\n")}\n` : "");
  return [
    l.goal ? `**Mục tiêu:** ${l.goal}\n` : "",
    sec("Ràng buộc (nguyên văn)", l.constraints.map((c) => `\`${c.id}\` ${c.text}${c.pinned ? " 📌" : ""}`)),
    sec("Đã chốt", l.decisions.map((d) => d.text + (d.why ? ` _(vì ${d.why})_` : ""))),
    sec("Thông tin", l.facts),
    sec("Tên gọi", l.glossary),
    sec("File / code", l.artifacts.map((a) => `\`${a.name}\`${a.note ? ` ${a.note}` : ""}`)),
    sec("Giả định của executor", l.assumptions),
    sec("Còn mở", l.open),
  ].filter(Boolean).join("\n");
}

const UPDATE_SYSTEM = `Bạn cập nhật SỔ NHIỆM VỤ của một cuộc trò chuyện lập trình để model khác tiếp nhận không hiểu sai.
Bạn nhận sổ hiện tại và các tin nhắn MỚI. Chỉ trả về PHẦN THAY ĐỔI, dạng một JSON duy nhất, không markdown:
{"goal": "mục tiêu hiện tại (chỉ khi đổi)", "constraints": ["câu TRÍCH NGUYÊN VĂN từ tin của người dùng là quy tắc/ràng buộc/sở thích mà sổ chưa có"],
 "decisions": [{"text": "điều đã chốt", "why": "lý do ngắn"}], "facts": ["thông tin đã xác lập: môi trường, phiên bản, số liệu"],
 "glossary": ["tên gọi = nghĩa"], "artifacts": [{"name": "file/hàm/lệnh/URL", "note": "vai trò"}],
 "open": ["toàn bộ danh sách việc còn mở / bước tiếp theo hiện tại"], "drop": ["id ràng buộc (C2) hoặc nội dung đã bị người dùng huỷ/đổi"]}
Quy tắc: constraints phải là câu chép NGUYÊN VĂN, không diễn giải. Không lặp mục đã có. Bỏ khoá nếu không có gì mới. Mỗi mục ≤ 25 từ.`;

/** Cập nhật sổ bằng model nhỏ: chỉ thêm/sửa, ràng buộc phải trích đúng nguyên văn. */
export async function updateLedger(
  l: Ledger,
  history: ChatMessage[],
  ref: ModelRef,
  onUsage?: (u: Usage, ms: number) => void,
): Promise<boolean> {
  const fresh = history.slice(l.upto);
  if (!fresh.length) return false;
  const t0 = Date.now();
  // Bỏ nội dung file đính kèm (không phải lời người dùng, rất dài), cắt bớt câu trả lời dài: đỡ token cho model nhỏ.
  const lean = (m: ChatMessage) => {
    let c = m.content.replace(/\n\nFile đính kèm:\n[\s\S]*$/, (x) => {
      const paths = [...x.matchAll(/<(?:file|directory) path="([^"]+)"/g)].map((y) => y[1]);
      return `\n[đính kèm: ${paths.join(", ")}]`;
    });
    const max = m.role === "user" ? 4000 : 2500;
    if (c.length > max) c = c.slice(0, max) + "…";
    return `${m.role === "user" ? "Người dùng" : "Trợ lý"}: ${c}`;
  };
  const text = fresh.map(lean).join("\n\n");
  const res = await ref.provider.chat({
    model: ref.model,
    system: UPDATE_SYSTEM,
    effort: "low",
    messages: [{ role: "user", content: `Sổ hiện tại:\n${JSON.stringify({ ...l, upto: undefined, scanned: undefined })}\n\nTin nhắn mới:\n${text}` }],
  });
  onUsage?.(res.usage, Date.now() - t0);
  const t = res.text;
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return false;
  let d: any;
  try {
    d = JSON.parse(t.slice(a, b + 1));
  } catch {
    return false;
  }
  const userText = norm(history.filter((m) => m.role === "user").map((m) => m.content).join("\n"));
  const strs = (x: any) => (Array.isArray(x) ? x.map((v) => String(typeof v === "object" ? (v.text ?? v.name ?? "") : v)).filter(Boolean) : []);
  if (typeof d.goal === "string" && d.goal.trim()) l.goal = d.goal.trim().slice(0, 300);
  for (const c of strs(d.constraints)) {
    const q = c.replace(/^["“'«]|["”'»]$/g, "");
    if (userText.includes(norm(q))) addConstraint(l, q); // chỉ nhận câu trích có thật
  }
  for (const x of strs(d.drop)) dropEntry(l, x);
  if (Array.isArray(d.decisions))
    for (const x of d.decisions) {
      const text = String(x?.text ?? x ?? "").trim();
      if (text && !l.decisions.some((y) => norm(y.text) === norm(text))) l.decisions.push({ text: text.slice(0, 200), why: x?.why ? String(x.why).slice(0, 150) : undefined });
    }
  for (const f of strs(d.facts)) if (!l.facts.some((y) => norm(y) === norm(f))) l.facts.push(f.slice(0, 200));
  for (const g of strs(d.glossary)) if (!l.glossary.some((y) => norm(y) === norm(g))) l.glossary.push(g.slice(0, 120));
  if (Array.isArray(d.artifacts)) for (const x of d.artifacts) if (x?.name) addArtifact(l, String(x.name).slice(0, 120), x.note ? String(x.note).slice(0, 120) : undefined);
  if (Array.isArray(d.open)) l.open = strs(d.open).slice(0, 8).map((x) => x.slice(0, 200));
  l.decisions = l.decisions.slice(-12);
  l.facts = l.facts.slice(-12);
  l.glossary = l.glossary.slice(-10);
  l.upto = history.length;
  return true;
}
