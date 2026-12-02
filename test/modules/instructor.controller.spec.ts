import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import {
  Role,
  UserStatus,
  VideoProcessingStatus,
  PayoutStatus,
  EnrolmentStatus,
  CourseStatus,
} from '@prisma/client';
import { InstructorController } from '../../src/modules/instructor/instructor.controller.js';
import { InstructorService } from '../../src/modules/instructor/instructor.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import { S3Service } from '../../src/modules/s3/s3.service.js';
import {
  QUEUE_NAMES,
  JOB_NAMES,
} from '../../src/modules/queue/queue.constants.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('InstructorController', () => {
  let controller: InstructorController;

  const mockUser: AuthenticatedUser = {
    id: 'user-inst-1',
    clerkId: 'clerk-inst-1',
    email: 'chidi@editech.com',
    firstName: 'Chidi',
    lastName: 'Eze',
    role: Role.INSTRUCTOR,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  const mockVideoQueueAdd = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockS3 = {
    isConfigured: jest.fn().mockReturnValue(true),
    getUploadPresignedUrl: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    getDownloadPresignedUrl:
      jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    getPublicUrl: jest.fn<(key: string) => string | null>(),
    resolveAssetUrl: jest.fn<(...args: unknown[]) => Promise<string>>(),
    fileExists: jest.fn<(...args: unknown[]) => Promise<boolean>>(),
    getObjectMetadata: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    deleteObject: jest.fn<(...args: unknown[]) => Promise<void>>(),
  };

  const mockPrisma = {
    instructorProfile: {
      findUnique: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    course: {
      findMany: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    transaction: {
      findMany: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      aggregate: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    payout: {
      findMany: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      count: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      groupBy: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    enrolment: {
      findMany: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    lesson: {
      findUnique: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      update: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
    lessonMaterial: {
      create: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      findFirst: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
      delete: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InstructorController],
      providers: [
        InstructorService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: S3Service, useValue: mockS3 },
        {
          provide: getQueueToken(QUEUE_NAMES.VIDEO),
          useValue: { add: mockVideoQueueAdd },
        },
      ],
    }).compile();

    controller = module.get<InstructorController>(InstructorController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return health status', () => {
    expect(controller.getHealth()).toEqual({
      status: 'ok',
      module: 'instructor',
    });
  });

  it('should return instructor revenue dashboard with available balance and course breakdown (SCRUM-39)', async () => {
    mockPrisma.instructorProfile.findUnique.mockResolvedValue({
      id: 'prof-1',
      userId: mockUser.id,
      deletedAt: null,
      averageRating: 4.8,
    });
    mockPrisma.course.findMany.mockResolvedValue([
      {
        id: 'course-1',
        title: 'UI/UX Design Systems',
        slug: 'ui-ux-design-systems',
        status: CourseStatus.PUBLISHED,
        price: 15000,
        isFree: false,
        enrolmentCount: 2,
        averageRating: 4.8,
        reviewCount: 5,
      },
    ]);
    mockPrisma.transaction.findMany.mockResolvedValue([
      {
        id: 'tx-1',
        courseId: 'course-1',
        learnerId: 'learner-1',
        amount: 15000,
        platformFee: 3000,
        instructorShare: 12000,
        currency: 'NGN',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
      },
    ]);
    mockPrisma.payout.groupBy.mockResolvedValue([
      { status: PayoutStatus.PAID, _sum: { amount: 5000 } },
    ]);
    mockPrisma.enrolment.findMany
      .mockResolvedValueOnce([
        {
          id: 'enr-1',
          courseId: 'course-1',
          status: EnrolmentStatus.COMPLETED,
          progress: 100,
          enrolledAt: new Date('2026-11-28T10:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'enr-1',
          status: EnrolmentStatus.COMPLETED,
          progress: 100,
          enrolledAt: new Date('2026-11-28T10:00:00.000Z'),
          learner: {
            id: 'learner-1',
            firstName: 'Ada',
            lastName: 'Obi',
            email: 'ada@example.com',
            avatarUrl: null,
          },
          course: {
            id: 'course-1',
            title: 'UI/UX Design Systems',
            slug: 'ui-ux-design-systems',
            price: 15000,
            isFree: false,
          },
        },
      ]);

    const res = await controller.getRevenueDashboard(mockUser, {
      period: '30d',
    });

    expect(res.summary.totalEarnings).toBe(12000);
    expect(res.summary.totalPaidOut).toBe(5000);
    expect(res.summary.availableBalance).toBe(7000);
    expect(res.courseBreakdown).toHaveLength(1);
    expect(res.recentEnrolments).toHaveLength(1);
  });

  it('should verify R2 upload and enqueue BullMQ video transcoding job (SCRUM-36/37)', async () => {
    const key = 'courses/course-1/lessons/lesson-1/raw/1733180000.mp4';
    mockPrisma.lesson.findUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      deletedAt: null,
      materials: [],
      course: { instructor: { userId: mockUser.id } },
    });
    mockS3.fileExists.mockResolvedValue(true);
    mockS3.getPublicUrl.mockReturnValue(`https://pub.r2.dev/${key}`);
    mockPrisma.lesson.update.mockResolvedValue({
      id: 'lesson-1',
      videoStatus: VideoProcessingStatus.QUEUED,
    });
    mockVideoQueueAdd.mockResolvedValue({ id: 'job-99' });

    const res = await controller.completeLessonUpload(mockUser, 'lesson-1', {
      key,
    });

    expect(mockS3.fileExists).toHaveBeenCalledWith(key);
    expect(mockVideoQueueAdd).toHaveBeenCalledWith(
      JOB_NAMES.VIDEO.TRANSCODE,
      { lessonId: 'lesson-1', courseId: 'course-1', sourceKey: key },
      expect.any(Object),
    );
    expect(res.videoStatus).toBe(VideoProcessingStatus.QUEUED);
    expect(res.jobId).toBe('job-99');
  });

  it('should attach PDF supporting material verified in R2 (SCRUM-36)', async () => {
    const key =
      'courses/course-1/lessons/lesson-1/materials/1733180000-slides.pdf';
    mockPrisma.lesson.findUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      deletedAt: null,
      materials: [],
      course: { instructor: { userId: mockUser.id } },
    });
    mockS3.getObjectMetadata.mockResolvedValue({
      contentLength: 102400,
      contentType: 'application/pdf',
    });
    mockS3.getPublicUrl.mockReturnValue(`https://pub.r2.dev/${key}`);
    mockPrisma.lessonMaterial.create.mockResolvedValue({
      id: 'mat-1',
      lessonId: 'lesson-1',
      title: 'Week 1 Slides',
      fileName: 'slides.pdf',
      fileKey: key,
      fileUrl: `https://pub.r2.dev/${key}`,
      mimeType: 'application/pdf',
      fileSize: 102400,
    });

    const material = await controller.attachLessonMaterial(
      mockUser,
      'lesson-1',
      {
        title: 'Week 1 Slides',
        fileName: 'slides.pdf',
        key,
        mimeType: 'application/pdf',
      },
    );

    expect(material.id).toBe('mat-1');
    expect(material.fileName).toBe('slides.pdf');
  });
});
