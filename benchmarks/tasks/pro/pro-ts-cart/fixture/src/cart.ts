import { discountedSubtotal, roundCents, shippingFor } from "./pricing.ts";

export interface CartItem { price: number; qty: number }

export function cartTotal(items: CartItem[], discountPct: number): number {
  const subtotal = items.reduce((s, i) => s + roundCents(i.price * i.qty), 0);
  const tax = subtotal * 0.1;
  const discounted = discountedSubtotal(subtotal + tax, discountPct);
  return roundCents(discounted + shippingFor(discounted));
}
