// hardware.ts — hardware detection + model fit estimates (P7 M5, §10).
//
// Honest hardware facts only: RAM from os.totalmem(), CPU count/model
// from os.cpus(), VRAM only where the OS exposes it (nvidia-smi when
// present) — otherwise "unknown", never fabricated. Fit
// recommendations are labelled ESTIMATES: weights = params × bits/8,
// KV cache from the architecture when known (2·layers·kvHeads·headDim
// ·2B/token) or a stated rough heuristic otherwise, plus runtime
// overhead. The estimate says what it assumed so an operator can
// disagree with the assumption, not discover it later.

import { execFileSync } from "node:child_process";
import { arch, cpus, platform, totalmem } from "node:os";

export interface VramInfo {
  status: "detected" | "unknown";
  bytes?: number;
  source: string;
  reason?: string;
}

export interface HardwareInfo {
  platform: string;
  arch: string;
  ramBytes: number;
  cpuCount: number;
  cpuModel: string | null;
  vram: VramInfo;
}

export type ExecFn = (cmd: string, args: string[]) => string;

const defaultExec: ExecFn = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf-8", timeout: 5000, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });

function detectVram(exec: ExecFn): VramInfo {
  try {
    const out = exec("nvidia-smi", ["--query-gpu=memory.total", "--format=csv,noheader,nounits"]);
    const mib = out.split("\n").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    if (mib.length) {
      // Largest single GPU: a model loads on one device by default.
      return { status: "detected", bytes: Math.max(...mib) * 1024 * 1024, source: `nvidia-smi (${mib.length} GPU(s), largest reported)` };
    }
    return { status: "unknown", source: "nvidia-smi", reason: "nvidia-smi returned no GPU memory figures" };
  } catch {
    return { status: "unknown", source: "nvidia-smi", reason: "nvidia-smi not available on this machine — VRAM not exposed to RA" };
  }
}

export function detectHardware(opts: { exec?: ExecFn; totalmemFn?: () => number; cpusFn?: () => Array<{ model: string }> } = {}): HardwareInfo {
  const cpuList = (opts.cpusFn ?? cpus)();
  return {
    platform: platform(),
    arch: arch(),
    ramBytes: (opts.totalmemFn ?? totalmem)(),
    cpuCount: cpuList.length,
    cpuModel: cpuList[0]?.model?.trim() || null,
    vram: detectVram(opts.exec ?? defaultExec),
  };
}

export interface FitInput {
  /** Model size in billions of parameters (e.g. 7, 27, 70). */
  paramsB: number;
  /** Weight precision in bits (4 = Q4, 8 = Q8, 16 = FP16). Default 16. */
  quantBits?: number;
  contextTokens?: number;
  concurrency?: number;
  /** Architecture for exact KV math when known. */
  arch?: { layers: number; kvHeads: number; headDim: number };
  hardware: HardwareInfo;
}

export interface FitEstimate {
  /** Always true: this is an estimate, labelled as such everywhere it renders. */
  estimate: true;
  weightsBytes: number;
  kvCacheBytes: number;
  kvAssumption: string;
  overheadBytes: number;
  totalBytes: number;
  target: "vram" | "ram";
  targetBytes: number;
  verdict: "fits" | "tight" | "exceeds";
  headroomBytes: number;
  notes: string[];
}

/** Rough KV heuristic when the architecture is unknown: ~12 KB/token per 1B params (mid-range GQA). */
const KV_HEURISTIC_BYTES_PER_TOKEN_PER_B = 12 * 1024;

