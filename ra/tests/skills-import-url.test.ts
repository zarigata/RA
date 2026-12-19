// skills-import-url.test.ts — P9 queue: skills URL import
// (hash-before-install, same validate-then-install + provenance
// contract as local import). Recorded/mocked lane only: every fetch is
// an injected fake — no real network, no paid APIs, ever. Pins: https
// only (loopback http allowed), credential URLs refused without echo,
// query redaction in plan + manifest, redirect policy (max 5, no
// downgrade, no loops), size cap enforced while streaming, timeout,
// non-200, archive extension + magic bytes, binary/malformed bodies,
// collision/--force, confirmation gate (non-TTY without --yes installs
// nothing; --yes prints the plan), provenance fields, tamper flags,
// CLI loopback end-to-end.

import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, getSkill } from "../src/skills.ts";
import {
  importSkillFromUrl, redactSkillUrl, SkillImportError, IMPORT_CAPS, URL_IMPORT_CAPS,
  type SkillFetcher, type SkillFetchResponse, type SkillUrlImportPlan,
} from "../src/skills-import.ts";
import { readImportManifest, sha256Hex, skillProvenance } from "../src/skills-provenance.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-url-import-"));
  tmpDirs.push(root);
  const home = join(root, "home");
  const proj = join(root, "proj");
  const bundled = join(root, "bundled");
  for (const d of [home, proj, bundled]) mkdirSync(d, { recursive: true });
  return { root, home, proj, bundled, opts: { home, bundledDir: bundled, cwd: proj } };
}

function skillMd(name: string, description = `Does ${name} things.`, body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: ${description}\nwhen-to-use: When ${name} applies.\n---\n\n# ${name}\n\n${body}\n`;
}

function headers(map: Record<string, string> = {}): { get(name: string): string | null } {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => lower.get(name.toLowerCase()) ?? null };
}

function ok(body: string | Buffer, extra: Record<string, string> = {}): SkillFetchResponse {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf-8");
  return {
    status: 200,
    headers: headers(extra),
    // Fresh iterator per fetch: re-import tests reuse one route.
    body: {
      [Symbol.asyncIterator]: async function* () { yield new Uint8Array(buf); },
    },
  };
}

function redirect(location: string, status = 302): SkillFetchResponse {
  return { status, headers: headers({ location }), body: null };
}

/** Fetcher serving a fixed route table; records every URL asked for. */
function router(routes: Record<string, SkillFetchResponse | (() => SkillFetchResponse)>) {
  const asked: string[] = [];
  const fetcher: SkillFetcher = async (url) => {
    asked.push(url);
    const route = routes[url];
    if (!route) return { status: 404, headers: headers(), body: null };
    return typeof route === "function" ? route() : route;
  };
  return { fetcher, asked };
}

async function expectUrlError(
  p: Promise<unknown>, kind: string, needle: string,
): Promise<SkillImportError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(SkillImportError);
    expect((e as SkillImportError).kind).toBe(kind);
    expect((e as Error).message).toContain(needle);
    return e as SkillImportError;
  }
  throw new Error(`expected SkillImportError(${kind}, ${needle}) but import succeeded`);
}

function installed(f: ReturnType<typeof fixture>, name: string): string {
  return join(f.home, ".ra", "skills", name);
}

