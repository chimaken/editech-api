-- Sprint 4: Video transcoding metadata, lesson supporting materials, and quiz answer metadata

-- CreateEnum
CREATE TYPE "VideoProcessingStatus" AS ENUM ('IDLE', 'UPLOADING', 'QUEUED', 'PROCESSING', 'READY', 'FAILED');

-- AlterTable: lessons
ALTER TABLE "lessons"
  ADD COLUMN "video_status" "VideoProcessingStatus" NOT NULL DEFAULT 'IDLE',
  ADD COLUMN "video_qualities" JSONB,
  ADD COLUMN "video_error" TEXT;

-- AlterTable: quiz_questions
ALTER TABLE "quiz_questions"
  ADD COLUMN "correct_option_index" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "explanation" TEXT;

-- CreateTable: lesson_materials
CREATE TABLE "lesson_materials" (
  "id" TEXT NOT NULL,
  "lesson_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "file_name" TEXT NOT NULL,
  "file_key" TEXT NOT NULL,
  "file_url" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "file_size" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "lesson_materials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_lesson_materials_lesson_id" ON "lesson_materials"("lesson_id");

-- AddForeignKey
ALTER TABLE "lesson_materials"
  ADD CONSTRAINT "lesson_materials_lesson_id_fkey"
  FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
