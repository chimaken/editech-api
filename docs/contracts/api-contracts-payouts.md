# 05. Payments & Instructor Payouts API Contracts

## 1. Overview
This document defines the REST API contracts, ledger invariants, and Paystack Transfer lifecycle between the NestJS backend (`editech-api`) and the Next.js frontend (`editech-web`) for course checkout revenue splits, instructor bank account linking, withdrawal requests, admin payout review, and asynchronous Paystack transfer settlement (`SCRUM-39`, `SCRUM-55`, `SCRUM-57`).

* **Schema Impact**: Zero database migrations required. Uses existing `transactions`, `payouts`, and `instructor_profiles.paystack_recipient_code` columns.
* **No Stubs**: All Paystack bank resolution, transfer recipient creation, and transfer initiation endpoints call live Paystack APIs and fail explicitly with structured errors if `PAYSTACK_SECRET_KEY` is missing or Paystack rejects the operation.

---

## 2. Revenue Split & Balance Invariants

### A. Transaction Revenue Split
When a paid NGN course checkout is initialized (`POST /api/v1/payments/initiate`):
* `PLATFORM_FEE_RATE = 0.30` (30% platform fee)
* `INSTRUCTOR_SHARE_RATE = 0.70` (70% instructor share, matching `INSTRUCTOR_SHARE = 0.7` in `editech-web`)
* `instructorShare = round2(course.price * 0.70)`
* `platformFee = round2(course.price - instructorShare)`

### B. Available Balance Formula
Computed authoritatively from PostgreSQL inside serializable / locked transactions:
```text
totalEarnings   = SUM(transactions.instructor_share WHERE status = 'SUCCESS')
totalPaidOut    = SUM(payouts.amount WHERE status = 'PAID')
pendingPayouts  = SUM(payouts.amount WHERE status IN ('PENDING', 'PROCESSING'))
availableBalance = MAX(0, totalEarnings - totalPaidOut - pendingPayouts)
```
* Creating a withdrawal (`PENDING`) immediately reserves funds out of `availableBalance`.
* Rejecting (`PENDING` -> `FAILED`) or receiving a failed/reversed Paystack transfer (`PROCESSING` -> `FAILED`) automatically releases the reserved funds back into `availableBalance`.
* **Minimum Withdrawal**: `10,000` NGN (`MIN_WITHDRAWAL = 10000`).

---

## 3. Instructor Bank Account Setup (Paystack Transfer Recipient)

### A. List Nigerian Banks
* **Method**: `GET`
* **Route**: `/api/v1/instructor/payouts/banks`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Behavior**: Proxies Paystack `GET /bank?country=nigeria&perPage=100` and returns active Nigerian banks sorted alphabetically.
* **Response (200 OK)**:
```json
{
  "banks": [
    { "name": "Access Bank", "code": "044", "slug": "access-bank" },
    { "name": "Guaranty Trust Bank", "code": "058", "slug": "guaranty-trust-bank" }
  ]
}
```
* **Errors**: `503 PAYSTACK_NOT_CONFIGURED`, `502 PAYSTACK_UPSTREAM_ERROR`

### B. Get Linked Payout Bank Account
* **Method**: `GET`
* **Route**: `/api/v1/instructor/payouts/bank-account`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Behavior**: If `instructor_profiles.paystack_recipient_code` is null, returns `{ linked: false, account: null }`. Otherwise fetches recipient metadata from Paystack `GET /transferrecipient/:code` and returns a masked summary (never exposing the full account number in DB).
* **Response (200 OK)**:
```json
{
  "linked": true,
  "account": {
    "recipientCode": "RCP_1a2b3c4d5e",
    "accountName": "CHIDI EZE",
    "bankName": "Guaranty Trust Bank",
    "bankCode": "058",
    "accountNumberLast4": "1234",
    "currency": "NGN"
  }
}
```

