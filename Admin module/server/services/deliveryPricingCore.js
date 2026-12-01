export const DELIVERY_PRICING_VERSION = 1;
export const MAX_DELIVERY_ZONES = 5;
export const MAX_DELIVERY_RADIUS_KM = 100;

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function validationError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

export function legacyDeliveryZones(source = {}) {
  const radius = finiteNumber(source.deliveryRadius ?? source.serviceRadiusKm) ?? 10;
  const fee = finiteNumber(source.deliveryCharge) ?? 50;
  return [{ upToKm: radius, deliveryFee: fee }];
}

export function validateDeliveryZones(value, { allowLegacySource = null } = {}) {
  let zones = value;
  if (!Array.isArray(zones) || zones.length === 0) {
    if (!allowLegacySource) throw validationError('Add at least one delivery zone.');
    zones = legacyDeliveryZones(allowLegacySource);
  }
  if (zones.length > MAX_DELIVERY_ZONES) {
    throw validationError(`A pharmacy can configure up to ${MAX_DELIVERY_ZONES} delivery zones.`);
  }

  let previousRadius = 0;
  let previousFee = -1;
  return zones.map((zone, index) => {
    const upToKm = finiteNumber(zone?.upToKm);
    const deliveryFee = finiteNumber(zone?.deliveryFee);
    const label = `Delivery zone ${index + 1}`;
    if (upToKm === null || upToKm <= 0 || upToKm > MAX_DELIVERY_RADIUS_KM) {
      throw validationError(`${label} radius must be greater than 0 and no more than ${MAX_DELIVERY_RADIUS_KM} km.`);
    }
    if (upToKm <= previousRadius) {
      throw validationError('Delivery-zone radii must increase from the nearest zone to the farthest zone.');
    }
    if (deliveryFee === null || deliveryFee < 0) {
      throw validationError(`${label} fee must be zero or greater.`);
    }
    if (deliveryFee < previousFee) {
      throw validationError('Delivery fees cannot decrease for farther zones.');
    }
    previousRadius = upToKm;
    previousFee = deliveryFee;
    return {
      upToKm: Math.round(upToKm * 10) / 10,
      deliveryFee: Math.round(deliveryFee * 100) / 100,
    };
  });
}

export function deliveryPricingFields(zonesValue, legacySource = {}) {
  const deliveryZones = validateDeliveryZones(zonesValue, { allowLegacySource: legacySource });
  return {
    deliveryZones,
    deliveryPricingVersion: DELIVERY_PRICING_VERSION,
    // Keep these derived legacy fields while older desktop builds are still in use.
    deliveryCharge: deliveryZones[0].deliveryFee,
    deliveryRadius: deliveryZones.at(-1).upToKm,
    serviceRadiusKm: deliveryZones.at(-1).upToKm,
  };
}

export function quoteDeliveryZone(zonesValue, distanceKm, legacySource = {}) {
  const distance = finiteNumber(distanceKm);
  if (distance === null || distance < 0) return null;
  const deliveryZones = validateDeliveryZones(zonesValue, { allowLegacySource: legacySource });
  const zoneIndex = deliveryZones.findIndex((zone) => distance <= zone.upToKm);
  if (zoneIndex < 0) return null;
  return { ...deliveryZones[zoneIndex], zoneIndex, distanceKm: distance };
}