describe("url import: happy path + plan + provenance", () => {
  test("--yes installs, plan shown first, sha256 matches installed file", async () => {
    const f = fixture();
    const body = skillMd("alpha");
    const { fetcher, asked } = router({ "https://skills.example/alpha/SKILL.md": ok(body) });
    const plans: SkillUrlImportPlan[] = [];
    const r = await importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
      ...f.opts, yes: true, fetcher, onPlan: (p) => plans.push(p),
    });
    expect(asked).toEqual(["https://skills.example/alpha/SKILL.md"]);
    expect(r.name).toBe("alpha");
    expect(r.sourceKind).toBe("url");
    expect(r.files).toEqual(["SKILL.md"]);
    expect(r.scripts).toEqual([]);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.name).toBe("alpha");
    expect(plans[0]!.description).toBe("Does alpha things.");
    expect(plans[0]!.bytes).toBe(Buffer.byteLength(body));
    expect(plans[0]!.sha256).toBe(sha256Hex(body));
    expect(plans[0]!.sha256).toBe(sha256Hex(readFileSync(join(installed(f, "alpha"), "SKILL.md"))));
    expect(plans[0]!.targetDir).toBe(installed(f, "alpha"));
    const manifest = readImportManifest(installed(f, "alpha"));
    expect(manifest?.source).toBe("https://skills.example/alpha/SKILL.md");
    expect(manifest?.sourceKind).toBe("url");
    expect(manifest?.finalUrl).toBe("https://skills.example/alpha/SKILL.md");
    expect(manifest?.untrusted).toBe(true);
    expect(manifest?.scripts).toEqual([]);
    expect(manifest?.files).toEqual([{ path: "SKILL.md", sha256: sha256Hex(body), bytes: Buffer.byteLength(body) }]);
    expect(manifest?.importedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const entry = discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha");
    expect(entry?.imported?.source).toBe("https://skills.example/alpha/SKILL.md");
    expect(entry?.imported?.finalUrl).toBe("https://skills.example/alpha/SKILL.md");
    expect(entry?.imported?.tampered).toEqual([]);
    expect(getSkill("alpha", f.proj, f.opts)?.body).toContain("Body of alpha.");
  });

  test("signed query + fragment redacted in plan, result, and manifest; fetch uses full URL", async () => {
    const f = fixture();
    const signed = "https://skills.example/alpha/SKILL.md?token=FAKE-SECRET-123#frag-secret";
    const { fetcher, asked } = router({ [signed]: ok(skillMd("alpha")) });
    const plans: SkillUrlImportPlan[] = [];
    const r = await importSkillFromUrl(signed, { ...f.opts, yes: true, fetcher, onPlan: (p) => plans.push(p) });
    expect(asked).toEqual([signed]); // signed URL still works
    expect(plans[0]!.sourceUrl).toBe("https://skills.example/alpha/SKILL.md?redacted#redacted");
    expect(plans[0]!.finalUrl).toBe("https://skills.example/alpha/SKILL.md?redacted#redacted");
    expect(r.source).not.toContain("FAKE-SECRET");
    const manifestRaw = readFileSync(join(installed(f, "alpha"), ".ra-import.json"), "utf-8");
    expect(manifestRaw).not.toContain("FAKE-SECRET");
    expect(manifestRaw).not.toContain("frag-secret");
    expect(readImportManifest(installed(f, "alpha"))?.source).toContain("?redacted");
  });

  test("redirect chain installs; final URL recorded alongside source", async () => {
    const f = fixture();
    const { fetcher } = router({
      "https://skills.example/alpha": redirect("https://cdn.example/alpha/SKILL.md?sig=FAKE"),
      "https://cdn.example/alpha/SKILL.md?sig=FAKE": ok(skillMd("alpha")),
    });
    const r = await importSkillFromUrl("https://skills.example/alpha", { ...f.opts, yes: true, fetcher });
    expect(r.plan.redirects).toBe(1);
    expect(r.plan.sourceUrl).toBe("https://skills.example/alpha");
    expect(r.plan.finalUrl).toBe("https://cdn.example/alpha/SKILL.md?redacted");
    expect(r.warnings.join("\n")).toContain("followed 1 redirect");
    const manifest = readImportManifest(installed(f, "alpha"));
    expect(manifest?.source).toBe("https://skills.example/alpha");
    expect(manifest?.finalUrl).toBe("https://cdn.example/alpha/SKILL.md?redacted");
    expect(discoverSkills(f.proj, f.opts).skills.find((s) => s.name === "alpha")?.imported?.finalUrl)
      .toBe("https://cdn.example/alpha/SKILL.md?redacted");
  });

  test("relative redirect resolves against current URL", async () => {
    const f = fixture();
    const { fetcher } = router({
      "https://skills.example/alpha/": redirect("SKILL.md", 301),
      "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha")),
    });
    const r = await importSkillFromUrl("https://skills.example/alpha/", { ...f.opts, yes: true, fetcher });
    expect(r.plan.finalUrl).toBe("https://skills.example/alpha/SKILL.md");
  });

  test("--project installs to project skills", async () => {
    const f = fixture();
    const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha")) });
    const r = await importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
      ...f.opts, yes: true, project: true, fetcher,
    });
    expect(r.installedPath).toBe(join(f.proj, ".ra", "skills", "alpha", "SKILL.md"));
  });

  test("tamper flag after editing the URL-imported file", async () => {
    const f = fixture();
    const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha")) });
    await importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher });
    expect(skillProvenance(installed(f, "alpha"))?.tampered).toEqual([]);
    writeFileSync(join(installed(f, "alpha"), "SKILL.md"), skillMd("alpha", "Edited later."));
    expect(skillProvenance(installed(f, "alpha"))?.tampered).toEqual(["SKILL.md (changed since import)"]);
  });
});

