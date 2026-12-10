# Editech Technical Specifications & Architecture Documents

This directory contains lower-level technical specifications, architectural decisions (ADRs), and contract blueprints for the Editech platform. These documents guide both backend (`editech-api`) and frontend (`editech-web`) implementations.

---

## Directory Index

| Document | Description | Target Modules |
| :--- | :--- | :--- |
| [01. Course & Lesson Hierarchy Architecture](./architecture/01-course-and-lesson-structure.md) | Structural hierarchy of Courses, Sections, and Lessons. Details the polymorphic lesson types (`VIDEO`, `TEXT`, `QUIZ`), Editor workflows, and Classroom Player specifications. | `CoursesModule`, `InstructorModule`, `PlayerView`, `CourseStudio` |
| [02. AI Architecture & Provider Strategy](./architecture/02-ai-system-architecture.md) | Vercel AI SDK integration, Google Gemini free development setup, Dual-Scope Aria Coach, paywall security guardrails, and AI Course Builder workflows. | `AiModule`, `QueueModule`, `CoachView`, `AskAria` |
| [03. Curriculum, Quizzes & Progress API Contracts](./contracts/api-contracts-curriculum.md) | Concrete REST endpoint signatures, request payloads, response schemas, and error codes for instructor authoring, Cloudflare R2 media, AI quizzes, learner quiz grading/retries, and lesson progress/completion. | `CoursesModule`, `LearnerModule`, `QuizzesModule`, React Query hooks |
| [04. Admin Portal & Platform Analytics API Contracts](./contracts/api-contracts-admin.md) | Admin-only REST endpoints for platform overview KPIs, course review queue (approve/reject/unpublish/feature), user suspension & instructor verification, and date-range platform analytics. | `AdminModule`, `AdminOverview`, `CourseReview`, `UserManagement`, `PlatformAnalytics` |
| [05. Payments & Instructor Payouts API Contracts](./contracts/api-contracts-payouts.md) | 70/30 revenue split, Paystack bank account verification & Transfer Recipients, instructor withdrawal requests, admin payout approval queue, and BullMQ/webhook settlement lifecycle. | `PaymentsModule`, `InstructorModule`, `AdminModule`, `PayoutProcessor`, `WithdrawPage` |

---

## Document Governance
- All major architectural shifts or cross-repository contracts must be documented here before implementation.
- Both backend and frontend developers should treat these documents as the Single Source of Truth (SSOT).
