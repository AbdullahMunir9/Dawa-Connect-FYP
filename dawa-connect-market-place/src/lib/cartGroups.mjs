import { PLATFORM_PROCESSING_FEE, processingFeeFor } from "./pricing.mjs";
import { assessPharmacyDelivery } from "./deliveryRanking.mjs";

function amount(value) {
  return Math.max(0, Number(value) || 0);
}

export function groupCartItemsByPharmacy(items, destination = null) {
  const groups = new Map();

  for (const item of Array.isArray(items) ? items : []) {
    const pharmacyId = String(item?.pharmacyId || "").trim();
    if (!pharmacyId) continue;

    if (!groups.has(pharmacyId)) {
      groups.set(pharmacyId, {
        pharmacyId,
        pharmacyName: String(item.pharmacyName || "Registered Pharmacy"),
        timing: String(item.timing || "Delivery timing not available"),
        deliveryType: String(item.deliveryType || "Standard delivery"),
        items: [],
      });
    }
    groups.get(pharmacyId).items.push(item);
  }

  return [...groups.values()].map((group) => {
    const itemCount = group.items.reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0);
    const subtotal = group.items.reduce(
      (sum, item) => sum + amount(item.price) * Math.max(1, Number(item.quantity) || 1),
      0,
    );
    const firstItem = group.items[0];
    const assessment = destination ? assessPharmacyDelivery({
      latitude: firstItem?.pharmacyLatitude,
      longitude: firstItem?.pharmacyLongitude,
      deliveryRadius: firstItem?.deliveryRadius,
      deliveryZones: firstItem?.deliveryZones,
      deliveryCharge: firstItem?.deliveryCharge,
      isOpen: firstItem?.pharmacyIsOpen !== false,
    }, destination) : null;
    const deliveryFee = assessment
      ? (assessment.canDeliver ? amount(assessment.deliveryCharge) : 0)
      : amount(firstItem?.deliveryCharge);
    const processingFee = processingFeeFor(subtotal);

    return {
      ...group,
      itemCount,
      subtotal,
      deliveryFee,
      deliveryAssessment: assessment,
      canCheckout: assessment ? assessment.canDeliver : true,
      processingFee,
      total: subtotal + deliveryFee + processingFee,
    };
  });
}

export function getPharmacyCart(items, pharmacyId, destination = null) {
  const key = String(pharmacyId || "").trim();
  return groupCartItemsByPharmacy(items, destination).find((group) => group.pharmacyId === key) || null;
}

export function assertSinglePharmacyItems(items) {
  const pharmacyIds = new Set(
    (Array.isArray(items) ? items : [])
      .map((item) => String(item?.pharmacyId || "").trim())
      .filter(Boolean),
  );
  return pharmacyIds.size === 1 ? [...pharmacyIds][0] : null;
}

export const CART_PROCESSING_FEE = PLATFORM_PROCESSING_FEE;