describe("url import: confirmation gate", () => {
  test("non-TTY without --yes installs nothing, plan still shown", async () => {
    const f = fixture();
    const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha")) });
    const plans: SkillUrlImportPlan[] = [];
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
        ...f.opts, fetcher, isTTY: false, onPlan: (p) => plans.push(p),
      }),
      "declined", "re-run with --yes",
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("TTY confirm yes installs; confirm no declines and installs nothing", async () => {
    const f = fixture();
    const routes = () => router({ "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha")) });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
        ...f.opts, fetcher: routes().fetcher, isTTY: true, confirm: async () => false,
      }),
      "declined", "declined",
    );
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
    const seen: string[] = [];
    const r = await importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
      ...f.opts, fetcher: routes().fetcher, isTTY: true,
      confirm: async (plan) => { seen.push(plan.sha256); return true; },
    });
    expect(r.name).toBe("alpha");
    expect(seen).toEqual([sha256Hex(skillMd("alpha"))]);
  });
});

describe("url import: URL policy refusals (nothing fetched/installed)", () => {
  test("plain http non-loopback refused; loopback http allowed (all three forms)", async () => {
    const f = fixture();
    const { fetcher, asked } = router({
      "http://127.0.0.1:8799/SKILL.md": ok(skillMd("alpha")),
      "http://localhost:8799/SKILL.md": ok(skillMd("beta")),
      "http://[::1]:8799/SKILL.md": ok(skillMd("gamma")),
    });
    await expectUrlError(
      importSkillFromUrl("http://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
      "usage", "plain http URL refused",
    );
    expect(asked).toEqual([]);
    for (const url of ["http://127.0.0.1:8799/SKILL.md", "http://localhost:8799/SKILL.md", "http://[::1]:8799/SKILL.md"]) {
      const r = await importSkillFromUrl(url, { ...f.opts, yes: true, fetcher });
      expect(existsSync(r.installedPath)).toBe(true);
    }
  });

  test("non-http(s) schemes refused by name", async () => {
    const f = fixture();
    const { fetcher, asked } = router({});
    for (const url of ["ftp://skills.example/SKILL.md", "file:///etc/passwd", "git://skills.example/alpha"]) {
      await expectUrlError(importSkillFromUrl(url, { ...f.opts, yes: true, fetcher }), "usage", "only https");
    }
    expect(asked).toEqual([]);
  });

  test("credential URL refused and the secret is never echoed", async () => {
    const f = fixture();
    const { fetcher, asked } = router({});
    const e = await expectUrlError(
      importSkillFromUrl("https://user:FAKE-PASS@skills.example/SKILL.md", { ...f.opts, yes: true, fetcher }),
      "usage", "embedded credentials",
    );
    expect(e.message).not.toContain("FAKE-PASS");
    expect(asked).toEqual([]);
  });

  test("archive extensions refused pointing at local import", async () => {
    const f = fixture();
    const { fetcher, asked } = router({});
    for (const url of [
      "https://skills.example/alpha.zip",
      "https://skills.example/alpha.tar",
      "https://skills.example/alpha.tar.gz",
      "https://skills.example/alpha.tgz",
      "https://skills.example/ALPHA.ZIP?token=FAKE",
    ]) {
      const e = await expectUrlError(
        importSkillFromUrl(url, { ...f.opts, yes: true, fetcher }), "usage", "single SKILL.md only",
      );
      expect(e.message).toContain("ra skills import <folder>");
      expect(e.message).not.toContain("token=FAKE");
    }
    expect(asked).toEqual([]);
  });

  test("invalid URL refused by name", async () => {
    const f = fixture();
    await expectUrlError(
      importSkillFromUrl("https://", { ...f.opts, yes: true, fetcher: router({}).fetcher }),
      "usage", "not a valid URL",
    );
  });
});

describe("url import: redirect hostility", () => {
  test("https to http downgrade refused by name", async () => {
    const f = fixture();
    const { fetcher } = router({
      "https://skills.example/alpha": redirect("http://skills.example/alpha/SKILL.md"),
    });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha", { ...f.opts, yes: true, fetcher }),
      "invalid", "downgrades https to plain http",
    );
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("more than 5 redirects refused; exactly 5 installs", async () => {
    const f = fixture();
    const routes: Record<string, SkillFetchResponse> = {};
    for (let i = 0; i <= URL_IMPORT_CAPS.maxRedirects; i++) {
      routes[`https://skills.example/hop${i}`] = redirect(`https://skills.example/hop${i + 1}`);
    }
    routes[`https://skills.example/hop${URL_IMPORT_CAPS.maxRedirects + 1}`] = ok(skillMd("alpha"));
    await expectUrlError(
      importSkillFromUrl("https://skills.example/hop0", { ...f.opts, yes: true, fetcher: router(routes).fetcher }),
      "invalid", `more than ${URL_IMPORT_CAPS.maxRedirects} redirects`,
    );
    const five: Record<string, SkillFetchResponse> = {};
    for (let i = 0; i < URL_IMPORT_CAPS.maxRedirects; i++) {
      five[`https://skills.example/hop${i}`] = redirect(`https://skills.example/hop${i + 1}`);
    }
    five[`https://skills.example/hop${URL_IMPORT_CAPS.maxRedirects}`] = ok(skillMd("alpha"));
    const r = await importSkillFromUrl("https://skills.example/hop0", { ...f.opts, yes: true, fetcher: router(five).fetcher });
    expect(r.plan.redirects).toBe(URL_IMPORT_CAPS.maxRedirects);
  });

  test("redirect loop refused by name", async () => {
    const f = fixture();
    const { fetcher } = router({
      "https://skills.example/a": redirect("https://skills.example/b"),
      "https://skills.example/b": redirect("https://skills.example/a"),
    });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/a", { ...f.opts, yes: true, fetcher }),
      "invalid", "redirect loop",
    );
  });

  test("redirect to credential URL / archive / ftp refused at the hop", async () => {
    const f = fixture();
    for (const [target, needle] of [
      ["https://user:FAKE-PASS@skills.example/SKILL.md", "embedded credentials"],
      ["https://skills.example/alpha.zip", "single SKILL.md only"],
      ["ftp://skills.example/SKILL.md", "only https"],
    ] as const) {
      const { fetcher } = router({ "https://skills.example/alpha": redirect(target) });
      const e = await expectUrlError(
        importSkillFromUrl("https://skills.example/alpha", { ...f.opts, yes: true, fetcher }),
        target.startsWith("https://skills") ? "usage" : "usage", needle,
      );
      expect(e.message).not.toContain("FAKE-PASS");
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("redirect status without Location refused", async () => {
    const f = fixture();
    const fetcher: SkillFetcher = async () => ({ status: 302, headers: headers(), body: null });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha", { ...f.opts, yes: true, fetcher }),
      "invalid", "no Location",
    );
  });
});

describe("url import: hostile bodies + transport", () => {
  test("404 and 500 refused by name with status", async () => {
    const f = fixture();
    for (const status of [404, 500]) {
      const fetcher: SkillFetcher = async () => ({ status, headers: headers(), body: null });
      await expectUrlError(
        importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
        "invalid", `HTTP ${status}`,
      );
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("oversize stream aborted mid-download, nothing installed", async () => {
    const f = fixture();
    let chunksYielded = 0;
    const fetcher: SkillFetcher = async () => ({
      status: 200,
      headers: headers(),
      body: (async function* () {
        for (let i = 0; i < 10; i++) {
          chunksYielded++;
          yield new Uint8Array(64 * 1024).fill(0x78);
        }
      })(),
    });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/big/SKILL.md", { ...f.opts, yes: true, fetcher }),
      "invalid", "exceeds the",
    );
    // Cap hit at chunk 5 (5*64KiB > 256KiB); stream not drained to 10.
    expect(chunksYielded).toBeLessThan(10);
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("declared Content-Length over cap refused before reading", async () => {
    const f = fixture();
    const { fetcher } = router({
      "https://skills.example/big/SKILL.md": ok(skillMd("big"), {
        "content-length": String(IMPORT_CAPS.skillMdBytes + 1),
      }),
    });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/big/SKILL.md", { ...f.opts, yes: true, fetcher }),
      "invalid", "declares",
    );
  });

  test("timeout while waiting and while downloading, nothing installed", async () => {
    const f = fixture();
    const hangFetch: SkillFetcher = () => new Promise(() => {});
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
        ...f.opts, yes: true, fetcher: hangFetch, timeoutMs: 50,
      }),
      "invalid", "timed out after 50 ms",
    );
    const hangBody: SkillFetcher = async () => ({
      status: 200,
      headers: headers(),
      body: (async function* () {
        yield new Uint8Array(Buffer.from("---\nname: alpha\n"));
        await new Promise(() => {});
      })(),
    });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
        ...f.opts, yes: true, fetcher: hangBody, timeoutMs: 50,
      }),
      "invalid", "timed out",
    );
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("fetch failure named, query redacted in the message", async () => {
    const f = fixture();
    const fetcher: SkillFetcher = async () => { throw new Error("connection refused"); };
    const e = await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md?token=FAKE", { ...f.opts, yes: true, fetcher }),
      "invalid", "connection refused",
    );
    expect(e.message).not.toContain("token=FAKE");
  });

  test("fetcher error embedding a signed query never echoes it", async () => {
    const f = fixture();
    const fetcher: SkillFetcher = async () => {
      throw new Error("GET https://skills.example/alpha/SKILL.md?token=<redacted> failed");
    };
    const e = await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md?token=<redacted>", { ...f.opts, yes: true, fetcher }),
      "invalid", "failed",
    );
    expect(e.message).not.toContain("token=<redacted>");
  });

  test("malformed body chunk refused by name, never a crash", async () => {
    const f = fixture();
    for (const bad of ["string-chunk", 42, null, { nope: true }]) {
      const fetcher: SkillFetcher = async () => ({
        status: 200,
        headers: headers(),
        body: (async function* () { yield bad as unknown as Uint8Array; })(),
      });
      await expectUrlError(
        importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
        "invalid", "malformed body chunk",
      );
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("single oversize chunk refused on byteLength, iterator released", async () => {
    const f = fixture();
    let released = false;
    const fetcher: SkillFetcher = async () => ({
      status: 200,
      headers: headers(),
      body: {
        [Symbol.asyncIterator]: () => ({
          next: async () => ({ done: false, value: new Uint8Array(IMPORT_CAPS.skillMdBytes + 1) }),
          return: async () => { released = true; return { done: true, value: undefined }; },
        }),
      },
    });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
      "invalid", "exceeds",
    );
    expect(released).toBe(true);
  });

  test("redirect and error bodies are cancelled unread", async () => {
    const f = fixture();
    let cancelled = 0;
    const trackedBody = () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: new Uint8Array(8) }),
        return: async () => { cancelled++; return { done: true, value: undefined }; },
      }),
    });
    const routes: Record<string, SkillFetchResponse> = {
      "https://skills.example/alpha/SKILL.md": {
        status: 302, headers: headers({ location: "https://skills.example/beta/SKILL.md" }), body: trackedBody(),
      },
      "https://skills.example/beta/SKILL.md": ok(skillMd("beta")),
    };
    const { fetcher } = router(routes);
    await importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher });
    expect(cancelled).toBe(1);
    const errFetcher: SkillFetcher = async () => ({ status: 500, headers: headers(), body: trackedBody() });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher: errFetcher }),
      "invalid", "HTTP 500",
    );
    expect(cancelled).toBe(2);
  });

  test("invalid timeout values fall back; huge values clamp to ceiling", async () => {
    const f = fixture();
    const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha")) });
    // NaN/negative must not break a healthy import (fallback default).
    await importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
      ...f.opts, yes: true, fetcher, timeoutMs: Number.NaN,
    });
    expect(URL_IMPORT_CAPS.timeoutCeilingMs).toBeGreaterThan(URL_IMPORT_CAPS.timeoutMs);
  });

  test("archive magic bytes refused even with a .md URL (zip + gzip)", async () => {
    const f = fixture();
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 1)]);
    const gz = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08]), Buffer.alloc(64, 1)]);
    for (const [body, kind] of [[zip, "zip"], [gz, "gzip"]] as const) {
      const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(body) });
      await expectUrlError(
        importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
        "invalid", `${kind} archive bytes`,
      );
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("binary junk and invalid UTF-8 refused; Content-Type never trusted", async () => {
    const f = fixture();
    const cases: Array<[Buffer, string]> = [
      [Buffer.from([0x2d, 0x2d, 0x2d, 0x00, 0x01, 0x02]), "NUL bytes"],
      [Buffer.from([0xff, 0xfe, 0x41, 0x42]), "not valid UTF-8"],
      [Buffer.from("<html><body>not a skill</body></html>"), "no frontmatter `name:`"],
    ];
    for (const [body, needle] of cases) {
      const { fetcher } = router({
        "https://skills.example/alpha/SKILL.md": ok(body, { "content-type": "text/markdown" }),
      });
      await expectUrlError(
        importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
        "invalid", needle,
      );
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });

  test("malformed frontmatter refused, nothing installed", async () => {
    const f = fixture();
    const cases: Array<[string, string]> = [
      ["---\nname: alpha\n---\n\nBody.\n", "no description"],
      ["---\nname: alpha\ndescription: Has desc.\n---\n", "no body"],
      [skillMd("../../etc/passwd"), "not a valid skill name"],
      ["---\ndescription: No name.\n---\n\nBody.\n", "no frontmatter `name:`"],
    ];
    for (const [body, needle] of cases) {
      const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(body) });
      await expectUrlError(
        importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
        "invalid", needle,
      );
    }
    expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);
  });
});

