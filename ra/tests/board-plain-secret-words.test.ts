// tests/board-plain-secret-words.test.ts — P9 queue (2026-12-14):
// bare secret-name words in prose ("api_key") passed through
// plainMessageText untranslated into starter plain surfaces, a
// secret value written after such a name passed with it, and the
// step title "AI model setup smoke check" kept the operator word
// "smoke". Starter now reads plain words, hides written values
// with the private warning flag, and says "quick check". Advanced
// keeps the exact raw text (raw fields are never rewritten here).
// Scripted/recorded lanes only — no models, no network.

import { describe, expect, test } from "bun:test";
import {
  plainApprovalText,
  plainDisplayName,
  plainMessageText,
  plainStepTitle,
  plainWorkflowDescription,
} from "../src/server/plain-words.ts";

describe("bare secret-name words", () => {
  test("compound and env-style names become plain words, no warning for a mention", () => {
    expect(plainMessageText("Set your api_key before running."))
      .toEqual({ text: "Set your private key before running.", privateFile: false });
    expect(plainMessageText("The API_KEY is missing.").text)
      .toBe("The private key is missing.");
    expect(plainMessageText("Check the access_token and client_secret values.").text)
      .toBe("Check the private pass and private key values.");
    expect(plainMessageText("Set OPENAI_API_KEY first, then ANTHROPIC_API_KEY.").text)
      .toBe("Set private key first, then private key.");
    expect(plainMessageText("your private_key file and secret key").text)
      .toBe("your private key file and private key");
    expect(plainMessageText("credentials were rejected").text)
      .toBe("private details were rejected");
    expect(plainMessageText("the apiKey and accessToken settings").text)
      .toBe("the private key and private pass settings");
  });

  test("plain English stays plain; usage counts untouched", () => {
    expect(plainMessageText("your password is wrong").text)
      .toBe("your password is wrong");
    expect(plainMessageText("used 500 tokens in total").text)
      .toBe("used 500 tokens in total");
    expect(plainMessageText("password: required").text)
      .toBe("password: required");
    expect(plainMessageText("smoke in the kitchen").text)
      .toBe("smoke in the kitchen");
    // Usage-sense token phrases belong to the workflow swaps
    // ("AI usage limit"), not the secret-name pass.
    expect(plainMessageText("the token limit and budget token").text)
      .toBe("the token limit and budget token");
    // A secret-looking path still reads as a private file + flag:
    // the name pass must not break the path before it is labelled.
    const path = plainApprovalText("edit config/api-token.json");
    expect(path.text).not.toContain("api-token");
    expect(path.privateFile).toBe(true);
  });
});

describe("secret values written after a name", () => {
  test("assignment values hide and flag, name still plain", () => {
    for (const raw of [
      "password: hunter2 was rejected",
      "api_key=abc123xyz",
      'apiKey = "hunter2secret"',
      "refresh_token: abc123xyz",
      "OPENAI_API_KEY=abc123xyz",
    ]) {
      const plain = plainMessageText(raw);
      expect(plain.text).toContain("(hidden)");
      expect(plain.text).not.toContain("hunter2");
      expect(plain.text).not.toContain("abc123xyz");
      expect(plain.text).not.toContain("api_key");
      expect(plain.privateFile).toBe(true);
    }
    expect(plainMessageText("password: hunter2 was rejected").text)
      .toBe("password: (hidden) was rejected");
  });

  test("bearer and known key shapes hide wherever they sit", () => {
    const bearer = plainMessageText("Authorization: Bearer abc.def.ghi rejected");
    expect(bearer.text).toBe("private pass: (hidden) rejected");
    expect(bearer.privateFile).toBe(true);
    for (const raw of [
      "key is sk-1234567890abcdefghij ok",
      "key is ghp_1234567890abcdefghij ok",
      "placeholder __VIBEGUARD_0__ here",
      "-----BEGIN RSA PRIVATE KEY-----",
    ]) {
      const plain = plainMessageText(raw);
      expect(plain.text).toContain("(hidden)");
      expect(plain.text).not.toContain("1234567890");
      expect(plain.text).not.toContain("VIBEGUARD");
      expect(plain.privateFile).toBe(true);
    }
  });

  test("approval text gets the same treatment", () => {
    const plain = plainApprovalText("Write api_key=abc123xyz to settings");
    expect(plain.text).toBe("Write private key=(hidden) to settings");
    expect(plain.privateFile).toBe(true);
  });
});

describe("smoke-check wording", () => {
  test("step title, display name, message and description say quick check", () => {
    expect(plainStepTitle("harness smoke gate").text)
      .toBe("AI model setup quick check");
    expect(plainDisplayName("smoke-check")).toBe("Quick check");
    expect(plainMessageText("the smoke check failed").text)
      .toBe("the quick check failed");
    expect(plainMessageText("smoke tests passed").text)
      .toBe("quick automatic checks passed");
    const desc = plainWorkflowDescription(
      "custom", "Run a smoke check on your api_key setup every morning");
    expect(desc.text).not.toContain("smoke");
    expect(desc.text).not.toContain("api_key");
    expect(desc.text).toContain("quick check");
    expect(desc.text).toContain("private key");
  });
});

describe("hostile input", () => {
  test("paths, huge and empty input never leak secret names or values", () => {
    const plain = plainMessageText(
      "see /home/nick/.env, api_key=abc123xyz, https://x.example/?api_key=abc123xyz");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("abc123xyz");
    expect(plain.text).not.toContain("api_key");
    expect(plain.privateFile).toBe(true);

    const huge = plainMessageText(`${"word ".repeat(2000)}api_key=abc123xyz`);
    expect(huge.text).not.toContain("abc123xyz");
    expect(huge.text).not.toContain("api_key");

    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(42)).toEqual({ text: "", privateFile: false });
  });
});
