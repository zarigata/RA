import { isValidAge, isValidEmail } from "./validate.ts";

export function signupErrors(email: string, age: number): string[] {
  const errors: string[] = [];
  if (!isValidEmail(email)) errors.push("invalid email");
  if (!isValidAge(age)) errors.push("invalid age");
  return errors;
}
