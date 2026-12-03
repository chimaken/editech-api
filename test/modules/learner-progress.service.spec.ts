import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EnrolmentStatus } from '@prisma/client';
import { LearnerService } from '../../src/modules/learner/learner.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import { S3Service } from '../../src/modules/s3/s3.service.js';

describe('LearnerService — Lesson Progress & Completion (SCRUM-63/64)', () => {
  let service: LearnerService;

  const mockLessonFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockLessonCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockEnrolmentFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockEnrolmentUpdate =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockProgressFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockProgressUpsert =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockProgressCount = jest.fn<(...args: unknown[]) => Promise<number>>();

  const mockTx = {
    lesson: { count: mockLessonCount },
    lessonProgress: {
      findUnique: mockProgressFindUnique,
      upsert: mockProgressUpsert,
      count: mockProgressCount,
    },
    enrolment: {
      update: mockEnrolmentUpdate,
    },
  };

  const mockPrismaService = {
    lesson: { findUnique: mockLessonFindUnique },
    enrolment: {
      findUnique: mockEnrolmentFindUnique,
      update: mockEnrolmentUpdate,
    },
    lessonProgress: {
      findUnique: mockProgressFindUnique,
      upsert: mockProgressUpsert,
      count: mockProgressCount,
    },
    $transaction: jest.fn(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: typeof mockTx) => Promise<unknown>)(mockTx);
      }
      return Promise.all(arg as Promise<unknown>[]);
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LearnerService,
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: S3Service,
          useValue: {
            isConfigured: jest.fn(() => false),
            getDownloadPresignedUrl: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<LearnerService>(LearnerService);
  });

  it('marks a lesson complete and recalculates partial course progress (1/4 = 25%)', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      isPublished: true,
      deletedAt: null,
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 0,
      completedAt: null,
    });
    mockProgressFindUnique.mockResolvedValue(null);
    mockProgressUpsert.mockResolvedValue({});
    mockLessonCount.mockResolvedValue(4);
    mockProgressCount.mockResolvedValue(1);
    mockEnrolmentUpdate.mockResolvedValue({});

    const res = await service.markLessonCompleted('learner-1', 'lesson-1');

    expect(res.isCompleted).toBe(true);
    expect(res.completedLessons).toBe(1);
    expect(res.totalLessons).toBe(4);
    expect(res.courseProgressPercentage).toBe(25);
    expect(res.enrolmentStatus).toBe(EnrolmentStatus.ACTIVE);
    expect(mockEnrolmentUpdate).toHaveBeenCalledWith({
      where: { id: 'enr-1' },
      data: { progress: 25 },
    });
  });

  it('transitions enrolment to COMPLETED when all published lessons are completed (4/4 = 100%)', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-4',
      courseId: 'course-1',
      isPublished: true,
      deletedAt: null,
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 75,
      completedAt: null,
    });
    mockProgressFindUnique.mockResolvedValue(null);
    mockProgressUpsert.mockResolvedValue({});
    mockLessonCount.mockResolvedValue(4);
    mockProgressCount.mockResolvedValue(4);
    mockEnrolmentUpdate.mockResolvedValue({});

    const res = await service.markLessonCompleted('learner-1', 'lesson-4');

    expect(res.courseProgressPercentage).toBe(100);
    expect(res.enrolmentStatus).toBe(EnrolmentStatus.COMPLETED);
    expect(mockEnrolmentUpdate).toHaveBeenCalledTimes(1);
    const updateArg = mockEnrolmentUpdate.mock.calls[0]?.[0] as {
      where: { id: string };
      data: { progress: number; status: EnrolmentStatus; completedAt: Date };
    };
    expect(updateArg.where).toEqual({ id: 'enr-1' });
    expect(updateArg.data.progress).toBe(100);
    expect(updateArg.data.status).toBe(EnrolmentStatus.COMPLETED);
    expect(updateArg.data.completedAt).toBeInstanceOf(Date);
  });

  it('preserves original completedAt on idempotent re-completion', async () => {
    const originalDate = new Date('2026-11-01T10:00:00.000Z');
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      isPublished: true,
      deletedAt: null,
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 50,
      completedAt: null,
    });
    mockProgressFindUnique.mockResolvedValue({
      completedAt: originalDate,
      watchTime: 320,
    });
    mockProgressUpsert.mockResolvedValue({});
    mockLessonCount.mockResolvedValue(2);
    mockProgressCount.mockResolvedValue(1);
    mockEnrolmentUpdate.mockResolvedValue({});

    const res = await service.markLessonCompleted('learner-1', 'lesson-1');

    expect(res.completedAt).toBe(originalDate);
  });

  it('saves video watch-time heartbeat below 90% without marking complete', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      videoDuration: 600,
      isPublished: true,
      deletedAt: null,
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 25,
      completedAt: null,
    });
    mockProgressUpsert.mockResolvedValue({
      watchTime: 300,
      isCompleted: false,
    });

    const res = await service.updateLessonProgress(
      'learner-1',
      'lesson-1',
      300,
    );

    expect(res).toEqual({
      lessonId: 'lesson-1',
      watchTime: 300,
      isCompleted: false,
      courseProgressPercentage: 25,
      enrolmentStatus: EnrolmentStatus.ACTIVE,
    });
    expect(mockEnrolmentUpdate).not.toHaveBeenCalled();
  });

  it('auto-completes lesson at >= 90% watched without duplicate lesson/enrolment lookups', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      videoDuration: 600,
      isPublished: true,
      deletedAt: null,
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 0,
      completedAt: null,
    });
    mockProgressFindUnique.mockResolvedValue(null);
    mockProgressUpsert.mockResolvedValue({});
    mockLessonCount.mockResolvedValue(2);
    mockProgressCount.mockResolvedValue(1);
    mockEnrolmentUpdate.mockResolvedValue({});

    const res = await service.updateLessonProgress(
      'learner-1',
      'lesson-1',
      540,
    );

    expect(res.isCompleted).toBe(true);
    expect(res.watchTime).toBe(540);
    expect(res.courseProgressPercentage).toBe(50);
    expect(mockLessonFindUnique).toHaveBeenCalledTimes(1);
    expect(mockEnrolmentFindUnique).toHaveBeenCalledTimes(1);
  });

  it('rejects non-enrolled learner with ForbiddenException', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      videoDuration: 600,
      isPublished: true,
      deletedAt: null,
    });
    mockEnrolmentFindUnique.mockResolvedValue(null);

    await expect(
      service.updateLessonProgress('learner-1', 'lesson-1', 120),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws NotFoundException for unpublished or deleted lesson', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      isPublished: false,
      deletedAt: null,
    });

    await expect(
      service.markLessonCompleted('learner-1', 'lesson-1'),
    ).rejects.toThrow(NotFoundException);
  });
});
