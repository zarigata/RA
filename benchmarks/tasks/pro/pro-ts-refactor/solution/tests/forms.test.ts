import { test, expect } from "bun:test";
import { signupErrors } from "../src/forms.ts";

test("valid signup has no errors", () => {
  expect(signupErrors("ana@example.com", 30)).toEqual([]);
});

test("invalid email and age are reported", () => {
  expect(signupErrors("nope", 200)).toEqual(["invalid email", "invalid age"]);
  expect(signupErrors("a@b.co", -1)).toEqual(["invalid age"]);
  expect(signupErrors("a@b", 25)).toEqual(["invalid email"]);
});
