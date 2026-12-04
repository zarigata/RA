export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isValidAge(age: number): boolean {
  return Number.isInteger(age) && age >= 0 && age <= 150;
}
