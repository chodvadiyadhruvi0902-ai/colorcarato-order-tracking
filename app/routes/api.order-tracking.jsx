
import { authenticate } from "../shopify.server";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });

export const action = async ({ request }) => {
  try {
    // Verify the Shopify app proxy request.
    const { admin } = await authenticate.public.appProxy(request);

    if (!admin) {
      return json({ verified: false }, 401);
    }

    const body = await request.json().catch(() => ({}));

    const orderNumber = String(body.order_number || "")
      .trim()
      .replace(/^#/, "");

    const email = String(body.email || "")
      .trim()
      .toLowerCase();

    // Validate customer input.
    if (
      !orderNumber ||
      !/^[a-zA-Z0-9_-]{1,32}$/.test(orderNumber) ||
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return json({ verified: false }, 400);
    }

    // Find the order in Shopify.
    const response = await admin.graphql(
      `#graphql
      query OrderTracking($q: String!) {
        orders(first: 1, query: $q) {
          nodes {
            name
            email
            createdAt

            shippingAddress {
              name
              address1
              address2
              city
              province
              zip
              country
            }

            shippingLine {
              title
            }

            fulfillments(first: 5) {
              estimatedDeliveryAt
              createdAt
              deliveredAt

              trackingInfo {
                number
                url
                company
              }
            }

            lineItems(first: 20) {
              nodes {
                title
                variantTitle
                quantity
                image {
                  url
                }
                originalUnitPriceSet {
                  shopMoney {
                    amount
                    currencyCode
                  }
                }
              }
            }
          }
        }
      }`,
      {
        variables: {
          q: `name:#${orderNumber}`,
        },
      }
    );

    const result = await response.json();

    // Do not expose Shopify API errors to customers.
    if (!response.ok || result.errors?.length) {
      return json({ verified: false }, 502);
    }

    const order = result?.data?.orders?.nodes?.[0];

    // Same response for incorrect email and missing order.
    if (
      !order ||
      (order.email || "").trim().toLowerCase() !== email
    ) {
      return json({ verified: false }, 404);
    }

    const fulfillments = order.fulfillments || [];
    const fulfillment = fulfillments[0];

    const tracking = fulfillments.flatMap(
      (item) => item.trackingInfo || []
    );

    const firstTracking = tracking[0];
    const address = order.shippingAddress;

    const formatDate = (date) =>
      date
        ? new Date(date).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
            timeZone: "UTC",
          })
        : "";

    const shipped = fulfillments.length > 0;

    const delivered = fulfillments.some(
      (item) => Boolean(item.deliveredAt)
    );

    return json({
      verified: true,

      order_number: order.name,
      placed_date: formatDate(order.createdAt),

      status: delivered
        ? "Delivered"
        : shipped
          ? "Shipped"
          : "Processing",

      estimated_delivery: formatDate(
        fulfillment?.estimatedDeliveryAt
      ),

      shipping_address: address
        ? [
            address.name,
            address.address1,
            address.address2,
            [address.city, address.province, address.zip]
              .filter(Boolean)
              .join(", "),
            address.country,
          ]
            .filter(Boolean)
            .join("\n")
        : "",

      shipping_method:
        order.shippingLine?.title || "Standard shipping",

      tracking_number: firstTracking?.number || "",
      tracking_url: firstTracking?.url || "",
      tracking_company: firstTracking?.company || "",

      timeline: [
        {
          label: "Order placed",
          complete: true,
          date: formatDate(order.createdAt),
        },
        {
          label: "Shipped",
          complete: shipped,
          date: formatDate(fulfillment?.createdAt),
        },
        {
          label: "Delivered",
          complete: delivered,
          date: formatDate(
            fulfillments.find((item) => item.deliveredAt)
              ?.deliveredAt
          ),
        },
      ],

      items: order.lineItems.nodes.map((item) => ({
        title: item.title,
        variant: item.variantTitle || "",
        quantity: item.quantity,
        image: item.image?.url || "",

        price: item.originalUnitPriceSet?.shopMoney
          ? `${item.originalUnitPriceSet.shopMoney.currencyCode} ${
              item.originalUnitPriceSet.shopMoney.amount
            }`
          : "",
      })),
    });
  } catch (error) {
    // Do not log order details, email addresses or GraphQL results.
    console.error("Order tracking request failed:", error.message);

    return json({ verified: false }, 500);
  }
};