### C. Link / Update Payout Bank Account
* **Method**: `POST`
* **Route**: `/api/v1/instructor/payouts/bank-account`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Request Body**:
```json
{
  "bankCode": "058",
  "accountNumber": "0123456789"
}
```
* **Validation**: `bankCode` non-empty string; `accountNumber` must be a 10-digit Nigerian NUBAN (`/^\d{10}$/`).
* **Behavior**:
  1. Calls Paystack `GET /bank/resolve?account_number=...&bank_code=...` to verify the account and obtain the legal `account_name`.
  2. Calls Paystack `POST /transferrecipient` (`type: "nuban"`, `currency: "NGN"`, `name: account_name`, `account_number`, `bank_code`).
  3. Persists `paystackRecipientCode` on `instructor_profiles`.
* **Response (200 OK)**:
```json
{
  "linked": true,
  "account": {
    "recipientCode": "RCP_1a2b3c4d5e",
    "accountName": "CHIDI EZE",
    "bankName": "Guaranty Trust Bank",
    "bankCode": "058",
    "accountNumberLast4": "6789",
    "currency": "NGN"
  },
  "message": "Payout bank account verified and linked"
}
```
* **Errors**: `400 INVALID_BANK_ACCOUNT`, `403 INSTRUCTOR_PROFILE_NOT_FOUND`, `503 PAYSTACK_NOT_CONFIGURED`

---

## 4. Instructor Withdrawal Requests (`SCRUM-39` / `SCRUM-55`)

### A. Request Withdrawal
* **Method**: `POST`
* **Route**: `/api/v1/instructor/payouts`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Request Body**:
```json
{
  "amount": 50000
}
```
* **Validation & Business Rules**:
  * Instructor profile must be `APPROVED` (`403 INSTRUCTOR_NOT_APPROVED`).
  * Instructor must have a linked `paystackRecipientCode` (`422 BANK_ACCOUNT_NOT_LINKED`).
  * `amount` must be `>= 10000` NGN (`422 BELOW_MINIMUM_WITHDRAWAL`).
  * Inside an atomic `Serializable` Prisma transaction, recalculates `availableBalance`; rejects with `422 INSUFFICIENT_BALANCE` if `amount > availableBalance` (prevents concurrent double-spend).
  * Creates `Payout` row with `status: "PENDING"` (immediately reserving funds).
* **Response (201 Created)**:
```json
{
  "payout": {
    "id": "<payoutId>",
    "amount": 50000,
    "status": "PENDING",
    "paystackTransferCode": null,
    "requestedAt": "2026-12-06T01:30:00.000Z",
    "paidAt": null
  },
  "summary": {
    "availableBalance": 25000,
    "pendingPayouts": 50000,
    "totalPaidOut": 120000
  },
  "message": "Withdrawal request submitted for admin review"
}
```
* **Errors**: `403 INSTRUCTOR_NOT_APPROVED`, `422 BANK_ACCOUNT_NOT_LINKED`, `422 BELOW_MINIMUM_WITHDRAWAL`, `422 INSUFFICIENT_BALANCE`

### B. Payout History (Existing)
* **Method**: `GET`
* **Route**: `/api/v1/instructor/payouts?page=1&limit=20&status=`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Response (200 OK)**: Returns `summary` (`availableBalance`, `totalPaidOut`, `pendingPayouts`, `hasLinkedBankAccount`), paginated `items`, and `pagination`.

---

## 5. Admin Payout Review Queue (`/admin` — `SCRUM-57`)

> All endpoints below require `Bearer <token>` with `Role: ADMIN` (`@Roles(Role.ADMIN)`).

### A. List Payout Requests
* **Method**: `GET`
* **Route**: `/api/v1/admin/payouts`
* **Query Parameters**:
  * `status` (optional, default `PENDING`): `PENDING | PROCESSING | PAID | FAILED | ALL`
  * `search` (optional): Case-insensitive match on instructor name/email or `paystackTransferCode`
  * `page` (optional, default `1`), `limit` (optional, default `20`, max `100`)
* **Response (200 OK)**:
```json
{
  "counts": {
    "pending": 3,
    "processing": 1,
    "paid": 18,
    "failed": 2,
    "total": 24
  },
  "items": [
    {
      "id": "<payoutId>",
      "amount": 50000,
      "status": "PENDING",
      "paystackTransferCode": null,
      "requestedAt": "2026-12-06T01:30:00.000Z",
      "paidAt": null,
      "instructor": {
        "id": "<instructorProfileId>",
        "userId": "<userId>",
        "name": "Chidi Eze",
        "email": "chidi@createch.ng",
        "hasLinkedBankAccount": true
      }
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 3,
    "totalPages": 1
  }
}
```

