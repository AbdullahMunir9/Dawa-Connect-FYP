import test from "node:test";
import assert from "node:assert/strict";
import { assertSinglePharmacyItems, getPharmacyCart, groupCartItemsByPharmacy } from "./cartGroups.mjs";

const items = [
  { cartItemId: "a", pharmacyId: "p1", pharmacyName: "One", price: 100, quantity: 2, taxRate: 5, deliveryCharge: 40 },
  { cartItemId: "b", pharmacyId: "p2", pharmacyName: "Two", price: 50, quantity: 1, taxRate: 0, deliveryCharge: 20 },
  { cartItemId: "c", pharmacyId: "p1", pharmacyName: "One", price: 200, quantity: 1, taxRate: 5, deliveryCharge: 40 },
];

test("groups independent carts by pharmacy and prices each cart separately", () => {
  const carts = groupCartItemsByPharmacy(items);
  assert.equal(carts.length, 2);
  assert.equal(carts[0].itemCount, 3);
  assert.equal(carts[0].subtotal, 400);
  assert.equal(Object.hasOwn(carts[0], "tax"), false);
  assert.equal(carts[0].deliveryFee, 40);
  assert.equal(carts[0].processingFee, 9);
  assert.equal(carts[0].total, 449);
});

test("selects one pharmacy cart without including another pharmacy", () => {
  const cart = getPharmacyCart(items, "p2");
  assert.equal(cart.items.length, 1);
  assert.equal(cart.items[0].cartItemId, "b");
});

test("accepts only a non-empty single-pharmacy checkout", () => {
  assert.equal(assertSinglePharmacyItems(items), null);
  assert.equal(assertSinglePharmacyItems(items.filter((item) => item.pharmacyId === "p1")), "p1");
  assert.equal(assertSinglePharmacyItems([]), null);
});

test("uses the matching delivery zone for a selected destination", () => {
  const zonedItems = [{
    cartItemId: "zone-item",
    pharmacyId: "zoned-pharmacy",
    pharmacyName: "Zoned",
    price: 100,
    quantity: 1,
    deliveryCharge: 40,
    deliveryRadius: 10,
    deliveryZones: [{ upToKm: 2, deliveryFee: 40 }, { upToKm: 10, deliveryFee: 120 }],
    pharmacyLatitude: 31.5204,
    pharmacyLongitude: 74.3587,
    pharmacyIsOpen: true,
  }];
  const cart = groupCartItemsByPharmacy(zonedItems, { latitude: 31.5204, longitude: 74.4287 })[0];
  assert.equal(cart.deliveryAssessment.canDeliver, true);
  assert.equal(cart.deliveryFee, 120);
  assert.equal(cart.total, 229);
});

test("marks a destination outside all zones as unavailable without showing a false fee", () => {
  const zonedItems = [{
    cartItemId: "far-item", pharmacyId: "p", price: 100, quantity: 1,
    deliveryCharge: 40, deliveryRadius: 2,
    deliveryZones: [{ upToKm: 2, deliveryFee: 40 }],
    pharmacyLatitude: 31.5204, pharmacyLongitude: 74.3587, pharmacyIsOpen: true,
  }];
  const cart = groupCartItemsByPharmacy(zonedItems, { latitude: 31.5204, longitude: 75 })[0];
  assert.equal(cart.canCheckout, false);
  assert.equal(cart.deliveryFee, 0);
  assert.equal(cart.deliveryAssessment.deliveryStatus, "outside-radius");
});
