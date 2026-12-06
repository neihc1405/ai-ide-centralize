/** Kết nối WebSocket tới server aic web, tự nối lại khi rớt. */
export class Conn {
  private ws?: WebSocket;
  private retry = 0;
  private seq = 0;
  private closedByUser = false;
  onMessage?: (m: any) => void;
  /** Yêu cầu đang chờ trả lời (theo reqId): server trả "data" hoặc "result". */
  private waiters = new Map<number, { ok: (v: any) => void; err: (e: Error) => void }>();
  onStatus?: (s: "connecting" | "open" | "closed") => void;

  connect(): void {
    this.onStatus?.("connecting");
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onStatus?.("open");
    };
    ws.onmessage = (e) => {
      let m: any;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      const w = m.reqId !== undefined ? this.waiters.get(m.reqId) : undefined;
      if (w && (m.type === "data" || m.type === "result")) {
        this.waiters.delete(m.reqId);
        if (m.type === "data") w.ok(m.data);
        else if (m.ok) w.ok(m.text);
        else w.err(new Error(m.text || "Lỗi"));
        return;
      }
      this.onMessage?.(m);
    };
    ws.onclose = () => {
      this.onStatus?.("closed");
      if (this.closedByUser) return;
      const wait = Math.min(8000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), wait);
    };
  }

  send(msg: Record<string, unknown>): number {
    const reqId = ++this.seq;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ ...msg, reqId }));
    return reqId;
  }

  /** Gửi và chờ trả lời (dữ liệu hoặc chữ). */
  request<T = any>(msg: Record<string, unknown>, timeoutMs = 120_000): Promise<T> {
    return new Promise<T>((ok, err) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return err(new Error("Mất kết nối tới aic"));
      const id = this.send(msg);
      this.waiters.set(id, { ok, err });
      setTimeout(() => {
        if (this.waiters.delete(id)) err(new Error("Quá thời gian chờ"));
      }, timeoutMs);
    });
  }

  close(): void {
    this.closedByUser = true;
    this.ws?.close();
  }
}

export async function api<T>(path: string): Promise<T> {
  const r = await fetch(path, { credentials: "same-origin", cache: "no-store" });
  if (!r.ok) throw new Error(`${r.status}`);
  return (await r.json()) as T;
}
