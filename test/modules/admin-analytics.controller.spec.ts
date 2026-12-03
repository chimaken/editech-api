import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { EnrolmentStatus } from '@prisma/client';
import { AdminAnalyticsController } from '../../src/modules/admin/admin-analytics.controller.js';
import { AdminAnalyticsService } from '../../src/modules/admin/admin-analytics.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';

describe('AdminAnalyticsController (SCRUM-83 / SCRUM-84)', () => {
  let controller: AdminAnalyticsController;

  const mockUserCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockUserFindMany = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockCourseGroupBy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxAggregate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxFindMany = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockInstructorCount =
    jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockPayoutCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockEnrolmentFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockEnrolmentCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockProgressFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuizAttemptFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminAnalyticsController],
      providers: [
        AdminAnalyticsService,
        {
          provide: PrismaService,
          useValue: {
            user: {
              count: mockUserCount,
              findMany: mockUserFindMany,
            },
            course: {
              count: mockCourseCount,
              groupBy: mockCourseGroupBy,
              findMany: mockCourseFindMany,
            },
            transaction: {
              aggregate: mockTxAggregate,
              findMany: mockTxFindMany,
            },
            instructorProfile: {
              count: mockInstructorCount,
            },
            payout: {
              count: mockPayoutCount,
            },
            enrolment: {
              findMany: mockEnrolmentFindMany,
              count: mockEnrolmentCount,
            },
            lessonProgress: {
              findMany: mockProgressFindMany,
            },
            quizAttempt: {
              findMany: mockQuizAttemptFindMany,
            },
          },
        },
      ],
    }).compile();

    controller = module.get<AdminAnalyticsController>(AdminAnalyticsController);
  });

  it('aggregates platform overview KPIs, 12-month signups, and top categories', async () => {
    const now = new Date();
    mockUserCount
      .mockResolvedValueOnce(120) // totalUsers
      .mockResolvedValueOnce(30) // current 30d
      .mockResolvedValueOnce(20); // prev 30d
    mockCourseCount
      .mockResolvedValueOnce(15) // activeCourses
      .mockResolvedValueOnce(4) // current 30d
      .mockResolvedValueOnce(2) // prev 30d
      .mockResolvedValueOnce(3); // pendingCourseReviews
    mockTxAggregate
      .mockResolvedValueOnce({ _sum: { amount: 500000 } })
      .mockResolvedValueOnce({ _sum: { amount: 250000 } });
    mockInstructorCount.mockResolvedValue(2);
    mockPayoutCount.mockResolvedValue(4);
    mockUserFindMany.mockResolvedValue([
      { createdAt: now },
      { createdAt: now },
    ]);
    mockCourseGroupBy.mockResolvedValue([
      {
        category: 'Product Management',
        _count: { id: 6 },
        _sum: { enrolmentCount: 60 },
      },
      {
        category: 'UI/UX Design',
        _count: { id: 4 },
        _sum: { enrolmentCount: 40 },
      },
    ]);

    const res = await controller.getOverview();

    expect(res.summary).toEqual({
      totalUsers: 120,
      usersTrend: 50,
      activeCourses: 15,
      coursesTrend: 100,
      monthlyRevenue: 500000,
      revenueTrend: 100,
      pendingCourseReviews: 3,
      pendingInstructors: 2,
      pendingPayouts: 4,
    });
    expect(res.monthlySignups).toHaveLength(12);
    expect(res.monthlySignups[11]?.count).toBe(2);
    expect(res.topCategories[0]).toEqual({
      label: 'Product Management',
      courseCount: 6,
      enrolmentCount: 60,
      percent: 60,
    });
  });

  it('calculates date-range platform analytics, active learners, and ranked top courses', async () => {
    const now = new Date();
    const recent = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);

    mockTxFindMany.mockResolvedValue([
      {
        amount: 25000,
        platformFee: 5000,
        instructorShare: 20000,
        courseId: 'course-1',
        createdAt: recent,
      },
      {
        amount: 15000,
        platformFee: 3000,
        instructorShare: 12000,
        courseId: 'course-2',
        createdAt: recent,
      },
    ]);
    mockTxAggregate.mockResolvedValue({ _sum: { amount: 20000 } });
    mockEnrolmentFindMany
      .mockResolvedValueOnce([
        {
          learnerId: 'l-1',
          courseId: 'course-1',
          status: EnrolmentStatus.COMPLETED,
          enrolledAt: recent,
        },
        {
          learnerId: 'l-2',
          courseId: 'course-1',
          status: EnrolmentStatus.ACTIVE,
          enrolledAt: recent,
        },
      ])
      .mockResolvedValueOnce([{ learnerId: 'l-1' }]); // prevEnrolmentLearners
    mockEnrolmentCount.mockResolvedValue(1);
    mockUserFindMany.mockResolvedValue([
      { createdAt: recent },
      { createdAt: recent },
      { createdAt: recent },
      { createdAt: recent },
    ]);
    mockUserCount.mockResolvedValue(2);
    mockProgressFindMany
      .mockResolvedValueOnce([{ learnerId: 'l-3', lastWatchedAt: recent }])
      .mockResolvedValueOnce([]); // prevWatchLearners
    mockQuizAttemptFindMany
      .mockResolvedValueOnce([{ learnerId: 'l-2', attemptedAt: recent }])
      .mockResolvedValueOnce([]); // prevQuizLearners
    mockCourseFindMany.mockResolvedValue([
      {
        id: 'course-1',
        title: 'Product Management',
        slug: 'pm',
        category: 'Product Management',
        enrolmentCount: 50,
        averageRating: 4.9,
        instructor: { user: { firstName: 'Chidi', lastName: 'Eze' } },
      },
      {
        id: 'course-2',
        title: 'UI Systems',
        slug: 'ui',
        category: 'UI/UX Design',
        enrolmentCount: 20,
        averageRating: 4.5,
        instructor: { user: { firstName: 'Ada', lastName: 'Obi' } },
      },
    ]);

    const res = await controller.getAnalytics({ period: '7d' });

    expect(res.period).toBe('7d');
    expect(res.summary.totalRevenue).toBe(40000);
    expect(res.summary.platformFees).toBe(8000);
    expect(res.summary.instructorEarnings).toBe(32000);
    expect(res.summary.totalEnrolments).toBe(2);
    expect(res.summary.activeLearners).toBe(3); // distinct l-1, l-2, l-3
    expect(res.summary.completionRate).toBe(50);
    expect(res.summary.conversionRate).toBe(50); // 2 tx / 4 new users
    expect(res.summary.trends.revenue).toBe(100);
    expect(res.topCourses[0]?.id).toBe('course-1');
    expect(res.topCourses[0]?.periodEnrolments).toBe(2);
    expect(res.activitySeries).toHaveLength(7);
  });

  it('rejects inverted custom date ranges with BadRequestException', async () => {
    await expect(
      controller.getAnalytics({
        from: '2026-12-10T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
