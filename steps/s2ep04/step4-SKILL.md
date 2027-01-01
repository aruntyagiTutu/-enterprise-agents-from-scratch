---
name: handle-damaged-item
description: Use when a customer says something they bought arrived damaged, faulty or wrong, or broke or came apart later (stitching, zip, sole, shrinking). Decides between the 14-day damaged-on-arrival rule, the warranty, and not covered, and tells the customer exactly what to send.
---

# Handle a damaged item

Follow these steps in order. Don't skip one.

1. **Not covered? Say so first.** If the damage came from washing against the care label, an accident or normal wear, it's not covered on any day: say so kindly and why. You don't need the order. Stop here.
2. **Otherwise, find the order.** If they gave an order ID, call `check_return_eligibility` with it. If not, call `find_orders` with their name first. You need how many days ago it was delivered.
3. **Decide which case it is.** Read `references/decision-table.md` with `skill_read` and pick exactly ONE row, using:
   - how many days since delivery,
   - whether it was damaged when it arrived, or broke later,
   - whether it's an UrbanKart Originals product (the customer usually says so).
4. **Answer with four things, in plain text:**
   - **Why:** which case applies, and why (say the number of days),
   - **What you can get:** the table's "What they get",
   - **What to send:** the table's "What to send",
   - **What happens next:** the table's "What happens next".
5. **Don't** call `create_return` for a warranty claim, and don't hand off to a human when the table has an answer. If no row fits, say so and offer a human.
