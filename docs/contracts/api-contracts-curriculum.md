# 03. Curriculum, Media, Quizzes & Analytics API Contracts

## 1. Overview
This document defines the REST API contracts between the NestJS backend (`editech-api`) and the Next.js frontend (`editech-web`) for instructor course authoring, Cloudflare R2 media & transcoding, AI quiz generation & persistence, instructor revenue/analytics, and learner curriculum delivery.

---

## 2. Instructor Course Authoring & Preview APIs

### A. List Instructor Courses
* **Method**: `GET`
* **Route**: `/api/v1/instructor/courses`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Response (200 OK)**: Array of all non-deleted courses authored by the instructor across all statuses (`DRAFT`, `PENDING`, `PUBLISHED`, `REJECTED`).

### B. Get Editable Course Detail
* **Method**: `GET`
* **Route**: `/api/v1/instructor/courses/:id`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`, course owner)
* **Response (200 OK)**: Full course structure including sections, lessons (`videoUrl`, `videoStatus`, `videoQualities`, `videoError`, `content`, `isPreview`), attached `materials`, and `quiz` summary (`id`, `title`, `passMark`, `questionsCount`).

### C. Preview Course as Learner (Draft / Unpublished) (`SCRUM-38`)
* **Method**: `GET`
* **Route**: `/api/v1/instructor/courses/:id/preview`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`, course owner)
* **Response (200 OK)**: Exact learner course-detail payload shape with `isPreviewMode: true`, `enrolmentPath: "FREE" | "PAID"`, and all lessons unlocked (`isLocked: false`), without requiring publication first.

### D. Create & Update Course Draft (`SCRUM-38`)
* **Routes**: `POST /api/v1/instructor/courses`, `PATCH /api/v1/instructor/courses/:id`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Pricing Validation**:
  * Setting `isFree: true` or `price: 0` saves `{ price: 0, isFree: true }` and switches enrolment to the free path.
  * Paid courses must fall within `1,000`–`5,000,000` NGN (`422 PRICE_BELOW_MINIMUM` / `422 PRICE_ABOVE_MAXIMUM`).
* **Request Body**:
```json
{
  "title": "Mastering Product Management in Nigeria",
  "category": "Product Management",
  "level": "INTERMEDIATE",
  "outcomeTag": "GET_A_JOB",
  "price": 25000,
  "isFree": false,
  "description": "Hands-on PM training with Nigerian fintech case studies.",
  "tags": ["product-management", "fintech", "prd"]
}
```

### E. Create, Edit & Approve Sections and Lessons (`SCRUM-47`)
* **Routes**:
  * `POST /api/v1/instructor/courses/:id/sections` — accepts optional `aiGenerated?: boolean` (marks `PENDING_REVIEW` with `reviewLabel: "AI-Generated — Pending Review"`).
  * `PATCH /api/v1/instructor/sections/:id` — inline edit `title`/`position` (automatically clears AI-pending label) or pass `{ "approveAi": true }`.
  * `POST /api/v1/instructor/sections/:id/lessons` — accepts optional `aiGenerated?: boolean`.
  * `PATCH /api/v1/instructor/lessons/:id` — inline edit `title`, `content`, `type`, `videoUrl`, `videoDuration`, `isPreview`, `isPublished` (automatically clears AI-pending label) or pass `{ "approveAi": true }`.
  * `POST /api/v1/instructor/courses/:id/ai-review/approve` — approve specific `{ sectionIds?, lessonIds?, quizIds? }` or `{ approveAll: true }` and return `remainingPendingCount`.
  * `POST /api/v1/instructor/courses/:id/submit` — blocks with `422 COURSE_HAS_UNREVIEWED_AI_CONTENT` (and returns `pendingItems: { sections, lessons, quizzes }`) if any AI-generated section, lesson, or quiz is still `PENDING_REVIEW`.
  * `DELETE /api/v1/instructor/courses/:id`

---

## 3. Cloudflare R2 Video Upload, Transcoding & Lesson Materials (`SCRUM-36` / `SCRUM-37`)

> All storage routes use real Cloudflare R2 operations (no stub mode). If R2 environment variables are missing, the API returns `503 STORAGE_NOT_CONFIGURED`.

### A. Request Video Upload URL
* **Method**: `POST`
* **Route**: `/api/v1/instructor/lessons/:id/upload-url`
* **Request Body**:
```json
{
  "contentType": "video/mp4",
  "fileName": "module-1-intro.mp4"
}
```
* **Response (200 OK)**:
```json
{
  "uploadUrl": "https://<account>.r2.cloudflarestorage.com/...",
  "key": "courses/<courseId>/lessons/<lessonId>/raw/1733180000000.mp4",
  "expiresIn": 900,
  "lessonId": "<lessonId>",
  "videoStatus": "UPLOADING"
}
```

