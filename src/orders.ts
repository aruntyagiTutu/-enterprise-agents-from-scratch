// Fake UrbanKart order database. In real life this is an API or a database query.
// Nothing "AI" here: a tool is just a normal function.

type Order = {
  orderId: string;
  customer: string;
  items: string[];
  status: "processing" | "shipped" | "delivered";
  deliveredOn?: string;
  estimatedDelivery?: string;
};

const ORDERS: Record<string, Order> = {
  "UK-1001": { orderId: "UK-1001", customer: "Arun", items: ["Blue denim jacket (M)"], status: "delivered", deliveredOn: "2026-12-10" },
  "UK-1002": { orderId: "UK-1002", customer: "Arun", items: ["White sneakers (UK 9)"], status: "shipped", estimatedDelivery: "2026-12-23" },
  "UK-1003": { orderId: "UK-1003", customer: "Priya", items: ["Black hoodie (L)"], status: "processing" },
};

export function getOrderStatus(orderId: string) {
  const order = ORDERS[orderId];
  if (!order) return { error: `Order ${orderId} not found` };
  return order;
}
