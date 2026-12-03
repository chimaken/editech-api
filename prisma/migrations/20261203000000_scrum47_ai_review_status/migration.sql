-- SCRUM-47: AI-generated content review and approval tracking on sections, lessons, and quizzes

-- CreateEnum
CREATE TYPE "AiReviewStatus" AS ENUM ('NONE', 'PENDING_REVIEW', 'APPROVED');

-- AlterTable: course_sections
ALTER TABLE "course_sections"
  ADD COLUMN "ai_review_status" "AiReviewStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "ai_reviewed_at" TIMESTAMP(3);

-- AlterTable: lessons
ALTER TABLE "lessons"
  ADD COLUMN "ai_review_status" "AiReviewStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "ai_reviewed_at" TIMESTAMP(3);

-- AlterTable: quizzes
ALTER TABLE "quizzes"
  ADD COLUMN "ai_review_status" "AiReviewStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "ai_reviewed_at" TIMESTAMP(3);
