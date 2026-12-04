export function roundCents(n: number): number {
  return Math.round(n * 100) / 100;
}

export function discountedSubtotal(subtotal: number, discountPct: number): number {
  return subtotal * (1 - discountPct / 100);
}

export function shippingFor(discounted: number): number {
  return discounted >= 50 ? 0 : 4.99;
}
