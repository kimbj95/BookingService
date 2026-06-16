import { MockInventoryProvider } from './inventory.js';
import { MockPaymentProvider } from './payment.js';

// Shared singletons. In-memory provider state must be the same instance the
// workflow uses across steps, so we construct once here.
export const inventory = new MockInventoryProvider();
export const payment = new MockPaymentProvider();
