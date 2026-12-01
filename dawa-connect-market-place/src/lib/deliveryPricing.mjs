export const DELIVERY_PRICING_VERSION = 1;
export const MAX_DELIVERY_ZONES = 5;
export const MAX_DELIVERY_RADIUS_KM = 100;

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function legacyDeliveryZones(source = {}) {
  const upToKm = numberOrNull(source.deliveryRadius ?? source.serviceRadiusKm) ?? 10;
  const deliveryFee = numberOrNull(source.deliveryCharge) ?? 50;
  return [{ upToKm: Math.max(0, upToKm), deliveryFee: Math.max(0, deliveryFee) }];
}

export function normalizeDeliveryZones(source = {}) {
  const supplied = Array.isArray(source.deliveryZones) ? source.deliveryZones : [];
  if (!supplied.length) return legacyDeliveryZones(source);
  let previousRadius = 0;
  let previousFee = -1;
  const normalized = [];
  for (const zone of supplied.slice(0, MAX_DELIVERY_ZONES)) {
    const upToKm = numberOrNull(zone?.upToKm);
    const deliveryFee = numberOrNull(zone?.deliveryFee);
    if (
      upToKm === null
      || upToKm <= previousRadius
      || upToKm > MAX_DELIVERY_RADIUS_KM
      || deliveryFee === null
      || deliveryFee < 0
      || deliveryFee < previousFee
    ) {
      return legacyDeliveryZones(source);
    }
    normalized.push({
      upToKm: Math.round(upToKm * 10) / 10,
      deliveryFee: Math.round(Math.max(0, deliveryFee) * 100) / 100,
    });
    previousRadius = upToKm;
    previousFee = deliveryFee;
  }
  return normalized.length ? normalized : legacyDeliveryZones(source);
}

export function quoteDeliveryZone(source, distanceKm) {
  const distance = numberOrNull(distanceKm);
  if (distance === null || distance < 0) return null;
  const deliveryZones = normalizeDeliveryZones(source);
  const zoneIndex = deliveryZones.findIndex((zone) => distance <= zone.upToKm);
  if (zoneIndex < 0) return null;
  return { ...deliveryZones[zoneIndex], zoneIndex };
}

export function outerDeliveryRadius(source) {
  return normalizeDeliveryZones(source).at(-1)?.upToKm || 0;
}
