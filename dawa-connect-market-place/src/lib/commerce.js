import "server-only";

import { randomBytes, randomUUID } from "crypto";
import mongoose from "mongoose";
import { getCommerceDatabases } from "@/lib/pharmacyCatalog";
import { assessPharmacyDelivery } from "@/lib/deliveryRanking.mjs";
import { PLATFORM_PROCESSING_FEE } from "@/lib/pricing.mjs";

export class CommerceError extends Error {
  constructor(message, status = 400, code = "COMMERCE_ERROR") {
    super(message);
    this.name = "CommerceError";
    this.status = status;
    this.code = code;
  }
}

export async function quotePharmacyDelivery({ pharmacyId, latitude, longitude } = {}) {
  if (!mongoose.isValidObjectId(String(pharmacyId || ""))) {
    throw new CommerceError("Select a valid pharmacy cart", 400, "INVALID_PHARMACY");
  }
  const destination = { latitude: Number(latitude), longitude: Number(longitude) };
  if (!Number.isFinite(destination.latitude) || !Number.isFinite(destination.longitude)) {
    throw new CommerceError("Select a precise delivery destination", 400, "DELIVERY_LOCATION_REQUIRED");
  }
  const { pharmacyDb } = await getCommerceDatabases();
  const user = await pharmacyDb.collection("users").findOne({
    _id: new mongoose.Types.ObjectId(String(pharmacyId)),
    approvalStatus: { $regex: /^approved$/i },
    status: { $not: { $regex: /^suspended$/i } },
  });
  if (!user) throw new CommerceError("This pharmacy is not available", 404, "PHARMACY_UNAVAILABLE");
  const profile = await pharmacyDb.collection("profiles").findOne({ ownerId: String(pharmacyId) });
  const assessment = assessPharmacyDelivery({
    latitude: profile?.latitude ?? user.latitude,
    longitude: profile?.longitude ?? user.longitude,
    deliveryRadius: profile?.deliveryRadius ?? user.serviceRadiusKm,
    deliveryZones: profile?.deliveryZones ?? user.deliveryZones,
    deliveryCharge: profile?.deliveryCharge ?? user.deliveryCharge,
    isOpen: String(profile?.status || "Open").toLowerCase() === "open",
  }, destination);
  return {
    ...assessment,
    pharmacyId: String(pharmacyId),
    deliveryFee: assessment.canDeliver ? money(assessment.deliveryCharge) : null,
    deliveryPricingVersion: Number(profile?.deliveryPricingVersion ?? user.deliveryPricingVersion ?? 1),
  };
}

function money(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function orderNumber() {
  const time = Date.now().toString(36).toUpperCase();
  const random = randomBytes(3).toString("hex").toUpperCase();
  return `DC-${time}-${random}`;
}

function normalizeItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new CommerceError("Your cart is empty", 400, "EMPTY_CART");
  }
  if (items.length > 100) {
    throw new CommerceError("A single order cannot contain more than 100 cart lines", 400, "CART_TOO_LARGE");
  }

  const merged = new Map();
  for (const item of items) {
    const productId = String(item?.productId || item?.id || "");
    const pharmacyId = String(item?.pharmacyId || "");
    const quantity = Number(item?.quantity);
    if (!mongoose.isValidObjectId(productId) || !mongoose.isValidObjectId(pharmacyId)) {
      throw new CommerceError("Your cart contains a product that is no longer available", 409, "INVALID_CART_ITEM");
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new CommerceError("Every cart quantity must be between 1 and 999", 400, "INVALID_QUANTITY");
    }
    const key = `${pharmacyId}:${productId}`;
    const existing = merged.get(key);
    if (existing) existing.quantity += quantity;
    else merged.set(key, { productId, pharmacyId, quantity });
  }
  return [...merged.values()];
}

function addressText(address) {
  return [address.line1, address.line2, address.city, address.province, address.postalCode]
    .filter(Boolean)
    .join(", ");
}

