# 01. Course & Lesson Hierarchy Architecture

## 1. Executive Summary & Domain Model
In Editech, a course is a structured learning path organized hierarchically. To support diverse learning experiences, lessons are **polymorphic activities** (not restricted to video) and can carry downloadable supporting materials and adaptive HLS video renditions.

```text
Course (Root Container)
 └── CourseSection (Chapter / Module)
      └── Lesson (Atomic Curriculum Step / Activity)
           ├── [VIDEO] Cloudflare R2 Video + HLS Transcoding Status & Quality Renditions + Duration
           ├── [TEXT]  Rich Article + Code Highlighting + Read Tracker
           ├── [QUIZ]  Assessment Engine + Question Set (Options, Answer Key, Explanations) + Grading
           └── LessonMaterial[] (Attached PDFs, Slide Decks, Worksheets, Reference Docs)
```

---

## 2. Structural Hierarchy & Database Mapping

### A. The Course Container (`Course` — `courses`)
* **Role**: The commercial, pedagogical, and discovery unit.
* **Key Fields**: `id`, `title`, `slug`, `description`, `price`, `isFree`, `status` (`DRAFT | PENDING | PUBLISHED | REJECTED`), `thumbnailUrl`, `level`, `category`, `outcomeTag`, `tags`, `totalLessons`, `totalDuration`, `enrolmentCount`.
* **Pricing Rules**: `price = 0` (`isFree = true`) activates the free enrolment path; paid courses must fall within the platform NGN range (`1,000`–`5,000,000` NGN).
* **Relations**: Owned by an `InstructorProfile`; contains one or more `CourseSections`.

### B. The Section / Module (`CourseSection` — `course_sections`)
* **Role**: Logical chapters grouping atomic lessons into milestones.
* **Key Fields**: `id`, `courseId`, `title`, `position` (integer ordering `1, 2, 3...`).
* **Relations**: Has many `Lessons`. Cascades on deletion.

### C. The Lesson (`Lesson` — `lessons`)
* **Role**: The ordered curriculum step a student must complete to progress.
* **Polymorphic Type (`LessonType`)**:
  1. `VIDEO`: Playable video / HLS master playlist URL (`videoUrl`), duration in seconds (`videoDuration`), transcoding lifecycle status (`videoStatus`), quality rendition metadata (`videoQualities`), and optional failure reason (`videoError`).
  2. `TEXT`: Formatted rich markdown, code blocks, diagrams, and reference guides (`content`).
  3. `QUIZ`: Linked to the `Quiz` entity (`quizzes`); contains ordered `QuizQuestion` records with answer options, `correctOptionIndex`, `explanation`, and pass threshold (`passMark`).
* **Video Processing State (`VideoProcessingStatus` enum)**:
  * `IDLE`: No video uploaded yet.
  * `UPLOADING`: Presigned Cloudflare R2 PUT URL issued; awaiting direct browser upload.
  * `QUEUED`: Raw video verified in R2 (`HeadObject`) and BullMQ `video-transcode-queue` job enqueued.
  * `PROCESSING`: FFmpeg worker actively probing and transcoding adaptive HLS renditions (`360p`, `720p`, `1080p` + `master.m3u8`).
  * `READY`: HLS playlists and segments uploaded to R2; `videoUrl` points to `master.m3u8`, `videoQualities` lists all playable renditions (`Auto`, `360p`, `720p`, `1080p`), and `videoDuration` / `course.totalDuration` are updated.
  * `FAILED`: Transcoding or queue error occurred; diagnostic message stored in `videoError`.
* **Access & State Attributes**:
  * `position`: Ordered index inside the section (`1, 2, 3...`).
  * `isPreview`: Boolean. If true, non-enrolled users can view/watch as a sample on the public landing page.
  * `isPublished`: Boolean. Allows instructors to draft content without publishing immediately.
  * `aiReviewStatus` (`AiReviewStatus` enum: `NONE | PENDING_REVIEW | APPROVED`) & `aiReviewedAt` (also present on `CourseSection` and `Quiz`): Tracks AI-generated content (`"AI-Generated — Pending Review"`) until edited inline or approved; blocks `POST /instructor/courses/:id/submit` with `422 COURSE_HAS_UNREVIEWED_AI_CONTENT` while any item remains `PENDING_REVIEW`.

---

## 3. Child Entities & Interactions

Every lesson anchors supporting resources, assessments, and learner-specific interactions:

