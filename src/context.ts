import type { ModelRef } from "./providers/registry.js";
import type { ChatMessage } from "./providers/types.js";
import type { Session } from "./session.js";

/**
 * Chuyển model liền mạch: thay vì gửi lại cả hội thoại, model mới nhận
 *  - "tóm tắt chạy" (mục tiêu, quyết định, thông tin quan trọng, câu hỏi còn mở) của phần cũ, và
 *  - nguyên văn các tin gần nhất.
 * Tóm tắt chỉ tạo lại khi phần chưa được tóm tắt đủ dài, bằng model rẻ, chạy nền sau mỗi lượt.
 */

/** Hội thoại ngắn hơn mức này thì gửi nguyên văn. */
const FULL_CHARS = 24_000;
/** Giữ nguyên văn ít nhất chừng này tin cuối. */
const KEEP_RECENT = 6;
/** Phần chưa tóm tắt dài hơn mức này thì tóm tắt lại. */
const RESUMMARIZE_CHARS = 8_000;
/** Ngân sách cho phần nguyên văn gần nhất khi đã có tóm tắt. */
const RECENT_BUDGET = 20_000;

const size = (ms: ChatMessage[]) => ms.reduce((a, m) => a + m.content.length, 0);

export const HANDOFF_NOTE =
  "Bạn đang tiếp nối một cuộc trò chuyện mà model khác đã trả lời ở các lượt trước. " +
  "Tiếp tục tự nhiên như chính bạn đã tham gia: không giới thiệu lại, không nhắc lại những gì đã nói, giữ nguyên các quyết định trước đó trừ khi người dùng đổi ý.";

export interface Handoff {
  messages: ChatMessage[];
  /** Có dùng tóm tắt thay cho phần cũ không. */
  summarized: boolean;
  /** Số tin gửi nguyên văn. */
  recent: number;
  /** Ước lượng token (~4 ký tự/token). */
  tokens: number;
}

/** Ngữ cảnh gửi cho model: nguyên văn nếu ngắn, không thì tóm tắt + các tin gần nhất. */
export function buildHandoff(s: Session, history: ChatMessage[]): Handoff {
  const total = size(history);
  if (total <= FULL_CHARS || !s.summary) {
    let recent = history;
    // chưa có tóm tắt mà quá dài: chỉ giữ phần cuối vừa ngân sách
    while (size(recent) > FULL_CHARS * 2 && recent.length > 2) recent = recent.slice(2);
    return { messages: recent, summarized: false, recent: recent.length, tokens: Math.ceil(size(recent) / 4) };
  }
  let recent = history.slice(Math.min(s.summary.upto, history.length));
  while (size(recent) > RECENT_BUDGET && recent.length > 2) recent = recent.slice(1);
  const messages: ChatMessage[] = [
    { role: "user", content: `Tóm tắt phần trước của cuộc trò chuyện (do aic tự tạo):\n${s.summary.text}` },
    { role: "assistant", content: "Đã nắm ngữ cảnh, tiếp tục." },
    ...recent,
  ];
  return { messages, summarized: true, recent: recent.length, tokens: Math.ceil(size(messages) / 4) };
}

/** Ngữ cảnh dạng chữ (cho orchestrator / agent). */
export function handoffText(h: Handoff, maxChars = 16_000): string {
  if (!h.messages.length) return "";
  let t = h.messages.map((m) => `${m.role === "user" ? "Người dùng" : "Trợ lý"}: ${m.content}`).join("\n\n");
  if (t.length > maxChars) t = "…" + t.slice(-maxChars);
  return t;
}

/** Có nên tóm tắt lại không (chỉ khi hội thoại dài và phần mới chưa tóm tắt đủ nhiều). */
export function needsSummary(s: Session, history: ChatMessage[]): boolean {
  if (size(history) <= FULL_CHARS) return false;
  const upto = s.summary?.upto ?? 0;
  const target = history.length - KEEP_RECENT;
  return target > upto && size(history.slice(upto, target)) > RESUMMARIZE_CHARS;
}

const SUMMARY_SYSTEM =
  "Bạn duy trì bản TÓM TẮT CHẠY của một cuộc trò chuyện lập trình để model khác tiếp tục được ngay. " +
  "Cập nhật bản tóm tắt cũ với các tin mới. Giữ các mục (bỏ mục trống):\n" +
  "## Mục tiêu\n## Quyết định đã chốt\n## Thông tin quan trọng (file, lệnh, code, số liệu)\n## Đang làm dở / câu hỏi còn mở\n" +
  "Tối đa ~300 từ, gạch đầu dòng ngắn, giữ nguyên tên file, lệnh, số liệu. Chỉ trả về bản tóm tắt.";

/** Tạo lại tóm tắt chạy bằng model rẻ. */
export async function updateSummary(s: Session, history: ChatMessage[], ref: ModelRef): Promise<void> {
  const upto = s.summary?.upto ?? 0;
  const target = history.length - KEEP_RECENT;
  if (target <= upto) return;
  const fresh = history
    .slice(upto, target)
    .map((m) => `${m.role === "user" ? "Người dùng" : "Trợ lý"}: ${m.content.length > 6000 ? m.content.slice(0, 6000) + "…" : m.content}`)
    .join("\n\n");
  const res = await ref.provider.chat({
    model: ref.model,
    system: SUMMARY_SYSTEM,
    messages: [{ role: "user", content: `Tóm tắt cũ:\n${s.summary?.text ?? "(chưa có)"}\n\nCác tin mới:\n${fresh}` }],
  });
  if (res.text.trim()) s.summary = { text: res.text.trim(), upto: target };
}
