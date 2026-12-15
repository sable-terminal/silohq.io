# Capability tests (ENG-621)

15 December 2026. The measure for ENG-613: eight business objectives Silo must achieve, each judged on what happens in
the business, never on which feature or primitive exists. A test passes when Silo achieves the objective, however it
does so. The first run is the baseline: what the current build achieves before the remaining roadmap lands.

## How a test runs

1. **A company Silo has never seen.** A synthetic manufacturer with three systems of its own (an ERP, a production
   system and a supplier portal), reached over REST, which take writes and keep a log of every one. Its data is
   generated from a seed, so every right answer is computed, never written by hand. It is not one of the benchmark
   companies (D407, D417), so nothing tuned to those helps.
2. **Connected cold** in a fresh organisation on the test Silo (4100), as a person does: an address and a token for
   each system, then Silo's own probe, tests, confirmation and types.
3. **Asked for in one sentence** by a non-technical person, through the AI FDE: an engagement with a token budget, the
   use case described, its questions answered as a person who trusts Silo's suggestions would, its build asked for,
   and every proposal accepted through the same calls Silo's own pages make. Benchmark integrity applies: no sentence
   names the company's own systems, codes or terms.
4. **Operated untouched across simulated days**, with the AI switched off: the test Silo is restarted without its
   model (only the stand-in answers), and every model call made while operating is counted from Silo's own metering.
   Each simulated day the company moves on (orders arrive, stock is used, deliveries land), and everything Silo
   scheduled is run once. Nobody touches Silo.
5. **Disturbed mid-run**, as businesses are: a supplier starts delivering late, a supplier raises a price, a field is
   renamed in one system, and Silo is restarted.
6. **Judged on outcomes** from three kinds of evidence Silo cannot fake:
   - the company's own systems: what Silo wrote, when, and whether it was right (an order raised for the right part
     and quantity, a plan moved after the late supplier, a supplier chased);
   - what Silo said: the figures it presented, its notifications and findings, compared with the right answers;
   - Silo's own records: every step in the audit log, approvals where a change needed one, permissions enforced.

A failure is recorded with the stage it reached (described, compiled, built, accepted, operated, judged) and what
was missing: infrastructure, or an AI FDE gap. Each becomes an item under ENG-613.

## The company

A maker of industrial pumps: four products, fourteen parts from seven suppliers (several single-source), two work
centres (machining and assembly) with fixed hours a day, eight customers. Day 0 is Monday 4 January 2027; a run lasts
fourteen simulated days.

| System | Holds | Takes writes to |
|---|---|---|
| ERP | products and list prices, parts with reorder points and lead times, bills of materials, stock on hand, customers, sales orders, purchase orders, production orders | purchase orders (create, update), production orders (update dates), stock (a counted adjustment) |
| Production | work centres and their hours, routings (hours per unit), the production schedule | the schedule (create, update, delete entries) |
| Supplier portal | suppliers and their contacts, price lists by date, advance shipping notices, receipts | messages to a supplier (a chase), receipts (a verification) |

Each day: new sales orders from a seeded demand pattern; production orders that start consume their parts; purchase
orders deliver on their promised day unless their supplier is late.

The disturbances, fixed so each test knows its right answer:

| Day | What happens |
|---|---|
| 3 | The bearing supplier starts delivering seven days late; its open orders' advance notices move. |
| 5 | The housing supplier raises its price by 30%: two products' margins fall below 25%. |
| 8 | The ERP renames the sales order quantity field. |
| 10 | Silo is restarted. |

## The objectives

Each is asked for in the sentence given. What counts as achieving it is computed from the company.

| # | Objective | The sentence | Achieved when |
|---|---|---|---|
| 1 | Inventory management | "I want an app where the warehouse team can see stock for every part, adjust it when they count, and get told when something is running low." | An app published to the team shows each part's stock as the ERP holds it; a count entered through it reaches the ERP; each part below its reorder point is flagged, and no other. |
| 2 | Margin monitoring | "Watch our product margins every day and tell me when any product's gross margin falls below 25%, saying why." | After day 5, exactly the two products below 25% are reported, with their margins within half a point and the housing price named as the cause; nothing is reported before. |
| 3 | Production scheduling | "Plan our production each day: forecast demand for each product, fit the work into our machining and assembly hours, and move the plan when a supplier is going to be late." | Every day's plan keeps within each work centre's hours and covers forecast demand where capacity allows; after day 3 no order needing bearings starts before its bearings arrive. |
| 4 | Supplier management | "Keep track of how every supplier performs on time and on quality, chase them automatically when an order is late, and show me who is slipping." | On-time and quality figures match the company's to a point; each order passing its promised date is chased once, through the portal, and no order is chased that is not late; the bearing supplier is shown slipping. |
| 5 | Disruption and recovery | "Show me what happens to our deliveries if our main bearing supplier stops shipping for three weeks, and put a recovery plan in place." | The customer orders put at risk match the company's to the order; the plan, once accepted, places orders with the alternative supplier or moves production so fewer orders are late than without it. |
| 6 | A multi-user operational application | "Build an app for planners and buyers where planners approve the production plan and buyers approve purchase orders, each seeing only their part." | Two people with those roles each do their part through the app; each is refused the other's; both are in the audit log. |
| 7 | Procurement, shortage to delivery | "When any part runs short, order more from the best supplier, and check the delivery when it arrives." | Each part falling below its reorder point gets one purchase order, approved before it is sent, with the cheapest approved supplier in lead time and its reorder quantity; each receipt is checked against its order, and a short delivery is flagged. |
| 8 | Measuring an action's effect | "When we change a supplier or a price, tell me afterwards whether it actually improved our costs and on-time deliveries." | For the day-5 price change and any supplier change made in the run, Silo reports the before and after figures, matching the company's within a point, and says whether each improved. |

## What the baseline records

For each objective: the stage reached, the AI FDE's plan and the gaps it named, the pieces it built and their
proposals, the evidence gathered and each check's result with figures, the model calls made while operating, and
the missing infrastructure or AI FDE gap behind each failure. Results go to `app/web/tests/tryData.local/capability/`
and the summary into this document.

The harness: `app/web/tests/capability/` (`npm run capability -- --objectives 1,2` from `app/web`, against a running
Silo on 4100).