export function estimateModelFit(input: FitInput): FitEstimate {
  const quantBits = input.quantBits ?? 16;
  const contextTokens = input.contextTokens ?? 8192;
  const concurrency = input.concurrency ?? 1;
  const weightsBytes = Math.round(input.paramsB * 1e9 * (quantBits / 8));
  let kvPerToken: number;
  let kvAssumption: string;
  if (input.arch) {
    kvPerToken = 2 * input.arch.layers * input.arch.kvHeads * input.arch.headDim * 2;
    kvAssumption = `exact GQA math: 2·${input.arch.layers} layers·${input.arch.kvHeads} kv-heads·${input.arch.headDim} head-dim·2B = ${(kvPerToken / 1024).toFixed(0)} KB/token (FP16 KV)`;
  } else {
    kvPerToken = Math.round(input.paramsB * KV_HEURISTIC_BYTES_PER_TOKEN_PER_B);
    kvAssumption = `rough heuristic (architecture unknown): ~12 KB/token per 1B params → ${(kvPerToken / 1024).toFixed(0)} KB/token — pass arch {layers, kvHeads, headDim} for exact math`;
  }
  const kvCacheBytes = kvPerToken * contextTokens * concurrency;
  const overheadBytes = Math.round((weightsBytes + kvCacheBytes) * 0.1);
  const totalBytes = weightsBytes + kvCacheBytes + overheadBytes;
  const useVram = input.hardware.vram.status === "detected" && input.hardware.vram.bytes != null;
  const target: "vram" | "ram" = useVram ? "vram" : "ram";
  const targetBytes = useVram ? input.hardware.vram.bytes! : input.hardware.ramBytes;
  const verdict: FitEstimate["verdict"] = totalBytes <= targetBytes * 0.8 ? "fits" : totalBytes <= targetBytes ? "tight" : "exceeds";
  const notes = [
    "estimate only — runtime, fragmentation, and other processes move the real number",
    `weights ${input.paramsB}B @ ${quantBits}-bit; context ${contextTokens.toLocaleString()} tokens × ${concurrency} concurrent sequence(s); +10% runtime overhead`,
  ];
  if (!useVram) notes.push("VRAM unknown on this machine — judged against system RAM (CPU/partial offload; expect slower inference)");
  if (verdict === "tight") notes.push("tight: leaves <20% headroom for the OS and other processes");
  if (verdict === "exceeds") notes.push("exceeds target memory — try a smaller quant, shorter context, or a smaller model");
  return {
    estimate: true,
    weightsBytes,
    kvCacheBytes,
    kvAssumption,
    overheadBytes,
    totalBytes,
    target,
    targetBytes,
    verdict,
    headroomBytes: targetBytes - totalBytes,
    notes,
  };
}

export function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  return `${bytes} B`;
}

/* W1-m render bounds: hostile objects echoed ids/prose/lists whole,
 * rows uncapped, all threw on null (docs/assets/w1m-ops-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 100 / list 100 mirror prior
 * W1-m slices; truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const HARDWARE_RENDER_ID_MAX_CHARS = 512;
export const HARDWARE_RENDER_PROSE_MAX_CHARS = 2_048;
export const HARDWARE_RENDER_ROWS_MAX = 100;
export const HARDWARE_RENDER_LIST_MAX = 100;
const HARDWARE_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundHardwareRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || HARDWARE_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function hardwareRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

export function formatHardware(h: HardwareInfo): string {
  const hw: any = h ?? {};
  const id = (t: unknown, l: string) => boundHardwareRender(t, l, HARDWARE_RENDER_ID_MAX_CHARS);
  const vram: any = hw.vram ?? {};
  const lines = [
    `hardware: ${id(hw.platform, "platform")}/${id(hw.arch, "arch")} · RAM ${fmtBytes(hw.ramBytes)} · CPU ${id(hw.cpuCount, "CPU count")} core(s)${hw.cpuModel ? ` (${id(hw.cpuModel, "CPU model")})` : ""}`,
    vram.status === "detected"
      ? `VRAM: ${fmtBytes(vram.bytes)} (${id(vram.source, "VRAM source")})`
      : `VRAM: unknown — ${boundHardwareRender(vram.reason ?? "not exposed", "VRAM reason", HARDWARE_RENDER_PROSE_MAX_CHARS)} (never fabricated)`,
  ];
  return lines.join("\n");
}

export function formatFit(f: FitEstimate, label: string): string {
  const fit: any = f ?? {};
  const id = (t: unknown, l: string) => boundHardwareRender(t, l, HARDWARE_RENDER_ID_MAX_CHARS);
  const notes = hardwareRenderArr(fit.notes);
  return [
    `${id(label, "label")}: ${id(typeof fit.verdict === "string" ? fit.verdict.toUpperCase() : fit.verdict, "verdict")} (estimate) — needs ~${fmtBytes(fit.totalBytes)} of ${fmtBytes(fit.targetBytes)} ${id(typeof fit.target === "string" ? fit.target.toUpperCase() : fit.target, "target")} (headroom ${fmtBytes(fit.headroomBytes)})`,
    `  weights ${fmtBytes(fit.weightsBytes)} · KV cache ${fmtBytes(fit.kvCacheBytes)} · overhead ${fmtBytes(fit.overheadBytes)}`,
    `  KV assumption: ${boundHardwareRender(fit.kvAssumption, "KV assumption", HARDWARE_RENDER_PROSE_MAX_CHARS)}`,
    ...notes.slice(0, HARDWARE_RENDER_ROWS_MAX).map((n) => `  note: ${boundHardwareRender(n, "note", HARDWARE_RENDER_PROSE_MAX_CHARS)}`),
    ...(notes.length > HARDWARE_RENDER_ROWS_MAX ? [`  ${notes.length - HARDWARE_RENDER_ROWS_MAX} more note(s) omitted in render (${HARDWARE_RENDER_ROWS_MAX}-row cap)`] : []),
  ].join("\n");
}
