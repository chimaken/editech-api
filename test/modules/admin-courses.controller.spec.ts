import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import {
  AiReviewStatus,
  CourseStatus,
  InstructorStatus,
  LessonType,
  VideoProcessingStatus,
} from '@prisma/client';
import { AdminCoursesController } from '../../src/modules/admin/admin-courses.controller.js';
import { AdminCoursesService } from '../../src/modules/admin/admin-courses.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import { MeilisearchService } from '../../src/modules/search/meilisearch.service.js';

describe('AdminCoursesController (SCRUM-35)', () => {
  let controller: AdminCoursesController;

  const mockCourseGroupBy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockCourseFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockIndexCourse = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockRemoveCourse = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminCoursesController],
      providers: [
        AdminCoursesService,
        {
          provide: PrismaService,
          useValue: {
            course: {
              groupBy: mockCourseGroupBy,
              count: mockCourseCount,
              findMany: mockCourseFindMany,
              findUnique: mockCourseFindUnique,
              update: mockCourseUpdate,
            },
          },
        },
        {
          provide: MeilisearchService,
          useValue: {
            indexCourse: mockIndexCourse,
            removeCourse: mockRemoveCourse,
          },
        },
      ],
    }).compile();

    controller = module.get<AdminCoursesController>(AdminCoursesController);
  });

  it('lists pending courses with status counts and computed quality checklist', async () => {
    mockCourseGroupBy.mockResolvedValue([
      { status: CourseStatus.PENDING, _count: { id: 2 } },
      { status: CourseStatus.PUBLISHED, _count: { id: 5 } },
    ]);
    mockCourseCount.mockResolvedValue(1);
    mockCourseFindMany.mockResolvedValue([
      {
        id: 'course-1',
        title: 'Product Management',
        slug: 'product-management',
        description: 'Build products',
        thumbnailUrl: 'https://r2.dev/cover.png',
        category: 'Product Management',
        level: 'INTERMEDIATE',
        price: 25000,
        isFree: false,
        status: CourseStatus.PENDING,
        isFeatured: false,
        totalLessons: 4,
        totalDuration: 1200,
        enrolmentCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        publishedAt: null,
        instructor: {
          id: 'inst-1',
          status: InstructorStatus.APPROVED,
          user: {
            id: 'user-1',
            firstName: 'Chidi',
            lastName: 'Eze',
            email: 'chidi@createch.ng',
            avatarUrl: null,
          },
        },
        sections: [{ id: 'sec-1', aiReviewStatus: AiReviewStatus.APPROVED }],
        lessons: [
          {
            id: 'les-1',
            type: LessonType.VIDEO,
            videoStatus: VideoProcessingStatus.READY,
            isPublished: true,
            aiReviewStatus: AiReviewStatus.APPROVED,
          },
        ],
        quizzes: [
          {
            id: 'quiz-1',
            aiReviewStatus: AiReviewStatus.APPROVED,
            _count: { questions: 5 },
          },
        ],
      },
    ]);

    const res = await controller.listCourses({ status: 'PENDING' });

    expect(res.counts).toEqual({
      pending: 2,
      published: 5,
      rejected: 0,
      draft: 0,
      total: 7,
    });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.checklist.every((item) => item.ok)).toBe(true);
  });

  it('flags failed checklist items when videos are processing or AI content is pending review', async () => {
    mockCourseGroupBy.mockResolvedValue([]);
    mockCourseCount.mockResolvedValue(1);
    mockCourseFindMany.mockResolvedValue([
      {
        id: 'course-2',
        title: 'Draft Course',
        slug: 'draft-course',
        description: null,
        thumbnailUrl: null,
        category: null,
        level: null,
        price: 500,
        isFree: false,
        status: CourseStatus.PENDING,
        isFeatured: false,
        totalLessons: 1,
        totalDuration: 0,
        enrolmentCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        publishedAt: null,
        instructor: {
          id: 'inst-1',
          status: InstructorStatus.APPROVED,
          user: {
            id: 'user-1',
            firstName: 'Ada',
            lastName: 'Obi',
            email: 'ada@createch.ng',
            avatarUrl: null,
          },
        },
        sections: [
          { id: 'sec-1', aiReviewStatus: AiReviewStatus.PENDING_REVIEW },
        ],
        lessons: [
          {
            id: 'les-1',
            type: LessonType.VIDEO,
            videoStatus: VideoProcessingStatus.PROCESSING,
            isPublished: true,
            aiReviewStatus: AiReviewStatus.NONE,
          },
        ],
        quizzes: [],
      },
    ]);

    const res = await controller.listCourses({});
    const checklist = res.items[0]?.checklist ?? [];
    expect(checklist.find((c) => c.label === 'Video quality (720p+)')?.ok).toBe(
      false,
    );
    expect(checklist.find((c) => c.label === 'Accurate pricing')?.ok).toBe(
      false,
    );
    expect(checklist.find((c) => c.label === 'AI content reviewed')?.ok).toBe(
      false,
    );
    expect(checklist.find((c) => c.label === 'Quiz questions')?.ok).toBe(false);
    expect(checklist.find((c) => c.label === 'Course metadata')?.ok).toBe(
      false,
    );
  });

  it('approves a course, sets PUBLISHED, and indexes in Meilisearch', async () => {
    mockCourseFindUnique.mockResolvedValue({
      id: 'course-1',
      title: 'Product Management',
      slug: 'product-management',
      description: 'Desc',
      category: 'Product Management',
      level: 'INTERMEDIATE',
      price: 25000,
      deletedAt: null,
      publishedAt: null,
      instructor: {
        user: { firstName: 'Chidi', lastName: 'Eze' },
      },
    });
    mockCourseUpdate.mockResolvedValue({
      id: 'course-1',
      title: 'Product Management',
      slug: 'product-management',
      description: 'Desc',
      category: 'Product Management',
      level: 'INTERMEDIATE',
      price: 25000,
      status: CourseStatus.PUBLISHED,
      publishedAt: new Date('2026-12-03T23:00:00.000Z'),
    });

    const res = await controller.approveCourse('course-1');

    expect(res.status).toBe(CourseStatus.PUBLISHED);
    expect(mockIndexCourse).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'course-1',
        published: true,
        instructorName: 'Chidi Eze',
      }),
    );
  });

  it('rejects a course and removes it from Meilisearch', async () => {
    mockCourseFindUnique.mockResolvedValue({
      id: 'course-1',
      title: 'Product Management',
      deletedAt: null,
    });
    mockCourseUpdate.mockResolvedValue({
      id: 'course-1',
      title: 'Product Management',
      status: CourseStatus.REJECTED,
    });

    const res = await controller.rejectCourse('course-1', {
      reason: 'Re-upload lesson 3 video',
    });

    expect(res.status).toBe(CourseStatus.REJECTED);
    expect(res.reason).toBe('Re-upload lesson 3 video');
    expect(mockRemoveCourse).toHaveBeenCalledWith('course-1');
  });

  it('unpublishes a course back to DRAFT and removes it from Meilisearch', async () => {
    mockCourseFindUnique.mockResolvedValue({
      id: 'course-1',
      title: 'Product Management',
      deletedAt: null,
    });
    mockCourseUpdate.mockResolvedValue({
      id: 'course-1',
      title: 'Product Management',
      status: CourseStatus.DRAFT,
    });

    const res = await controller.unpublishCourse('course-1');

    expect(res.status).toBe(CourseStatus.DRAFT);
    expect(mockRemoveCourse).toHaveBeenCalledWith('course-1');
  });

  it('throws NotFoundException when moderating a missing or deleted course', async () => {
    mockCourseFindUnique.mockResolvedValue(null);

    await expect(controller.approveCourse('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });
});
