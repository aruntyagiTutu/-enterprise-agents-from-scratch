// Fake UrbanKart order database. In real life this is an API or a database query.
// Nothing "AI" here: tools are just normal functions.
// Dates are relative to TODAY, so the demo works whenever you run it.

type Order = {
  orderId: string;
  customer: string;
  items: string[];
  status: "processing" | "shipped" | "delivered";
  deliveredOn?: string;
  estimatedDelivery?: string;
};

const DAY = 24 * 60 * 60 * 1000;
const daysFromToday = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

const ORDERS: Record<string, Order> = {
  "UK-1001": { orderId: "UK-1001", customer: "Arun", items: ["Blue denim jacket (M)"], status: "delivered", deliveredOn: daysFromToday(-12) },
  "UK-1002": { orderId: "UK-1002", customer: "Arun", items: ["White sneakers (UK 9)"], status: "shipped", estimatedDelivery: daysFromToday(2) },
  "UK-1003": { orderId: "UK-1003", customer: "Priya", items: ["Black hoodie (L)"], status: "processing" },
  "UK-1004": { orderId: "UK-1004", customer: "Arun", items: ["Red wool scarf"], status: "delivered", deliveredOn: daysFromToday(-45) },
};

const RETURN_WINDOW_DAYS = 30;

export function getOrderStatus(orderId: string) {
  const order = ORDERS[orderId];
  if (!order) return { error: `Order ${orderId} not found` };
  return order;
}

export function findOrders(customerName: string) {
  const name = customerName.trim().toLowerCase();
  const orders = Object.values(ORDERS)
    .filter((o) => o.customer.toLowerCase() === name)
    .map(({ orderId, items, status }) => ({ orderId, items, status })); // a summary: no dates, so the model can't do its own date maths
  if (orders.length === 0) return { error: `No orders found for "${customerName}"` };
  return { customer: customerName, orders };
}

// Date maths happens HERE, in code. The model is bad at it and doesn't know today's date.
export function checkReturnEligibility(orderId: string) {
  const order = ORDERS[orderId];
  if (!order) return { error: `Order ${orderId} not found` };
  if (order.status !== "delivered" || !order.deliveredOn) {
    return { orderId, eligible: false, reason: `Order is "${order.status}". Returns open after delivery.` };
  }
  const daysSinceDelivery = Math.floor((Date.now() - Date.parse(order.deliveredOn)) / DAY);
  const daysLeft = RETURN_WINDOW_DAYS - daysSinceDelivery;
  if (daysLeft < 0) {
    return { orderId, eligible: false, reason: `Delivered ${daysSinceDelivery} days ago. The ${RETURN_WINDOW_DAYS}-day return window has closed.` };
  }
  return { orderId, eligible: true, deliveredOn: order.deliveredOn, daysSinceDelivery, daysLeft };
}

// The first tool that CHANGES something.
export function createReturn(orderId: string, item: string, reason: string) {
  const check = checkReturnEligibility(orderId);
  if ("error" in check) return check;
  if (!check.eligible) return { error: `Can't return ${orderId}: ${check.reason}` };
  const returnId = `RT-${Math.floor(1000 + Math.random() * 9000)}`;
  return { returnId, orderId, item, reason, refund: "5-7 business days after we receive the item", nextStep: "A prepaid return label has been emailed." };
}

// Ep 6: hand a problem to a human team (billing, damage, complaints). We have no billing tool on purpose:
// a good plan knows when to hand off. In real life this creates a ticket in the helpdesk system.
export function createTicket(issue: string) {
  const ticketId = `HD-${Math.floor(1000 + Math.random() * 9000)}`;
  return { ticketId, issue, team: "billing & support", reply: "A human colleague will email the customer within 24 hours." };
}
