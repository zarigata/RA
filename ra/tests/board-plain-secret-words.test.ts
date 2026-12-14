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

describe("secret values stated in plain prose", () => {
  test("copula, quoted, negated, plural and set-to values hide and flag", () => {
    expect(plainMessageText("the password is hunter2"))
      .toEqual({ text: "the password is (hidden)", privateFile: true });
    expect(plainMessageText("your api key is abc123xyz").text)
      .toBe("your private key is (hidden)");
    expect(plainMessageText("the access token was tok_98765").text)
      .toBe("the private pass was (hidden)");
    expect(plainMessageText('password is "correct horse battery"').text)
      .toBe("password is (hidden)");
    expect(plainMessageText("my password is hunter2 please remember").text)
      .toBe("my password is (hidden) please remember");
    expect(plainMessageText("the password is hunter2.").text)
      .toBe("the password is (hidden).");
    expect(plainMessageText("the password isn't hunter2").text)
      .toBe("the password isn't (hidden)");
    expect(plainMessageText("passwords are hunter2").text)
      .toBe("passwords are (hidden)");
    expect(plainMessageText("the password is set to hunter2").text)
      .toBe("the password is set to (hidden)");
    expect(plainMessageText("set the api key to abc123xyz").text)
      .toBe("set the private key to (hidden)");
    expect(plainMessageText("change your password to hunter2 now").text)
      .toBe("change your password to (hidden) now");
    const both = plainMessageText("the password is hunter2 and the token is tok999");
    expect(both.text).toBe("the password is (hidden) and the private pass is (hidden)");
    expect(both.privateFile).toBe(true);
    const approval = plainApprovalText("note: the password is hunter2");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("secret-looking value directly after the name hides; compounds stay", () => {
    expect(plainMessageText("use password hunter2 to log in").text)
      .toBe("use password (hidden) to log in");
    expect(plainMessageText("password manager is open"))
      .toEqual({ text: "password manager is open", privateFile: false });
    expect(plainMessageText("password reset is needed").text)
      .toBe("password reset is needed");
    expect(plainMessageText("the token limit is 5000").text)
      .toBe("the token limit is 5000");
  });

  test("status prose stays readable, no warning", () => {
    for (const raw of [
      "the password is required",
      "the password is wrong",
      "the password is expiring soon",
      "the password is securely stored",
      "password is set",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    expect(plainMessageText("the token is expired"))
      .toEqual({ text: "the private pass is expired", privateFile: false });
    expect(plainMessageText("the api key is missing").privateFile).toBe(false);
    expect(plainMessageText("the api key is safe").privateFile).toBe(false);
  });

  test("hostile prose input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — the password is hunter2, api key is abc123xyz");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("abc123xyz");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(`${"word ".repeat(2000)}the password is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
  });
});

describe("secret values separated, reversed, appositive, plural", () => {
  test("separated from the name by other words hides and flags", () => {
    expect(plainMessageText("the password for the bakery is hunter2"))
      .toEqual({ text: "the password for the bakery is (hidden)", privateFile: true });
    expect(plainMessageText("the api key for production was abc123xyz").text)
      .toBe("the private key for production was (hidden)");
    expect(plainMessageText("the password is called hunter2").text)
      .toBe("the password is called (hidden)");
    expect(plainMessageText("the token that we use is tok999").text)
      .toBe("the private pass that we use is (hidden)");
    const approval = plainApprovalText("note: the password for wifi is hunter2");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("reversed statement hides a secret-looking or quoted value", () => {
    expect(plainMessageText("hunter2 is my password"))
      .toEqual({ text: "(hidden) is my password", privateFile: true });
    expect(plainMessageText("'correct horse' is the api key").text)
      .toBe("(hidden) is the private key");
    expect(plainMessageText("abc123xyz was your access token").text)
      .toBe("(hidden) was your private pass");
  });

  test("appositive and parenthetical values hide", () => {
    expect(plainMessageText("the password, hunter2, was rejected"))
      .toEqual({ text: "the password, (hidden), was rejected", privateFile: true });
    expect(plainMessageText("your api key (abc123xyz) expired").text)
      .toBe("your private key ((hidden)) expired");
  });

  test("plural names read plain; plural assignment and lists hide every value", () => {
    expect(plainMessageText("set your api keys before running"))
      .toEqual({ text: "set your private keys before running", privateFile: false });
    expect(plainMessageText("the access tokens were rotated"))
      .toEqual({ text: "the private passes were rotated", privateFile: false });
    expect(plainMessageText("api keys: hunter2"))
      .toEqual({ text: "private keys: (hidden)", privateFile: true });
    expect(plainMessageText("the api keys are hunter2 and correcthorse9").text)
      .toBe("the private keys are (hidden) and (hidden)");
    expect(plainMessageText("the api keys are hunter2, correcthorse9 and thirdpass7").text)
      .toBe("the private keys are (hidden), (hidden) and (hidden)");
    expect(plainMessageText("api keys: hunter2, correcthorse9").text)
      .toBe("private keys: (hidden), (hidden)");
  });

  test("status and ordinary prose stays readable, no warning", () => {
    for (const raw of [
      "the password is required",
      "the password is wrong",
      "the password for the bakery is required",
      "the password for security is important",
      "the password, as noted, was rejected",
      "5000 is the token limit",
      "john is my password manager",
      "open the password manager",
      "the token limit is 5000",
      "used 500 tokens in total",
      "tokens: 5000 used",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    expect(plainMessageText("the token is expired"))
      .toEqual({ text: "the private pass is expired", privateFile: false });
    expect(plainMessageText("the token (expired) was refreshed"))
      .toEqual({ text: "the private pass (expired) was refreshed", privateFile: false });
    // A hidden value does not swallow the ordinary words after it.
    expect(plainMessageText("the password is hunter2 and the file was saved").text)
      .toBe("the password is (hidden) and the file was saved");
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — hunter2 is my password, the api keys are abc123xyz and tok999");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("abc123xyz");
    expect(plain.text).not.toContain("tok999");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"word ".repeat(2000)}the password for the bakery is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("secret values dash, reversed-adjective, relative, question", () => {
  test("dash appositive hides (em/en/hyphen, unclosed, unspaced)", () => {
    expect(plainMessageText("the password — hunter2 — was rejected"))
      .toEqual({ text: "the password — (hidden) — was rejected", privateFile: true });
    expect(plainMessageText("the password – hunter2 – was rejected").text)
      .toBe("the password – (hidden) – was rejected");
    expect(plainMessageText("the password - hunter2 - was rejected").text)
      .toBe("the password - (hidden) - was rejected");
    expect(plainMessageText("the password — hunter2 was rejected").text)
      .toBe("the password — (hidden) was rejected");
    expect(plainMessageText("the password—hunter2—was rejected").text)
      .toBe("the password—(hidden)—was rejected");
    expect(plainMessageText("your api key — abc123xyz — expired").text)
      .toBe("your private key — (hidden) — expired");
  });

  test("reversed with adjective(s) hides, quoted passphrase first too", () => {
    expect(plainMessageText("hunter2 is my backup password"))
      .toEqual({ text: "(hidden) is my backup password", privateFile: true });
    expect(plainMessageText("hunter2 is my old backup api key").text)
      .toBe("(hidden) is my old backup private key");
    expect(plainMessageText("'correct horse battery' is my backup password").text)
      .toBe("(hidden) is my backup password");
    expect(plainMessageText("abc123xyz is the old access token").text)
      .toBe("(hidden) is the old private pass");
    const approval = plainApprovalText("note: hunter2 is my backup password");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("longer and bare relative separation hides", () => {
    expect(plainMessageText("the password we agreed on yesterday is hunter2"))
      .toEqual({
        text: "the password we agreed on yesterday is (hidden)",
        privateFile: true,
      });
    expect(plainMessageText("the token you gave me last week is abc123xyz").text)
      .toBe("the private pass you gave me last week is (hidden)");
    expect(plainMessageText("the password I set yesterday is hunter2").text)
      .toBe("the password I set yesterday is (hidden)");
    expect(plainMessageText("the password, which we agreed on yesterday, is hunter2").text)
      .toBe("the password, which we agreed on yesterday, is (hidden)");
  });

  test("question form hides a secret-looking or quoted value", () => {
    expect(plainMessageText("my password? hunter2"))
      .toEqual({ text: "my password? (hidden)", privateFile: true });
    expect(plainMessageText("my password? It's hunter2").text)
      .toBe("my password? It's (hidden)");
    expect(plainMessageText("the password? hunter2 was rejected").text)
      .toBe("the password? (hidden) was rejected");
    expect(plainMessageText("my password? 'correct horse battery'").text)
      .toBe("my password? (hidden)");
    expect(plainMessageText("my api key? abc123xyz").text)
      .toBe("my private key? (hidden)");
  });

  test("plural interplay: every list value hides in the new forms", () => {
    expect(plainMessageText(
      "the passwords we agreed on yesterday are hunter2 and correcthorse9").text)
      .toBe("the passwords we agreed on yesterday are (hidden) and (hidden)");
    expect(plainMessageText("my api keys? hunter2 and correcthorse9").text)
      .toBe("my private keys? (hidden) and (hidden)");
    expect(plainMessageText(
      "the api keys — hunter2, correcthorse9 — were rotated").text)
      .toBe("the private keys — (hidden), (hidden) — were rotated");
  });

  test("status and ordinary prose stays readable, no warning", () => {
    for (const raw of [
      "the password is required",
      "the password is wrong",
      "the password — the one for the bakery — is required",
      "the password — sadly — was rejected",
      "password manager",
      "the token limit is 5000",
      "the token limit we set is 5000",
      "the tokens we used this month are 5000",
      "the password policy we agreed on is strict",
      "the password strength we require is high",
      "my password? I forgot it",
      "my password? It's required",
      "the meeting we agreed on yesterday is cancelled",
      "the password we agreed on yesterday is required",
      "the password, which we agreed on yesterday, is required",
      "5000 is my backup token limit",
      "john is my backup password manager",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    expect(plainMessageText("the token is expired"))
      .toEqual({ text: "the private pass is expired", privateFile: false });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — my password? hunter2, abc123xyz is my backup api key");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("abc123xyz");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"password ".repeat(2000)}we agreed on yesterday is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("secret values PIN, exclamation, three-adjective, long-relative", () => {
  test("numeric PIN hides in dash/question/exclamation/reversed/appositive forms", () => {
    expect(plainMessageText("the password — 1234 — was rejected"))
      .toEqual({ text: "the password — (hidden) — was rejected", privateFile: true });
    expect(plainMessageText("the password - 1234 - was rejected").text)
      .toBe("the password - (hidden) - was rejected");
    expect(plainMessageText("my password? 1234"))
      .toEqual({ text: "my password? (hidden)", privateFile: true });
    expect(plainMessageText("my password? It's 1234").text)
      .toBe("my password? It's (hidden)");
    expect(plainMessageText("my password! 1234").text)
      .toBe("my password! (hidden)");
    expect(plainMessageText("1234 is my password").text)
      .toBe("(hidden) is my password");
    expect(plainMessageText("the password, 1234, was rejected").text)
      .toBe("the password, (hidden), was rejected");
    expect(plainMessageText("your password (1234) expired").text)
      .toBe("your password ((hidden)) expired");
    const approval = plainApprovalText("note: my password? 1234");
    expect(approval.text).not.toContain("1234");
    expect(approval.privateFile).toBe(true);
  });

  test("exclamation form hides a secret-looking or quoted value", () => {
    expect(plainMessageText("my password! hunter2"))
      .toEqual({ text: "my password! (hidden)", privateFile: true });
    expect(plainMessageText("my password! It's hunter2").text)
      .toBe("my password! It's (hidden)");
    expect(plainMessageText("my password! hunter2 was rejected").text)
      .toBe("my password! (hidden) was rejected");
    expect(plainMessageText("my password?! hunter2").text)
      .toBe("my password?! (hidden)");
    expect(plainMessageText("my api key! abc123xyz").text)
      .toBe("my private key! (hidden)");
  });

  test("reversed with three adjectives hides", () => {
    expect(plainMessageText("hunter2 is my very old backup password"))
      .toEqual({ text: "(hidden) is my very old backup password", privateFile: true });
    expect(plainMessageText("hunter2 is my very old backup api key").text)
      .toBe("(hidden) is my very old backup private key");
    expect(plainMessageText("1234 is my very old backup password").text)
      .toBe("(hidden) is my very old backup password");
    expect(plainMessageText("'correct horse battery' is my very old backup password").text)
      .toBe("(hidden) is my very old backup password");
  });

  test("relative separation beyond seven words hides", () => {
    expect(plainMessageText(
      "the password we agreed on together at the bakery last Tuesday morning is hunter2"))
      .toEqual({
        text: "the password we agreed on together at the bakery last Tuesday morning is (hidden)",
        privateFile: true,
      });
    expect(plainMessageText(
      "the token you gave me for the shop when we met last week is abc123xyz").text)
      .toBe("the private pass you gave me for the shop when we met last week is (hidden)");
    expect(plainMessageText(
      "the password, which we agreed on together at the bakery last Tuesday, is hunter2").text)
      .toBe("the password, which we agreed on together at the bakery last Tuesday, is (hidden)");
  });

  test("plural interplay: every list value hides in the new forms", () => {
    expect(plainMessageText("my api keys? 1234 and 5678").text)
      .toBe("my private keys? (hidden) and (hidden)");
    expect(plainMessageText("the api keys — 1234, 5678 — were rotated").text)
      .toBe("the private keys — (hidden), (hidden) — were rotated");
    expect(plainMessageText(
      "the passwords we agreed on together at the bakery last Tuesday are hunter2 and 1234").text)
      .toBe("the passwords we agreed on together at the bakery last Tuesday are (hidden) and (hidden)");
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "the password is required",
      "the password is wrong",
      "the token limit is 5000",
      "the password limit is 1234 attempts",
      "the password — 1234 attempts — was the limit",
      "the password — 1234 days — was the expiry",
      "my password? 1234 attempts were made",
      "my password? 1234 tokens were used",
      "my password? I forgot it",
      "my password! I forgot it again",
      "the password — the one for the bakery — is required",
      "5000 is my very old backup token limit",
      "1234 is my password length",
      "john is my very old backup password manager",
      "the password we agreed on together at the bakery last Tuesday morning is required",
      "the password policy we agreed on together at the bakery last Tuesday is strict",
      "the token limit we set for the shop last week is 5000",
      "the tokens we used this month are 5000",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Compound name mention: plain swap only, no warning.
    expect(plainMessageText("access-token is missing"))
      .toEqual({ text: "private pass is missing", privateFile: false });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — my password! hunter2, the password — 1234 — was rejected");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("1234");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"password ".repeat(2000)}we agreed on together at the bakery last Tuesday morning is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("secret values semicolon, four-adjective, beyond-fourteen, parenthetical-relative", () => {
  test("semicolon form hides a secret-looking, quoted or PIN value", () => {
    expect(plainMessageText("my password; hunter2"))
      .toEqual({ text: "my password; (hidden)", privateFile: true });
    expect(plainMessageText("my password; 1234").text)
      .toBe("my password; (hidden)");
    expect(plainMessageText("my password; it's hunter2").text)
      .toBe("my password; it's (hidden)");
    expect(plainMessageText("my api key; abc123xyz").text)
      .toBe("my private key; (hidden)");
    expect(plainMessageText("hunter2; my password").text)
      .toBe("(hidden); my password");
    expect(plainMessageText("1234; my very old backup password").text)
      .toBe("(hidden); my very old backup password");
    const approval = plainApprovalText("note: my password; hunter2");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("reversed with four adjectives hides", () => {
    expect(plainMessageText("hunter2 is my very very old backup password"))
      .toEqual({
        text: "(hidden) is my very very old backup password",
        privateFile: true,
      });
    expect(plainMessageText("hunter2 is my very very old backup api key").text)
      .toBe("(hidden) is my very very old backup private key");
    expect(plainMessageText("1234 is my very very old backup password").text)
      .toBe("(hidden) is my very very old backup password");
    expect(plainMessageText(
      "'correct horse battery' is my very very old backup password").text)
      .toBe("(hidden) is my very very old backup password");
  });

  test("relative separation beyond fourteen words hides", () => {
    expect(plainMessageText(
      "the password we agreed on together at the bakery last Tuesday morning before the shop opened early is hunter2"))
      .toEqual({
        text: "the password we agreed on together at the bakery last Tuesday morning before the shop opened early is (hidden)",
        privateFile: true,
      });
    expect(plainMessageText(
      "the token you gave me for the shop when we met last week before the rain started falling hard is abc123xyz").text)
      .toBe("the private pass you gave me for the shop when we met last week before the rain started falling hard is (hidden)");
  });

  test("parenthetical and dash relative hide the stated value", () => {
    expect(plainMessageText(
      "the password (the one we agreed on yesterday) is hunter2"))
      .toEqual({
        text: "the password (the one we agreed on yesterday) is (hidden)",
        privateFile: true,
      });
    expect(plainMessageText(
      "the password (the one we agreed on yesterday) was 1234").text)
      .toBe("the password (the one we agreed on yesterday) was (hidden)");
    expect(plainMessageText(
      "the api key (the one for the bakery shop) is abc123xyz").text)
      .toBe("the private key (the one for the bakery shop) is (hidden)");
    expect(plainMessageText(
      "the password — the one we agreed on yesterday — is hunter2").text)
      .toBe("the password — the one we agreed on yesterday — is (hidden)");
    expect(plainMessageText(
      "the password (the one we agreed on yesterday), hunter2, was rejected").text)
      .toBe("the password (the one we agreed on yesterday), (hidden), was rejected");
    expect(plainMessageText("my password (the old one); hunter2").text)
      .toBe("my password (the old one); (hidden)");
  });

  test("plural interplay: every list value hides in the new forms", () => {
    expect(plainMessageText("the api keys; hunter2 and correcthorse9").text)
      .toBe("the private keys; (hidden) and (hidden)");
    expect(plainMessageText("the passwords; hunter2, correcthorse9").text)
      .toBe("the passwords; (hidden), (hidden)");
    expect(plainMessageText("my password: hunter2; correcthorse9").text)
      .toBe("my password: (hidden); (hidden)");
    expect(plainMessageText(
      "the api keys (the ones for the bakery) are hunter2, correcthorse9").text)
      .toBe("the private keys (the ones for the bakery) are (hidden), (hidden)");
    expect(plainMessageText(
      "the api keys we agreed on together at the bakery last Tuesday morning before the shop opened early are hunter2, correcthorse9 and thirdpass7").text)
      .toBe("the private keys we agreed on together at the bakery last Tuesday morning before the shop opened early are (hidden), (hidden) and (hidden)");
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "the password is required",
      "the password is wrong",
      "the token limit is 5000",
      "my password; I forgot it",
      "my password; the shop opens at nine",
      "my password; 1234 tokens were used",
      "my password; 1234 attempts were made",
      "the password; it is required",
      "john; my password manager",
      "1234; my password length",
      "5000 is my very very old backup token limit",
      "the password (the one we agreed on yesterday) is required",
      "the password (the one we agreed on yesterday) is wrong",
      "the token limit (the one we set yesterday) is 5000",
      "the password manager (the one we agreed on yesterday) is open",
      "the password — the one we agreed on yesterday — is required",
      "the password (the old one); I forgot it",
      "the password (the old one), the bakery one, was rejected",
      "the tokens (the ones we used this month) are 5000",
      "the password we agreed on together at the bakery last Tuesday morning before the shop opened early is required",
      "the token limit we set together at the bakery last Tuesday morning before the shop opened early is 5000",
      "the tokens we used together at the bakery last Tuesday morning before the shop opened early are 5000",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Compound name mention: plain swap only, no warning.
    expect(plainMessageText("access-token is missing"))
      .toEqual({ text: "private pass is missing", privateFile: false });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — my password; hunter2, the password (the old one) is 1234");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("1234");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"password ".repeat(2000)}we agreed on together at the bakery last Tuesday morning before the shop opened early is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("secret values seven-adjective, beyond-twenty-four, long-parenthetical, slash-pipe-ellipsis, unclosed-appositive", () => {
  test("reversed with seven adjectives hides", () => {
    expect(plainMessageText(
      "hunter2 is my very very very very very very old backup password"))
      .toEqual({
        text: "(hidden) is my very very very very very very old backup password",
        privateFile: true,
      });
    expect(plainMessageText(
      "1234 is my very very very very very very old backup password").text)
      .toBe("(hidden) is my very very very very very very old backup password");
    expect(plainMessageText(
      "'correct horse battery' is my very very very very very very old backup api key").text)
      .toBe("(hidden) is my very very very very very very old backup private key");
  });

  test("relative separation beyond twenty-four words hides, inner copula included", () => {
    expect(plainMessageText(
      "the password we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside is hunter2"))
      .toEqual({
        text: "the password we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside is (hidden)",
        privateFile: true,
      });
    expect(plainMessageText(
      "the password we agreed on is hunter2 and the token is abc123xyz").text)
      .toBe("the password we agreed on is (hidden) and the private pass is (hidden)");
    expect(plainMessageText(
      "the password we agreed on is required and the token is hunter2").text)
      .toBe("the password we agreed on is required and the private pass is (hidden)");
  });

  test("long parenthetical and dash relative hide the stated value", () => {
    expect(plainMessageText(
      "the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is hunter2"))
      .toEqual({
        text: "the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is (hidden)",
        privateFile: true,
      });
    expect(plainMessageText(
      "the password — the one we agreed on together at the bakery last Tuesday morning before the shop opened — is hunter2").text)
      .toBe("the password — the one we agreed on together at the bakery last Tuesday morning before the shop opened — is (hidden)");
    expect(plainMessageText(
      "the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened); hunter2").text)
      .toBe("the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened); (hidden)");
    expect(plainMessageText(
      "the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened), hunter2, was rejected").text)
      .toBe("the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened), (hidden), was rejected");
  });

  test("slash, pipe and ellipsis forms hide, reversed too", () => {
    expect(plainMessageText("my password / hunter2"))
      .toEqual({ text: "my password / (hidden)", privateFile: true });
    expect(plainMessageText("my password/hunter2").text)
      .toBe("my password/(hidden)");
    expect(plainMessageText("my password // hunter2").text)
      .toBe("my password // (hidden)");
    expect(plainMessageText("my password | hunter2").text)
      .toBe("my password | (hidden)");
    expect(plainMessageText("my password... hunter2").text)
      .toBe("my password... (hidden)");
    expect(plainMessageText("my password… hunter2").text)
      .toBe("my password… (hidden)");
    expect(plainMessageText("my password / 1234").text)
      .toBe("my password / (hidden)");
    expect(plainMessageText("my password | it's hunter2").text)
      .toBe("my password | it's (hidden)");
    expect(plainMessageText("my api key / abc123xyz").text)
      .toBe("my private key / (hidden)");
    expect(plainMessageText("hunter2 / my password").text)
      .toBe("(hidden) / my password");
    expect(plainMessageText("hunter2 | my password").text)
      .toBe("(hidden) | my password");
    expect(plainMessageText("hunter2... my password").text)
      .toBe("(hidden)... my password");
    const approval = plainApprovalText("note: my password / hunter2");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("unclosed appositive hides", () => {
    expect(plainMessageText("the password, hunter2 was rejected"))
      .toEqual({ text: "the password, (hidden) was rejected", privateFile: true });
    expect(plainMessageText("the password, 1234 was rejected").text)
      .toBe("the password, (hidden) was rejected");
    expect(plainMessageText("the password, hunter2").text)
      .toBe("the password, (hidden)");
    expect(plainMessageText("the token, abc123xyz expired").text)
      .toBe("the private pass, (hidden) expired");
    expect(plainMessageText("the password, 'correct horse' was rejected").text)
      .toBe("the password, (hidden) was rejected");
  });

  test("plural interplay: every list value hides in the new forms", () => {
    expect(plainMessageText("the passwords / hunter2 and correcthorse9").text)
      .toBe("the passwords / (hidden) and (hidden)");
    expect(plainMessageText("the passwords / hunter2 / correcthorse9").text)
      .toBe("the passwords / (hidden) / (hidden)");
    expect(plainMessageText("the passwords | hunter2 | correcthorse9").text)
      .toBe("the passwords | (hidden) | (hidden)");
    expect(plainMessageText(
      "the passwords we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside are hunter2 and correcthorse9").text)
      .toBe("the passwords we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside are (hidden) and (hidden)");
    expect(plainMessageText(
      "the api keys (the ones we agreed on together at the bakery last Tuesday morning before the shop opened) are hunter2, correcthorse9").text)
      .toBe("the private keys (the ones we agreed on together at the bakery last Tuesday morning before the shop opened) are (hidden), (hidden)");
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "the password is required",
      "the password is wrong",
      "the token limit is 5000",
      "my password... I forgot it again",
      "the password… is required",
      "my password / 1234 tokens were used",
      "my password | 1234 tokens were used",
      "my password... 1234 tokens were used",
      "the password, sadly, was rejected",
      "the password, required as always, was rejected",
      "the password, 1234 attempts in, was rejected",
      "5000 is my very very very very very very old backup token limit",
      "the password (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is required",
      "the password policy (the one we agreed on together at the bakery last Tuesday morning before the shop opened) is strict",
      "the password we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside is required",
      "the token limit we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside is 5000",
      "the password we agreed on is required and the token limit is 5000",
      "the password we agreed on is required and the shop is open",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Ordinary separators keep the plain-name swap only.
    expect(plainMessageText("the password / token screen is confusing"))
      .toEqual({
        text: "the password / private pass screen is confusing",
        privateFile: false,
      });
    expect(plainMessageText("use the password and/or token option"))
      .toEqual({
        text: "use the password and/or private pass option",
        privateFile: false,
      });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — my password / hunter2, the password, 1234 was rejected");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("1234");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"password ".repeat(2000)}we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("markdown/which-is/assignment-pronoun/arrow/reversed-colon forms", () => {
  test("markdown-wrapped names hide their values", () => {
    for (const [raw, plain] of [
      ["**password**: hunter2", "password: (hidden)"],
      ["**password** is hunter2", "password is (hidden)"],
      ["**password:** hunter2", "password: (hidden)"],
      ["`password`: hunter2", "password: (hidden)"],
      ["_password_: hunter2", "password: (hidden)"],
      ["**OPENAI_API_KEY**: hunter2", "private key: (hidden)"],
      ["**api_key** is hunter2", "private key is (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("value stated inside the aside hides (paren, dash, bracket)", () => {
    for (const [raw, plain] of [
      ["the password (which is hunter2) was rejected",
        "the password (which is (hidden)) was rejected"],
      ["the password \u2014 which is hunter2 \u2014 was rejected",
        "the password \u2014 which is (hidden) \u2014 was rejected"],
      ["the password [which is hunter2] was rejected",
        "the password [which is (hidden)] was rejected"],
      ["the password (it is hunter2) was rejected",
        "the password (it is (hidden)) was rejected"],
      ["the api keys (which are hunter2) were rejected",
        "the private keys (which are (hidden)) were rejected"],
      ["the password (which is 'correct horse') was rejected",
        "the password (which is (hidden)) was rejected"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("assignment pronoun and arrow forms hide the value, not the pronoun", () => {
    for (const [raw, plain] of [
      ["password: it is hunter2", "password: it is (hidden)"],
      ["password = it is hunter2", "password = it is (hidden)"],
      ["password: it's hunter2", "password: it's (hidden)"],
      ["password: the value is hunter2", "password: the value is (hidden)"],
      ["password: value hunter2", "password: value (hidden)"],
      ["password: it is 1234", "password: it is (hidden)"],
      ["password -> hunter2", "password -> (hidden)"],
      ["password => hunter2", "password => (hidden)"],
      ["password \u2192 hunter2", "password \u2192 (hidden)"],
      ["password -> 1234", "password -> (hidden)"],
      ["password: it is hunter2 and correcthorse9",
        "password: it is (hidden) and (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("reversed colon/equals/bracketed and bracket values hide", () => {
    for (const [raw, plain] of [
      ["hunter2: my password", "(hidden): my password"],
      ["hunter2 = my password", "(hidden) = my password"],
      ["hunter2: my old backup password", "(hidden): my old backup password"],
      ["1234: my password", "(hidden): my password"],
      ["'correct horse' : my password", "(hidden) : my password"],
      ["(hunter2) is my password", "((hidden)) is my password"],
      ["[1234] is my password", "[(hidden)] is my password"],
      ["password [hunter2] was rejected", "password [(hidden)] was rejected"],
      ["password {hunter2} was rejected", "password {(hidden)} was rejected"],
      ["password [1234] was rejected", "password [(hidden)] was rejected"],
      ["my password, hunter2; was rejected", "my password, (hidden); was rejected"],
      ["the password equals hunter2", "the password equals (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "the password (which is required) was rejected",
      "the password \u2014 which is required \u2014 was rejected",
      "the password (it is required) was rejected",
      "password: it is required",
      "the password [required] was rejected",
      "the password equals the old one",
      "note: my password is required",
      "1234: password attempts were logged",
      "hunter2: password manager is open",
      "**important**: read this first",
      "the **bakery** is open",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Markdown unwrap only: status stays, no warning.
    expect(plainMessageText("**password** is required"))
      .toEqual({ text: "password is required", privateFile: false });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env \u2014 **password**: hunter2, the password (which is 1234) was rejected");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("1234");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"**password** is required. ".repeat(2000)}password: it is hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("punctuation-joiner/see/reads-says forms", () => {
  test("punctuation-joined values hide, name still plain", () => {
    for (const [raw, plain] of [
      ["password.hunter2 was rejected", "password.(hidden) was rejected"],
      ["password#hunter2 was rejected", "password#(hidden) was rejected"],
      ["password@hunter2 was rejected", "password@(hidden) was rejected"],
      ["password+hunter2 was rejected", "password+(hidden) was rejected"],
      ["password~hunter2 was rejected", "password~(hidden) was rejected"],
      ["password*hunter2 was rejected", "password*(hidden) was rejected"],
      ["password%hunter2 was rejected", "password%(hidden) was rejected"],
      ["password&hunter2 was rejected", "password&(hidden) was rejected"],
      ["password!hunter2 was rejected", "password!(hidden) was rejected"],
      ["password?hunter2 was rejected", "password?(hidden) was rejected"],
      ["password$hunter2 was rejected", "password$(hidden) was rejected"],
      ["password^hunter2 was rejected", "password^(hidden) was rejected"],
      ["password<hunter2> was rejected", "password<(hidden)> was rejected"],
      ["password\\hunter2 was rejected", "password\\(hidden) was rejected"],
      ["password_hunter2 was rejected", "password_(hidden) was rejected"],
      ["password-hunter2 was rejected", "password-(hidden) was rejected"],
      ["password--hunter2 was rejected", "password--(hidden) was rejected"],
      ["password..hunter2 was rejected", "password..(hidden) was rejected"],
      ["password. hunter2 was rejected", "password. (hidden) was rejected"],
      ["password . hunter2 was rejected", "password . (hidden) was rejected"],
      ["password# hunter2 was rejected", "password# (hidden) was rejected"],
      ["password @ hunter2 was rejected", "password @ (hidden) was rejected"],
      ["api key.hunter2 was rejected", "private key.(hidden) was rejected"],
      ["api_key#hunter2 was rejected", "private key#(hidden) was rejected"],
      ["OPENAI_API_KEY.hunter2 was rejected",
        "private key.(hidden) was rejected"],
      ["tokens.hunter2 were rejected", "tokens.(hidden) were rejected"],
      ["passwords#hunter2 were rejected", "passwords#(hidden) were rejected"],
      ["password.1234 was rejected", "password.(hidden) was rejected"],
      ["password#1234 was rejected", "password#(hidden) was rejected"],
      ["password.'correct horse' was rejected",
        "password.(hidden) was rejected"],
      ['password#"correct horse" was rejected',
        "password#(hidden) was rejected"],
      ["hunter2.password was rejected", "(hidden).password was rejected"],
      ["hunter2#password", "(hidden)#password"],
      ["1234.password was rejected", "(hidden).password was rejected"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
    const approval = plainApprovalText("note: password.hunter2 was rejected");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("see forms hide the value, not the word see", () => {
    for (const [raw, plain] of [
      ["password see hunter2", "password see (hidden)"],
      ["the password (see hunter2) was rejected",
        "the password (see (hidden)) was rejected"],
      ["password [see hunter2] was rejected",
        "password [see (hidden)] was rejected"],
      ["password \u2014 see hunter2 \u2014 was rejected",
        "password \u2014 see (hidden) \u2014 was rejected"],
      ["the password, see hunter2, was rejected",
        "the password, see (hidden), was rejected"],
      ["password see also hunter2", "password see also (hidden)"],
      ["password (see also: hunter2) was rejected",
        "password (see also: (hidden)) was rejected"],
      ["password: see hunter2", "password: see (hidden)"],
      ["password: see also hunter2", "password: see also (hidden)"],
      ["password is see hunter2", "password is see (hidden)"],
      ["password see 1234", "password see (hidden)"],
      ["password (see 1234) was rejected",
        "password (see (hidden)) was rejected"],
      ["password see 'correct horse'", "password see (hidden)"],
      ["passwords (see hunter2) were rejected",
        "passwords (see (hidden)) were rejected"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("reads/says and stating-verb forms hide the value", () => {
    for (const [raw, plain] of [
      ["the password reads hunter2", "the password reads (hidden)"],
      ["my password says hunter2", "my password says (hidden)"],
      ["the password reads as hunter2", "the password reads as (hidden)"],
      ["my password says: hunter2", "my password says: (hidden)"],
      ["the password reads: hunter2", "the password reads: (hidden)"],
      ["the password read hunter2", "the password read (hidden)"],
      ["the password said hunter2", "the password said (hidden)"],
      ["the passwords say hunter2", "the passwords say (hidden)"],
      ["the password reads 1234", "the password reads (hidden)"],
      ["my password says 'correct horse'", "my password says (hidden)"],
      ["the token reads hunter2", "the private pass reads (hidden)"],
      ["OPENAI_API_KEY reads hunter2", "private key reads (hidden)"],
      ["credentials read hunter2", "private details read (hidden)"],
      ["the password is read as hunter2",
        "the password is read as (hidden)"],
      ["the password was read as hunter2",
        "the password was read as (hidden)"],
      ["the password is shown as hunter2",
        "the password is shown as (hidden)"],
      ["password shown hunter2", "password shown (hidden)"],
      ["the password shows hunter2", "the password shows (hidden)"],
      ["the password displays hunter2", "the password displays (hidden)"],
      ["the password spells hunter2", "the password spells (hidden)"],
      ["the password contains hunter2", "the password contains (hidden)"],
      ["the password holds hunter2", "the password holds (hidden)"],
      ["password: reads hunter2", "password: reads (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("plural interplay: every list value hides in the new forms", () => {
    for (const [raw, plain] of [
      ["api keys see hunter2 and abc123xyz",
        "private keys see (hidden) and (hidden)"],
      ["passwords (see hunter2 and abc123xyz) were rejected",
        "passwords (see (hidden) and (hidden)) were rejected"],
      ["the api keys read hunter2 and abc123xyz",
        "the private keys read (hidden) and (hidden)"],
      ["password.hunter2 and abc123xyz were rejected",
        "password.(hidden) and (hidden) were rejected"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "password is required",
      "the password reads clearly",
      "see the password policy",
      "password see the policy",
      "the password (see the policy) was rejected",
      "my password says it is required",
      "the password reads as required",
      "the password reads well",
      "my password says hello",
      "the password says nothing",
      "see password manager",
      "passwords are required",
      "the tokens read clearly",
      "token limit is 5000",
      "password policy reads clearly",
      "password.manager was rejected",
      "password#1 was rejected",
      "password.12 was rejected",
      "password@home was rejected",
      "password.txt was edited",
      "password-manager is open",
      "token-limit is 5000",
      "password. The next step failed",
      "password# heading",
      "email password@example.com failed",
      "password reads 1234 attempts",
      "password see 1234 tokens",
      "password.1234 attempts were made",
      "password#1234 attempts were made",
      "hunter2.password manager is open",
      "1234.password attempts were logged",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Compound name mention: plain swap only, no warning.
    expect(plainMessageText("access-token is missing"))
      .toEqual({ text: "private pass is missing", privateFile: false });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env \u2014 password.hunter2, the password (see 1234) was rejected");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.text).not.toContain("1234");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"the password reads clearly. ".repeat(2000)}my password says hunter2`);
    expect(huge.text).not.toContain("hunter2");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("plain-word-value/reversed-see forms", () => {
  test("plain-word punctuation-joined values hide, name still plain", () => {
    for (const [raw, plain] of [
      ["password.correcthorse was rejected", "password.(hidden) was rejected"],
      ["password#correcthorse", "password#(hidden)"],
      ["password@correcthorse", "password@(hidden)"],
      ["password+correcthorse", "password+(hidden)"],
      ["password~correcthorse", "password~(hidden)"],
      ["password*correcthorse", "password*(hidden)"],
      ["password%correcthorse", "password%(hidden)"],
      ["password&correcthorse", "password&(hidden)"],
      ["password!correcthorse", "password!(hidden)"],
      ["password?correcthorse", "password?(hidden)"],
      ["password$correcthorse", "password$(hidden)"],
      ["password^correcthorse", "password^(hidden)"],
      ["password<correcthorse>", "password<(hidden)>"],
      ["password\\correcthorse", "password\\(hidden)"],
      ["password_correcthorse", "password_(hidden)"],
      ["password-correcthorse", "password-(hidden)"],
      ["password. correcthorse", "password. (hidden)"],
      ["password . correcthorse", "password . (hidden)"],
      ["password# correcthorse", "password# (hidden)"],
      ["api key.correcthorse", "private key.(hidden)"],
      ["api_key#correcthorse", "private key#(hidden)"],
      ["OPENAI_API_KEY.correcthorse", "private key.(hidden)"],
      ["tokens.correcthorse", "tokens.(hidden)"],
      ["passwords#correcthorse", "passwords#(hidden)"],
      ["correcthorse.password was rejected", "(hidden).password was rejected"],
      ["correcthorse#password", "(hidden)#password"],
      ["password.correct-horse", "password.(hidden)"],
      ["password.sunshine", "password.(hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
    const approval = plainApprovalText("note: password.correcthorse was rejected");
    expect(approval.text).not.toContain("correcthorse");
    expect(approval.privateFile).toBe(true);
  });

  test("plain-word see and reads/says values hide", () => {
    for (const [raw, plain] of [
      ["password see correcthorse", "password see (hidden)"],
      ["password (see correcthorse) was rejected",
        "password (see (hidden)) was rejected"],
      ["password see also correcthorse", "password see also (hidden)"],
      ["password: see correcthorse", "password: see (hidden)"],
      ["password see sunshine", "password see (hidden)"],
      ["password see correct-horse", "password see (hidden)"],
      ["passwords (see correcthorse) were rejected",
        "passwords (see (hidden)) were rejected"],
      ["the password reads correcthorse", "the password reads (hidden)"],
      ["my password says correcthorse", "my password says (hidden)"],
      ["the password reads as correcthorse", "the password reads as (hidden)"],
      ["my password says: correcthorse", "my password says: (hidden)"],
      ["the password read correcthorse", "the password read (hidden)"],
      ["the password said correcthorse", "the password said (hidden)"],
      ["the passwords say correcthorse", "the passwords say (hidden)"],
      ["the token reads correcthorse", "the private pass reads (hidden)"],
      ["OPENAI_API_KEY reads correcthorse", "private key reads (hidden)"],
      ["the password is read as correcthorse",
        "the password is read as (hidden)"],
      ["the password shows correcthorse", "the password shows (hidden)"],
      ["the password displays correcthorse", "the password displays (hidden)"],
      ["the password spells correcthorse", "the password spells (hidden)"],
      ["the password contains correcthorse", "the password contains (hidden)"],
      ["the password holds correcthorse", "the password holds (hidden)"],
      ["password: reads correcthorse", "password: reads (hidden)"],
      ["the password reads correct_horse", "the password reads (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("reversed see hides the value before the name", () => {
    for (const [raw, plain] of [
      ["see hunter2, my password", "see (hidden), my password"],
      ["see also hunter2 \u2014 that's my password",
        "see also (hidden) \u2014 that's my password"],
      ["see also hunter2, that's my password",
        "see also (hidden), that's my password"],
      ["see hunter2 \u2014 my password", "see (hidden) \u2014 my password"],
      ["see hunter2 - my password", "see (hidden) - my password"],
      ["see hunter2 (my password)", "see (hidden) (my password)"],
      ["see hunter2 [my password]", "see (hidden) [my password]"],
      ["see hunter2, the password", "see (hidden), the password"],
      ["see hunter2, your api key", "see (hidden), your private key"],
      ["see hunter2, your api keys", "see (hidden), your private keys"],
      ["see hunter2, OPENAI_API_KEY", "see (hidden), private key"],
      ["see 1234, my password", "see (hidden), my password"],
      ["see 'correct horse', my password", "see (hidden), my password"],
      ["see correcthorse, my password", "see (hidden), my password"],
      ["see sunshine, my password", "see (hidden), my password"],
      ["see also dragonfly \u2014 that's my password",
        "see also (hidden) \u2014 that's my password"],
      ["password.dragonfly", "password.(hidden)"],
      ["the password reads dragonfly", "the password reads (hidden)"],
      ["see hunter2, my old backup password",
        "see (hidden), my old backup password"],
      ["see also: hunter2, my password", "see also: (hidden), my password"],
      ["(see hunter2) my password", "(see (hidden)) my password"],
      ["see hunter2? my password", "see (hidden)? my password"],
      ["see hunter2! my password", "see (hidden)! my password"],
      ["see hunter2; my password", "see (hidden); my password"],
      ["see hunter2: my password", "see (hidden): my password"],
      ["see hunter2 = my password", "see (hidden) = my password"],
      ["see hunter2 / my password", "see (hidden) / my password"],
      ["see hunter2 | my password", "see (hidden) | my password"],
      ["see hunter2... my password", "see (hidden)... my password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
    const approval = plainApprovalText("note: see hunter2, my password");
    expect(approval.text).not.toContain("hunter2");
    expect(approval.privateFile).toBe(true);
  });

  test("plural interplay: every list value hides in the new forms", () => {
    for (const [raw, plain] of [
      ["api keys see correcthorse and staplebattery",
        "private keys see (hidden) and (hidden)"],
      ["the api keys read correcthorse and staplebattery",
        "the private keys read (hidden) and (hidden)"],
      ["password.correcthorse and staplebattery were rejected",
        "password.(hidden) and (hidden) were rejected"],
      ["see hunter2 and abc123xyz, my password",
        "see (hidden) and (hidden), my password"],
      ["see correcthorse and staplebattery, my password",
        "see (hidden) and (hidden), my password"],
      ["see hunter2, abc123xyz, my password",
        "see (hidden), (hidden), my password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "password is required",
      "the password reads clearly",
      "see the password policy",
      "password see the policy",
      "the password (see the policy) was rejected",
      "my password says it is required",
      "the password reads as required",
      "the password reads well",
      "the password reads fine",
      "my password says hello",
      "the password says nothing",
      "password see below",
      "password see docs",
      "see password manager",
      "passwords are required",
      "the tokens read clearly",
      "token limit is 5000",
      "password policy reads clearly",
      "password.manager was rejected",
      "password#1 was rejected",
      "password.12 was rejected",
      "password@home was rejected",
      "password.txt was edited",
      "password-manager is open",
      "token-limit is 5000",
      "password. The next step failed",
      "password# heading",
      "email password@example.com failed",
      "my password? I forgot it",
      "my password? It's required",
      "password reads 1234 attempts",
      "password see 1234 tokens",
      "password.1234 attempts were made",
      "see the docs, my password policy is strict",
      "see the docs, my password manager is open",
      "see hunter2, my password manager is open",
      "see hunter2, my password attempts were logged",
      "see the policy, my password is required",
      "see below, my password is required",
      "see also the password policy",
      "see also, my password is required",
      "see 1234 tokens, my password",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Compound name mention: plain swap only, no warning.
    expect(plainMessageText("access-token is missing"))
      .toEqual({ text: "private pass is missing", privateFile: false });
  });

  test("hostile input never leaks the value or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env \u2014 password.correcthorse, see hunter2, my password");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("correcthorse");
    expect(plain.text).not.toContain("hunter2");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"the password reads clearly. ".repeat(2000)}see correcthorse, my password`);
    expect(huge.text).not.toContain("correcthorse");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("multi-word-passphrase/plain-word-other-slots forms", () => {
  test("multi-word unquoted passphrases hide whole in joiner/see/reads forms", () => {
    for (const [raw, plain] of [
      ["password see correct horse", "password see (hidden)"],
      ["password see sunshine day", "password see (hidden)"],
      ["password.correct horse", "password.(hidden)"],
      ["password#correct horse", "password#(hidden)"],
      ["the password reads correct horse", "the password reads (hidden)"],
      ["my password says sunshine day", "my password says (hidden)"],
      ["password see correct horse battery", "password see (hidden)"],
      ["password see correct horse battery staple", "password see (hidden)"],
      // Bounded phrase: trailing prose stays readable.
      ["password see sunshine day today", "password see (hidden) today"],
      ["the password reads correct horse battery staple today",
        "the password reads (hidden) today"],
      ["password see correct horse battery staple extra",
        "password see (hidden)"],
      ["password see old backup", "password see (hidden)"],
      ["password: sunshine day", "password: (hidden)"],
      ["password: correct horse", "password: (hidden)"],
      ["the password is sunshine day", "the password is (hidden)"],
      ["the password is correct horse", "the password is (hidden)"],
      ["set the password to sunshine day please",
        "set the password to (hidden) please"],
      ["password for the bakery is sunshine day",
        "password for the bakery is (hidden)"],
      ["the password we agreed on yesterday is sunshine day",
        "the password we agreed on yesterday is (hidden)"],
      ["the password (which is sunshine day) was rejected",
        "the password (which is (hidden)) was rejected"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
    const approval = plainApprovalText("note: password see correct horse");
    expect(approval.text).not.toContain("correct horse");
    expect(approval.privateFile).toBe(true);
  });

  test("multi-word reversed see hides the phrase before the name", () => {
    for (const [raw, plain] of [
      ["see sunshine day, my password", "see (hidden), my password"],
      ["see correct horse battery, my password", "see (hidden), my password"],
      ["see sunshine day today, my password", "see (hidden) today, my password"],
      ["see the sunshine day, my password", "see the (hidden), my password"],
      ["see correct horse and staple battery, my password",
        "see (hidden) and (hidden), my password"],
      ["correct horse.password", "(hidden).password"],
      ["the correct horse.password", "the (hidden).password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("plain-word values hide in the other stated slots", () => {
    for (const [raw, plain] of [
      ["the password — correcthorse — was rejected",
        "the password — (hidden) — was rejected"],
      ["the password – correcthorse – was rejected",
        "the password – (hidden) – was rejected"],
      ["the password — correcthorse was rejected",
        "the password — (hidden) was rejected"],
      ["the password — sunshine day — was rejected",
        "the password — (hidden) — was rejected"],
      ["the password, correcthorse, was rejected",
        "the password, (hidden), was rejected"],
      ["the password, correct horse, was rejected",
        "the password, (hidden), was rejected"],
      ["password [correcthorse] was rejected",
        "password [(hidden)] was rejected"],
      ["password {correcthorse} was rejected",
        "password {(hidden)} was rejected"],
      ["password (correcthorse) was rejected",
        "password ((hidden)) was rejected"],
      ["password [sunshine day] was rejected",
        "password [(hidden)] was rejected"],
      ["correcthorse is my password", "(hidden) is my password"],
      ["happiness is my password", "(hidden) is my password"],
      ["sunshine day is my password", "(hidden) is my password"],
      ["the sunshine day is my password", "the (hidden) is my password"],
      ["(correcthorse) is my password", "((hidden)) is my password"],
      ["[correcthorse] is my password", "[(hidden)] is my password"],
      ["(sunshine day) is my password", "((hidden)) is my password"],
      ["my password; correcthorse", "my password; (hidden)"],
      ["my password; it's correcthorse", "my password; it's (hidden)"],
      ["my password; sunshine day", "my password; (hidden)"],
      ["correcthorse; my password", "(hidden); my password"],
      ["sunshine day; my password", "(hidden); my password"],
      ["my password / correcthorse", "my password / (hidden)"],
      ["my password | correcthorse", "my password | (hidden)"],
      ["my password … correcthorse", "my password … (hidden)"],
      ["my password | sunshine day", "my password | (hidden)"],
      ["correcthorse / my password", "(hidden) / my password"],
      ["sunshine day / my password", "(hidden) / my password"],
      ["my password? sunshine day", "my password? (hidden)"],
      ["my password! sunshine day", "my password! (hidden)"],
      ["the password, correcthorse was rejected",
        "the password, (hidden) was rejected"],
      ["the password, sunshine day was rejected",
        "the password, (hidden) was rejected"],
      ["the password, correcthorse", "the password, (hidden)"],
      ["correcthorse: my password", "(hidden): my password"],
      ["correcthorse = my password", "(hidden) = my password"],
      ["sunshine day: my password", "(hidden): my password"],
      ["the password (the old one), correcthorse, was rejected",
        "the password (the old one), (hidden), was rejected"],
      ["the password (the old one); correcthorse",
        "the password (the old one); (hidden)"],
      ["the password (the old one) is sunshine day",
        "the password (the old one) is (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("reversed underscore plain compound and beyond-twelve adjectives hide", () => {
    for (const [raw, plain] of [
      ["correcthorse_password was rejected", "(hidden)_password was rejected"],
      ["correcthorse_api_key", "(hidden)_api_key"],
      ["correcthorse_password_manager is open",
        "(hidden)_password_manager is open"],
      ["hunter2_password_manager is open", "(hidden)_password_manager is open"],
      ["see hunter2, my very very very very very very very very very very very very old backup password",
        "see (hidden), my very very very very very very very very very very very very old backup password"],
      ["see correcthorse, my very very very very very very very very very very very very old backup password",
        "see (hidden), my very very very very very very very very very very very very old backup password"],
      ["hunter2 is my very very very very very very very very very very very very old backup password",
        "(hidden) is my very very very very very very very very very very very very old backup password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("plural interplay: every phrase list value hides", () => {
    for (const [raw, plain] of [
      ["api keys see correct horse and staple battery",
        "private keys see (hidden) and (hidden)"],
      ["api keys are correct horse and staple battery",
        "private keys are (hidden) and (hidden)"],
      ["the passwords are sunshine day and moonlight night",
        "the passwords are (hidden) and (hidden)"],
      ["password: correct horse, api key: staple battery",
        "password: (hidden), private key: (hidden)"],
      ["see sunshine day and moonlight night, my password",
        "see (hidden) and (hidden), my password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "password is required",
      "password is correct",
      "the password is strong",
      "password see the policy",
      "password see correct policy",
      "password see old notes",
      "the password reads clearly now",
      "the password reads correct now",
      "my password says hello there",
      "password see below for details",
      "password see next steps",
      "see the docs today, my password policy is strict",
      "see below now, my password is required",
      "see hello there, my password is required",
      "see the sunshine, my password policy is strict",
      "the password — required — was rejected",
      "the password — which is required — was rejected",
      "the password, sadly, was rejected",
      "the password, the old one, was rejected",
      "the password, yesterday, was rejected",
      "password, which is required, was rejected",
      "password [required] was rejected",
      "password [see below] was rejected",
      "password (required) was rejected",
      "password (the old one) was rejected",
      "sunshine is my password policy",
      "john is my password manager",
      "my password; I forgot it",
      "my password; thanks for your help",
      "my password / username screen",
      "username / password",
      "my password... I forgot it",
      "my password? I forgot it",
      "reminder: my password is required",
      "correcthorse: password manager",
      "password.manager was rejected",
      "password#1 was rejected",
      "password.txt was edited",
      "my_password is required",
      "old_password is required",
      "backup_password is required",
      "current_password is required",
      "my_password_manager is open",
      "password_manager is open",
      "password see today",
      "password reads today",
      "password see 1234 attempts",
      "password is 1234 attempts",
      "password: 1234 attempts",
      "my password; 1234 tokens were used",
      "token limit is 5000",
      "the tokens we used this month are 5000",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    expect(plainMessageText("OPENAI_API_KEY is required"))
      .toEqual({ text: "private key is required", privateFile: false });
    expect(plainMessageText("my password / token screen"))
      .toEqual({ text: "my password / private pass screen", privateFile: false });
    expect(plainMessageText("access_token is missing"))
      .toEqual({ text: "private pass is missing", privateFile: false });
  });

  test("hostile input never leaks the phrase or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — password see correct horse, see sunshine day, my password");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("correct horse");
    expect(plain.text).not.toContain("sunshine day");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"the password reads clearly now. ".repeat(2000)}see sunshine day, my password`);
    expect(huge.text).not.toContain("sunshine day");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
  });
});

describe("adjacent/no-separator/long-phrase/numeric/guard-first/env forms", () => {
  test("adjacent plain value hides bare or before a status/time tail", () => {
    for (const [raw, plain] of [
      ["password correcthorse", "password (hidden)"],
      ["password sunshine day", "password (hidden)"],
      ["my password correcthorse was rejected",
        "my password (hidden) was rejected"],
      ["password sunshine day today", "password (hidden) today"],
      ["password correct horse battery", "password (hidden)"],
      ["api key correcthorse", "private key (hidden)"],
      ["password 1234 was rejected", "password (hidden) was rejected"],
      ["password correcthorse.", "password (hidden)."],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
    expect(plainMessageText(
      "Morning check for the bakery. password sunshine day. see hello moonlight my password."))
      .toEqual({
        text: "Morning check for the bakery. password (hidden). see (hidden) my password.",
        privateFile: true,
      });
    expect(plainMessageText(
      "Morning check for the bakery. password sunshine day. see hello moonlight my password. password: alpha bravo charlie delta echo. correcthorse_password manager is open. openai_api_key is required."))
      .toEqual({
        text: "Morning check for the bakery. password (hidden). see (hidden) my password. password: (hidden). (hidden)_password manager is open. private key is required.",
        privateFile: true,
      });
    expect(plainApprovalText("password correcthorse, see sunshine day my password"))
      .toEqual({ text: "password (hidden), see (hidden) my password", privateFile: true });
  });

  test("reversed see without a separator hides the value", () => {
    for (const [raw, plain] of [
      ["see sunshine day my password", "see (hidden) my password"],
      ["see correcthorse my password", "see (hidden) my password"],
      ["see sunshine day my old backup password",
        "see (hidden) my old backup password"],
      ["see alpha bravo charlie delta echo my password",
        "see (hidden) my password"],
      ["see sunshine day my passwords", "see (hidden) my passwords"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("phrases beyond four words hide whole, up to sixteen", () => {
    for (const [raw, plain] of [
      ["password: alpha bravo charlie delta echo", "password: (hidden)"],
      ["password is alpha bravo charlie delta echo foxtrot golf hotel",
        "password is (hidden)"],
      ["see alpha bravo charlie delta echo, my password",
        "see (hidden), my password"],
      ["alpha bravo charlie delta echo is my password",
        "(hidden) is my password"],
      ["password: alpha bravo charlie delta echo foxtrot golf hotel india",
        "password: (hidden)"],
      ["password: sunshine day today please",
        "password: (hidden) today please"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("numeric and symbol phrase words hide with the phrase", () => {
    for (const [raw, plain] of [
      ["password: sunshine 1234 day", "password: (hidden)"],
      ["password see sunshine 1234 day", "password see (hidden)"],
      ["sunshine 1234 day is my password", "(hidden) is my password"],
      ["password: 1234 sunshine day", "password: (hidden)"],
      ["password: sunshine $ day", "password: (hidden)"],
      ["password: sunshine ! day", "password: (hidden)"],
      ["password: sunshine #1234 day", "password: (hidden)"],
      ["password: sunshine 1234 attempts",
        "password: (hidden) 1234 attempts"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("guard-first phrases hide whole in stated slots", () => {
    for (const [raw, plain] of [
      ["password: hello sunshine", "password: (hidden)"],
      ["password see hello sunshine", "password see (hidden)"],
      ["hello sunshine is my password", "(hidden) is my password"],
      ["see hello sunshine, my password", "see (hidden), my password"],
      ["my password says hello sunshine", "my password says (hidden)"],
      ["password: welcome sunshine day", "password: (hidden)"],
      ["password: thanks sunshine", "password: (hidden)"],
      ["password: below sunshine", "password: (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("inner-relative plain phrases hide, soft or not", () => {
    for (const [raw, plain] of [
      ["the password we agreed on, which is sunshine day, was rejected",
        "the password we agreed on, which is (hidden), was rejected"],
      ["the password, which is correct horse, was rejected",
        "the password, which is (hidden), was rejected"],
      ["the password, which reads sunshine day, was rejected",
        "the password, which reads (hidden), was rejected"],
      ["the password (the one which is sunshine day) was rejected",
        "the password (the one which is (hidden)) was rejected"],
      ["the password we agreed on is sunshine day and the token limit is 5000",
        "the password we agreed on is (hidden) and the token limit is 5000"],
      ["the password we agreed on sunshine day was rejected",
        "the password we agreed on (hidden) was rejected"],
      ["the password for the bakery sunshine day",
        "the password for the bakery (hidden)"],
      ["the password we use, sunshine day, was rejected",
        "the password we use, (hidden), was rejected"],
      ["the password (the one we agreed on) sunshine day",
        "the password (the one we agreed on) (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("lowercase known env names read plain, stated compounds hide", () => {
    for (const [raw, plain] of [
      ["openai_api_key", "private key"],
      ["openai_api_key is required", "private key is required"],
      ["my_openai_api_key", "my private key"],
      ["open_ai_api_key", "private key"],
      ["anthropic_api_key expired", "private key expired"],
      ["openai_access_token", "private pass"],
      ["session_token expired", "private pass expired"],
      ["csrf_token is required", "private pass is required"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: false });
    }
    for (const [raw, plain] of [
      ["openai_api_key is correcthorse", "private key is (hidden)"],
      ["session_token is correcthorse", "private pass is (hidden)"],
      ["openai_api_key correcthorse", "private key (hidden)"],
      ["correcthorse_api_key", "(hidden)_api_key"],
      ["sunshine_password was rejected", "(hidden)_password was rejected"],
      ["correcthorse_password is sunshine day",
        "(hidden)_password is (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("reversed adjectives beyond twenty-four and space follower hide", () => {
    const very25 = "very ".repeat(25);
    const very64 = "very ".repeat(64);
    expect(plainMessageText(`correcthorse is my ${very25}old backup password`))
      .toEqual({ text: `(hidden) is my ${very25}old backup password`, privateFile: true });
    expect(plainMessageText(`see correcthorse, my ${very64}password`))
      .toEqual({ text: `see (hidden), my ${very64}password`, privateFile: true });
    expect(plainMessageText(`correcthorse: my ${very25}password`))
      .toEqual({ text: `(hidden): my ${very25}password`, privateFile: true });
    for (const [raw, plain] of [
      ["correcthorse_password manager", "(hidden)_password manager"],
      ["correcthorse_password manager is open",
        "(hidden)_password manager is open"],
      ["correcthorse_token limit", "(hidden)_token limit"],
      ["hunter2_password manager", "(hidden)_password manager"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("plural interplay: adjacent and list phrase values hide", () => {
    for (const [raw, plain] of [
      ["passwords sunshine day and moonlight night",
        "passwords (hidden) and (hidden)"],
      ["api keys correct horse and staple battery",
        "private keys (hidden) and (hidden)"],
      ["password: hello sunshine, api key: welcome moonlight",
        "password: (hidden), private key: (hidden)"],
      ["see hello sunshine and welcome moonlight, my password",
        "see (hidden) and (hidden), my password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "password manager",
      "password policy",
      "password is required",
      "password manager is open",
      "password policy is strict",
      "password security tips",
      "password recovery email",
      "password change form",
      "password history",
      "password vault",
      "password generator",
      "password expiry date",
      "password strength checker",
      "password reset link",
      "password policy document",
      "password expires today",
      "password hello",
      "password hello there friend",
      "password welcome home",
      "password thanks for that",
      "password sunshine day is a nice phrase",
      "see the docs my password policy",
      "see below my password is required",
      "see hunter2 my password manager is open",
      "see sunshine day my password manager",
      "password see next steps",
      "my password says hello there",
      "my password says please remember",
      "the password, as noted, was rejected",
      "the password, which is required, was rejected",
      "the password for the bakery manager is open",
      "the password for the bakery security tips",
      "password is open",
      "the password is expiring soon",
      "Set your private key before running.",
      "1234: password attempts were logged",
      "password see 1234 tokens",
      "password: 1234 attempts",
      "password 1234 attempts",
      "token limit is 5000",
      "hunter2.password manager is open",
      "my_password manager is open",
      "old_password manager",
      "my_password is required",
      "password_manager is open",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    expect(plainMessageText("token 5000"))
      .toEqual({ text: "private pass 5000", privateFile: false });
    expect(plainMessageText("token usage report"))
      .toEqual({ text: "token usage report", privateFile: false });
    expect(plainMessageText("token budget report"))
      .toEqual({ text: "token budget report", privateFile: false });
  });

  test("hostile input never leaks the phrase or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — password sunshine day, see hello moonlight my password, openai_api_key is required");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("sunshine day");
    expect(plain.text).not.toContain("hello moonlight");
    expect(plain.text).toContain("private key is required");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"the password reads clearly now. ".repeat(2000)}see sunshine 1234 day my password`);
    expect(huge.text).not.toContain("sunshine 1234 day");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
    expect(plainApprovalText(undefined)).toEqual({ text: "", privateFile: false });
  });
});

describe("long-phrase/guard-position/env-prefix/follower forms", () => {
  test("phrases beyond eight words hide whole, up to sixteen", () => {
    for (const [raw, plain] of [
      ["password: one two three four five six seven eight nine",
        "password: (hidden)"],
      ["password: one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen",
        "password: (hidden)"],
      ["the password is one two three four five six seven eight nine ten",
        "the password is (hidden)"],
      ["one two three four five six seven eight nine is my password",
        "(hidden) is my password"],
      ["see one two three four five six seven eight nine, my password",
        "see (hidden), my password"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("adjacent greeting-first values hide, other guard-first stays", () => {
    for (const [raw, plain] of [
      ["password hello sunshine", "password (hidden)"],
      ["password hi sunshine day was rejected", "password (hidden) was rejected"],
      ["my password welcome sunshine was rejected",
        "my password (hidden) was rejected"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("guard-middle phrases hide whole", () => {
    for (const [raw, plain] of [
      ["password: sunshine hello day", "password: (hidden)"],
      ["password: sunshine see day", "password: (hidden)"],
      ["sunshine hello day is my password", "(hidden) is my password"],
      ["the password is sunshine hello day today",
        "the password is (hidden) today"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("symbol-first phrases hide whole", () => {
    for (const [raw, plain] of [
      ["password: $ sunshine day", "password: (hidden)"],
      ["password: ! sunshine day", "password: (hidden)"],
      ["password see $ sunshine day", "password see (hidden)"],
      ["password see ! sunshine day", "password see (hidden)"],
      ["password: $sunshine day", "password: (hidden)"],
      ["password: !", "password: (hidden)"],
      ["the password is $ sunshine day", "the password is (hidden)"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: true });
    }
  });

  test("unknown scope env names read plain, no warning", () => {
    for (const [raw, plain] of [
      ["bakery_password", "password"],
      ["shop_token", "private pass"],
      ["the bakery_password is set", "the password is set"],
      ["store_token is required", "private pass is required"],
      ["office_password_manager", "password manager"],
      ["home_password", "password"],
      ["set bakery_password to hunter2", "set password to (hidden)"],
    ] as const) {
      const flag = raw.includes("hunter2");
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: flag });
    }
    // A stated plain compound still hides its prefix.
    expect(plainMessageText("sunshine_password was rejected"))
      .toEqual({ text: "(hidden)_password was rejected", privateFile: true });
    expect(plainMessageText("set correcthorse_password to hunter2"))
      .toEqual({ text: "set (hidden)_password to (hidden)", privateFile: true });
  });

  test("env compound follower reads plain", () => {
    for (const [raw, plain] of [
      ["openai_api_key_manager", "private key manager"],
      ["the openai_api_key_manager tool", "the private key manager tool"],
      ["OPENAI_API_KEY_MANAGER", "private key manager"],
      ["api_key_manager", "private key manager"],
      ["bakery_password_manager", "password manager"],
      ["my_openai_api_key_manager", "my private key manager"],
    ] as const) {
      expect(plainMessageText(raw)).toEqual({ text: plain, privateFile: false });
    }
  });

  test("reversed adjectives beyond sixty-four hide", () => {
    for (const raw of [
      `hunter2 is my ${"very ".repeat(70)}old password`,
      `hunter2; my ${"very ".repeat(70)}old password`,
      `hunter2: my ${"very ".repeat(100)}old password`,
    ]) {
      const plain = plainMessageText(raw);
      expect(plain.text.startsWith("(hidden)")).toBe(true);
      expect(plain.text).not.toContain("hunter2");
      expect(plain.privateFile).toBe(true);
    }
  });

  test("status, ordinary and counting prose stays readable, no warning", () => {
    for (const raw of [
      "password hello",
      "password hello there",
      "password hello there friend",
      "password welcome home",
      "password manager opens",
      "password docs sunshine",
      "password below sunshine",
      "hello sunshine is a nice greeting",
      "the bakery password policy",
      "three passwords were rotated",
      "password is required",
      "token limit is 5000",
      "my_password_manager is open",
      "password_manager is open",
      "the password we agreed on together at the bakery last Tuesday morning before the shop opened early while the rain was falling hard outside is required",
    ]) {
      expect(plainMessageText(raw)).toEqual({ text: raw, privateFile: false });
    }
    // Guard word before ordinary words ends the phrase there.
    expect(plainMessageText("password: sunshine hello there"))
      .toEqual({ text: "password: (hidden) hello there", privateFile: true });
    expect(plainMessageText("password: sunshine manager opens"))
      .toEqual({ text: "password: (hidden) manager opens", privateFile: true });
  });

  test("hostile input never leaks the phrase or a path", () => {
    const plain = plainMessageText(
      "see /home/nick/.env — password hello sunshine, password: $ moonlight day, bakery_password is required");
    expect(plain.text).not.toContain("/home/nick");
    expect(plain.text).not.toContain("hello sunshine");
    expect(plain.text).not.toContain("moonlight");
    expect(plain.text).toContain("password is required");
    expect(plain.privateFile).toBe(true);
    const huge = plainMessageText(
      `${"the password reads clearly now. ".repeat(2000)}password: sunshine hello day`);
    expect(huge.text).not.toContain("sunshine hello day");
    expect(huge.privateFile).toBe(true);
    expect(plainMessageText("")).toEqual({ text: "", privateFile: false });
    expect(plainMessageText(null)).toEqual({ text: "", privateFile: false });
    expect(plainApprovalText(undefined)).toEqual({ text: "", privateFile: false });
  });
});
