import { test, expect } from "bun:test";
import { cartTotal } from "../src/cart.ts";

test("discount applies before tax", () => {
  // subtotal 100, 10% off -> 90, tax 9 -> 99, free shipping (>= 50)
  expect(cartTotal([{ price: 100, qty: 1 }], 10)).toBe(99);
});

test("free shipping at exactly 50 discounted", () => {
  // subtotal 50, no discount, tax 5 -> 55, free shipping
  expect(cartTotal([{ price: 50, qty: 1 }], 0)).toBe(55);
});

test("shipping charged under threshold", () => {
  // subtotal 20, tax 2, shipping 4.99 -> 26.99
  expect(cartTotal([{ price: 20, qty: 1 }], 0)).toBe(26.99);
});

test("rounds once on the final total", () => {
  // 3 x 3.335 = 10.005 -> discount 0 -> tax 1.0005 -> 11.0055 + 4.99 = 15.9955 -> 16.00
  expect(cartTotal([{ price: 3.335, qty: 3 }], 0)).toBe(16);
});
