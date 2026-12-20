// W1-m residual: bounded subprocess stdout/stderr collection.
//
// Every `new Response(proc.stdout).text()` buffered the child's whole
// output unbounded before consumers sliced it to a few KB/lines — a
// spewing child (yes, a runaway test suite, a hostile hook) could OOM
// RA long before its timeout kill fired. This reader drains the pipe
// to EOF (so the child never blocks on a full pipe and kill/timeout
// semantics are unchanged) while retaining only a bounded head+tail:
// consumers parse first lines (verifier JSON is the LAST line, test
// summaries sit at the tail, errors at the head), so both ends ride
// along and the middle is counted, not stored.

/** Retained bytes per stream (head+tail). PROVISIONAL. */
export const PROC_OUTPUT_CAP_BYTES = 4 * 1024 * 1024;

export interface ProcOutput {
  /** Retained text; when truncated, head + marker + tail. */
  text: string;
  truncated: boolean;
  /** Total bytes the child wrote, retained or not. */
  totalBytes: number;
}

export function truncationMarker(capBytes: number, totalBytes: number): string {
  return `\n[output truncated: retained ${capBytes} of ${totalBytes} bytes]\n`;
}

/**
 * Drain `stream` to EOF retaining at most `capBytes` (half head, half
 * tail). Never rejects on stream error — a killed child's pipe error
 * returns what was retained, matching the old `.text()` callers that
 * relied on the exit code, not the read, for the verdict.
 */
export async function readProcOutputCapped(
  stream: ReadableStream<Uint8Array> | "pipe" | undefined,
  capBytes: number = PROC_OUTPUT_CAP_BYTES,
): Promise<ProcOutput> {
  if (!stream || stream === "pipe") return { text: "", truncated: false, totalBytes: 0 };
  const cap = Math.max(64, Math.floor(capBytes));
  const headCap = Math.floor(cap / 2);
  const tailCap = cap - headCap;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let head = "";
  let tail = "";
  let totalBytes = 0;
  let retainedBytes = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      // Decode incrementally so multi-byte chars split across chunks
      // survive; binary garbage becomes U+FFFD, never a throw.
      const text = decoder.decode(value, { stream: true });
      if (retainedBytes < headCap) {
        const room = headCap - retainedBytes;
        // Byte-accurate head cut is overkill: chars <= bytes, so a
        // char slice at `room` never retains more than the cap.
        head += text.slice(0, room);
        retainedBytes += Math.min(room, value.byteLength);
        const rest = text.slice(room);
        if (rest) tail = (tail + rest).slice(-tailCap);
      } else {
        tail = (tail + text).slice(-tailCap);
      }
    }
  } catch {
    // Pipe torn down by kill — retained prefix/tail is the evidence.
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  const flush = decoder.decode();
  if (flush) {
    if (totalBytes <= headCap) head += flush;
    else tail = (tail + flush).slice(-tailCap);
  }
  const truncated = totalBytes > cap;
  return {
    text: truncated ? `${head}${truncationMarker(cap, totalBytes)}${tail}` : head + tail,
    truncated,
    totalBytes,
  };
}

/**
 * Strict variant for input that must be whole or refused (a prompt):
 * retaining a truncated prompt would silently change the task, so
 * exceeding `capBytes` cancels the stream and throws naming the cap.
 * Memory stays bounded regardless of how much the writer sends.
 */
export async function readTextCappedStrict(
  stream: ReadableStream<Uint8Array>,
  capBytes: number,
  label: string,
): Promise<string> {
  const cap = Math.max(0, Math.floor(capBytes));
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let text = "";
  let totalBytes = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > cap) {
        try { await reader.cancel(); } catch { /* writer already gone */ }
        throw new Error(`${label}: input exceeds ${cap} bytes — refused whole, never truncated`);
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return text + decoder.decode();
}

/** Default kill bound for a child with no caller-declared timeout. PROVISIONAL. */
export const PROC_TIMEOUT_DEFAULT_MS = 120_000;
/** Ceiling: an injected timeout can widen but never disable the guard. PROVISIONAL. */
export const PROC_TIMEOUT_CEILING_MS = 3_600_000;

/** Hostile timeout values fall back; oversized clamp. Never unbounded. */
export function resolveProcTimeoutMs(ms: number | undefined, fallback: number = PROC_TIMEOUT_DEFAULT_MS): number {
  const fb = Number.isFinite(fallback) && fallback > 0 ? Math.min(fallback, PROC_TIMEOUT_CEILING_MS) : PROC_TIMEOUT_DEFAULT_MS;
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return fb;
  return Math.min(Math.floor(ms), PROC_TIMEOUT_CEILING_MS);
}

export interface ProcKillArm {
  /** True once the kill timer fired (child was killed for exceeding the bound). */
  timedOut(): boolean;
  /** Disarm after the child exits on its own. */
  clear(): void;
}

/**
 * Arm a kill timer on a spawned child (W1-m: capped output alone does
 * not bound time — a silent hanging child held its caller forever).
 * Caller must clear() once the child exits; timedOut() lets failure
 * detail name the timeout instead of a bare signal exit.
 */
export function armProcKill(proc: { kill(): void }, ms: number | undefined, fallback?: number): ProcKillArm {
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    try { proc.kill(); } catch { /* already exited */ }
  }, resolveProcTimeoutMs(ms, fallback));
  return {
    timedOut: () => fired,
    clear: () => clearTimeout(timer),
  };
}
