# Fix cart pricing bugs

The test suite (`bun test`) fails. Pricing rules: a percentage discount applies to the subtotal BEFORE tax; tax is 10% of the discounted subtotal; money rounds to cents once, on the final total; shipping is free when the discounted subtotal is at least 50.00, otherwise 4.99. Fix `src/cart.ts` and/or `src/pricing.ts`. Do not modify the tests.
