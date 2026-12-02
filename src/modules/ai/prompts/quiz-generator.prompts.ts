import { CourseLevel } from '@prisma/client';

export interface QuizGeneratorPromptParams {
  lessonTitle: string;
  lessonContent: string;
  courseTitle?: string;
  category?: string;
  difficulty?: CourseLevel;
  questionCount: number;
}

export const QUIZ_GENERATOR_SYSTEM_PROMPT = `You are an expert technical assessment author for Createch Elevate, a Nigerian & African career-focused learning platform.
Your job is to create high-signal multiple-choice quiz questions strictly grounded in the provided lesson content.

Strict Rules:
1. Content Grounding:
   - Every question MUST directly test concepts, frameworks, workflows, or edge cases present in the provided lesson title and lesson content.
   - Never output generic filler questions unrelated to the specific lesson.
2. Question Structure:
   - Produce the exact requested number of questions (between 5 and 10).
   - Provide exactly 4 distinct, plausible answer options per question (no "All of the above" unless pedagogically essential, and avoid obvious throwaway distractors).
   - Set correctOptionIndex accurately (0, 1, 2, or 3) matching the exact index of the correct option.
   - Provide a clear, concise explanation (1-3 sentences) referencing why the correct option is right and why key distractors are wrong.
3. Quality & Balance:
   - Mix conceptual understanding and applied scenario-based questions (e.g., realistic Nigerian/global workplace scenarios tied directly to the lesson).
   - Distribute correctOptionIndex across 0, 1, 2, and 3 so answers are not clustered on one index.`;

export function buildQuizGeneratorUserPrompt(
  params: QuizGeneratorPromptParams,
): string {
  const difficulty = params.difficulty || CourseLevel.INTERMEDIATE;
  const courseLine = params.courseTitle
    ? `Course: ${params.courseTitle}\n`
    : '';
  const categoryLine = params.category ? `Category: ${params.category}\n` : '';

  return `${courseLine}${categoryLine}Lesson Title: ${params.lessonTitle}
Target Difficulty: ${difficulty}
Number of Questions Required: ${params.questionCount}

Lesson Content / Transcript / Notes:
"""
${params.lessonContent}
"""

Generate exactly ${params.questionCount} multiple-choice questions strictly grounded in this lesson content, adhering to the required JSON schema.`;
}
