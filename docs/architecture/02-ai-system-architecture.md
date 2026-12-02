# 02. AI Architecture & Provider Strategy

## 1. Provider Strategy & The Vercel AI SDK

### A. Architectural Decision: Vercel AI SDK (`ai`)
To prevent vendor lock-in and enable zero-friction provider swapping, Editech uses the **Vercel AI SDK (`ai`)** across backend and frontend.

```text
Application Business Logic (Course Builder / Quiz Generator / Aria Tutor)
                 │
                 ▼
       Vercel AI SDK (`ai`)
       ├── streamText (Aria conversational streaming)
       └── generateObject (Zod Schema Validation for Course & Quiz JSON)
                 │
        ┌────────┴────────┐
        ▼                 ▼
@ai-sdk/google     @ai-sdk/openai / @ai-sdk/anthropic
(Primary: Gemini)    (Optional Swap)
```

### B. Active Provider: Google Gemini
* **Provider**: `@ai-sdk/google` via Google AI Studio (`GEMINI_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`).
* **Default Model**: `gemini-2.5-flash` (configurable via `AI_MODEL_NAME`).
* **No Silent Stub Mode**: If the API key is missing, AI endpoints fail explicitly with `503 AI_PROVIDER_NOT_CONFIGURED`. If generation fails or times out, endpoints return `503 AI_GENERATION_FAILED` so the UI prompts the instructor to retry or build manually.
* **Daily Quota & Token Tracking (`AiUsage` — `ai_usage`)**:
  * Enforced pre-flight (`checkQuota`) and recorded post-flight (`recordUsage`) per `(userId, utcDate)`.
  * Instructors exceeding daily limits receive `429 AI_RATE_LIMIT_EXCEEDED`; learners receive `429 DAILY_LIMIT_REACHED`.
  * Current usage and remaining quota are exposed at `GET /api/v1/ai/usage/today`.

---

## 2. Feature 1: AI Course Builder (Instructor Studio)

### A. Purpose
Enables instructors to scaffold a complete course outline (title, description, sections, lessons, estimated durations, and embedded quiz checkpoints) from a topic or pasted notes using Nigerian-context prompt templates.

### B. Nigerian Domain Templates (`SCRUM-44`)
`resolveNigerianDomainTemplate(category, prompt)` automatically selects tailored context in `src/modules/ai/prompts/course-builder.prompts.ts`:
* **`PRODUCT_MANAGEMENT`**: Nigerian fintech/payments case studies (Paystack, Flutterwave, Moniepoint, OPay, Kuda), Naira unit economics, USSD/KYC onboarding realities, CBN/NDPA awareness, and localized PRD/portfolio artifacts.
* **`UI_UX`**: Mobile-first Android design (360px–412px), low-bandwidth performance, Naira checkout/trust cues, Figma atomic design tokens & Auto-Layout, and local/remote freelance case studies.
* **`GENERAL`**: Nigerian/West African digital career and startup scenarios.

### C. Workflow
1. Synchronous scaffold preview: `POST /api/v1/ai/course-scaffold` returns validated `CourseScaffoldSchema` JSON for instructor review and editing before persisting.
2. Asynchronous BullMQ job (`AI_COURSE` / `BUILD_OUTLINE`): `AiCourseBuilderProcessor` creates the `Course`, `CourseSection`, `Lesson`, `Quiz`, and `QuizQuestion` records (including `correctOptionIndex` and `explanation`) inside a Prisma transaction.

---

## 3. Feature 2: AI Quiz Generator (`SCRUM-45` / `SCRUM-46`)

### A. Purpose
Generates **5–10 lesson-grounded multiple-choice questions** (each with 4 options, `correctOptionIndex`, and `explanation`) directly from a lesson's saved content or pasted instructor notes.

### B. Review-Before-Save Flow
1. Instructor calls `POST /api/v1/ai/lessons/:lessonId/quiz` (or `POST /api/v1/ai/quiz`).
2. Backend checks daily quota (`checkQuota`), verifies lesson ownership, calls Gemini `generateObject` with `GeneratedQuizSchema` (`5–10` questions), records token usage, and returns `{ lessonId, title, aiGenerated: true, pendingReview: true, questions }`.
3. Instructor reviews, edits, or deselects unwanted questions in the UI and saves **only approved questions** via `PUT /api/v1/quizzes/lessons/:lessonId`, which atomically upserts `Quiz` and `QuizQuestion` (`correct_option_index`, `explanation`).

---

## 4. Feature 3: Aria (The AI Learning Coach)

### A. The Dual-Scope Model
To prevent content leakage and provide relevant assistance, Aria operates in two distinct modes:

```mermaid
graph TD
    User([User Prompt]) --> Gatekeeper{Entry Route?}

    Gatekeeper -->|/coach| Scope1[Scope 1: Global Navigator]
    Gatekeeper -->|/learn/:slug| EnrolledCheck{Enrolled in Course?}

    EnrolledCheck -->|No| Block[403 Forbidden / Direct to Checkout]
    EnrolledCheck -->|Yes| Scope2[Scope 2: In-Classroom Socratic Tutor]

    Scope1 --> S1_Role[General advice, career guidance, roadmap recommendations, study planning]
    Scope2 --> S2_Role[Injected with current Lesson context, transcript & code snippets]
```

### B. Scope 1: Global Navigator (`/coach`)
* **Role**: Platform concierge, study scheduler, and career guide.
* **Guardrail**: Has **NO access to proprietary course lesson transcripts, code solutions, or quiz answer keys**.
* **Policy**: When asked for answers from paid courses, provides high-level conceptual guidance and prompts the student to enroll.

### C. Scope 2: In-Classroom Socratic Tutor (`/learn/[slug]`)
* **Role**: Coding assistant and conceptual mentor for the active lesson.
* **Security Check**: The backend verifies `enrolments` before injecting lesson context:
  ```typescript
  const enrolment = await prisma.enrolment.findUnique({
    where: { learnerId_courseId: { learnerId, courseId } },
  });
  if (!enrolment) throw new ForbiddenException();
  ```
* **Persona Support**: `FRIENDLY`, `FORMAL`, and `SOCRATIC`.
* **History Persistence**: Messages are saved in `ai_conversations` linked to `(learnerId, courseId, lessonId)`.

---

## 5. Prompt Engineering & Utility Architecture (`src/modules/ai/prompts/`)

All prompts are decoupled from service logic into pure utility modules:

```text
src/modules/ai/prompts/
├── course-builder.prompts.ts   # Nigerian-context PM, UI/UX & General curriculum templates
├── quiz-generator.prompts.ts   # Lesson-grounded 5–10 MCQ prompt builder with explanations
├── tutor.prompts.ts            # Aria personas (Friendly, Formal, Socratic) & paywall guardrails
└── index.ts                    # Central barrel export
```

---

## 6. Configuration Requirements

### Environment Variables (`editech-api/.env`)
```bash
# Primary AI Provider (Google AI Studio / Gemini)
GEMINI_API_KEY=AIzaSy...
GOOGLE_GENERATIVE_AI_API_KEY=AIzaSy...
AI_MODEL_NAME=gemini-2.5-flash
```
