import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

/**
 * WebSocket tối giản (RFC 6455) cho aic web: chỉ khung text, ping/pong, close. Không thêm phụ thuộc.
 * Đủ cho một trình duyệt trên cùng máy nói chuyện với server localhost.
 */
export class WsConn {
  private buf = Buffer.alloc(0);
  private frags: Buffer[] = [];
  closed = false;
  onMessage?: (text: string) => void;
  onClose?: () => void;

  constructor(private sock: Duplex) {
    sock.on("data", (d: Buffer) => this.feed(d));
    sock.on("close", () => this.finish());
    sock.on("error", () => this.finish());
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
  }

  send(text: string): void {
    if (this.closed) return;
    this.write(0x1, Buffer.from(text, "utf8"));
  }

  close(code = 1000): void {
    if (this.closed) return;
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code);
    this.write(0x8, b);
    this.sock.end();
    this.finish();
  }

  private write(op: number, payload: Buffer): void {
    const n = payload.length;
    let head: Buffer;
    if (n < 126) {
      head = Buffer.from([0x80 | op, n]);
    } else if (n < 65536) {
      head = Buffer.alloc(4);
      head[0] = 0x80 | op;
      head[1] = 126;
      head.writeUInt16BE(n, 2);
    } else {
      head = Buffer.alloc(10);
      head[0] = 0x80 | op;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(n), 2);
    }
    try {
      this.sock.write(Buffer.concat([head, payload]));
    } catch {
      this.finish();
    }
  }

  private feed(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0]!;
      const b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(16 * 1024 * 1024)) return this.close(1009);
        len = Number(big);
        off = 10;
      }
      // trình duyệt luôn che (mask) khung gửi lên server
      if (!masked) return this.close(1002);
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const data = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i]! ^= mask[i & 3]!;
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 0x8) return this.close();
      if (op === 0x9) {
        this.write(0xa, data);
        continue;
      }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x0 || op === 0x2) {
        this.frags.push(data);
        if (fin) {
          const text = Buffer.concat(this.frags).toString("utf8");
          this.frags = [];
          if (text.length > 4 * 1024 * 1024) return this.close(1009);
          this.onMessage?.(text);
        }
      }
    }
  }
}

/** Bắt tay WebSocket; trả kết nối hoặc undefined (đã từ chối). */
export function acceptWs(req: IncomingMessage, sock: Duplex): WsConn | undefined {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || (req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
    sock.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return undefined;
  }
  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  sock.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  return new WsConn(sock);
}
