# 🛍️ Nexus Agentic Commerce

> An autonomous, secure, and revenue-optimizing AI Commerce Assistant built for the Razorpay Buildathon 2026.

Nexus is an AI shopping assistant built on a **"LLM Proposes, Backend Disposes"** architecture — the AI drives the conversational UI, while the backend enforces state transitions, stock/price checks, session/approval tokens, and Razorpay HMAC SHA-256 verification.

---

## ✨ Key Features & Differentiators

### 🧠 Agentic Commerce & Negotiation
- **Deterministic 4-Factor Recommendation**: Product suggestions aren't ranked by LLM guesswork. The backend scores every result with a weighted formula: `0.30*budgetFit + 0.30*useCaseMatch + 0.25*valueScore + 0.15*avgRating`.
- **Agent-Guided Alternatives**: When strict filters yield zero results, the system prompt instructs the agent to broaden criteria to find entry-level alternatives instead of dead-ending the user.
- **Smart Cross-Selling**: Context-aware accessory suggestions are ranked by rating and price and offered visually — never auto-added — after a primary product is added to cart.
- **Bundle Discounting**: A 10% discount automatically applies at 3+ cart items, shown with explicit subtotal/discount/total breakdown and reused identically for the Razorpay charge amount.

### 🛡️ Trust Boundaries & Security
- **Backend State Machine Guardrails**: The LLM cannot arbitrarily call payment functions. The backend enforces strict transitions (`CART_BUILDING → AWAITING_USER_APPROVAL → AUTHORIZED → PAYMENT_CREATED → PAYMENT_CAPTURED`), with recovery from cancelled or abandoned modals.
- **Session & Amount-Bound Approval Gate**: Sessions receive server-issued `session_token`s, and every checkout requires an explicit in-chat approval step bound to a one-time `approval_token` and the exact `approved_total` stored on `Session`.
- **Visible Security Interventions**: If the AI attempts an unauthorized action (creating a payment out of order, out-of-stock items, price/amount mismatch), the backend blocks it and logs a `trust_boundary_enforced` event to the Agent Trace panel and audit trail.
- **Idempotent Checkout Keys**: Each checkout authorization generates a `checkout_key` (`idempotency_key`), reusing any pending Razorpay order created for that same authorization while rejecting concurrent `create_payment` calls per session.
- **Signature-Verified Payments & Webhooks**: Razorpay payment callbacks (`POST /session/:id/verify-payment`) and webhooks (`POST /webhooks/razorpay`) are verified server-side via timing-safe HMAC SHA-256, reject replayed/non-latest order signatures, store `OrderItem` snapshots, and decrement `Product.stock` atomically.

### 📊 Merchant Analytics (`x-merchant-key` protected)
- **Live Database Sync**: A Merchant Insights dashboard (protected by `MERCHANT_API_KEY`) aggregates data from `Orders`, `OrderItem`, `Session`, and `AuditLog`.
- **Conversion Funnel**: Active sessions → scored searches → cart additions → authorization requests → user approvals → captured orders.
- **Revenue & Safety Metrics**: Total captured revenue, average order value, bundle uptake rate (computed from captured `OrderItem`s), and `trust_boundary_enforced` intervention counts.

---

## 🛠️ Technical Architecture

### Backend (Node.js / Express 5 / SQLite — MVC + Service Layer)
Request flow: **`route → controller → service → model → database`** (`src/app.js` wires routes, 404 handler, and centralized error middleware so unhandled errors never crash the server).

```text
backend/
├── src/
│   ├── config/          # Environment loading (environment.js) & SQLite setup/seeding (database.js)
│   ├── middleware/      # validateSession, 404 notFound, centralized errorHandler
│   ├── routes/          # Express endpoints (/chat, /session, /merchant)
│   ├── controllers/     # HTTP request parsing & response formatting
│   ├── services/        # Business logic (catalog, cart, order, payment, merchant, agent/)
│   ├── models/          # Parameterized SQLite queries (product, cart, order, session, audit, conversation)
│   ├── utils/           # AppError class & safe SSE stream manager
│   ├── app.js           # Express application wiring
│   └── server.js        # Server startup & process safety handlers
└── tests/               # Built-in Node test suite (`npm test`)
```

- **Why `sessionId` & `sessionToken` Are Managed**: Shoppers don't need to sign up or log in; on startup the frontend calls `POST /session/init` to obtain a server-issued `sessionId` and `sessionToken` stored in `localStorage`. Every session route and SSE connection validates `sessionToken` (`x-session-token` or `?token=`) to isolate carts, chat history, checkout state, orders, and audit trails.
- **Agent Loop**: Serialized per-session queue calling Groq (`qwen/qwen3.8-27b` by default) with IPv4-first DNS ordering, 30s request timeouts, automatic retries on rate limits/transient timeouts, leading-tool-message trimming, and friendly error handling.
- **Tool Executor**: Intercepts LLM tool calls (`search_products`, `display_products`, `add_to_cart`, `get_cross_sell`, `request_payment_authorization`, `create_payment`, etc.) and routes them through services — the LLM never touches the database or payment API directly.
- **Server-Sent Events (SSE)**: Streams real-time agent reasoning, UI blocks (product carousels, cart summaries, auth cards), and trust-boundary interventions directly to the frontend without cross-tab stream interference.
- **Razorpay Integration**: Idempotent `orders.create` with `OrderItem` persistence, real Checkout invocation (including `payment.failed` capture), timing-safe HMAC SHA-256 verification + `POST /webhooks/razorpay`, and atomic stock decrement on capture.