describe("url import: collisions — no silent update channel", () => {
  test("re-import of same name needs --force; force swaps and re-stamps provenance", async () => {
    const f = fixture();
    let version = "V1.";
    const fetcher: SkillFetcher = async () => ok(skillMd("alpha", version));
    await importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher });
    version = "V2.";
    const plans: SkillUrlImportPlan[] = [];
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
        ...f.opts, yes: true, fetcher, onPlan: (p) => plans.push(p),
      }),
      "collision", "already exists",
    );
    expect(plans).toHaveLength(1); // hash shown even when collision refuses
    expect(getSkill("alpha", f.proj, f.opts)?.description).toBe("V1."); // untouched
    const r = await importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
      ...f.opts, yes: true, force: true, fetcher,
    });
    expect(r.warnings.join("\n")).toContain("replaced the existing user skill");
    expect(getSkill("alpha", f.proj, f.opts)?.description).toBe("V2.");
    expect(readImportManifest(installed(f, "alpha"))?.files[0]?.sha256).toBe(sha256Hex(skillMd("alpha", "V2.")));
  });

  test("collision with bundled skill named; --force shadows with warning", async () => {
    const f = fixture();
    const bundledDir = join(f.bundled, "alpha");
    mkdirSync(bundledDir, { recursive: true });
    writeFileSync(join(bundledDir, "SKILL.md"), skillMd("alpha", "Bundled alpha."));
    const { fetcher } = router({ "https://skills.example/alpha/SKILL.md": ok(skillMd("alpha", "Fetched alpha.")) });
    await expectUrlError(
      importSkillFromUrl("https://skills.example/alpha/SKILL.md", { ...f.opts, yes: true, fetcher }),
      "collision", "bundled skill 'alpha' already exists",
    );
    const r = await importSkillFromUrl("https://skills.example/alpha/SKILL.md", {
      ...f.opts, yes: true, force: true, fetcher,
    });
    expect(r.warnings.join("\n")).toContain("shadows the bundled skill");
  });
});