### B. Approve Payout & Enqueue Transfer
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/payouts/:id/approve`
* **Behavior**:
  1. Verifies the payout exists (`404 PAYOUT_NOT_FOUND`), instructor has a `paystackRecipientCode` (`422 BANK_ACCOUNT_NOT_LINKED`), and `PAYSTACK_SECRET_KEY` is configured (`503 PAYSTACK_NOT_CONFIGURED`).
  2. Atomically transitions `status` from `PENDING` -> `PROCESSING` via conditional `updateMany({ where: { id, status: 'PENDING' } })` so concurrent admin clicks cannot double-dispatch (`409 PAYOUT_NOT_PENDING`).
  3. Enqueues `JOB_NAMES.PAYMENTS.PROCESS_PAYOUT` (`{ payoutId }`) on BullMQ `payments-queue` with retry/backoff. If queue enqueue fails, rolls `status` back to `PENDING` and returns `503`.
* **Response (200 OK)**:
```json
{
  "id": "<payoutId>",
  "amount": 50000,
  "status": "PROCESSING",
  "jobId": "104",
  "message": "Payout approved and queued for Paystack transfer"
}
```
* **Errors**: `404 PAYOUT_NOT_FOUND`, `409 PAYOUT_NOT_PENDING`, `422 BANK_ACCOUNT_NOT_LINKED`, `503 PAYSTACK_NOT_CONFIGURED`

### C. Reject Payout Request
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/payouts/:id/reject`
* **Request Body** (optional):
```json
{
  "reason": "Account name mismatch; please re-link your payout bank account."
}
```
* **Behavior**: Atomically transitions `status` from `PENDING` -> `FAILED` (`409 PAYOUT_NOT_PENDING` if already processed). Reserved funds immediately return to the instructor's `availableBalance`.
* **Response (200 OK)**:
```json
{
  "id": "<payoutId>",
  "amount": 50000,
  "status": "FAILED",
  "reason": "Account name mismatch; please re-link your payout bank account.",
  "message": "Payout rejected and balance released"
}
```

---

## 6. Asynchronous Transfer Worker & Paystack Webhooks (`PayoutProcessor`)

### A. BullMQ Job: `JOB_NAMES.PAYMENTS.PROCESS_PAYOUT`
1. Loads `Payout` with `instructor.paystackRecipientCode`.
2. Guards idempotency: skips if `status !== PROCESSING` or `paystackTransferCode` is already set.
3. Calls Paystack `POST /transfer`:
   * `source: "balance"`
   * `amount: Math.round(Number(payout.amount) * 100)` (kobo)
   * `recipient: payout.instructor.paystackRecipientCode`
   * `reference: "payout_" + payout.id` (deterministic idempotency key so retries never double-transfer)
   * `reason: "Createch instructor payout"`
4. Persists `paystackTransferCode` (`data.transfer_code`). If Paystack immediately returns `status: "success"`, sets `Payout.status = PAID` and `paidAt = now`; otherwise leaves `PROCESSING` until webhook settlement.
5. On Paystack API rejection (e.g., invalid recipient / insufficient merchant balance), flips `Payout.status = FAILED` so the instructor's reserved balance is restored cleanly.

### B. Paystack Transfer Webhooks (`POST /api/v1/payments/webhook/paystack`)
Handled inside `JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK` after HMAC-SHA512 signature verification:
* **`transfer.success`**:
  * Extracts `reference` (`payout_<id>`) or `transfer_code`.
  * Verifies directly with Paystack `GET /transfer/verify/:reference`.
  * Confirms `status === "success"` and exact kobo amount match, then updates `Payout.status = PAID`, `paidAt = now`.
* **`transfer.failed` / `transfer.reversed`**:
  * Verifies directly with Paystack `GET /transfer/verify/:reference`.
  * Updates `Payout.status = FAILED`, automatically releasing the reserved amount back to the instructor's `availableBalance` for retry.
