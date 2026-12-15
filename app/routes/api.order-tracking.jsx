import { authenticate } from "../shopify.server";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export const action = async ({ request }) => {
  // Verifies Shopify's signature, so only your store can call this route
  const { admin } = await authenticate.public.appProxy(request);
  if (!admin) return json({ verified: false }, 401);

  const body = await request.json().catch(() => ({}));
  const orderNumber = String(body.order_number || "").replace("#", "").trim();
  const email = String(body.email || "").trim().toLowerCase();

  if (!orderNumber || !email) return json({ verified: false }, 400);

  const response = await admin.graphql(
    `#graphql
    query ($q: String!) {
      orders(first: 1, query: $q) {
        nodes {
          name
          email
          createdAt
          shippingAddress { name address1 address2 city province zip country }
          shippingLine { title }
          fulfillments(first: 5) {
            estimatedDeliveryAt
            createdAt
            deliveredAt
            trackingInfo { number url company }
          }
          lineItems(first: 20) {
            nodes {
              title
              variantTitle
              quantity
              image { url }
              originalUnitPriceSet { shopMoney { amount currencyCode } }
            }
          }
        }
      }
    }`,
    { variables: { q: `name:#${orderNumber}` } }
  );

  const result = await response.json();
  const order = result?.data?.orders?.nodes?.[0];

  // Same answer for "not found" and "wrong email"
  if (!order || (order.email || "").toLowerCase() !== email) {
    return json({ verified: false }, 404);
  }

  const f = order.fulfillments?.[0];
  const t = f?.trackingInfo?.[0];
  const a = order.shippingAddress;
  const fmt = (d) =>
    d
      ? new Date(d).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : "";

  const shipped = !!f;
  const delivered = !!f?.deliveredAt;

  return json({
    verified: true,
    order_number: order.name,
    placed_date: fmt(order.createdAt),
    status: delivered ? "Delivered" : shipped ? "Shipped" : "Processing",
    estimated_delivery: fmt(f?.estimatedDeliveryAt),
    shipping_address: a
      ? [a.name, a.address1, a.address2, `${a.city}, ${a.province || ""} ${a.zip}`, a.country]
          .filter(Boolean)
          .join("\n")
      : "",
    shipping_method: order.shippingLine?.title || "Standard shipping",
    tracking_number: t?.number || "",
    tracking_url: t?.url || "",
    timeline: [
      { label: "Order placed", complete: true, date: fmt(order.createdAt) },
      { label: "Shipped", complete: shipped, date: fmt(f?.createdAt) },
      { label: "Delivered", complete: delivered, date: fmt(f?.deliveredAt) },
    ],
    items: order.lineItems.nodes.map((i) => ({
      title: i.title,
      variant: i.variantTitle || "",
      quantity: i.quantity,
      image: i.image?.url || "",
      price: `${i.originalUnitPriceSet.shopMoney.currencyCode} ${i.originalUnitPriceSet.shopMoney.amount}`,
    })),
  });
};