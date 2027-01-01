---
name: handle-damaged-item
description: Use when a customer says something they bought arrived damaged, faulty or wrong, or broke or came apart later (stitching, zip, sole, shrinking). Decides between the 14-day damaged-on-arrival rule, the warranty, and not covered, and tells the customer exactly what to send.
---

# Handle a damaged item

Follow these steps in order. Don't skip one.

1. **Find the order.** If they gave an order ID, call `check_return_eligibility` with it. If not, call `find_orders` with their name first. You need how many days ago it was delivered.
2. **Look up the rules.** Call `search_policies` with "damaged items and warranty".
3. **Decide which case it is.** Pick exactly ONE:
   - arrived damaged and told us within 14 days of delivery,
   - a manufacturing fault on an UrbanKart Originals product (the warranty),
   - a fault on another brand's product,
   - not covered: washing against the care label, an accident, normal wear.
4. **Answer with four things, in plain text:**
   - **Why:** which case applies, and why (say the number of days),
   - **What you can get:** replacement, refund, repair, or nothing,
   - **What to send:** the order ID, a photo, a short description,
   - **What happens next:** the timing from the policy.
5. **Don't** call `create_return` for a warranty claim, and don't hand off to a human when the policy has an answer. If no case fits, say so and offer a human.