### Frontend (React / Vite / Tailwind)
- **Dynamic Rendered UI**: The chat stream mounts rich components (product carousels, cart summaries with discount breakdown, authorization cards) from typed SSE events and restores chat history on reload.
- **XSS-Safe Markdown**: Model responses are parsed with `marked` and sanitized with `DOMPurify` before rendering.
- **Agent Trace / Thinking Panel**: A transparent live console exposing tool calls, scoring breakdowns, latency/token stats, and security blocks in real time.

---

## 🚀 Getting Started

### Prerequisites
- Node.js (v18+)
- Razorpay Test Account Keys
- Groq API Key

### 1. Backend Setup
```bash
cd backend
npm install
# Create a .env file based on .env.example with RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, GROQ_API_KEY
npm start
```
*The backend runs on http://localhost:3001 and auto-initializes the SQLite catalog database.*

Run the automated backend test suite:
```bash
cd backend
npm test
```

### 2. Frontend Setup
```bash
cd chat-ui
npm install
npm run dev
```
*The frontend runs on http://localhost:5173.*

---

## 📸 Proof — Live App Screenshots

Real captures from a live session (Session 803778), not mockups — included here as direct evidence for every claim made above.

### 1. Landing — Conversational Entry Point
![Chat landing](./screenshots/01-chat-landing.png)
Clean chat-first entry point. No menus, no filters — just a conversation, with the Agent Trace panel and audit trail one click away at all times.

### 2. Natural Language Search → Real Catalog Results
![Search results](./screenshots/02-search-results.png)
Query: *"I wanna buy a mobile under 30k with 8gb ram, show me best."* Real catalog products render as cards mid-conversation, streamed via SSE as the backend finds them — not generated text.

### 3. AI Recommendation Explanation
![AI recommendation](./screenshots/03-ai-recommendation.png)
The agent explains its top pick, runner-up, and best-value option in plain language — grounded entirely in the scored results it received back from the backend.

### 4. Deterministic Scoring Breakdown (Live)
![Scoring breakdown](./screenshots/04-scoring-breakdown.png)
The Agent Trace panel shows the actual per-product score: Budget Fit, Intent Match, Value (Spec/₹), and Rating for each ranked result — proof the ranking is math, not model guesswork. Also visible: real latency, token count, and **$0.00 cost (open-source free tier)**.

### 5. Cart Update + Deterministic Cross-Sell
![Cart cross-sell](./screenshots/05-cart-cross-sell.png)
Adding the Redmi Note 13 Pro+ triggers an automatic `get_cross_sell` tool call — shown live in the trace panel with its real input/output JSON — surfacing the Apple Watch Series 9 as a complementary suggestion, plus a proactive nudge toward the 3-item bundle discount.

### 6. Explicit Payment Authorization Gate
![Payment authorization](./screenshots/06-payment-authorization.png)
No payment proceeds without this explicit card: itemized total, a confirmation checkbox, and a clear **Approve / Cancel** choice. This is the state-machine gate in practice — `request_payment_authorization` was called, and the backend is now waiting on an explicit user decision before anything else can happen.

### 7. Full Agent Audit Trail
![Audit trail](./screenshots/07-audit-trail.png)
*(Historical screenshot from an earlier buildathon capture showing the audit trail timeline, including an older passkey flag that was later replaced by the direct approval token flow.)* Every tool call, tool result, state transition, and payment verification event is timestamped and inspectable in the Audit Trail modal.

### 8. Real Razorpay Test-Mode Checkout
![Razorpay checkout](./screenshots/08-razorpay-checkout.png)
The actual Razorpay Checkout overlay — test mode clearly flagged — confirming payment via Razorpay's own UI, not a mocked success screen.

### 9. Merchant Revenue & Conversion Dashboard
![Merchant dashboard](./screenshots/09-merchant-dashboard.png)
*(Historical screenshot from an earlier buildathon capture; the current implementation computes bundle uptake and top products from captured `OrderItem`s, counts only `trust_boundary_enforced` events, and labels total captured revenue accurately.)* Real-time metrics aggregated from `Orders`, `OrderItem`, `Session`, and `AuditLog`.

### 10. Razorpay Dashboard — Independent Cross-Verification
![Razorpay dashboard proof](./screenshots/10-razorpay-dashboard-proof.png)
The same transaction, viewed directly from Razorpay's own merchant dashboard (test mode) — **Payment ID `pay_TXxRSs9znKggjY`** and **Order ID `order_TXxQ3TSSwtUI4Y`** match exactly with the entries logged in our own [audit trail](#7-full-agent-audit-trail) (screenshot 7). This isn't just an internal log claiming success — it's independently confirmed by Razorpay's own system of record, with the full authorization → capture timeline and fee breakdown. This is the strongest single proof point in this document: two independent systems, one real transaction, matching IDs.

---

## 💡 The Pitch

For consumers, Nexus is a contextual personal shopper that understands their needs in plain language. For merchants and payment platforms, Nexus is a revenue-driving engine that enforces strict, auditable trust boundaries — proving that AI-driven commerce can be both profitable and safe, built entirely on a free-tier LLM stack.
