import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deliveryPricingFields,
  legacyDeliveryZones,
  quoteDeliveryZone,
  validateDeliveryZones,
} from './deliveryPricingCore.js';

const ZONES = [
  { upToKm: 3, deliveryFee: 50 },
  { upToKm: 7, deliveryFee: 100 },
  { upToKm: 12, deliveryFee: 180 },
];

test('delivery zones are normalized without changing their cumulative meaning', () => {
  assert.deepEqual(validateDeliveryZones(ZONES), ZONES);
  assert.deepEqual(deliveryPricingFields(ZONES), {
    deliveryZones: ZONES,
    deliveryPricingVersion: 1,
    deliveryCharge: 50,
    deliveryRadius: 12,
    serviceRadiusKm: 12,
  });
});

test('legacy single-radius pharmacies remain deliverable as one zone', () => {
  assert.deepEqual(legacyDeliveryZones({ deliveryRadius: 8, deliveryCharge: 75 }), [
    { upToKm: 8, deliveryFee: 75 },
  ]);
});

test('the first cumulative zone containing the customer supplies the fee', () => {
  assert.deepEqual(quoteDeliveryZone(ZONES, 2.2), { ...ZONES[0], zoneIndex: 0, distanceKm: 2.2 });
  assert.deepEqual(quoteDeliveryZone(ZONES, 3), { ...ZONES[0], zoneIndex: 0, distanceKm: 3 });
  assert.deepEqual(quoteDeliveryZone(ZONES, 3.01), { ...ZONES[1], zoneIndex: 1, distanceKm: 3.01 });
  assert.equal(quoteDeliveryZone(ZONES, 12.01), null);
});

test('invalid, ambiguous and commercially unsafe zone configurations are rejected', () => {
  assert.throws(() => validateDeliveryZones([]), /at least one/i);
  assert.throws(() => validateDeliveryZones([{ upToKm: 5, deliveryFee: 50 }, { upToKm: 5, deliveryFee: 70 }]), /must increase/i);
  assert.throws(() => validateDeliveryZones([{ upToKm: 5, deliveryFee: 50 }, { upToKm: 8, deliveryFee: 40 }]), /cannot decrease/i);
  assert.throws(() => validateDeliveryZones([{ upToKm: 101, deliveryFee: 50 }]), /no more than 100/i);
  assert.throws(() => validateDeliveryZones([{ upToKm: 5, deliveryFee: -1 }]), /zero or greater/i);
});
