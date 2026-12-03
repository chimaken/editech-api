# 04. Admin Portal & Platform Analytics API Contracts

## 1. Overview
This document defines the REST API contracts between the NestJS backend (`editech-api`) and the Next.js frontend (`editech-web`) for the Admin Portal (`/admin`, `/admin/courses`, `/admin/users`, `/admin/analytics`), covering `SCRUM-35`, `SCRUM-83`, and `SCRUM-84`.

* **Base Prefix**: `/api/v1/admin`
* **Authorization**: Every endpoint under `/api/v1/admin/*` (except `GET /api/v1/admin/health`) requires a valid `Bearer <token>` with `Role: ADMIN` (`@Roles(Role.ADMIN)`). Non-admin callers receive `403 FORBIDDEN`.
* **Schema Impact**: Zero database migrations required. All queries operate on existing `users`, `instructor_profiles`, `courses`, `course_sections`, `lessons`, `quizzes`, `enrolments`, `lesson_progress`, `quiz_attempts`, `transactions`, and `payouts` tables.

---

## 2. Platform Overview (`/admin`)

### A. Get Platform Overview
* **Method**: `GET`
* **Route**: `/api/v1/admin/overview`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Behavior**: Aggregates top-level platform KPIs, 30-day period-over-period trends, pending action counters, 12-month user sign-up growth series (oldest first), and top published course categories.
* **Response (200 OK)**:
```json
{
  "summary": {
    "totalUsers": 1248,
    "usersTrend": 14,
    "activeCourses": 42,
    "coursesTrend": 8,
    "monthlyRevenue": 4250000,
    "revenueTrend": 22,
    "pendingCourseReviews": 5,
    "pendingInstructors": 2,
    "pendingPayouts": 3
  },
  "monthlySignups": [
    { "month": "2026-01", "label": "Jan", "count": 84 },
    { "month": "2026-02", "label": "Feb", "count": 96 }
  ],
  "topCategories": [
    {
      "label": "Product Management",
      "courseCount": 14,
      "enrolmentCount": 340,
      "percent": 34
    },
    {
      "label": "UI/UX Design",
      "courseCount": 11,
      "enrolmentCount": 220,
      "percent": 22
    }
  ]
}
```

---

## 3. Course Review Queue & Moderation (`/admin/courses` — `SCRUM-35`)

### A. List Courses (Review Queue & All Statuses)
* **Method**: `GET`
* **Route**: `/api/v1/admin/courses`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Query Parameters**:
  * `status` (optional, default `PENDING`): `PENDING | PUBLISHED | REJECTED | DRAFT | ALL`
  * `search` (optional): Case-insensitive match on course title, category, or instructor name/email
  * `page` (optional, default `1`)
  * `limit` (optional, default `20`, max `100`)
* **Automated Quality Checklist**: Computed live for each course from database state:
  1. `Video quality (720p+)` — All non-deleted `VIDEO` lessons have `videoStatus === 'READY'` (or course has no video lessons)
  2. `Complete curriculum` — At least 1 section and at least 1 published non-deleted lesson
  3. `Accurate pricing` — Free (`isFree: true` / `price: 0`) or `1,000`–`5,000,000` NGN
  4. `AI content reviewed` — Zero sections, lessons, or quizzes with `aiReviewStatus === 'PENDING_REVIEW'`
  5. `Quiz questions` — At least 1 non-deleted quiz with `>= 1` non-deleted question
  6. `Course metadata` — Non-empty `description`, `category`, `level`, and `thumbnailUrl`
* **Response (200 OK)**:
```json
{
  "counts": {
    "pending": 5,
    "published": 42,
    "rejected": 2,
    "draft": 9,
    "total": 58
  },
  "items": [
    {
      "id": "<courseId>",
      "title": "Mastering Product Management in Nigeria",
      "slug": "mastering-product-management-in-nigeria",
      "description": "Hands-on PM training with Nigerian fintech case studies.",
      "thumbnailUrl": "https://pub-xxxx.r2.dev/...",
      "category": "Product Management",
      "level": "INTERMEDIATE",
      "price": 25000,
      "isFree": false,
      "status": "PENDING",
      "isFeatured": false,
      "totalLessons": 18,
      "totalDuration": 14400,
      "enrolmentCount": 0,
      "createdAt": "2026-12-01T10:00:00.000Z",
      "updatedAt": "2026-12-03T12:00:00.000Z",
      "publishedAt": null,
      "instructor": {
        "id": "<instructorProfileId>",
        "userId": "<userId>",
        "name": "Chidi Eze",
        "email": "chidi@createch.ng",
        "avatarUrl": null,
        "status": "APPROVED"
      },
      "checklist": [
        { "label": "Video quality (720p+)", "ok": true },
        { "label": "Complete curriculum", "ok": true },
        { "label": "Accurate pricing", "ok": true },
        { "label": "AI content reviewed", "ok": true },
        { "label": "Quiz questions", "ok": true },
        { "label": "Course metadata", "ok": true }
      ]
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 5,
    "totalPages": 1
  }
}
```