1. **`LessonMaterial` (`lesson_materials`)**:
   * Stores supporting files (PDFs, PowerPoint slides, Word docs, ZIPs, images) attached to a lesson and stored on Cloudflare R2.
   * **Key Fields**: `id`, `lessonId`, `title`, `fileName`, `fileKey`, `fileUrl`, `mimeType`, `fileSize`, `createdAt`.
   * **Relation**: Belongs to `Lesson` (`onDelete: Cascade`), indexed on `lesson_id`.
   * **Access**: Enrolled learners (and preview lessons, course owners, and admins) retrieve `viewUrl` and fresh signed `downloadUrl` via `GET /api/v1/learner/lessons/:lessonId/materials` and unlocked lesson responses.

2. **`Quiz` (`quizzes`) & `QuizQuestion` (`quiz_questions`)**:
   * `Quiz`: `id`, `lessonId`, `courseId`, `title`, `passMark` (default `70`), `deletedAt`.
   * `QuizQuestion`: `id`, `quizId`, `questionText`, `options` (`Json` array of 2–5 strings), `correctOptionIndex` (`Int`, 0-based index into `options`), `explanation` (`String?`, shown after answering / during instructor review), `position`, `deletedAt`.
   * **Security**: Instructors (course owners) and admins receive `correctOptionIndex` and `explanation`; learners only receive `questionText` and `options` when fetching a quiz.

3. **`LessonProgress` (`lesson_progress`)**:
   * Tracks `watchTime` (seconds watched) and `isCompleted` (boolean).
   * Uniquely constrained by `(learnerId, lessonId)`.
   * Drives course percentage: `(completedLessons / totalPublishedLessons) * 100`.

4. **`LearnerNote` (`learner_notes`)**:
   * Private timestamped notes taken by the learner while studying the lesson.

5. **`AiConversation` (`ai_conversations`)**:
   * Chat interactions with **Aria** anchored specifically to this lesson's context.

6. **`OfflineDownload` (`offline_downloads`)**:
   * Caches lesson packages for offline mobile app consumption.

---

## 4. Why Quiz is a Lesson Type (Architectural Rationale)

From a pedagogical perspective, a quiz is an evaluation. However, in LMS system architecture:
1. **Linear Navigation**: A student navigates via **Next / Previous**. Placing quizzes in the `lessons` sequence allows seamless linear flow:
   $$\text{Lesson 1 (Video)} \longrightarrow \text{Lesson 2 (Text)} \longrightarrow \text{Lesson 3 (Quiz)} \longrightarrow \text{Lesson 4 (Video)}$$
2. **Placement Flexibility**: Quizzes can be placed anywhere: a quick 2-question knowledge check mid-module, a comprehensive end-of-module assessment, or a course final exam.
3. **Unified Progress Calculation**: The system calculates progress uniformly across all activities without requiring bifurcated progress tables.

---

## 5. Course Studio (Editor) vs. Classroom (Renderer) Specifications

### A. Course Studio (Instructor)
The editor presents a dynamic interface based on the active `LessonType`:
* **Video Mode**: Direct-to-Cloudflare R2 presigned PUT upload (`POST /instructor/lessons/:id/upload-url`), upload verification + BullMQ transcoding (`POST /instructor/lessons/:id/upload-complete`), transcoding status & quality rendition preview (`GET /instructor/lessons/:id/video-status`).
* **Supporting Materials**: Direct-to-R2 presigned upload for PDFs/slides (`POST /instructor/lessons/:id/materials/upload-url`), attach verified material (`POST /instructor/lessons/:id/materials`), list & delete materials.
* **Text Mode**: Rich Markdown/WYSIWYG editor with syntax highlighting and callout blocks.
* **Quiz Mode**: AI-assisted MCQ generator (`POST /ai/lessons/:lessonId/quiz` producing 5–10 lesson-grounded questions with explanations) plus manual editing/deselection before saving approved questions (`PUT /quizzes/lessons/:lessonId`).
* **Preview as Learner**: `GET /instructor/courses/:id/preview` renders unpublished `DRAFT`/`PENDING` courses in the exact learner course-detail payload shape with all lessons unlocked.

### B. Classroom Player (Learner)
The player viewport (`/learn/[slug]`) dispatches to specialized renderers:
* **`<VideoLessonPlayer />`**: HLS adaptive playback (`master.m3u8`) with quality selector (`videoQualities`), speed controls, downloadable lesson materials drawer, and progress tracking.
* **`<ArticleLessonReader />`**: Clean typography, code syntax highlighter with copy button, reading progress observer, and lesson materials list.
* **`<QuizLessonAssessment />`**: Question progression, option selection, instant scoring against `passMark`, explanations review, retry flow, and XP reward triggers.
