import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  Role,
  TransactionStatus,
  PayoutStatus,
  EnrolmentStatus,
  VideoProcessingStatus,
  CourseStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { S3Service } from '../s3/s3.service.js';
import { QUEUE_NAMES, JOB_NAMES } from '../queue/queue.constants.js';
import type { VideoTranscodeJobPayload } from '../../jobs/video-transcode.processor.js';
import type {
  AnalyticsPeriod,
  InstructorAnalyticsQueryDto,
} from './dto/analytics-query.dto.js';
import type { InstructorPayoutsQueryDto } from './dto/payouts-query.dto.js';
import type {
  AttachLessonMaterialDto,
  RequestMaterialUploadUrlDto,
} from './dto/lesson-media.dto.js';

const VIDEO_EXT_BY_MIME: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
};

@Injectable()
export class InstructorService {
  private readonly logger = new Logger(InstructorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3Service: S3Service,
    @InjectQueue(QUEUE_NAMES.VIDEO)
    private readonly videoQueue: Queue<VideoTranscodeJobPayload>,
  ) {}

  getHealth() {
    return { status: 'ok', module: 'instructor' };
  }

  private async getInstructorProfileOrThrow(userId: string) {
    const profile = await this.prisma.instructorProfile.findUnique({
      where: { userId },
    });

    if (!profile || profile.deletedAt !== null) {
      throw new ForbiddenException({
        code: 'INSTRUCTOR_PROFILE_NOT_FOUND',
        message: 'Instructor profile not found for this account',
      });
    }

    return profile;
  }

