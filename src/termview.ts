import { LiveBlock } from "./liveblock.js";
import { MarkdownStream, renderMarkdown } from "./markdown.js";
import { Spinner } from "./spinner.js";
import { c, fmtNum, fmtSec, out } from "./ui.js";
import type { Decision, PlanDecision } from "./agent.js";
import type { Engine } from "./engine.js";
import type { EngineEvent, Tone } from "./events.js";

/** Phần CLI cần cho việc hỏi người dùng trong terminal. */
export interface TermHost extends Engine {
  termPermission(tool: string, input: any, rule: string): Promise<Decision>;
  termApprovePlan(plan: string): Promise<PlanDecision>;
}

const TONE: Record<Tone, (s: string) => string> = { info: c.gray, warn: c.yellow, error: c.red, ok: c.green };

/**
 * Vẽ sự kiện của engine ra terminal, giống hệt cách CLI hiện trước khi tách engine:
 * spinner khi chờ, chữ markdown theo luồng cho câu trả lời, khối tiến trình orchestrator.
 * Agent tự vẽ trong agent.ts (agentInline) nên các sự kiện agent-* bỏ qua ở đây.
 */
export class TerminalView {
  private block?: LiveBlock;
  private busy = new Map<string, Spinner>();
  private phase?: { key: string; label: string; model: string; header: boolean; final: boolean; inBlock: boolean; sp?: Spinner; md?: MarkdownStream };

  constructor(private host: TermHost) {}

  /** Đóng khối tiến trình đang chạy (khi thoát). */
  closeBlock(): void {
    this.block?.finish();
    this.block = undefined;
  }

  /** Chỗ hiện câu trả lời: "● chữ…" như Claude Code; có tiêu đề khi là một bước của orchestrator. */
  private answerStream(label: string, model: string, header: boolean): MarkdownStream {
    if (!header) return new MarkdownStream("  ", "●" + " ");
    out(`${"●"} ${c.bold(label)} ${c.gray(`(${model})`)}\n`);
    return new MarkdownStream("  ");
  }

  handle(e: EngineEvent): void {
    switch (e.type) {
      case "note": {
        const sp = this.phase?.sp;
        sp?.hide();
        out(TONE[e.tone]("  " + e.text) + "\n");
        sp?.show();
        break;
      }
      case "skill":
        out(`\n${"●"} ${e.kind === "skill" ? "Skill" : "Lệnh"} ${c.bold(e.name)} ${c.gray(`(${e.origin})`)}\n`);
        break;
      case "busy":
        this.busy.set(e.id, new Spinner(e.label, e.model).start());
        break;
      case "busy-end":
        this.busy.get(e.id)?.clear();
        this.busy.delete(e.id);
        break;
      case "block-start":
        this.block = new LiveBlock(e.title).start();
        break;
      case "step":
        if (!this.block) break;
        if (e.op === "add") this.block.add(e.key, e.label ?? e.key, e.state);
        else {
          const patch: { label?: string; state?: any; meta?: string } = {};
          if (e.label !== undefined) patch.label = e.label;
          if (e.state !== undefined) patch.state = e.state;
          if (e.meta !== undefined || "meta" in e) patch.meta = e.meta;
          this.block.set(e.key, patch);
        }
        break;
      case "block-end": {
        const b = this.block;
        this.block = undefined;
        if (!b) break;
        if (e.aborted) {
          b.finish();
          break;
        }
        b.finish(e.failed ? undefined : `${c.green("●")} ${c.bold("Orchestrator")} ${c.gray(`· ${e.summary} · ${fmtSec(e.ms)} · ctrl+o xem từng bước`)}`);
        out("\n");
        break;
      }
      case "phase-start":
        this.phase = {
          key: e.key,
          label: e.label,
          model: e.model,
          header: e.header,
          final: e.final,
          inBlock: e.inBlock,
          sp: e.inBlock ? undefined : new Spinner(e.spin, e.model).start(),
        };
        break;
      case "phase-status":
        if (this.phase && !this.phase.inBlock) this.phase.sp?.set(e.status);
        break;
      case "text": {
        const p = this.phase;
        if (!p || !p.final) break;
        if (!p.md) {
          p.sp?.clear();
          p.md = this.answerStream(p.label, p.model, p.header);
        }
        p.md.push(e.delta);
        break;
      }
      case "phase-end": {
        const p = this.phase;
        this.phase = undefined;
        if (!p) break;
        const verbose = this.host.cfg.verbose;
        if (!e.ok) {
          p.md?.end();
          if (!p.inBlock) p.sp?.fail(`${p.label} lỗi`, `${p.model} · ${fmtSec(e.ms)}`);
          break;
        }
        if (p.inBlock) break;
        const tokens = e.usage ? `in ${fmtNum(e.usage.inputTokens)} · out ${fmtNum(e.usage.outputTokens)}` : "";
        if (!p.md && p.final && e.text) {
          // provider không stream: hiện cả khối
          p.sp?.clear();
          p.md = this.answerStream(p.label, e.model, p.header);
          p.md.push(e.text);
        }
        if (p.md) {
          p.md.end();
          if (verbose) out(c.gray(`  ⎿ ${e.model} · ${fmtSec(e.ms)} · ${tokens}`) + "\n");
        } else if (e.kind === "review") p.sp?.clear();
        else p.sp?.succeed(p.label, verbose ? `${e.model} · ${fmtSec(e.ms)} · ${tokens}` : `${e.model} · ${fmtSec(e.ms)}`);
        break;
      }
      case "answer":
        renderMarkdown(e.text, "  ", "● ");
        break;
      case "permission":
        void this.host.termPermission(e.tool, e.input, e.rule).then((v) => this.host.answer(e.id, v));
        break;
      case "plan-approval":
        void this.host.termApprovePlan(e.plan).then((v) => this.host.answer(e.id, v));
        break;
      default:
        break;
    }
  }
}