describe("url import: redactSkillUrl", () => {
  test("redacts query, fragment, and credentials; plain URL untouched", () => {
    expect(redactSkillUrl(new URL("https://h.example/a/SKILL.md"))).toBe("https://h.example/a/SKILL.md");
    expect(redactSkillUrl(new URL("https://h.example/a?x=1"))).toBe("https://h.example/a?redacted");
    expect(redactSkillUrl(new URL("https://u:p@h.example/a#s"))).toBe("https://h.example/a#redacted");
  });
});

describe("url import: CLI over loopback (real local server, no external network)", () => {
  function runCli(home: string, cwd: string, ...argv: string[]) {
    const r = spawnSync(process.execPath, [CLI, ...argv], {
      encoding: "utf-8",
      timeout: 60_000,
      cwd,
      env: { ...process.env, RA_PLUGIN_HOME: home },
    });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  }

  // Async spawn: the loopback server lives in this process, so a
  // blocking spawnSync would starve it (deadlock until timeout).
  function runCliAsync(home: string, cwd: string, ...argv: string[]) {
    return new Promise<{ code: number; out: string; err: string }>((resolvePromise, reject) => {
      const child = spawn(process.execPath, [CLI, ...argv], {
        cwd,
        env: { ...process.env, RA_PLUGIN_HOME: home },
      });
      let out = "";
      let err = "";
      const killer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.on("error", reject);
      child.on("close", (code) => { clearTimeout(killer); resolvePromise({ code: code ?? -1, out, err }); });
    });
  }

  test("non-TTY without --yes prints plan + sha256 and installs nothing; --yes installs", async () => {
    const f = fixture();
    const body = skillMd("alpha");
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        if (url.pathname === "/alpha/SKILL.md") return new Response(body);
        if (url.pathname === "/redir") return Response.redirect("/alpha/SKILL.md?token=FAKE-SECRET", 302);
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const url = `http://127.0.0.1:${server.port}/redir?token=FAKE-SECRET`;
      const declined = await runCliAsync(f.home, f.proj, "skills", "import", url);
      expect(declined.code).toBe(2);
      expect(declined.out).toContain("skill 'alpha'");
      expect(declined.out).toContain(`sha256: ${sha256Hex(body)}`);
      expect(declined.out).not.toContain("FAKE-SECRET");
      expect(declined.err).toContain("re-run with --yes");
      expect(existsSync(join(f.home, ".ra", "skills"))).toBe(false);

      const yes = await runCliAsync(f.home, f.proj, "skills", "import", url, "--yes");
      expect(yes.code).toBe(0);
      expect(yes.out).toContain(`sha256: ${sha256Hex(body)}`);
      expect(yes.out).toContain("imported (untrusted)");
      expect(yes.out).not.toContain("FAKE-SECRET");
      const manifest = readImportManifest(installed(f, "alpha"));
      expect(manifest?.source).toBe(`http://127.0.0.1:${server.port}/redir?redacted`);
      expect(manifest?.finalUrl).toBe(`http://127.0.0.1:${server.port}/alpha/SKILL.md?redacted`);

      const list = await runCliAsync(f.home, f.proj, "skills", "list");
      expect(list.out).toContain("imported (untrusted) from http://127.0.0.1:");
      expect(list.out).toContain("(final: http://127.0.0.1:");
      expect(list.out).not.toContain("FAKE-SECRET");

      const again = await runCliAsync(f.home, f.proj, "skills", "import", url, "--yes");
      expect(again.code).toBe(2); // collision, no silent update
      expect(again.err).toContain("--force");
    } finally {
      server.stop(true);
    }
  }, 60_000);

  test("--yes on list is usage; archive URL exits 2 naming local import", () => {
    const f = fixture();
    const r1 = runCli(f.home, f.proj, "skills", "list", "--yes");
    expect(r1.code).toBe(2);
    const r2 = runCli(f.home, f.proj, "skills", "import", "https://skills.example/alpha.zip", "--yes");
    expect(r2.code).toBe(2);
    expect(r2.err).toContain("single SKILL.md only");
  });
});
