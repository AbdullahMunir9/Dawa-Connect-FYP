export const MAX_DELIVERY_ZONES = 5;

const finiteNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export function deliveryZonesFromValue(value, legacy = {}) {
  const source = Array.isArray(value) && value.length
    ? value
    : [{
        upToKm: legacy.deliveryRadius ?? legacy.serviceRadiusKm ?? 10,
        deliveryFee: legacy.deliveryCharge ?? legacy.deliveryFee ?? 50,
      }];

  return source.slice(0, MAX_DELIVERY_ZONES).map((zone) => ({
    upToKm: finiteNumber(zone?.upToKm, 0),
    deliveryFee: finiteNumber(zone?.deliveryFee, 0),
  }));
}

export function validateDeliveryZones(value) {
  const zones = deliveryZonesFromValue(value);
  if (!zones.length) return { ok: false, error: 'Add at least one delivery zone.' };
  if (zones.length > MAX_DELIVERY_ZONES) return { ok: false, error: `A maximum of ${MAX_DELIVERY_ZONES} delivery zones is allowed.` };

  for (let index = 0; index < zones.length; index += 1) {
    const zone = zones[index];
    if (!(zone.upToKm > 0 && zone.upToKm <= 100)) {
      return { ok: false, error: `Zone ${index + 1} radius must be between 0.1 and 100 km.` };
    }
    if (zone.deliveryFee < 0) {
      return { ok: false, error: `Zone ${index + 1} delivery fee cannot be negative.` };
    }
    if (index > 0 && zone.upToKm <= zones[index - 1].upToKm) {
      return { ok: false, error: `Zone ${index + 1} radius must be greater than zone ${index}.` };
    }
    if (index > 0 && zone.deliveryFee < zones[index - 1].deliveryFee) {
      return { ok: false, error: `Zone ${index + 1} fee cannot be lower than zone ${index}.` };
    }
  }

  return { ok: true, zones };
}

export function deliveryPricingPayload(value) {
  const result = validateDeliveryZones(value);
  if (!result.ok) throw new Error(result.error);
  const first = result.zones[0];
  const last = result.zones[result.zones.length - 1];
  return {
    deliveryZones: result.zones,
    deliveryCharge: first.deliveryFee,
    deliveryRadius: last.upToKm,
    serviceRadiusKm: last.upToKm,
  };
}

export function deliveryZonesSummary(value) {
  return deliveryZonesFromValue(value)
    .map((zone, index, zones) => {
      const from = index === 0 ? 0 : zones[index - 1].upToKm;
      return `${from}-${zone.upToKm} km: PKR ${zone.deliveryFee}`;
    })
    .join(' | ');
}
