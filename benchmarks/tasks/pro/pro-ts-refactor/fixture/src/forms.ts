export function signupErrors(email: string, age: number): string[] {
  const errors: string[] = [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("invalid email");
  if (!(Number.isInteger(age) && age >= 0 && age <= 150)) errors.push("invalid age");
  return errors;
}
