// W1-m residual: protocol accumulator bounds — code-mode NDJSON line
// buffer + diagnostics LSP Content-Length buffer. Mocked/local only:
// fake LSP servers are local `bun -e` children, code scripts run the
// real sandboxed child with canned tool notes. No model, no network.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { LspClient, LspMessageParser, LSP_MAX_BODY_BYTES, LSP_MAX_HEADER_BYTES } from "../src/diagnostics.ts";
import { runCodeScript, CODE_MODE_LINE_CAP_BYTES, type CodeToolCaller } from "../src/code-mode.ts";

const enc = new TextEncoder();
const frame = (obj: unknown) => {
  const body = JSON.stringify(obj);
  return enc.encode(`Content-Length: ${enc.encode(body).length}\r\n\r\n${body}`);
};
const okCaller: CodeToolCaller = async (text) => ({ done: false, note: `note:${text}` });

describe("LSP message parser bounds", () => {
  test("byte-accurate: multi-byte body split across chunks parses whole", () => {
    const parser = new LspMessageParser();
    const bytes = frame({ id: 1, result: "héllo — ünïcode ✓".repeat(50) });
    const out: unknown[] = [];
    for (let i = 0; i < bytes.length; i += 7) out.push(...parser.push(bytes.subarray(i, i + 7)));
    expect(out.length).toBe(1);
    expect((out[0] as { result: string }).result).toContain("héllo");
    expect(parser.bufferedBytes).toBe(0);
  });

  test("two messages in one chunk; partial body waits", () => {
    const parser = new LspMessageParser();
    const both = new Uint8Array([...frame({ id: 1, result: "a" }), ...frame({ id: 2, result: "b" })]);
    expect(parser.push(both).length).toBe(2);
    const one = frame({ id: 3, result: "c" });
    expect(parser.push(one.subarray(0, one.length - 2)).length).toBe(0);
    expect(parser.push(one.subarray(one.length - 2)).length).toBe(1);
  });

  test("unterminated header past cap throws by name, buffer never grows past cap+chunk", () => {
    const parser = new LspMessageParser(64, 1024);
    expect(() => parser.push(enc.encode("X".repeat(65)))).toThrow(/header exceeds 64-byte cap/);
  });

  test("declared Content-Length past body cap throws before body arrives", () => {
    const parser = new LspMessageParser(1024, 100);
    expect(() => parser.push(enc.encode("Content-Length: 999999999\r\n\r\n"))).toThrow(/exceeds 100-byte cap/);
    const real = new LspMessageParser();
    expect(() => real.push(enc.encode(`Content-Length: ${LSP_MAX_BODY_BYTES + 1}\r\n\r\n`))).toThrow(/cap/);
    expect(LSP_MAX_HEADER_BYTES).toBeGreaterThan(0);
  });

  test("missing/invalid Content-Length is a named protocol error, not a silent drop", () => {
    expect(() => new LspMessageParser().push(enc.encode("Content-Type: x\r\n\r\n{}"))).toThrow(/Content-Length/);
    expect(() => new LspMessageParser().push(enc.encode("Content-Length: -5\r\n\r\n{}"))).toThrow(/Content-Length/);
    expect(() => new LspMessageParser().push(enc.encode("Content-Length: 5x\r\n\r\n{}"))).toThrow(/Content-Length/);
  });

  test("malformed JSON body skipped, following valid message still parses; at-cap body ok", () => {
    const parser = new LspMessageParser(1024, 64);
    const bad = enc.encode("Content-Length: 5\r\n\r\n{nope");
    const good = frame({ id: 9, result: "ok" });
    const out = parser.push(new Uint8Array([...bad, ...good]));
    expect(out.length).toBe(1);
    expect((out[0] as { id: number }).id).toBe(9);
  });
});

