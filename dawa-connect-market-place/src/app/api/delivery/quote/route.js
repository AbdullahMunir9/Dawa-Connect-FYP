import { NextResponse } from "next/server";
import { CommerceError, quotePharmacyDelivery } from "@/lib/commerce";

export async function POST(request) {
  try {
    const body = await request.json();
    const quote = await quotePharmacyDelivery(body);
    return NextResponse.json({ quote });
  } catch (error) {
    const status = error instanceof CommerceError ? error.status : 500;
    return NextResponse.json({
      message: error instanceof CommerceError ? error.message : "Delivery availability could not be checked",
      code: error instanceof CommerceError ? error.code : "DELIVERY_QUOTE_FAILED",
    }, { status });
  }
}