function normalizeDeliveryAddress(address) {
  const limits = {
    label: 40,
    fullName: 100,
    phone: 30,
    line1: 200,
    line2: 200,
    area: 100,
    city: 100,
    province: 100,
    postalCode: 30,
  };
  const normalized = {};
  for (const [field, limit] of Object.entries(limits)) {
    normalized[field] = String(address?.[field] || "").trim().slice(0, limit);
  }
  normalized.label ||= "Delivery";

  const hasLatitude = address?.latitude !== undefined && address?.latitude !== null && address?.latitude !== "";
  const hasLongitude = address?.longitude !== undefined && address?.longitude !== null && address?.longitude !== "";
  if (hasLatitude !== hasLongitude) {
    throw new CommerceError("Choose a valid delivery location", 400, "INVALID_DELIVERY_LOCATION");
  }
  if (hasLatitude) {
    normalized.latitude = Number(address.latitude);
    normalized.longitude = Number(address.longitude);
    if (!Number.isFinite(normalized.latitude) || normalized.latitude < -90 || normalized.latitude > 90 ||
      !Number.isFinite(normalized.longitude) || normalized.longitude < -180 || normalized.longitude > 180) {
      throw new CommerceError("Choose a valid delivery location", 400, "INVALID_DELIVERY_LOCATION");
    }
  }

  for (const field of ["fullName", "phone", "line1", "city"]) {
    if (!normalized[field]) {
      throw new CommerceError(`Delivery address ${field} is required`, 400, "INVALID_ADDRESS");
    }
  }
  return normalized;
}