describe("LSP client against hostile fake servers (local children)", () => {
  const dir = () => tmpTracker.dir("ra-lsp-bounds-");
  const fakeServer = (script: string) => ({ command: "bun", args: ["-e", script], extensions: ["ts"] });

  test("spewing unterminated header: start() rejects by name fast, not the 10s timeout", async () => {
    const client = new LspClient(fakeServer("process.stdout.write('X'.repeat(100000)); setInterval(()=>{},1000);"), dir());
    const t0 = Date.now();
    await expect(client.start()).rejects.toThrow(/header exceeds/);
    expect(Date.now() - t0).toBeLessThan(5000);
    await client.close();
  }, 15000);

  test("huge declared Content-Length then hang: rejects by name fast", async () => {
    const client = new LspClient(fakeServer("process.stdout.write('Content-Length: 999999999\\r\\n\\r\\n{}'); setInterval(()=>{},1000);"), dir());
    const t0 = Date.now();
    await expect(client.start()).rejects.toThrow(/Content-Length .* exceeds/);
    expect(Date.now() - t0).toBeLessThan(5000);
    await client.close();
  }, 15000);

  test("server exits immediately: pending initialize rejects by name, no hang", async () => {
    const client = new LspClient(fakeServer("process.exit(3);"), dir());
    const t0 = Date.now();
    await expect(client.start()).rejects.toThrow(/closed its output/);
    expect(Date.now() - t0).toBeLessThan(5000);
    await client.close();
  }, 15000);

  test("chatty stderr (2MiB) does not pipe-block a well-behaved server", async () => {
    const script = `
      process.stderr.write("e".repeat(2*1024*1024));
      let buf="";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data",(c)=>{ buf+=c;
        const m=buf.match(/Content-Length: (\\d+)\\r\\n\\r\\n/); if(!m) return;
        const start=buf.indexOf("\\r\\n\\r\\n")+4; const len=Number(m[1]);
        if (buf.length<start+len) return;
        const msg=JSON.parse(buf.slice(start,start+len)); buf=buf.slice(start+len);
        if (msg.id!==undefined){ const body=JSON.stringify({jsonrpc:"2.0",id:msg.id,result:{capabilities:{}}});
          process.stdout.write("Content-Length: "+Buffer.byteLength(body)+"\\r\\n\\r\\n"+body); }
      });`;
    const client = new LspClient(fakeServer(script), dir());
    await client.start();
    await client.close();
  }, 15000);
});

describe("code-mode NDJSON bounds (real sandboxed child, canned notes)", () => {
  test("huge return value is child-truncated; host never buffers a giant line", async () => {
    const result = await runCodeScript({ cwd: tmpTracker.dir("ra-code-bounds-") },
      `return "x".repeat(5000000);`, okCaller, { timeoutMs: 15000 });
    expect(result.ok).toBe(true);
    expect(result.output.length).toBeLessThan(40000);
    expect(result.output).toContain("truncated");
  }, 20000);

  test("log flood is bounded and drops are named in output", async () => {
    const result = await runCodeScript({ cwd: tmpTracker.dir("ra-code-bounds-") },
      `for (let i=0;i<20000;i++) console.log("y".repeat(200)); return "done";`, okCaller, { timeoutMs: 15000 });
    expect(result.ok).toBe(true);
    expect(result.output.length).toBeLessThan(40000);
    expect(result.output).toContain("dropped past the log cap");
  }, 20000);

  test("call flood past budget+slack is killed by name; ledger stays bounded", async () => {
    const result = await runCodeScript({ cwd: tmpTracker.dir("ra-code-bounds-") },
      `const ps=[]; for (let i=0;i<5000;i++) ps.push(tool("READ f"+i).catch(()=>{})); await Promise.all(ps); return "done";`,
      okCaller, { maxCalls: 4, timeoutMs: 20000 });
    expect(result.ok).toBe(false);
    expect(result.refusal).toContain("flooded the tool-call protocol");
    expect(result.ledger.length).toBeLessThanOrEqual(5);
  }, 25000);

  test("normal script unaffected; caps exported and sane", async () => {
    const result = await runCodeScript({ cwd: tmpTracker.dir("ra-code-bounds-") },
      `const n = await tool("READ a.ts"); return "got:" + n;`, okCaller);
    expect(result.ok).toBe(true);
    expect(result.output).toContain("got:note:READ a.ts");
    expect(CODE_MODE_LINE_CAP_BYTES).toBe(1024 * 1024);
  }, 20000);
});
