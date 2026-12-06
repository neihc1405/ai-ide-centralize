/** Kết nối WebSocket tới server aic web, tự nối lại khi rớt. */
export class Conn {
  private ws?: WebSocket;
  private retry = 0;
  private seq = 0;
  private closedByUser = false;
  onMessage?: (m: any) => void;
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
      try {
        this.onMessage?.(JSON.parse(String(e.data)));
      } catch {
        /* bỏ */
      }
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