function normalizeCancellationReason(value) {
  return Array.from(String(value || ""))
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? " " : character;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function marketplaceOrderView(order) {
  if (!order) return null;
  return {
    ...order,
    _id: String(order._id),
    userId: order.userId ? String(order.userId) : null,
    guestSessionHash: undefined,
  };
}

/**
 * Cancels an unconfirmed one-pharmacy marketplace order and restores every
 * unit reserved during checkout. Customer ownership, the marketplace order,
 * the pharmacy order and inventory are all checked and changed in one MongoDB
 * transaction so a pharmacy confirmation racing this request cannot produce
 * a cancelled order with missing stock.
 */
export async function cancelPendingCommerceOrder({ userId, guestSessionHash, orderId, reason }) {
  const isRegisteredCustomer = mongoose.isValidObjectId(userId);
  const isGuestCustomer = /^[a-f0-9]{64}$/.test(String(guestSessionHash || ""));
  if (!isRegisteredCustomer && !isGuestCustomer) {
    throw new CommerceError("A customer session is required", 401, "UNAUTHORIZED");
  }

  const normalizedOrderId = String(orderId || "").trim().slice(0, 100);
  if (!normalizedOrderId) throw new CommerceError("Order not found", 404, "ORDER_NOT_FOUND");
  const cancellationReason = normalizeCancellationReason(reason);
  const permittedOwners = [];
  if (isRegisteredCustomer) permittedOwners.push({ userId: new mongoose.Types.ObjectId(userId) });
  if (isGuestCustomer) {
    permittedOwners.push({
      guestSessionHash: String(guestSessionHash),
      guestAccessExpiresAt: { $gt: new Date() },
    });
  }
  const ownerFilter = permittedOwners.length === 1 ? permittedOwners[0] : { $or: permittedOwners };

  const { client, marketplaceDb, pharmacyDb } = await getCommerceDatabases();
  const session = client.startSession();
  let cancelledOrder;

  try {
    await session.withTransaction(async () => {
      const orders = marketplaceDb.collection("orders");
      const order = await orders.findOne({ orderId: normalizedOrderId, ...ownerFilter }, { session });
      if (!order) throw new CommerceError("Order not found", 404, "ORDER_NOT_FOUND");
      if (order.status === "Cancelled") {
        cancelledOrder = order;
        return;
      }

      const fulfillment = Array.isArray(order.fulfillments) && order.fulfillments.length === 1
        ? order.fulfillments[0]
        : null;
      if (order.status !== "Processing" || !fulfillment || fulfillment.status !== "Pending") {
        throw new CommerceError(
          "The pharmacy has already confirmed this order. Request cancellation from the live chat instead.",
          409,
          "CANCELLATION_REQUEST_REQUIRED",
        );
      }

      const pharmacyOrderId = String(order.pharmacyOrderId || fulfillment.pharmacyOrderId || "");
      const pharmacyId = String(order.pharmacyId || fulfillment.pharmacyId || "");
      const pharmacyOrders = pharmacyDb.collection("orders");
      const pharmacyOrder = await pharmacyOrders.findOne(
        { id: pharmacyOrderId, ownerId: pharmacyId, source: "marketplace" },
        { session },
      );
      if (!pharmacyOrder) throw new CommerceError("The pharmacy order was not found", 409, "PHARMACY_ORDER_NOT_FOUND");
      if (pharmacyOrder.status !== "Pending") {
        throw new CommerceError(
          "The pharmacy has already confirmed this order. Request cancellation from the live chat instead.",
          409,
          "CANCELLATION_REQUEST_REQUIRED",
        );
      }

      const now = new Date();
      const cancelledBy = order.userId ? "customer" : "guest";
      if (pharmacyOrder.inventoryReserved && !pharmacyOrder.inventoryRestocked) {
        for (const item of pharmacyOrder.items || []) {
          if (!mongoose.isValidObjectId(item.productId)) continue;
          const quantity = Number(item.qty ?? item.quantity ?? 0);
          if (!Number.isFinite(quantity) || quantity <= 0) continue;
          const product = await pharmacyDb.collection("products").findOneAndUpdate(
            { _id: new mongoose.Types.ObjectId(String(item.productId)), ownerId: pharmacyId },
            { $inc: { stock: quantity }, $set: { updatedAt: now } },
            { session, returnDocument: "after" },
          );
          if (!product) continue;
          const stockAfter = Number(product.stock || 0);
          await pharmacyDb.collection("inventoryMovements").insertOne({
            movementId: randomUUID(),
            ownerId: pharmacyId,
            productId: String(item.productId),
            productName: String(product.name || item.name || "Medicine").slice(0, 200),
            type: "order_cancelled",
            quantityChange: quantity,
            stockBefore: stockAfter - quantity,
            stockAfter,
            source: "marketplace",
            referenceId: normalizedOrderId,
            reason: "Reserved stock restored after the customer cancelled before confirmation.",
            deduplicationKey: `order_cancelled:${normalizedOrderId}:${item.productId}`,
            createdAt: now,
          }, { session });
        }
      }

      const pharmacyUpdate = await pharmacyOrders.updateOne(
        { _id: pharmacyOrder._id, status: "Pending" },
        { $set: {
          status: "Cancelled",
          inventoryRestocked: true,
          inventoryRestockedAt: now,
          cancellationReason,
          cancelledBy,
          cancelledAt: now,
          updatedAt: now,
        } },
        { session },
      );
      if (pharmacyUpdate.modifiedCount !== 1) {
        throw new CommerceError(
          "The pharmacy has already confirmed this order. Request cancellation from the live chat instead.",
          409,
          "CANCELLATION_REQUEST_REQUIRED",
        );
      }

      const marketplaceUpdate = await orders.updateOne(
        { _id: order._id, status: "Processing", "fulfillments.0.status": "Pending" },
        { $set: {
          status: "Cancelled",
          paymentStatus: "Cancelled",
          "fulfillments.0.status": "Cancelled",
          "fulfillments.0.updatedAt": now,
          cancellationReason,
          cancelledBy,
          cancelledAt: now,
          updatedAt: now,
        } },
        { session },
      );
      if (marketplaceUpdate.modifiedCount !== 1) {
        throw new CommerceError(
          "The pharmacy has already confirmed this order. Request cancellation from the live chat instead.",
          409,
          "CANCELLATION_REQUEST_REQUIRED",
        );
      }

      await marketplaceDb.collection("order_conversations").updateOne(
        { marketplaceOrderId: order._id },
        { $set: {
          orderStatus: "Cancelled",
          status: "read_only",
          closedReason: "cancelled",
          closedAt: now,
          updatedAt: now,
        } },
        { session },
      );

      await pharmacyDb.collection("notifications").insertOne({
        ownerId: pharmacyId,
        type: "order",
        message: `Customer cancelled marketplace order ${pharmacyOrderId} before confirmation`,
        orderId: pharmacyOrderId,
        read: false,
        color: "#ef4444",
        createdAt: now,
        updatedAt: now,
      }, { session });

      cancelledOrder = await orders.findOne({ _id: order._id }, { session });
    }, {
      readPreference: "primary",
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
  } finally {
    await session.endSession();
  }

  if (!cancelledOrder) throw new CommerceError("Order cancellation did not complete", 500, "CANCELLATION_FAILED");
  return marketplaceOrderView(cancelledOrder);
}

export async function createCommerceOrder({
  userId,
  guestSessionHash,
  guestAccessExpiresAt,
  items,
  addressId,
  deliveryAddress: suppliedAddress,
  saveAddress = false,
  paymentMethod,
}) {
  const isRegisteredCustomer = mongoose.isValidObjectId(userId);
  const isGuestCustomer = /^[a-f0-9]{64}$/.test(String(guestSessionHash || ""));
  if (!isRegisteredCustomer && !isGuestCustomer) {
    throw new CommerceError("A customer session is required", 401, "UNAUTHORIZED");
  }
  const normalizedGuestAccessExpiry = isGuestCustomer ? new Date(guestAccessExpiresAt) : null;
  if (isGuestCustomer && !Number.isFinite(normalizedGuestAccessExpiry.getTime())) {
    throw new CommerceError("A valid guest-session expiry is required", 400, "INVALID_GUEST_EXPIRY");
  }
  const requestedItems = normalizeItems(items);
  const normalizedPayment = String(paymentMethod || "cash").toLowerCase();
  if (normalizedPayment !== "cash") {
    throw new CommerceError("Card payments are not available yet. Please use cash on delivery", 400, "INVALID_PAYMENT_METHOD");
  }

  const { client, marketplaceDb, pharmacyDb } = await getCommerceDatabases();
  const session = client.startSession();
  let createdOrder;

  try {
    await session.withTransaction(async () => {
      const customer = isRegisteredCustomer
        ? await marketplaceDb.collection("users").findOne(
          { _id: new mongoose.Types.ObjectId(userId), status: { $not: { $regex: /^suspended$/i } } },
          { session },
        )
        : null;
      if (isRegisteredCustomer && !customer) {
        throw new CommerceError("Customer account is unavailable", 403, "CUSTOMER_UNAVAILABLE");
      }

      const savedAddress = customer && addressId
        ? (customer.addresses || []).find((address) => String(address._id) === String(addressId))
        : null;
      if (customer && addressId && !savedAddress) {
        throw new CommerceError("Please select a valid saved delivery address", 400, "INVALID_ADDRESS");
      }
      const deliveryAddress = savedAddress || normalizeDeliveryAddress(suppliedAddress);
      if (typeof deliveryAddress.latitude !== "number" || typeof deliveryAddress.longitude !== "number" ||
        !Number.isFinite(deliveryAddress.latitude) || !Number.isFinite(deliveryAddress.longitude)) {
        throw new CommerceError(
          "Search and select the delivery address so the pharmacy delivery radius can be verified",
          400,
          "DELIVERY_LOCATION_REQUIRED",
        );
      }
      const shouldSaveAddress = Boolean(customer && !savedAddress && saveAddress);
      if (shouldSaveAddress) {
        deliveryAddress._id = new mongoose.Types.ObjectId();
        deliveryAddress.isDefault = (customer.addresses || []).length === 0;
      }

      const pharmacyIds = [...new Set(requestedItems.map((item) => item.pharmacyId))];
      if (pharmacyIds.length !== 1) {
        throw new CommerceError(
          "Checkout one pharmacy cart at a time. Products from other pharmacies stay in their own carts.",
          400,
          "MULTIPLE_PHARMACY_CARTS",
        );
      }
      const pharmacyObjectIds = pharmacyIds.map((id) => new mongoose.Types.ObjectId(id));
      const pharmacyUsers = await pharmacyDb.collection("users").find({
        _id: { $in: pharmacyObjectIds },
        approvalStatus: { $regex: /^approved$/i },
        status: { $not: { $regex: /^suspended$/i } },
      }, { session }).toArray();
      if (pharmacyUsers.length !== pharmacyIds.length) {
        throw new CommerceError("One or more pharmacies are no longer accepting marketplace orders", 409, "PHARMACY_UNAVAILABLE");
      }

      const profiles = await pharmacyDb.collection("profiles").find(
        { ownerId: { $in: pharmacyIds } },
        { session },
      ).toArray();
      const profilesByOwner = new Map(profiles.map((profile) => [String(profile.ownerId), profile]));
      const closedPharmacy = pharmacyIds.find((id) => {
        const status = profilesByOwner.get(id)?.status || "Open";
        return String(status).toLowerCase() !== "open";
      });
      if (closedPharmacy) {
        throw new CommerceError("One or more pharmacies in your cart are currently closed", 409, "PHARMACY_CLOSED");
      }

      const destination = { latitude: deliveryAddress.latitude, longitude: deliveryAddress.longitude };
      const deliveryAssessments = new Map();
      const outsideDeliveryArea = pharmacyIds.find((id) => {
        const user = pharmacyUsers.find((pharmacy) => String(pharmacy._id) === id);
        const profile = profilesByOwner.get(id);
        const assessment = assessPharmacyDelivery({
          latitude: profile?.latitude ?? user?.latitude,
          longitude: profile?.longitude ?? user?.longitude,
          deliveryRadius: profile?.deliveryRadius ?? user?.serviceRadiusKm,
          deliveryZones: profile?.deliveryZones ?? user?.deliveryZones,
          deliveryCharge: profile?.deliveryCharge ?? user?.deliveryCharge,
          isOpen: true,
        }, destination);
        deliveryAssessments.set(id, assessment);
        return !assessment.canDeliver;
      });
      if (outsideDeliveryArea) {
        throw new CommerceError("This pharmacy cannot deliver to the selected address. Choose a closer pharmacy or another delivery location.", 409, "OUTSIDE_DELIVERY_RADIUS");
      }

      const productObjectIds = requestedItems.map((item) => new mongoose.Types.ObjectId(item.productId));
      const products = await pharmacyDb.collection("products").find(
        { _id: { $in: productObjectIds } },
        { session },
      ).toArray();
      const productsById = new Map(products.map((product) => [String(product._id), product]));
      const pharmacyUsersById = new Map(pharmacyUsers.map((pharmacy) => [String(pharmacy._id), pharmacy]));
      const grouped = new Map();
      const stockMovements = [];

      for (const requested of requestedItems) {
        const product = productsById.get(requested.productId);
        if (!product || String(product.ownerId) !== requested.pharmacyId) {
          throw new CommerceError("A product in your cart is no longer sold by the selected pharmacy", 409, "PRODUCT_UNAVAILABLE");
        }
        if (product.expiry && String(product.expiry) < new Date().toISOString().slice(0, 10)) {
          throw new CommerceError(`${product.name} is no longer available for sale`, 409, "PRODUCT_EXPIRED");
        }
        if (Number(product.stock || 0) < requested.quantity) {
          throw new CommerceError(`Only ${Number(product.stock || 0)} unit(s) of ${product.name} remain`, 409, "INSUFFICIENT_STOCK");
        }

        const reserved = await pharmacyDb.collection("products").updateOne(
          { _id: product._id, ownerId: requested.pharmacyId, stock: { $gte: requested.quantity } },
          { $inc: { stock: -requested.quantity }, $set: { updatedAt: new Date() } },
          { session },
        );
        if (reserved.modifiedCount !== 1) {
          throw new CommerceError(`Stock for ${product.name} changed while you were checking out`, 409, "STOCK_CHANGED");
        }
        stockMovements.push({
          ownerId: requested.pharmacyId,
          productId: requested.productId,
          productName: product.name || "Medicine",
          type: "order_reserved",
          quantityChange: -requested.quantity,
          stockBefore: Number(product.stock || 0),
          stockAfter: Number(product.stock || 0) - requested.quantity,
          source: "marketplace",
        });

        const group = grouped.get(requested.pharmacyId) || { items: [], subtotal: 0 };
        const price = money(product.price || 0);
        group.items.push({
          productId: String(product._id),
          name: product.name || "Medicine",
          category: product.category || "General",
          unit: product.unit || "",
          packSize: product.packSize || product.catalogSnapshot?.packSize || "",
          quantity: requested.quantity,
          qty: requested.quantity,
          price,
          lineTotal: money(price * requested.quantity),
        });
        group.subtotal = money(group.subtotal + price * requested.quantity);
        grouped.set(requested.pharmacyId, group);
      }

      const now = new Date();
      const estimatedDelivery = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
      const orderId = orderNumber();
      const marketplaceOrderObjectId = new mongoose.Types.ObjectId();
      const fulfillments = [];
      const pharmacyOrders = [];
      let subtotal = 0;
      let deliveryFee = 0;
      let sequence = 1;

      for (const [pharmacyId, group] of grouped) {
        const user = pharmacyUsersById.get(pharmacyId);
        const profile = profilesByOwner.get(pharmacyId);
        const deliveryAssessment = deliveryAssessments.get(pharmacyId);
        const pharmacyName = profile?.name || user?.pharmacyName || "Registered Pharmacy";
        const groupDeliveryFee = money(deliveryAssessment?.deliveryCharge ?? profile?.deliveryCharge ?? user?.deliveryCharge ?? 0);
        const deliveryPricingSnapshot = {
          version: Number(profile?.deliveryPricingVersion ?? user?.deliveryPricingVersion ?? 1),
          distanceKm: deliveryAssessment?.distanceKm ?? null,
          zoneIndex: deliveryAssessment?.matchedDeliveryZone?.zoneIndex ?? 0,
          upToKm: deliveryAssessment?.matchedDeliveryZone?.upToKm ?? (profile?.deliveryRadius ?? user?.serviceRadiusKm ?? null),
          deliveryFee: groupDeliveryFee,
        };
        const fulfillmentTotal = money(group.subtotal + groupDeliveryFee);
        const pharmacyOrderId = `${orderId}-${String(sequence).padStart(2, "0")}`;

        fulfillments.push({
          pharmacyId,
          pharmacyName,
          pharmacyOrderId,
          status: "Pending",
          itemCount: group.items.reduce((sum, item) => sum + item.quantity, 0),
          subtotal: group.subtotal,
          tax: 0,
          deliveryFee: groupDeliveryFee,
          deliveryPricing: deliveryPricingSnapshot,
          total: fulfillmentTotal,
          updatedAt: now,
        });
        pharmacyOrders.push({
          id: pharmacyOrderId,
          marketplaceOrderId: String(marketplaceOrderObjectId),
          customerOrderId: orderId,
          source: "marketplace",
          ownerId: pharmacyId,
          customerUserId: customer ? String(customer._id) : "",
          customer: customer?.name || deliveryAddress.fullName || "Guest Customer",
          phone: deliveryAddress.phone || customer?.phone || "",
          items: group.items,
          subtotal: group.subtotal,
          tax: 0,
          deliveryFee: groupDeliveryFee,
          deliveryPricing: deliveryPricingSnapshot,
          total: fulfillmentTotal,
          status: "Pending",
          date: now.toISOString().slice(0, 10),
          address: addressText(deliveryAddress),
          deliveryAddress,
          delivery: profile?.deliveryType || "Standard",
          payMethod: normalizedPayment === "cash" ? "Cash on Delivery" : "Card",
          paymentStatus: normalizedPayment === "cash" ? "Due on delivery" : "Pending gateway confirmation",
          inventoryReserved: true,
          inventoryRestocked: false,
          createdAt: now,
          updatedAt: now,
        });
        subtotal = money(subtotal + group.subtotal);
        deliveryFee = money(deliveryFee + groupDeliveryFee);
        sequence += 1;
      }

      const processingFee = PLATFORM_PROCESSING_FEE;
      const total = money(subtotal + deliveryFee + processingFee);
      createdOrder = {
        _id: marketplaceOrderObjectId,
        userId: customer?._id || null,
        guestSessionHash: customer ? "" : guestSessionHash,
        guestAccessExpiresAt: customer ? null : normalizedGuestAccessExpiry,
        orderId,
        pharmacyId: fulfillments[0].pharmacyId,
        pharmacyName: fulfillments[0].pharmacyName,
        pharmacyOrderId: fulfillments[0].pharmacyOrderId,
        items: pharmacyOrders.flatMap((order) => order.items.map((item) => ({
          productId: item.productId,
          pharmacyId: order.ownerId,
          pharmacyName: fulfillments.find((fulfillment) => fulfillment.pharmacyId === order.ownerId)?.pharmacyName || "",
          name: item.name,
          category: item.category,
          unit: item.unit,
          packSize: item.packSize,
          quantity: item.quantity,
          price: item.price,
          lineTotal: item.lineTotal,
        }))),
        fulfillments,
        subtotal,
        tax: 0,
        deliveryFee,
        processingFee,
        total,
        status: "Processing",
        paymentMethod: normalizedPayment,
        paymentStatus: normalizedPayment === "cash" ? "Due on delivery" : "Pending gateway confirmation",
        deliveryAddress,
        estimatedDelivery,
        createdAt: now,
        updatedAt: now,
      };

      await marketplaceDb.collection("orders").insertOne(createdOrder, { session });
      await pharmacyDb.collection("orders").insertMany(pharmacyOrders, { session });
      if (stockMovements.length) {
        await pharmacyDb.collection("inventoryMovements").insertMany(stockMovements.map((movement) => ({
          ...movement,
          movementId: randomUUID(),
          referenceId: orderId,
          reason: "Stock reserved when the marketplace checkout was completed.",
          deduplicationKey: `order_reserved:${orderId}:${movement.productId}`,
          createdAt: now,
        })), { session });
      }
      await pharmacyDb.collection("notifications").insertMany(pharmacyOrders.map((order) => ({
        ownerId: order.ownerId,
        type: "order",
        message: `New marketplace order ${order.id} from ${customer?.name || deliveryAddress.fullName}`,
        orderId: order.id,
        read: false,
        color: "#14b8a6",
        createdAt: now,
        updatedAt: now,
      })), { session });
      if (customer) {
        const customerUpdate = {
          $set: { updatedAt: now },
          $pull: { cartItems: { pharmacyId: pharmacyIds[0] } },
        };
        if (shouldSaveAddress) customerUpdate.$push = { addresses: deliveryAddress };
        await marketplaceDb.collection("users").updateOne(
          { _id: customer._id },
          customerUpdate,
          { session },
        );
      }
    }, {
      readPreference: "primary",
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
  } finally {
    await session.endSession();
  }

  if (!createdOrder) throw new CommerceError("Order creation did not complete", 500, "ORDER_NOT_CREATED");
  return marketplaceOrderView(createdOrder);
}