### B. Complete Video Upload & Enqueue BullMQ Transcoding
* **Method**: `POST`
* **Route**: `/api/v1/instructor/lessons/:id/upload-complete`
* **Behavior**: Verifies the object exists in R2 (`HeadObject`), updates `lessons.video_status = 'QUEUED'`, and enqueues `JOB_NAMES.VIDEO.TRANSCODE` on `video-transcode-queue` for FFmpeg adaptive HLS transcoding (`360p`, `720p`, `1080p`, `master.m3u8`).
* **Request Body**:
```json
{
  "key": "courses/<courseId>/lessons/<lessonId>/raw/1733180000000.mp4"
}
```
* **Response (200 OK)**:
```json
{
  "success": true,
  "message": "Video uploaded to Cloudflare R2 and queued for transcoding",
  "lessonId": "<lessonId>",
  "jobId": "42",
  "sourceKey": "courses/<courseId>/lessons/<lessonId>/raw/1733180000000.mp4",
  "videoStatus": "QUEUED"
}
```

### C. Poll Video Transcoding Status & Quality Options
* **Method**: `GET`
* **Route**: `/api/v1/instructor/lessons/:id/video-status`
* **Response (200 OK)**:
```json
{
  "lessonId": "<lessonId>",
  "videoStatus": "READY",
  "videoUrl": "https://pub-xxxx.r2.dev/courses/.../hls/.../master.m3u8",
  "videoDuration": 640,
  "videoQualities": [
    { "label": "Auto", "mimeType": "application/vnd.apple.mpegurl", "url": "https://.../master.m3u8" },
    { "label": "360p", "height": 360, "bandwidth": 900000, "mimeType": "application/vnd.apple.mpegurl", "url": "https://.../360p.m3u8" },
    { "label": "720p", "height": 720, "bandwidth": 2950000, "mimeType": "application/vnd.apple.mpegurl", "url": "https://.../720p.m3u8" }
  ],
  "videoError": null
}
```

### D. Lesson Supporting Materials (PDFs, Slides, Worksheets)
* **Request Upload URL**: `POST /api/v1/instructor/lessons/:id/materials/upload-url`
  * Body: `{ "fileName": "week-1-slides.pdf", "contentType": "application/pdf", "fileSize": 2450120 }`
* **Attach Verified Material**: `POST /api/v1/instructor/lessons/:id/materials`
  * Body: `{ "title": "Week 1 Slides", "fileName": "week-1-slides.pdf", "key": "courses/.../materials/...", "mimeType": "application/pdf", "fileSize": 2450120 }`
  * Persists into `lesson_materials` after verifying the object exists in R2.
* **List Materials (Instructor)**: `GET /api/v1/instructor/lessons/:id/materials`
* **Delete Material**: `DELETE /api/v1/instructor/lessons/:id/materials/:materialId` (removes from R2 and DB).

---

## 4. AI Quiz Generator & Quiz Persistence (`SCRUM-45` / `SCRUM-46`)

