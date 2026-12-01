import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deliveryPricingPayload,
  deliveryZonesFromValue,
  deliveryZonesSummary,
  validateDeliveryZones,
} from './deliveryPricing.mjs';

test('converts an old flat delivery setup into one zone', () => {
  assert.deepEqual(deliveryZonesFromValue(null, { deliveryRadius: 12, deliveryCharge: 75 }), [
    { upToKm: 12, deliveryFee: 75 },
  ]);
});

test('accepts cumulative increasing zones and derives compatibility fields', () => {
  const payload = deliveryPricingPayload([
    { upToKm: 3, deliveryFee: 50 },
    { upToKm: 8, deliveryFee: 100 },
  ]);
  assert.equal(payload.deliveryCharge, 50);
  assert.equal(payload.deliveryRadius, 8);
  assert.equal(payload.serviceRadiusKm, 8);
  assert.match(deliveryZonesSummary(payload.deliveryZones), /0-3 km: PKR 50/);
});

test('rejects overlapping radii and decreasing fees', () => {
  assert.equal(validateDeliveryZones([
    { upToKm: 5, deliveryFee: 50 },
    { upToKm: 5, deliveryFee: 80 },
  ]).ok, false);
  assert.equal(validateDeliveryZones([
    { upToKm: 5, deliveryFee: 80 },
    { upToKm: 10, deliveryFee: 50 },
  ]).ok, false);
});