  private resolveDateRange(
    period: AnalyticsPeriod = '30d',
    from?: string,
    to?: string,
  ): { startDate: Date | null; endDate: Date; bucketByMonth: boolean } {
    const endDate = to ? new Date(to) : new Date();
    if (from) {
      const startDate = new Date(from);
      const diffDays =
        (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
      return { startDate, endDate, bucketByMonth: diffDays > 95 };
    }

    if (period === 'all') {
      return { startDate: null, endDate, bucketByMonth: true };
    }

    const startDate = new Date(endDate);
    switch (period) {
      case '7d':
        startDate.setUTCDate(startDate.getUTCDate() - 7);
        return { startDate, endDate, bucketByMonth: false };
      case '90d':
        startDate.setUTCDate(startDate.getUTCDate() - 90);
        return { startDate, endDate, bucketByMonth: false };
      case '12m':
        startDate.setUTCMonth(startDate.getUTCMonth() - 12);
        return { startDate, endDate, bucketByMonth: true };
      case '30d':
      default:
        startDate.setUTCDate(startDate.getUTCDate() - 30);
        return { startDate, endDate, bucketByMonth: false };
    }
  }

  private toTimeBucket(date: Date, bucketByMonth: boolean): string {
    const iso = date.toISOString();
    return bucketByMonth ? iso.slice(0, 7) : iso.slice(0, 10);
  }

  private async resolveOwnedLessonOrThrow(
    userId: string,
    role: Role,
    lessonId: string,
  ) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        course: {
          include: {
            instructor: true,
          },
        },
        materials: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!lesson || lesson.deletedAt !== null) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: `Lesson with id '${lessonId}' does not exist`,
      });
    }

    if (role !== Role.ADMIN && lesson.course.instructor.userId !== userId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not have permission to modify media for this lesson',
      });
    }

    return lesson;
  }

  // ==========================================
  // SCRUM-39 & SCRUM-40: REVENUE, PAYOUTS & ANALYTICS
  // ==========================================

  /**
   * SCRUM-39: Instructor revenue dashboard (total earnings, available balance,
   * recent enrolments, per-course breakdown, and earnings chart).
   */
  async getRevenueDashboard(
    userId: string,
    query: InstructorAnalyticsQueryDto,
  ) {
    const instructor = await this.getInstructorProfileOrThrow(userId);
    const courses = await this.prisma.course.findMany({
      where: {
        instructorId: instructor.id,
        deletedAt: null,
      },
      select: {
        id: true,
        title: true,
        slug: true,
        status: true,
        price: true,
        isFree: true,
        enrolmentCount: true,
        averageRating: true,
        reviewCount: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const ownedCourseIds = courses.map((c) => c.id);

    if (query.courseId && !ownedCourseIds.includes(query.courseId)) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${query.courseId}' not found for this instructor`,
      });
    }

    const targetCourseIds = query.courseId ? [query.courseId] : ownedCourseIds;
    const { startDate, endDate, bucketByMonth } = this.resolveDateRange(
      query.period,
      query.from,
      query.to,
    );

    const [
      allSuccessfulTransactions,
      payoutAggregates,
      enrolments,
      recentEnrolmentsRaw,
    ] = await Promise.all([
      this.prisma.transaction.findMany({
        where: {
          instructorId: instructor.id,
          status: TransactionStatus.SUCCESS,
          ...(query.courseId ? { courseId: query.courseId } : {}),
        },
        select: {
          id: true,
          courseId: true,
          learnerId: true,
          amount: true,
          platformFee: true,
          instructorShare: true,
          currency: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.payout.groupBy({
        by: ['status'],
        where: { instructorId: instructor.id },
        _sum: { amount: true },
      }),
      targetCourseIds.length > 0
        ? this.prisma.enrolment.findMany({
            where: {
              courseId: { in: targetCourseIds },
              status: { not: EnrolmentStatus.REFUNDED },
            },
            select: {
              id: true,
              courseId: true,
              status: true,
              progress: true,
              enrolledAt: true,
            },
          })
        : Promise.resolve([]),
      targetCourseIds.length > 0
        ? this.prisma.enrolment.findMany({
            where: {
              courseId: { in: targetCourseIds },
              status: { not: EnrolmentStatus.REFUNDED },
            },
            orderBy: { enrolledAt: 'desc' },
            take: 20,
            include: {
              learner: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  avatarUrl: true,
                },
              },
              course: {
                select: {
                  id: true,
                  title: true,
                  slug: true,
                  price: true,
                  isFree: true,
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    // Balance is always computed across all instructor courses vs payouts
    let lifetimeEarningsAllCourses = 0;
    if (query.courseId) {
      const totalAll = await this.prisma.transaction.aggregate({
        where: {
          instructorId: instructor.id,
          status: TransactionStatus.SUCCESS,
        },
        _sum: { instructorShare: true },
      });
      lifetimeEarningsAllCourses = Number(totalAll._sum.instructorShare ?? 0);
    }

    let totalGrossSales = 0;
    let totalPlatformFees = 0;
    let totalEarnings = 0;

    const earningsByCourse = new Map<
      string,
      { grossSales: number; earnings: number; paidEnrolments: number }
    >();
    const chartMap = new Map<
      string,
      {
        date: string;
        earnings: number;
        grossSales: number;
        enrolments: number;
      }
    >();

    for (const tx of allSuccessfulTransactions) {
      const gross = Number(tx.amount);
      const fee = Number(tx.platformFee);
      const share = Number(tx.instructorShare);

      totalGrossSales += gross;
      totalPlatformFees += fee;
      totalEarnings += share;

      if (tx.courseId) {
        const entry = earningsByCourse.get(tx.courseId) ?? {
          grossSales: 0,
          earnings: 0,
          paidEnrolments: 0,
        };
        entry.grossSales += gross;
        entry.earnings += share;
        entry.paidEnrolments += 1;
        earningsByCourse.set(tx.courseId, entry);
      }

      if (
        (!startDate || tx.createdAt >= startDate) &&
        tx.createdAt <= endDate
      ) {
        const bucket = this.toTimeBucket(tx.createdAt, bucketByMonth);
        const point = chartMap.get(bucket) ?? {
          date: bucket,
          earnings: 0,
          grossSales: 0,
          enrolments: 0,
        };
        point.earnings += share;
        point.grossSales += gross;
        chartMap.set(bucket, point);
      }
    }

    if (!query.courseId) {
      lifetimeEarningsAllCourses = totalEarnings;
    }

    const enrolmentsByCourse = new Map<
      string,
      { total: number; completed: number; progressSum: number }
    >();

    for (const enr of enrolments) {
      const stats = enrolmentsByCourse.get(enr.courseId) ?? {
        total: 0,
        completed: 0,
        progressSum: 0,
      };
      stats.total += 1;
      if (enr.status === EnrolmentStatus.COMPLETED) {
        stats.completed += 1;
      }
      stats.progressSum += Number(enr.progress);
      enrolmentsByCourse.set(enr.courseId, stats);

      if (
        (!startDate || enr.enrolledAt >= startDate) &&
        enr.enrolledAt <= endDate
      ) {
        const bucket = this.toTimeBucket(enr.enrolledAt, bucketByMonth);
        const point = chartMap.get(bucket) ?? {
          date: bucket,
          earnings: 0,
          grossSales: 0,
          enrolments: 0,
        };
        point.enrolments += 1;
        chartMap.set(bucket, point);
      }
    }

    let totalPaidOut = 0;
    let pendingPayouts = 0;
    for (const agg of payoutAggregates) {
      const sum = Number(agg._sum.amount ?? 0);
      if (agg.status === PayoutStatus.PAID) {
        totalPaidOut += sum;
      } else if (
        agg.status === PayoutStatus.PENDING ||
        agg.status === PayoutStatus.PROCESSING
      ) {
        pendingPayouts += sum;
      }
    }

    const availableBalance = Math.max(
      0,
      Number(
        (lifetimeEarningsAllCourses - totalPaidOut - pendingPayouts).toFixed(2),
      ),
    );

    // Map latest successful transaction per learner+course for recent enrolments display
    const txByLearnerCourse = new Map<string, number>();
    for (const tx of allSuccessfulTransactions) {
      if (tx.courseId) {
        txByLearnerCourse.set(
          `${tx.learnerId}:${tx.courseId}`,
          Number(tx.amount),
        );
      }
    }

    const courseBreakdown = courses
      .filter((c) => !query.courseId || c.id === query.courseId)
      .map((c) => {
        const rev = earningsByCourse.get(c.id) ?? {
          grossSales: 0,
          earnings: 0,
          paidEnrolments: 0,
        };
        const enr = enrolmentsByCourse.get(c.id) ?? {
          total: 0,
          completed: 0,
          progressSum: 0,
        };
        const completionRate =
          enr.total > 0 ? Math.round((enr.completed / enr.total) * 100) : 0;

        return {
          courseId: c.id,
          title: c.title,
          slug: c.slug,
          status: c.status,
          price: Number(c.price),
          isFree: c.isFree,
          enrolments: enr.total,
          paidEnrolments: rev.paidEnrolments,
          completedEnrolments: enr.completed,
          completionRate,
          grossSales: Number(rev.grossSales.toFixed(2)),
          earnings: Number(rev.earnings.toFixed(2)),
        };
      });

    const earningsChart = Array.from(chartMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((p) => ({
        date: p.date,
        earnings: Number(p.earnings.toFixed(2)),
        grossSales: Number(p.grossSales.toFixed(2)),
        enrolments: p.enrolments,
      }));

    const recentEnrolments = recentEnrolmentsRaw.map((e) => ({
      id: e.id,
      enrolledAt: e.enrolledAt,
      status: e.status,
      progress: Number(e.progress),
      amountPaid:
        txByLearnerCourse.get(`${e.learner.id}:${e.course.id}`) ??
        (e.course.isFree ? 0 : Number(e.course.price)),
      learner: {
        id: e.learner.id,
        name: `${e.learner.firstName} ${e.learner.lastName}`.trim(),
        email: e.learner.email,
        avatarUrl: e.learner.avatarUrl,
      },
      course: {
        id: e.course.id,
        title: e.course.title,
        slug: e.course.slug,
      },
    }));

    return {
      currency: 'NGN',
      filter: {
        courseId: query.courseId ?? null,
        period: query.period ?? '30d',
      },
      summary: {
        totalEarnings: Number(totalEarnings.toFixed(2)),
        totalGrossSales: Number(totalGrossSales.toFixed(2)),
        platformFees: Number(totalPlatformFees.toFixed(2)),
        availableBalance,
        totalPaidOut: Number(totalPaidOut.toFixed(2)),
        pendingPayouts: Number(pendingPayouts.toFixed(2)),
        totalTransactions: allSuccessfulTransactions.length,
        totalEnrolments: enrolments.length,
      },
      earningsChart,
      courseBreakdown,
      recentEnrolments,
    };
  }

  /**
   * SCRUM-39: Instructor payout history with pagination and current available balance
   */
  async getPayoutHistory(userId: string, query: InstructorPayoutsQueryDto) {
    const instructor = await this.getInstructorProfileOrThrow(userId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where = {
      instructorId: instructor.id,
      ...(query.status ? { status: query.status } : {}),
    };

    const [payouts, total, earningsAgg, payoutAggs] = await Promise.all([
      this.prisma.payout.findMany({
        where,
        orderBy: { requestedAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.payout.count({ where }),
      this.prisma.transaction.aggregate({
        where: {
          instructorId: instructor.id,
          status: TransactionStatus.SUCCESS,
        },
        _sum: { instructorShare: true },
      }),
      this.prisma.payout.groupBy({
        by: ['status'],
        where: { instructorId: instructor.id },
        _sum: { amount: true },
      }),
    ]);

    const totalEarnings = Number(earningsAgg._sum.instructorShare ?? 0);
    let totalPaidOut = 0;
    let pendingPayouts = 0;

    for (const agg of payoutAggs) {
      const sum = Number(agg._sum.amount ?? 0);
      if (agg.status === PayoutStatus.PAID) {
        totalPaidOut += sum;
      } else if (
        agg.status === PayoutStatus.PENDING ||
        agg.status === PayoutStatus.PROCESSING
      ) {
        pendingPayouts += sum;
      }
    }

    const availableBalance = Math.max(
      0,
      Number((totalEarnings - totalPaidOut - pendingPayouts).toFixed(2)),
    );

    return {
      currency: 'NGN',
      summary: {
        availableBalance,
        totalPaidOut: Number(totalPaidOut.toFixed(2)),
        pendingPayouts: Number(pendingPayouts.toFixed(2)),
        hasLinkedBankAccount: Boolean(instructor.paystackRecipientCode),
      },
      items: payouts.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        status: p.status,
        paystackTransferCode: p.paystackTransferCode,
        requestedAt: p.requestedAt,
        paidAt: p.paidAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * SCRUM-40: Instructor analytics dashboard (earnings chart, enrolment trends,
   * and course completion rates).
   */
  async getAnalyticsDashboard(
    userId: string,
    query: InstructorAnalyticsQueryDto,
  ) {
    const instructor = await this.getInstructorProfileOrThrow(userId);
    const courses = await this.prisma.course.findMany({
      where: {
        instructorId: instructor.id,
        deletedAt: null,
      },
      select: {
        id: true,
        title: true,
        slug: true,
        status: true,
        price: true,
        isFree: true,
        averageRating: true,
        reviewCount: true,
      },
    });

    const ownedCourseIds = courses.map((c) => c.id);
    if (query.courseId && !ownedCourseIds.includes(query.courseId)) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${query.courseId}' not found for this instructor`,
      });
    }

    const targetCourseIds = query.courseId ? [query.courseId] : ownedCourseIds;
    const { startDate, endDate, bucketByMonth } = this.resolveDateRange(
      query.period,
      query.from,
      query.to,
    );

    const [enrolments, transactions] = await Promise.all([
      targetCourseIds.length > 0
        ? this.prisma.enrolment.findMany({
            where: {
              courseId: { in: targetCourseIds },
              status: { not: EnrolmentStatus.REFUNDED },
            },
            select: {
              id: true,
              learnerId: true,
              courseId: true,
              status: true,
              progress: true,
              enrolledAt: true,
              completedAt: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.transaction.findMany({
        where: {
          instructorId: instructor.id,
          status: TransactionStatus.SUCCESS,
          ...(query.courseId ? { courseId: query.courseId } : {}),
        },
        select: {
          courseId: true,
          instructorShare: true,
          createdAt: true,
        },
      }),
    ]);

    const uniqueLearners = new Set<string>();
    let activeEnrolments = 0;
    let completedEnrolments = 0;
    let totalProgressSum = 0;

    const trendsMap = new Map<
      string,
      {
        date: string;
        newEnrolments: number;
        completions: number;
        earnings: number;
      }
    >();

    const perCourseStats = new Map<
      string,
      {
        enrolments: number;
        completed: number;
        progressSum: number;
        earnings: number;
      }
    >();

    for (const enr of enrolments) {
      uniqueLearners.add(enr.learnerId);
      const prog = Number(enr.progress);
      totalProgressSum += prog;

      if (enr.status === EnrolmentStatus.COMPLETED) {
        completedEnrolments += 1;
      } else if (enr.status === EnrolmentStatus.ACTIVE) {
        activeEnrolments += 1;
      }

      const cStats = perCourseStats.get(enr.courseId) ?? {
        enrolments: 0,
        completed: 0,
        progressSum: 0,
        earnings: 0,
      };
      cStats.enrolments += 1;
      if (enr.status === EnrolmentStatus.COMPLETED) {
        cStats.completed += 1;
      }
      cStats.progressSum += prog;
      perCourseStats.set(enr.courseId, cStats);

      if (
        (!startDate || enr.enrolledAt >= startDate) &&
        enr.enrolledAt <= endDate
      ) {
        const bucket = this.toTimeBucket(enr.enrolledAt, bucketByMonth);
        const point = trendsMap.get(bucket) ?? {
          date: bucket,
          newEnrolments: 0,
          completions: 0,
          earnings: 0,
        };
        point.newEnrolments += 1;
        trendsMap.set(bucket, point);
      }

      if (
        enr.completedAt &&
        (!startDate || enr.completedAt >= startDate) &&
        enr.completedAt <= endDate
      ) {
        const bucket = this.toTimeBucket(enr.completedAt, bucketByMonth);
        const point = trendsMap.get(bucket) ?? {
          date: bucket,
          newEnrolments: 0,
          completions: 0,
          earnings: 0,
        };
        point.completions += 1;
        trendsMap.set(bucket, point);
      }
    }

    let totalEarnings = 0;
    for (const tx of transactions) {
      const share = Number(tx.instructorShare);
      totalEarnings += share;

      if (tx.courseId) {
        const cStats = perCourseStats.get(tx.courseId) ?? {
          enrolments: 0,
          completed: 0,
          progressSum: 0,
          earnings: 0,
        };
        cStats.earnings += share;
        perCourseStats.set(tx.courseId, cStats);
      }

      if (
        (!startDate || tx.createdAt >= startDate) &&
        tx.createdAt <= endDate
      ) {
        const bucket = this.toTimeBucket(tx.createdAt, bucketByMonth);
        const point = trendsMap.get(bucket) ?? {
          date: bucket,
          newEnrolments: 0,
          completions: 0,
          earnings: 0,
        };
        point.earnings += share;
        trendsMap.set(bucket, point);
      }
    }

    const totalEnrolments = enrolments.length;
    const overallCompletionRate =
      totalEnrolments > 0
        ? Number(((completedEnrolments / totalEnrolments) * 100).toFixed(1))
        : 0;
    const averageProgress =
      totalEnrolments > 0
        ? Number((totalProgressSum / totalEnrolments).toFixed(1))
        : 0;

    const filteredCourses = courses.filter(
      (c) => !query.courseId || c.id === query.courseId,
    );
    const totalReviews = filteredCourses.reduce(
      (sum, c) => sum + c.reviewCount,
      0,
    );
    const weightedRatingSum = filteredCourses.reduce(
      (sum, c) => sum + Number(c.averageRating) * c.reviewCount,
      0,
    );
    const averageRating =
      totalReviews > 0
        ? Number((weightedRatingSum / totalReviews).toFixed(2))
        : Number(instructor.averageRating);

    const trends = Array.from(trendsMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => ({
        date: t.date,
        newEnrolments: t.newEnrolments,
        completions: t.completions,
        earnings: Number(t.earnings.toFixed(2)),
      }));

    const courseMetrics = filteredCourses.map((c) => {
      const stats = perCourseStats.get(c.id) ?? {
        enrolments: 0,
        completed: 0,
        progressSum: 0,
        earnings: 0,
      };
      return {
        courseId: c.id,
        title: c.title,
        slug: c.slug,
        status: c.status,
        enrolments: stats.enrolments,
        completedEnrolments: stats.completed,
        completionRate:
          stats.enrolments > 0
            ? Number(((stats.completed / stats.enrolments) * 100).toFixed(1))
            : 0,
        averageProgress:
          stats.enrolments > 0
            ? Number((stats.progressSum / stats.enrolments).toFixed(1))
            : 0,
        averageRating: Number(c.averageRating),
        reviewCount: c.reviewCount,
        earnings: Number(stats.earnings.toFixed(2)),
      };
    });

    return {
      currency: 'NGN',
      filter: {
        courseId: query.courseId ?? null,
        period: query.period ?? '30d',
      },
      overview: {
        totalStudents: uniqueLearners.size,
        totalEnrolments,
        activeEnrolments,
        completedEnrolments,
        overallCompletionRate,
        averageProgress,
        totalEarnings: Number(totalEarnings.toFixed(2)),
        averageRating,
        totalReviews,
        totalCourses: filteredCourses.length,
        publishedCourses: filteredCourses.filter(
          (c) => c.status === CourseStatus.PUBLISHED,
        ).length,
      },
      enrolmentTrends: trends.map((t) => ({
        date: t.date,
        newEnrolments: t.newEnrolments,
        completions: t.completions,
      })),
      earningsChart: trends.map((t) => ({
        date: t.date,
        earnings: t.earnings,
      })),
      courseMetrics,
    };
  }

  // ==========================================
  // SCRUM-36 & SCRUM-37: REAL R2 VIDEO UPLOAD, TRANSCODING & MATERIALS
  // ==========================================

  /**
   * SCRUM-36 / SCRUM-37: Generate real pre-signed Cloudflare R2 upload URL for a lesson video
   */
  async getLessonUploadUrl(
    userId: string,
    role: Role,
    lessonId: string,
    contentType = 'video/mp4',
  ) {
    const lesson = await this.resolveOwnedLessonOrThrow(userId, role, lessonId);

    const ext = VIDEO_EXT_BY_MIME[contentType] ?? 'mp4';
    const key = `courses/${lesson.courseId}/lessons/${lesson.id}/raw/${Date.now()}.${ext}`;

    const presigned = await this.s3Service.getUploadPresignedUrl(
      key,
      contentType,
      900,
    );

    await this.prisma.lesson.update({
      where: { id: lesson.id },
      data: {
        videoStatus: VideoProcessingStatus.UPLOADING,
        videoError: null,
      },
    });

    return {
      uploadUrl: presigned.uploadUrl,
      key: presigned.key,
      expiresIn: presigned.expiresIn,
      lessonId: lesson.id,
      videoStatus: VideoProcessingStatus.UPLOADING,
    };
  }

  /**
   * SCRUM-36 / SCRUM-37: Verify R2 upload exists and enqueue BullMQ video transcoding job
   */
  async completeLessonUpload(
    userId: string,
    role: Role,
    lessonId: string,
    key: string,
  ) {
    const lesson = await this.resolveOwnedLessonOrThrow(userId, role, lessonId);

    const expectedPrefix = `courses/${lesson.courseId}/lessons/${lesson.id}/`;
    if (!key.startsWith(expectedPrefix)) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message: 'Uploaded object key does not belong to this lesson.',
      });
    }

    const exists = await this.s3Service.fileExists(key);
    if (!exists) {
      throw new BadRequestException({
        code: 'UPLOAD_NOT_FOUND_IN_STORAGE',
        message:
          'Uploaded video file was not found in Cloudflare R2. Please upload the file to the signed URL before calling upload-complete.',
      });
    }

    const rawPublicUrl = this.s3Service.getPublicUrl(key);

    await this.prisma.lesson.update({
      where: { id: lesson.id },
      data: {
        videoUrl: rawPublicUrl ?? key,
        videoStatus: VideoProcessingStatus.QUEUED,
        videoError: null,
      },
    });

    let jobId: string | undefined;
    try {
      const job = await this.videoQueue.add(
        JOB_NAMES.VIDEO.TRANSCODE,
        {
          lessonId: lesson.id,
          courseId: lesson.courseId,
          sourceKey: key,
        },
        {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 5000,
          },
          removeOnComplete: 50,
          removeOnFail: 100,
        },
      );
      jobId = job.id ? String(job.id) : undefined;
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error ? err.message : 'Failed to enqueue transcode job';
      await this.prisma.lesson.update({
        where: { id: lesson.id },
        data: {
          videoStatus: VideoProcessingStatus.FAILED,
          videoError: `Transcoding queue unavailable: ${errMsg}`,
        },
      });
      throw new ServiceUnavailableException({
        code: 'TRANSCODE_QUEUE_UNAVAILABLE',
        message:
          'Video was uploaded to R2, but the transcoding queue (Redis/BullMQ) could not be reached. Ensure REDIS_URL is configured.',
      });
    }

    this.logger.log(
      `Verified R2 video [${key}] for lesson ${lesson.id} and enqueued BullMQ job ${jobId ?? 'unknown'}`,
    );

    return {
      success: true,
      message: 'Video uploaded to Cloudflare R2 and queued for transcoding',
      lessonId: lesson.id,
      jobId,
      sourceKey: key,
      videoStatus: VideoProcessingStatus.QUEUED,
    };
  }

  /**
   * SCRUM-36: Retrieve transcoding status, playable preview URL, and available quality options
   */
  async getLessonVideoStatus(userId: string, role: Role, lessonId: string) {
    const lesson = await this.resolveOwnedLessonOrThrow(userId, role, lessonId);

    let previewUrl = lesson.videoUrl;
    if (
      previewUrl &&
      !previewUrl.startsWith('http://') &&
      !previewUrl.startsWith('https://') &&
      this.s3Service.isConfigured()
    ) {
      previewUrl = await this.s3Service.resolveAssetUrl(previewUrl);
    }

    return {
      lessonId: lesson.id,
      videoStatus: lesson.videoStatus,
      videoUrl: previewUrl,
      videoDuration: lesson.videoDuration ?? 0,
      videoQualities: lesson.videoQualities ?? [],
      videoError: lesson.videoError,
    };
  }

  /**
   * SCRUM-36 AC #3: Generate R2 presigned upload URL for lesson supporting materials (PDF / slides)
   */
  async getMaterialUploadUrl(
    userId: string,
    role: Role,
    lessonId: string,
    dto: RequestMaterialUploadUrlDto,
  ) {
    const lesson = await this.resolveOwnedLessonOrThrow(userId, role, lessonId);

    const sanitizedName = dto.fileName
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 120);
    const key = `courses/${lesson.courseId}/lessons/${lesson.id}/materials/${Date.now()}-${sanitizedName}`;

    const presigned = await this.s3Service.getUploadPresignedUrl(
      key,
      dto.contentType,
      900,
    );

    return {
      uploadUrl: presigned.uploadUrl,
      key: presigned.key,
      expiresIn: presigned.expiresIn,
      lessonId: lesson.id,
    };
  }

  /**
   * SCRUM-36 AC #3: Verify uploaded material exists in R2 and attach it to the lesson
   */
  async attachLessonMaterial(
    userId: string,
    role: Role,
    lessonId: string,
    dto: AttachLessonMaterialDto,
  ) {
    const lesson = await this.resolveOwnedLessonOrThrow(userId, role, lessonId);

    const expectedPrefix = `courses/${lesson.courseId}/lessons/${lesson.id}/materials/`;
    if (!dto.key.startsWith(expectedPrefix)) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message: 'Material storage key does not belong to this lesson.',
      });
    }

    const metadata = await this.s3Service.getObjectMetadata(dto.key);
    if (!metadata) {
      throw new BadRequestException({
        code: 'UPLOAD_NOT_FOUND_IN_STORAGE',
        message:
          'Supporting material file was not found in Cloudflare R2. Upload it to the signed URL first.',
      });
    }

    const fileUrl =
      this.s3Service.getPublicUrl(dto.key) ??
      (await this.s3Service.getDownloadPresignedUrl(dto.key, dto.fileName));

    const material = await this.prisma.lessonMaterial.create({
      data: {
        lessonId: lesson.id,
        title: dto.title.trim(),
        fileName: dto.fileName.trim(),
        fileKey: dto.key,
        fileUrl,
        mimeType: dto.mimeType,
        fileSize: dto.fileSize ?? metadata.contentLength ?? null,
      },
    });

    this.logger.log(
      `Attached material ${material.id} (${material.fileName}) to lesson ${lesson.id}`,
    );

    return material;
  }

  /**
   * SCRUM-36 AC #3: List supporting materials attached to a lesson (instructor view)
   */
  async listLessonMaterials(userId: string, role: Role, lessonId: string) {
    const lesson = await this.resolveOwnedLessonOrThrow(userId, role, lessonId);
    return lesson.materials;
  }

  /**
   * SCRUM-36 AC #3: Remove a supporting material from R2 and DB
   */
  async deleteLessonMaterial(
    userId: string,
    role: Role,
    lessonId: string,
    materialId: string,
  ) {
    await this.resolveOwnedLessonOrThrow(userId, role, lessonId);

    const material = await this.prisma.lessonMaterial.findFirst({
      where: { id: materialId, lessonId },
    });

    if (!material) {
      throw new NotFoundException({
        code: 'MATERIAL_NOT_FOUND',
        message: `Material '${materialId}' not found on lesson '${lessonId}'`,
      });
    }

    await this.s3Service.deleteObject(material.fileKey);
    await this.prisma.lessonMaterial.delete({
      where: { id: material.id },
    });

    return { deleted: true, materialId: material.id };
  }
}
