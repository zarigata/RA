import { discountedSubtotal, roundCents, shippingFor } from "./pricing.ts";

export interface CartItem { price: number; qty: number }

export function cartTotal(items: CartItem[], discountPct: number): number {
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const discounted = discountedSubtotal(subtotal, discountPct);
  const tax = discounted * 0.1;
  return roundCents(discounted + tax + shippingFor(discounted));
}