### B. Inspect Course Detail (Any Status)
* **Method**: `GET`
* **Route**: `/api/v1/admin/courses/:id`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Behavior**: Returns the full course curriculum (sections, lessons with `videoUrl`/`videoStatus`/`videoDuration`/`content`/`aiReviewStatus`, supporting materials, attached quiz summaries, and computed quality checklist) regardless of whether the course is `DRAFT`, `PENDING`, `PUBLISHED`, or `REJECTED`.
* **Errors**: `404 COURSE_NOT_FOUND`

### C. Approve Course (Publish)
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/courses/:id/approve`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Behavior**: Sets `courses.status = 'PUBLISHED'`, sets `publishedAt` if unset, and indexes the course in Meilisearch so it becomes immediately discoverable in public catalog/search.
* **Response (200 OK)**:
```json
{
  "id": "<courseId>",
  "title": "Mastering Product Management in Nigeria",
  "slug": "mastering-product-management-in-nigeria",
  "status": "PUBLISHED",
  "publishedAt": "2026-12-03T23:30:00.000Z",
  "message": "Course approved and published"
}
```
* **Errors**: `404 COURSE_NOT_FOUND`

### D. Reject Course
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/courses/:id/reject`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Request Body** (optional):
```json
{
  "reason": "Lesson 3 video failed transcoding; please re-upload in 720p+."
}
```
* **Behavior**: Sets `courses.status = 'REJECTED'` and removes the course from Meilisearch.
* **Response (200 OK)**:
```json
{
  "id": "<courseId>",
  "title": "Mastering Product Management in Nigeria",
  "status": "REJECTED",
  "reason": "Lesson 3 video failed transcoding; please re-upload in 720p+.",
  "message": "Course rejected and returned to instructor"
}
```
* **Errors**: `404 COURSE_NOT_FOUND`

### E. Unpublish Course
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/courses/:id/unpublish`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Behavior**: Transitions a published course back to `DRAFT` and removes it from the Meilisearch index without deleting existing enrolments.
* **Response (200 OK)**:
```json
{
  "id": "<courseId>",
  "title": "Mastering Product Management in Nigeria",
  "status": "DRAFT",
  "message": "Course unpublished"
}
```
* **Errors**: `404 COURSE_NOT_FOUND`

### F. Toggle Featured Course
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/courses/:id/feature`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Request Body**:
```json
{
  "isFeatured": true
}
```
* **Response (200 OK)**:
```json
{
  "id": "<courseId>",
  "isFeatured": true
}
```
* **Errors**: `404 COURSE_NOT_FOUND`

---

## 4. User Management & Instructor Verification (`/admin/users`)

### A. List Users & Pending Instructor Applications
* **Method**: `GET`
* **Route**: `/api/v1/admin/users`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Query Parameters**:
  * `role` (optional): `LEARNER | INSTRUCTOR | ADMIN`
  * `status` (optional): `ACTIVE | SUSPENDED | PENDING`
    * `status=PENDING` matches accounts with `users.status = 'PENDING'` **or** instructors whose `instructor_profiles.status = 'PENDING'` (awaiting approval).
  * `search` (optional): Case-insensitive match on `firstName`, `lastName`, or `email`
  * `page` (optional, default `1`)
  * `limit` (optional, default `20`, max `100`)
* **Response (200 OK)**:
```json
{
  "counts": {
    "total": 1248,
    "learners": 1210,
    "instructors": 35,
    "admins": 3,
    "suspended": 4,
    "pendingInstructors": 2
  },
  "items": [
    {
      "id": "<userId>",
      "clerkId": "user_2abc...",
      "name": "Bola James",
      "firstName": "Bola",
      "lastName": "James",
      "email": "bola@studio.ng",
      "avatarUrl": null,
      "role": "INSTRUCTOR",
      "status": "ACTIVE",
      "instructorStatus": "PENDING",
      "displayStatus": "PENDING",
      "createdAt": "2026-11-15T09:00:00.000Z",
      "enrolmentsCount": 0,
      "coursesCount": 0,
      "expertise": ["Mobile Development", "Flutter"],
      "bio": "Flutter developer with 5 shipped apps."
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 1248,
    "totalPages": 63
  }
}
```

