# Createch Learning Platform — Backend REST API (`createch-api`)

This repo is independently installable and runnable. It does not depend on any other Createch repo at build or install time — only at runtime, over HTTP, against `NEXT_PUBLIC_API_BASE_URL` / CORS-allowed origins.

> **Context Pointer**: For full architectural rules and AI agent boundaries, see [CLAUDE.md](./CLAUDE.md). For deferred backlog items, see [TODO.md](./TODO.md).

---

## Tech Stack
- **Framework**: NestJS 11 + TypeScript + Express
- **Database**: PostgreSQL with Prisma ORM (owned completely inside this repo)
- **API Documentation**: OpenAPI / Swagger live at `/docs`
- **Auth**: Clerk (`@clerk/backend`, `svix` webhook signature verification)
- **Search Engine**: Meilisearch (dockerized)
- **Testing**: Jest module unit/smoke tests & integration tests in `test/`

---

## Prerequisites
- Node.js >= 20.0.0
- pnpm >= 9.0.0
- Docker & Docker Compose (for local PostgreSQL & Meilisearch)

---

## Getting Started

### 1. Installation
```bash
pnpm install
```

### 2. Configure Environment
```bash
cp .env.example .env
```

### 3. Start Local Infrastructure
```bash
docker compose up -d
```

### 4. Database Setup & Migrations
```bash
# Generate Prisma Client
pnpm prisma:generate

# Run Migrations
pnpm prisma:migrate

# Seed Database
pnpm prisma:seed
```

### 5. Run Development Server
```bash
pnpm start:dev
```
- API Base: [http://localhost:5000](http://localhost:5000)
- OpenAPI / Swagger Docs: [http://localhost:5000/docs](http://localhost:5000/docs)
- Health Check: [http://localhost:5000/health](http://localhost:5000/health)

---

## Testing & Quality Commands
```bash
# Run unit & module smoke tests
pnpm test

# Run e2e / integration tests
pnpm test:e2e

# Run linter
pnpm lint

# Build for production
pnpm build
```

---

## Shared Contracts & Types Note
Any type or contract that both `createch-web` and `createch-api` need is documented by the OpenAPI spec at `/docs`.

Once the API contracts stabilize, schemas will be exported and published as an independent, versioned npm package (e.g. `@createch/api-contracts`) and installed as a normal external dependency — never as a local path/workspace reference.

---

## Current Implementation Status
- **Auth & RBAC**: Clerk JWT verification, webhook provisioning, and `@Roles()` guards.
- **Catalogue & Search**: Published courses, categories, featured courses, reviews, and Meilisearch full-text search.
- **Learner Tracking**: Course enrolment (`POST /learner/courses/:courseId/enroll`), enrolled course retrieval (`GET /learner/enrolments`), lesson watch-time progress heartbeats (`POST /learner/lessons/:lessonId/progress`), lesson completion & course completion recalculation (`POST /learner/lessons/:lessonId/complete`), hydrated lesson progress/quiz summaries on `GET /courses/:slug`, and lesson material downloads (`GET /learner/lessons/:lessonId/materials`).
- **Instructor Portal**: Course CRUD, draft preview (`GET /instructor/courses/:id/preview`), Naira pricing validation, revenue/payouts/analytics dashboards, Cloudflare R2 presigned video & material uploads, and BullMQ FFmpeg HLS transcoding.
- **AI & Assessments**: Gemini 2.5 Flash via Vercel AI SDK (`POST /ai/course-scaffold` with Nigerian PM/UI-UX templates, `POST /ai/lessons/:lessonId/quiz` for 5–10 MCQs, `POST /ai/tutor/chat` Aria streaming, daily `AiUsage` rate limiting), quiz authoring/persistence (`PUT/GET/DELETE /quizzes/*`), and instant learner quiz grading with explanations & unlimited retries (`POST /quizzes/:quizId/attempt`, `GET /quizzes/:quizId/attempts`, plus `/learner/quizzes/*` aliases).
- **Admin Portal**: Role-gated (`Role.ADMIN`) platform overview KPIs (`GET /admin/overview`), course moderation queue with live quality checklists & Meilisearch sync (`GET/PATCH /admin/courses/*`), user suspension/reactivation with Clerk sync (`GET/PATCH /admin/users/*`), instructor application approval/rejection (`PATCH /admin/instructors/*`), payout approval queue (`GET/PATCH /admin/payouts/*`), and date-range platform analytics (`GET /admin/analytics`).
- **Payments & Payouts**: Paystack NGN checkout initialization with 70/30 instructor/platform revenue split, HMAC-SHA512 webhook verification, asynchronous enrolment, Paystack bank verification & Transfer Recipients (`GET /instructor/payouts/banks`, `GET/POST /instructor/payouts/bank-account`), serializable withdrawal requests (`POST /instructor/payouts`), and BullMQ Paystack transfer settlement (`transfer.success`/`transfer.failed`/`transfer.reversed`).
- **Deferred (Next Sprints)**: Offline video download leases, gamification XP/streak awards, PDF certificate generation, Stripe USD live webhooks, and community forum moderation.
