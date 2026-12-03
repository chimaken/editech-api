import { jest } from '@jest/globals';
import {
  UnprocessableEntityException,
  BadRequestException,
} from '@nestjs/common';
import {
  AiReviewStatus,
  CourseStatus,
  InstructorStatus,
  LessonType,
} from '@prisma/client';
import { CoursesService } from '../../src/modules/courses/courses.service.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { MeilisearchService } from '../../src/modules/search/meilisearch.service.js';

describe('CoursesService — SCRUM-47 AI Review & Approval', () => {
  let service: CoursesService;

  const mockInstructor = {
    id: 'inst-1',
    userId: 'user-1',
    status: InstructorStatus.APPROVED,
  };

  const mockSectionUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockSectionUpdateMany =
    jest.fn<(...args: unknown[]) => Promise<{ count: number }>>();
  const mockSectionCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockLessonUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockLessonUpdateMany =
    jest.fn<(...args: unknown[]) => Promise<{ count: number }>>();
  const mockLessonCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockQuizUpdateMany =
    jest.fn<(...args: unknown[]) => Promise<{ count: number }>>();
  const mockQuizCount = jest.fn<(...args: unknown[]) => Promise<number>>();

  const mockTx = {
    courseSection: {
      updateMany: mockSectionUpdateMany,
      count: mockSectionCount,
    },
    lesson: {
      updateMany: mockLessonUpdateMany,
      count: mockLessonCount,
    },
    quiz: {
      updateMany: mockQuizUpdateMany,
      count: mockQuizCount,
    },
  };

  const mockPrisma = {
    instructorProfile: {
      findUnique: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    course: {
      findUnique: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      update: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    courseSection: {
      create: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      findUnique: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      update: mockSectionUpdate,
    },
    lesson: {
      create: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      findUnique: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      update: mockLessonUpdate,
    },
    $transaction: jest.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) =>
      cb(mockTx),
    ),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.instructorProfile.findUnique.mockResolvedValue(mockInstructor);
    service = new CoursesService(
      mockPrisma as unknown as PrismaService,
      {} as MeilisearchService,
    );
  });

  it('labels AI-generated sections and lessons as "AI-Generated — Pending Review" (AC 1)', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({
      id: 'course-1',
      instructorId: 'inst-1',
      deletedAt: null,
      sections: [],
    });
    mockPrisma.courseSection.create.mockResolvedValue({
      id: 'sec-1',
      courseId: 'course-1',
      title: 'AI Module 1',
      position: 1,
      aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
      aiReviewedAt: null,
    });

    const section = await service.addSection('course-1', 'user-1', {
      title: 'AI Module 1',
      aiGenerated: true,
    });

    expect(section.aiReviewStatus).toBe(AiReviewStatus.PENDING_REVIEW);
    expect(section.isPendingAiReview).toBe(true);
    expect(section.reviewLabel).toBe('AI-Generated — Pending Review');
  });

  it('clears the AI-generated label when an instructor edits a lesson inline (AC 2)', async () => {
    const now = new Date();
    mockPrisma.lesson.findUnique.mockResolvedValue({
      id: 'les-1',
      courseId: 'course-1',
      title: 'AI Draft Lesson',
      videoDuration: 300,
      aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
      deletedAt: null,
      course: { id: 'course-1', instructorId: 'inst-1', deletedAt: null },
    });
    mockLessonUpdate.mockResolvedValue({
      id: 'les-1',
      courseId: 'course-1',
      title: 'My Edited Lesson Title',
      type: LessonType.TEXT,
      videoDuration: 300,
      aiReviewStatus: AiReviewStatus.APPROVED,
      aiReviewedAt: now,
    });

    const updated = await service.updateLesson('les-1', 'user-1', {
      title: 'My Edited Lesson Title',
    });

    const updateArg = mockLessonUpdate.mock.calls[0]?.[0] as {
      where: { id: string };
      data: { title: string; aiReviewStatus: AiReviewStatus };
    };
    expect(updateArg.where.id).toBe('les-1');
    expect(updateArg.data.title).toBe('My Edited Lesson Title');
    expect(updateArg.data.aiReviewStatus).toBe(AiReviewStatus.APPROVED);
    expect(updated.isPendingAiReview).toBe(false);
    expect(updated.reviewLabel).toBeNull();
  });

  it('clears the AI-generated label when approving a section inline without text edits', async () => {
    const now = new Date();
    mockPrisma.courseSection.findUnique.mockResolvedValue({
      id: 'sec-1',
      courseId: 'course-1',
      title: 'AI Module 1',
      aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
      course: { id: 'course-1', instructorId: 'inst-1', deletedAt: null },
    });
    mockSectionUpdate.mockResolvedValue({
      id: 'sec-1',
      courseId: 'course-1',
      title: 'AI Module 1',
      aiReviewStatus: AiReviewStatus.APPROVED,
      aiReviewedAt: now,
    });

    const updated = await service.updateSection('sec-1', 'user-1', {
      approveAi: true,
    });

    expect(updated.aiReviewStatus).toBe(AiReviewStatus.APPROVED);
    expect(updated.reviewLabel).toBeNull();
  });

  it('approves all pending AI content in a course via approveCourseAiContent', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({
      id: 'course-1',
      instructorId: 'inst-1',
      deletedAt: null,
    });
    mockSectionUpdateMany.mockResolvedValue({ count: 2 });
    mockLessonUpdateMany.mockResolvedValue({ count: 5 });
    mockQuizUpdateMany.mockResolvedValue({ count: 1 });
    mockSectionCount.mockResolvedValue(0);
    mockLessonCount.mockResolvedValue(0);
    mockQuizCount.mockResolvedValue(0);

    const result = await service.approveCourseAiContent('course-1', 'user-1', {
      approveAll: true,
    });

    expect(result.approved).toEqual({ sections: 2, lessons: 5, quizzes: 1 });
    expect(result.remainingPendingCount).toBe(0);
  });

  it('rejects approveCourseAiContent when neither approveAll nor IDs are provided', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({
      id: 'course-1',
      instructorId: 'inst-1',
      deletedAt: null,
    });

    await expect(
      service.approveCourseAiContent('course-1', 'user-1', {}),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks course submission with 422 COURSE_HAS_UNREVIEWED_AI_CONTENT when AI items are pending (AC 3)', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({
      id: 'course-1',
      instructorId: 'inst-1',
      status: CourseStatus.DRAFT,
      thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
      deletedAt: null,
      sections: [
        {
          id: 'sec-1',
          title: 'AI Section 1',
          aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
        },
      ],
      lessons: [
        {
          id: 'les-1',
          title: 'AI Lesson 1',
          aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
        },
      ],
      quizzes: [
        {
          id: 'quiz-1',
          lessonId: 'les-1',
          title: 'AI Quiz 1',
          aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
        },
      ],
    });

    await expect(
      service.submitCourseForReview('course-1', 'user-1'),
    ).rejects.toThrow(UnprocessableEntityException);

    try {
      await service.submitCourseForReview('course-1', 'user-1');
    } catch (err: unknown) {
      const response = (err as UnprocessableEntityException).getResponse() as {
        code: string;
        pendingItems: {
          sections: unknown[];
          lessons: unknown[];
          quizzes: unknown[];
        };
      };
      expect(response.code).toBe('COURSE_HAS_UNREVIEWED_AI_CONTENT');
      expect(response.pendingItems.sections).toHaveLength(1);
      expect(response.pendingItems.lessons).toHaveLength(1);
      expect(response.pendingItems.quizzes).toHaveLength(1);
    }
  });

  it('allows course submission once all AI-generated content is approved (AC 3)', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({
      id: 'course-1',
      instructorId: 'inst-1',
      status: CourseStatus.DRAFT,
      thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
      deletedAt: null,
      sections: [
        {
          id: 'sec-1',
          title: 'Reviewed Section 1',
          aiReviewStatus: AiReviewStatus.APPROVED,
        },
      ],
      lessons: [
        {
          id: 'les-1',
          title: 'Reviewed Lesson 1',
          aiReviewStatus: AiReviewStatus.APPROVED,
        },
      ],
      quizzes: [
        {
          id: 'quiz-1',
          lessonId: 'les-1',
          title: 'Reviewed Quiz 1',
          aiReviewStatus: AiReviewStatus.APPROVED,
        },
      ],
    });
    mockPrisma.course.update.mockResolvedValue({
      id: 'course-1',
      status: CourseStatus.PENDING,
    });

    const result = await service.submitCourseForReview('course-1', 'user-1');
    expect(result.status).toBe(CourseStatus.PENDING);
  });
});
