import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeDeliveryZones,
  outerDeliveryRadius,
  quoteDeliveryZone,
} from "./deliveryPricing.mjs";

test("quotes the first matching delivery zone at each boundary", () => {
  const pharmacy = {
    deliveryZones: [
      { upToKm: 3, deliveryFee: 50 },
      { upToKm: 7, deliveryFee: 90 },
      { upToKm: 12, deliveryFee: 140 },
    ],
  };

  assert.deepEqual(quoteDeliveryZone(pharmacy, 3), { upToKm: 3, deliveryFee: 50, zoneIndex: 0 });
  assert.deepEqual(quoteDeliveryZone(pharmacy, 3.1), { upToKm: 7, deliveryFee: 90, zoneIndex: 1 });
  assert.deepEqual(quoteDeliveryZone(pharmacy, 12), { upToKm: 12, deliveryFee: 140, zoneIndex: 2 });
  assert.equal(quoteDeliveryZone(pharmacy, 12.1), null);
  assert.equal(outerDeliveryRadius(pharmacy), 12);
});

test("converts legacy flat delivery settings into one zone", () => {
  assert.deepEqual(normalizeDeliveryZones({ deliveryRadius: 8, deliveryCharge: 75 }), [
    { upToKm: 8, deliveryFee: 75 },
  ]);
});

test("rejects malformed supplied zones and safely falls back to legacy settings", () => {
  const legacy = { deliveryRadius: 10, deliveryCharge: 60 };

  assert.deepEqual(normalizeDeliveryZones({
    ...legacy,
    deliveryZones: [
      { upToKm: 5, deliveryFee: 80 },
      { upToKm: 4, deliveryFee: 70 },
    ],
  }), [{ upToKm: 10, deliveryFee: 60 }]);

  assert.deepEqual(normalizeDeliveryZones({
    ...legacy,
    deliveryZones: [{ upToKm: 5, deliveryFee: -10 }],
  }), [{ upToKm: 10, deliveryFee: 60 }]);
});