### A. Generate 5–10 Lesson-Grounded MCQ Questions
* **Routes**:
  * `POST /api/v1/ai/lessons/:lessonId/quiz`
  * `POST /api/v1/ai/quiz`
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`)
* **Request Body**:
```json
{
  "lessonContent": "Optional supplementary notes if lesson text is empty",
  "questionCount": 7,
  "difficulty": "INTERMEDIATE"
}
```
* **Response (200 OK)**:
```json
{
  "lessonId": "<lessonId>",
  "title": "Design Tokens Knowledge Check",
  "aiGenerated": true,
  "pendingReview": true,
  "questions": [
    {
      "questionText": "Why should semantic color tokens be separated from raw hex values?",
      "options": [
        "To decouple UI intent from theme palettes",
        "To increase stylesheet size",
        "To prevent responsive layouts",
        "To bypass WCAG contrast checks"
      ],
      "correctOptionIndex": 0,
      "explanation": "Semantic tokens map intent (e.g. surface-primary) to theme values so themes can change without rewriting components."
    }
  ]
}
```

### B. Save Approved Quiz Questions
* **Routes**: `PUT /api/v1/quizzes/lessons/:lessonId` (and `POST` alias)
* **Auth**: `Bearer <token>` (`Role: INSTRUCTOR | ADMIN`, course owner)
* **Request Body**:
```json
{
  "title": "Design Tokens Knowledge Check",
  "passMark": 70,
  "questions": [
    {
      "questionText": "Why should semantic color tokens be separated from raw hex values?",
      "options": ["To decouple UI intent from theme palettes", "Option B", "Option C", "Option D"],
      "correctOptionIndex": 0,
      "explanation": "Semantic tokens decouple intent from raw palette values."
    }
  ]
}
```

### C. Get Lesson Quiz & Delete Quiz
* **Get Quiz**: `GET /api/v1/quizzes/lessons/:lessonId` (course owner/admin receives `correctOptionIndex` and `explanation`; enrolled learners receive questions without answer keys).
* **Delete Quiz**: `DELETE /api/v1/quizzes/:quizId` (`Role: INSTRUCTOR | ADMIN`).

---

## 5. Instructor Revenue, Payouts & Analytics (`SCRUM-39` / `SCRUM-40`)

* **Revenue Dashboard**: `GET /api/v1/instructor/revenue?courseId=&period=30d&from=&to=`
  * Returns `summary` (`totalEarnings`, `totalGrossSales`, `platformFees`, `availableBalance`, `totalPaidOut`, `pendingPayouts`, `totalTransactions`, `totalEnrolments`), `earningsChart`, `courseBreakdown`, and `recentEnrolments`.
* **Payout History**: `GET /api/v1/instructor/payouts?page=1&limit=20&status=`
  * Returns `summary` (`availableBalance`, `totalPaidOut`, `pendingPayouts`), paginated `items` (`id`, `amount`, `status`, `paystackTransferCode`, `requestedAt`, `paidAt`), and `pagination`.
* **Analytics Dashboard**: `GET /api/v1/instructor/analytics?courseId=&period=30d`
  * Returns `overview` (`totalStudents`, `activeEnrolments`, `completedEnrolments`, `overallCompletionRate`, `averageProgress`, `totalEarnings`, `averageRating`, `totalReviews`), `enrolmentTrends`, `earningsChart`, and `courseMetrics`.

---

## 6. Learner Enrolment & Classroom Delivery APIs

### A. Enroll & Retrieve Enrolments
* `POST /api/v1/learner/courses/:courseId/enroll` (or `POST /api/v1/learner/enrolments` with `{ "courseId": "..." }`)
* `GET /api/v1/learner/enrolments`
* `GET /api/v1/learner/enrolments/:courseId`

### B. View / Download Lesson Materials (`SCRUM-36`)
* **Method**: `GET`
* **Route**: `/api/v1/learner/lessons/:lessonId/materials`
* **Auth**: `Bearer <token>` (Enrolled learner, preview lesson, course owner, or admin)
* **Response (200 OK)**:
```json
{
  "lessonId": "<lessonId>",
  "materials": [
    {
      "id": "<materialId>",
      "title": "Week 1 Slides",
      "fileName": "week-1-slides.pdf",
      "mimeType": "application/pdf",
      "fileSize": 2450120,
      "viewUrl": "https://pub-xxxx.r2.dev/courses/.../week-1-slides.pdf",
      "downloadUrl": "https://<account>.r2.cloudflarestorage.com/...?response-content-disposition=attachment..."
    }
  ]
}
```

### C. Lesson Progress Heartbeat (`SCRUM-63` / `SCRUM-64`)
* **Method**: `POST`
* **Route**: `/api/v1/learner/lessons/:lessonId/progress`
* **Auth**: `Bearer <token>` (`Role: LEARNER | INSTRUCTOR | ADMIN`, requires `ACTIVE` or `COMPLETED` enrolment)
* **Behavior**: Saves `watchTime` (seconds) in `lesson_progress`. If `watchTime >= 90%` of `lessons.video_duration`, automatically marks the lesson complete, recalculates `enrolments.progress`, and transitions `enrolments.status` to `COMPLETED` at 100%.
* **Request Body**:
```json
{
  "watchTime": 580
}
```
* **Response (200 OK)**:
```json
{
  "lessonId": "<lessonId>",
  "watchTime": 580,
  "isCompleted": true,
  "courseProgressPercentage": 50,
  "enrolmentStatus": "ACTIVE"
}
```
* **Errors**: `403 ENROLMENT_REQUIRED`, `404 LESSON_NOT_FOUND`

### D. Mark Lesson Complete (`SCRUM-63` / `SCRUM-64`)
* **Method**: `POST`
* **Route**: `/api/v1/learner/lessons/:lessonId/complete`
* **Auth**: `Bearer <token>` (`Role: LEARNER | INSTRUCTOR | ADMIN`, requires `ACTIVE` or `COMPLETED` enrolment)
* **Behavior**: Idempotently marks the lesson complete in `lesson_progress`, recalculates `enrolments.progress = (completedLessons / totalPublishedLessons) * 100`, and transitions `enrolments.status` to `COMPLETED` (with `completedAt`) once 100% of published lessons are completed.
* **Response (200 OK)**:
```json
{
  "lessonId": "<lessonId>",
  "courseId": "<courseId>",
  "isCompleted": true,
  "completedAt": "2026-12-03T18:30:00.000Z",
  "completedLessons": 4,
  "totalLessons": 4,
  "courseProgress": 100,
  "courseProgressPercentage": 100,
  "enrolmentStatus": "COMPLETED"
}
```
* **Errors**: `403 ENROLMENT_REQUIRED`, `404 LESSON_NOT_FOUND`

### E. Hydrated Classroom Progress & Quiz Summary on Course Detail (`GET /api/v1/courses/:slug`)
* When called with a valid `Bearer <token>` for an enrolled learner, `GET /api/v1/courses/:slug` returns:
  * `enrolment`: `{ id, status, progress, enrolledAt, completedAt }`
  * On each lesson: `isCompleted: boolean`, `watchTime: number` (hydrated from `lesson_progress`)
  * On each unlocked lesson: `quiz: { id, title, passMark, questionsCount } | null`

### F. Submit Quiz Attempt & Instant Grading (`SCRUM-61` / `SCRUM-62`)
* **Method**: `POST`
* **Routes**:
  * `/api/v1/quizzes/:quizId/attempt` (canonical)
  * `/api/v1/learner/quizzes/:quizId/attempt` (learner alias)
* **Auth**: `Bearer <token>` (`Role: LEARNER | INSTRUCTOR | ADMIN`, requires enrolment, preview lesson, or course ownership/admin)
* **Behavior**:
  * Grades submitted answers against `quiz_questions.correct_option_index` and computes `score = Math.round((correctCount / totalQuestions) * 100)`.
  * Persists a `quiz_attempts` row with unlimited retries (failing never blocks course progression).
  * Returns per-question `isCorrect`, `correctOptionIndex`, and `explanation` immediately.
  * When `passed === true` (`score >= passMark`) for an enrolled learner on a published lesson, automatically marks the parent lesson complete and recalculates course progress.
* **Request Body**:
```json
{
  "answers": [
    { "questionId": "<questionId-1>", "selectedOptionIndex": 0 },
    { "questionId": "<questionId-2>", "selectedOptionIndex": 2 }
  ]
}
```
* **Response (200 OK)**:
```json
{
  "attemptId": "<attemptId>",
  "quizId": "<quizId>",
  "lessonId": "<lessonId>",
  "score": 80,
  "passMark": 70,
  "passed": true,
  "correctCount": 4,
  "totalQuestions": 5,
  "lessonMarkedComplete": true,
  "courseProgressPercentage": 60,
  "enrolmentStatus": "ACTIVE",
  "attemptedAt": "2026-12-03T18:32:00.000Z",
  "results": [
    {
      "questionId": "<questionId-1>",
      "questionText": "Why should semantic color tokens be separated from raw hex values?",
      "selectedOptionIndex": 0,
      "correctOptionIndex": 0,
      "isCorrect": true,
      "explanation": "Semantic tokens decouple UI intent from raw theme values."
    }
  ]
}
```
* **Errors**: `400 QUIZ_HAS_NO_QUESTIONS`, `403 ENROLMENT_REQUIRED`, `404 QUIZ_NOT_FOUND`

### G. Get Quiz Attempt History (`SCRUM-61`)
* **Method**: `GET`
* **Routes**:
  * `/api/v1/quizzes/:quizId/attempts` (canonical)
  * `/api/v1/learner/quizzes/:quizId/attempts` (learner alias)
* **Auth**: `Bearer <token>` (`Role: LEARNER | INSTRUCTOR | ADMIN`, requires enrolment, preview lesson, or course ownership/admin)
* **Response (200 OK)**:
```json
{
  "quizId": "<quizId>",
  "lessonId": "<lessonId>",
  "passMark": 70,
  "attemptsCount": 2,
  "bestScore": 80,
  "hasPassed": true,
  "latestAttempt": {
    "id": "<attemptId-2>",
    "score": 80,
    "passed": true,
    "xpAwarded": 0,
    "attemptedAt": "2026-12-03T18:32:00.000Z"
  },
  "attempts": [
    {
      "id": "<attemptId-2>",
      "score": 80,
      "passed": true,
      "xpAwarded": 0,
      "attemptedAt": "2026-12-03T18:32:00.000Z"
    }
  ]
}
```