### B. Suspend or Reactivate a User
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/users/:id/status`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Request Body**:
```json
{
  "status": "SUSPENDED"
}
```
* **Allowed Values**: `"ACTIVE" | "SUSPENDED"`
* **Behavior**:
  * Rejects self-suspension (`400 CANNOT_SUSPEND_SELF`).
  * Updates `users.status` in PostgreSQL and syncs `{ role, status }` to Clerk `publicMetadata` via `AuthService` so subsequent requests immediately reflect the new status (`ClerkAuthGuard` blocks `SUSPENDED` accounts with `403 USER_SUSPENDED`).
* **Response (200 OK)**:
```json
{
  "id": "<userId>",
  "email": "spam123@x.co",
  "role": "LEARNER",
  "status": "SUSPENDED",
  "updatedAt": "2026-12-03T23:31:00.000Z"
}
```
* **Errors**: `400 CANNOT_SUSPEND_SELF`, `404 USER_NOT_FOUND`

### C. Approve Instructor Application
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/instructors/:id/approve`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Path Parameter**: `:id` accepts either `users.id` or `instructor_profiles.id`.
* **Behavior**: Sets `instructor_profiles.status = 'APPROVED'`, ensures `users.role = 'INSTRUCTOR'` and `users.status = 'ACTIVE'`, and syncs Clerk `publicMetadata`.
* **Response (200 OK)**:
```json
{
  "userId": "<userId>",
  "instructorProfileId": "<instructorProfileId>",
  "name": "Bola James",
  "email": "bola@studio.ng",
  "role": "INSTRUCTOR",
  "instructorStatus": "APPROVED",
  "message": "Instructor approved"
}
```
* **Errors**: `404 INSTRUCTOR_NOT_FOUND`

### D. Reject / Suspend Instructor Application
* **Method**: `PATCH`
* **Route**: `/api/v1/admin/instructors/:id/reject`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Path Parameter**: `:id` accepts either `users.id` or `instructor_profiles.id`.
* **Request Body** (optional):
```json
{
  "reason": "Portfolio links could not be verified."
}
```
* **Behavior**: Marks `instructor_profiles.status = 'SUSPENDED'` without deleting the underlying `User` record (so audit logs and learner history remain intact).
* **Response (200 OK)**:
```json
{
  "userId": "<userId>",
  "instructorProfileId": "<instructorProfileId>",
  "instructorStatus": "SUSPENDED",
  "reason": "Portfolio links could not be verified.",
  "message": "Instructor application rejected"
}
```
* **Errors**: `404 INSTRUCTOR_NOT_FOUND`

---

## 5. Platform-Wide Analytics (`/admin/analytics` — `SCRUM-83` / `SCRUM-84`)

### A. Get Platform Analytics
* **Method**: `GET`
* **Route**: `/api/v1/admin/analytics`
* **Auth**: `Bearer <token>` (`Role: ADMIN`)
* **Query Parameters**:
  * `period` (optional, default `30d`): `today` (`1d`) | `7d` | `30d` | `90d` (`3m`) | `1y` | `all`
  * `from` (optional ISO date string): Custom range start (overrides `period` when supplied with `to`)
  * `to` (optional ISO date string): Custom range end
* **Behavior**: Recalculates all KPIs, trends (compared against the immediately preceding equal-length period), time-series buckets, top courses, and category breakdown from live PostgreSQL records.
  * `activeLearners`: Distinct `learnerId`s with activity in `lesson_progress.last_watched_at`, `quiz_attempts.attempted_at`, or `enrolments.enrolled_at` within the selected range.
  * `activitySeries`: Bucketed by **hour** (`today`/`1d`), **day** (`7d`/`30d` or custom ranges <= 45 days), or **week** (`90d`/`1y`/`all` or custom ranges > 45 days).
  * *Note*: Browser-side web telemetry (page views, device types, referral/traffic sources) is tracked client-side (e.g., PostHog/GA) and is not fabricated by the backend.
* **Response (200 OK)**:
```json
{
  "period": "30d",
  "range": {
    "from": "2026-11-03T23:30:00.000Z",
    "to": "2026-12-03T23:30:00.000Z"
  },
  "summary": {
    "totalRevenue": 4250000,
    "platformFees": 850000,
    "instructorEarnings": 3400000,
    "totalTransactions": 170,
    "totalEnrolments": 312,
    "newUsers": 420,
    "activeLearners": 685,
    "completedEnrolments": 94,
    "completionRate": 30.1,
    "conversionRate": 40.5,
    "trends": {
      "revenue": 22,
      "enrolments": 15,
      "newUsers": 14,
      "activeLearners": 18
    }
  },
  "activitySeries": [
    {
      "label": "4 Nov",
      "activeLearners": 48,
      "enrolments": 12,
      "newUsers": 16,
      "revenue": 150000
    }
  ],
  "topCourses": [
    {
      "id": "<courseId>",
      "title": "Mastering Product Management in Nigeria",
      "slug": "mastering-product-management-in-nigeria",
      "category": "Product Management",
      "instructorName": "Chidi Eze",
      "enrolments": 142,
      "periodEnrolments": 58,
      "revenue": 1450000,
      "averageRating": 4.8
    }
  ],
  "categoryBreakdown": [
    {
      "category": "Product Management",
      "coursesCount": 14,
      "enrolments": 142,
      "revenue": 1450000,
      "percent": 45
    }
  ]
}
```
