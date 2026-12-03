import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CourseStatus,
  EnrolmentStatus,
  InstructorStatus,
  PayoutStatus,
  Prisma,
  TransactionStatus,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AdminAnalyticsQueryDto } from './dto/admin-analytics-query.dto.js';

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class AdminAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  private computeTrend(current: number, previous: number): number {
    if (previous <= 0) {
      return current > 0 ? 100 : 0;
    }
    return Math.round(((current - previous) / previous) * 100);
  }

  private formatFullName(firstName: string, lastName: string): string {
    return `${firstName} ${lastName}`.trim() || 'Unknown';
  }

  /**
   * GET /api/v1/admin/overview
   * Platform-level summary KPIs, pending action counts, 12-month signups, and top categories.
   */
  async getOverview() {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);
    const sixtyDaysAgo = new Date(now.getTime() - 60 * DAY_MS);
    const twelveMonthsStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1),
    );

    const activeUserWhere: Prisma.UserWhereInput = {
      deletedAt: null,
      status: { not: UserStatus.DELETED },
    };

    const [
      totalUsers,
      usersCurrentPeriod,
      usersPrevPeriod,
      activeCourses,
      coursesCurrentPeriod,
      coursesPrevPeriod,
      revenueCurrentAgg,
      revenuePrevAgg,
      pendingCourseReviews,
      pendingInstructors,
      pendingPayouts,
      recentUsers,
      categoryGroups,
    ] = await Promise.all([
      this.prisma.user.count({ where: activeUserWhere }),
      this.prisma.user.count({
        where: { ...activeUserWhere, createdAt: { gte: thirtyDaysAgo } },
      }),
      this.prisma.user.count({
        where: {
          ...activeUserWhere,
          createdAt: { gte: sixtyDaysAgo, lt: thirtyDaysAgo },
        },
      }),
      this.prisma.course.count({
        where: { status: CourseStatus.PUBLISHED, deletedAt: null },
      }),
      this.prisma.course.count({
        where: {
          status: CourseStatus.PUBLISHED,
          deletedAt: null,
          publishedAt: { gte: thirtyDaysAgo },
        },
      }),
      this.prisma.course.count({
        where: {
          status: CourseStatus.PUBLISHED,
          deletedAt: null,
          publishedAt: { gte: sixtyDaysAgo, lt: thirtyDaysAgo },
        },
      }),
      this.prisma.transaction.aggregate({
        where: {
          status: TransactionStatus.SUCCESS,
          createdAt: { gte: thirtyDaysAgo },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.aggregate({
        where: {
          status: TransactionStatus.SUCCESS,
          createdAt: { gte: sixtyDaysAgo, lt: thirtyDaysAgo },
        },
        _sum: { amount: true },
      }),
      this.prisma.course.count({
        where: { status: CourseStatus.PENDING, deletedAt: null },
      }),
      this.prisma.instructorProfile.count({
        where: {
          status: InstructorStatus.PENDING,
          deletedAt: null,
          user: activeUserWhere,
        },
      }),
      this.prisma.payout.count({
        where: { status: PayoutStatus.PENDING },
      }),
      this.prisma.user.findMany({
        where: {
          ...activeUserWhere,
          createdAt: { gte: twelveMonthsStart },
        },
        select: { createdAt: true },
      }),
      this.prisma.course.groupBy({
        by: ['category'],
        where: {
          status: CourseStatus.PUBLISHED,
          deletedAt: null,
          category: { not: null },
        },
        _count: { id: true },
        _sum: { enrolmentCount: true },
      }),
    ]);

    const monthlyRevenue = Number(revenueCurrentAgg._sum.amount ?? 0);
    const prevMonthlyRevenue = Number(revenuePrevAgg._sum.amount ?? 0);

    const monthBuckets = new Map<string, number>();
    const monthMeta: Array<{ month: string; label: string }> = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
      );
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      monthBuckets.set(key, 0);
      monthMeta.push({
        month: key,
        label: MONTH_LABELS[d.getUTCMonth()] ?? '',
      });
    }

    for (const u of recentUsers) {
      const key = `${u.createdAt.getUTCFullYear()}-${String(u.createdAt.getUTCMonth() + 1).padStart(2, '0')}`;
      if (monthBuckets.has(key)) {
        monthBuckets.set(key, (monthBuckets.get(key) ?? 0) + 1);
      }
    }

    const monthlySignups = monthMeta.map((m) => ({
      month: m.month,
      label: m.label,
      count: monthBuckets.get(m.month) ?? 0,
    }));

    const totalCategoryEnrolments = categoryGroups.reduce(
      (sum, g) => sum + (g._sum.enrolmentCount ?? 0),
      0,
    );
    const totalCategoryCourses = categoryGroups.reduce(
      (sum, g) => sum + g._count.id,
      0,
    );

    const topCategories = categoryGroups
      .map((g) => {
        const enrolmentCount = g._sum.enrolmentCount ?? 0;
        const courseCount = g._count.id;
        const share =
          totalCategoryEnrolments > 0
            ? (enrolmentCount / totalCategoryEnrolments) * 100
            : totalCategoryCourses > 0
              ? (courseCount / totalCategoryCourses) * 100
              : 0;
        return {
          label: g.category as string,
          courseCount,
          enrolmentCount,
          percent: Math.round(share),
        };
      })
      .sort(
        (a, b) =>
          b.enrolmentCount - a.enrolmentCount || b.courseCount - a.courseCount,
      )
      .slice(0, 6);

    return {
      summary: {
        totalUsers,
        usersTrend: this.computeTrend(usersCurrentPeriod, usersPrevPeriod),
        activeCourses,
        coursesTrend: this.computeTrend(
          coursesCurrentPeriod,
          coursesPrevPeriod,
        ),
        monthlyRevenue,
        revenueTrend: this.computeTrend(monthlyRevenue, prevMonthlyRevenue),
        pendingCourseReviews,
        pendingInstructors,
        pendingPayouts,
      },
      monthlySignups,
      topCategories,
    };
  }

  private resolveAnalyticsRange(query: AdminAnalyticsQueryDto): {
    period: string;
    from: Date;
    to: Date;
    prevFrom: Date;
    prevTo: Date;
    granularity: 'hour' | 'day' | 'week';
  } {
    const now = new Date();
    const period = query.period ?? '30d';

    if (query.from && query.to) {
      const from = new Date(query.from);
      const to = new Date(query.to);
      if (
        Number.isNaN(from.getTime()) ||
        Number.isNaN(to.getTime()) ||
        from > to
      ) {
        throw new BadRequestException({
          code: 'INVALID_DATE_RANGE',
          message: 'from must be a valid ISO date earlier than or equal to to',
        });
      }
      const spanMs = Math.max(HOUR_MS, to.getTime() - from.getTime());
      const granularity: 'hour' | 'day' | 'week' =
        spanMs <= 2 * DAY_MS ? 'hour' : spanMs <= 45 * DAY_MS ? 'day' : 'week';
      return {
        period: 'custom',
        from,
        to,
        prevFrom: new Date(from.getTime() - spanMs),
        prevTo: new Date(from.getTime()),
        granularity,
      };
    }

    let spanDays = 30;
    let granularity: 'hour' | 'day' | 'week' = 'day';

    switch (period) {
      case 'today':
      case '1d':
        spanDays = 1;
        granularity = 'hour';
        break;
      case '7d':
        spanDays = 7;
        granularity = 'day';
        break;
      case '30d':
        spanDays = 30;
        granularity = 'day';
        break;
      case '90d':
      case '3m':
        spanDays = 91;
        granularity = 'week';
        break;
      case '1y':
      case 'all':
        spanDays = 365;
        granularity = 'week';
        break;
    }

    const to = now;
    const from =
      period === 'all'
        ? new Date(0)
        : new Date(to.getTime() - spanDays * DAY_MS);
    const spanMs =
      period === 'all'
        ? 365 * DAY_MS
        : Math.max(DAY_MS, to.getTime() - from.getTime());

    return {
      period,
      from,
      to,
      prevFrom: new Date(from.getTime() - spanMs),
      prevTo: new Date(from.getTime()),
      granularity,
    };
  }

  /**
   * GET /api/v1/admin/analytics (SCRUM-83 / SCRUM-84)
   * Date-range platform KPIs, time-series activity, top courses, and category breakdown.
   */
  async getAnalytics(query: AdminAnalyticsQueryDto) {
    const range = this.resolveAnalyticsRange(query);
    const dateFilter = { gte: range.from, lte: range.to };
    const prevDateFilter = { gte: range.prevFrom, lt: range.prevTo };

    const activeUserWhere: Prisma.UserWhereInput = {
      deletedAt: null,
      status: { not: UserStatus.DELETED },
    };

    const [
      transactions,
      prevRevenueAgg,
      enrolments,
      prevEnrolmentsCount,
      newUsers,
      prevNewUsersCount,
      lessonWatchActivity,
      quizActivity,
      prevWatchLearners,
      prevQuizLearners,
      prevEnrolmentLearners,
      publishedCourses,
    ] = await Promise.all([
      this.prisma.transaction.findMany({
        where: { status: TransactionStatus.SUCCESS, createdAt: dateFilter },
        select: {
          amount: true,
          platformFee: true,
          instructorShare: true,
          courseId: true,
          createdAt: true,
        },
      }),
      this.prisma.transaction.aggregate({
        where: { status: TransactionStatus.SUCCESS, createdAt: prevDateFilter },
        _sum: { amount: true },
      }),
      this.prisma.enrolment.findMany({
        where: { enrolledAt: dateFilter },
        select: {
          learnerId: true,
          courseId: true,
          status: true,
          enrolledAt: true,
        },
      }),
      this.prisma.enrolment.count({
        where: { enrolledAt: prevDateFilter },
      }),
      this.prisma.user.findMany({
        where: { ...activeUserWhere, createdAt: dateFilter },
        select: { createdAt: true },
      }),
      this.prisma.user.count({
        where: { ...activeUserWhere, createdAt: prevDateFilter },
      }),
      this.prisma.lessonProgress.findMany({
        where: { lastWatchedAt: dateFilter },
        select: { learnerId: true, lastWatchedAt: true },
      }),
      this.prisma.quizAttempt.findMany({
        where: { attemptedAt: dateFilter },
        select: { learnerId: true, attemptedAt: true },
      }),
      this.prisma.lessonProgress.findMany({
        where: { lastWatchedAt: prevDateFilter },
        select: { learnerId: true },
        distinct: ['learnerId'],
      }),
      this.prisma.quizAttempt.findMany({
        where: { attemptedAt: prevDateFilter },
        select: { learnerId: true },
        distinct: ['learnerId'],
      }),
      this.prisma.enrolment.findMany({
        where: { enrolledAt: prevDateFilter },
        select: { learnerId: true },
        distinct: ['learnerId'],
      }),
      this.prisma.course.findMany({
        where: { status: CourseStatus.PUBLISHED, deletedAt: null },
        select: {
          id: true,
          title: true,
          slug: true,
          category: true,
          enrolmentCount: true,
          averageRating: true,
          instructor: {
            select: {
              user: { select: { firstName: true, lastName: true } },
            },
          },
        },
      }),
    ]);

    let totalRevenue = 0;
    let platformFees = 0;
    let instructorEarnings = 0;
    const revenueByCourse = new Map<string, number>();

    for (const t of transactions) {
      const amount = Number(t.amount);
      totalRevenue += amount;
      platformFees += Number(t.platformFee);
      instructorEarnings += Number(t.instructorShare);
      if (t.courseId) {
        revenueByCourse.set(
          t.courseId,
          (revenueByCourse.get(t.courseId) ?? 0) + amount,
        );
      }
    }

    const prevRevenue = Number(prevRevenueAgg._sum.amount ?? 0);
    const totalTransactions = transactions.length;
    const totalEnrolments = enrolments.length;
    const completedEnrolments = enrolments.filter(
      (e) => e.status === EnrolmentStatus.COMPLETED,
    ).length;

    const activeLearnerSet = new Set<string>();
    const periodEnrolmentsByCourse = new Map<string, number>();
    for (const e of enrolments) {
      activeLearnerSet.add(e.learnerId);
      periodEnrolmentsByCourse.set(
        e.courseId,
        (periodEnrolmentsByCourse.get(e.courseId) ?? 0) + 1,
      );
    }
    for (const w of lessonWatchActivity) {
      activeLearnerSet.add(w.learnerId);
    }
    for (const q of quizActivity) {
      activeLearnerSet.add(q.learnerId);
    }

    const prevActiveLearnerSet = new Set<string>();
    for (const r of prevWatchLearners) prevActiveLearnerSet.add(r.learnerId);
    for (const r of prevQuizLearners) prevActiveLearnerSet.add(r.learnerId);
    for (const r of prevEnrolmentLearners)
      prevActiveLearnerSet.add(r.learnerId);

    const completionRate =
      totalEnrolments > 0
        ? Number(((completedEnrolments / totalEnrolments) * 100).toFixed(1))
        : 0;

    const conversionRate =
      newUsers.length > 0
        ? Number(((totalTransactions / newUsers.length) * 100).toFixed(1))
        : 0;

    const seriesStart =
      range.period === 'all'
        ? new Date(range.to.getTime() - 91 * DAY_MS)
        : range.from;
    const activitySeries = this.buildActivitySeries(
      seriesStart,
      range.to,
      range.granularity,
      {
        transactions,
        enrolments,
        newUsers,
        lessonWatchActivity,
        quizActivity,
      },
    );

    const topCourses = publishedCourses
      .map((c) => ({
        id: c.id,
        title: c.title,
        slug: c.slug,
        category: c.category ?? 'Uncategorized',
        instructorName: this.formatFullName(
          c.instructor.user.firstName,
          c.instructor.user.lastName,
        ),
        enrolments: c.enrolmentCount,
        periodEnrolments: periodEnrolmentsByCourse.get(c.id) ?? 0,
        revenue: Number((revenueByCourse.get(c.id) ?? 0).toFixed(2)),
        averageRating: Number(c.averageRating),
      }))
      .sort(
        (a, b) =>
          b.periodEnrolments - a.periodEnrolments ||
          b.revenue - a.revenue ||
          b.enrolments - a.enrolments,
      )
      .slice(0, 10);

    const categoryMap = new Map<
      string,
      { coursesCount: number; enrolments: number; revenue: number }
    >();
    for (const c of publishedCourses) {
      const cat = c.category?.trim() || 'Uncategorized';
      const current = categoryMap.get(cat) ?? {
        coursesCount: 0,
        enrolments: 0,
        revenue: 0,
      };
      current.coursesCount += 1;
      current.enrolments += c.enrolmentCount;
      current.revenue += revenueByCourse.get(c.id) ?? 0;
      categoryMap.set(cat, current);
    }

    const totalCatEnrolments = Array.from(categoryMap.values()).reduce(
      (s, v) => s + v.enrolments,
      0,
    );
    const totalCatCourses = publishedCourses.length;

    const categoryBreakdown = Array.from(categoryMap.entries())
      .map(([category, stats]) => ({
        category,
        coursesCount: stats.coursesCount,
        enrolments: stats.enrolments,
        revenue: Number(stats.revenue.toFixed(2)),
        percent: Math.round(
          totalCatEnrolments > 0
            ? (stats.enrolments / totalCatEnrolments) * 100
            : totalCatCourses > 0
              ? (stats.coursesCount / totalCatCourses) * 100
              : 0,
        ),
      }))
      .sort((a, b) => b.enrolments - a.enrolments || b.revenue - a.revenue);

    return {
      period: range.period,
      range: {
        from: range.from.toISOString(),
        to: range.to.toISOString(),
      },
      summary: {
        totalRevenue: Number(totalRevenue.toFixed(2)),
        platformFees: Number(platformFees.toFixed(2)),
        instructorEarnings: Number(instructorEarnings.toFixed(2)),
        totalTransactions,
        totalEnrolments,
        newUsers: newUsers.length,
        activeLearners: activeLearnerSet.size,
        completedEnrolments,
        completionRate,
        conversionRate,
        trends: {
          revenue: this.computeTrend(totalRevenue, prevRevenue),
          enrolments: this.computeTrend(totalEnrolments, prevEnrolmentsCount),
          newUsers: this.computeTrend(newUsers.length, prevNewUsersCount),
          activeLearners: this.computeTrend(
            activeLearnerSet.size,
            prevActiveLearnerSet.size,
          ),
        },
      },
      activitySeries,
      topCourses,
      categoryBreakdown,
    };
  }

  private buildActivitySeries(
    from: Date,
    to: Date,
    granularity: 'hour' | 'day' | 'week',
    data: {
      transactions: Array<{ amount: Prisma.Decimal | number; createdAt: Date }>;
      enrolments: Array<{ learnerId: string; enrolledAt: Date }>;
      newUsers: Array<{ createdAt: Date }>;
      lessonWatchActivity: Array<{ learnerId: string; lastWatchedAt: Date }>;
      quizActivity: Array<{ learnerId: string; attemptedAt: Date }>;
    },
  ) {
    const bucketMs =
      granularity === 'hour'
        ? HOUR_MS
        : granularity === 'day'
          ? DAY_MS
          : 7 * DAY_MS;
    const totalSpan = Math.max(bucketMs, to.getTime() - from.getTime());
    const bucketCount = Math.min(
      60,
      Math.max(1, Math.ceil(totalSpan / bucketMs)),
    );

    const buckets = Array.from({ length: bucketCount }, (_, idx) => {
      const start = new Date(from.getTime() + idx * bucketMs);
      let label: string;
      if (granularity === 'hour') {
        label = `${String(start.getUTCHours()).padStart(2, '0')}:00`;
      } else if (granularity === 'day') {
        label = `${start.getUTCDate()} ${MONTH_LABELS[start.getUTCMonth()]}`;
      } else {
        label = `Wk ${idx + 1}`;
      }
      return {
        label,
        learners: new Set<string>(),
        enrolments: 0,
        newUsers: 0,
        revenue: 0,
      };
    });

    const getIdx = (date: Date): number => {
      const diff = date.getTime() - from.getTime();
      if (diff < 0) return -1;
      const idx = Math.floor(diff / bucketMs);
      return idx >= 0 && idx < bucketCount ? idx : -1;
    };

    for (const t of data.transactions) {
      const idx = getIdx(t.createdAt);
      if (idx >= 0) buckets[idx].revenue += Number(t.amount);
    }
    for (const e of data.enrolments) {
      const idx = getIdx(e.enrolledAt);
      if (idx >= 0) {
        buckets[idx].enrolments += 1;
        buckets[idx].learners.add(e.learnerId);
      }
    }
    for (const u of data.newUsers) {
      const idx = getIdx(u.createdAt);
      if (idx >= 0) buckets[idx].newUsers += 1;
    }
    for (const w of data.lessonWatchActivity) {
      const idx = getIdx(w.lastWatchedAt);
      if (idx >= 0) buckets[idx].learners.add(w.learnerId);
    }
    for (const q of data.quizActivity) {
      const idx = getIdx(q.attemptedAt);
      if (idx >= 0) buckets[idx].learners.add(q.learnerId);
    }

    return buckets.map((b) => ({
      label: b.label,
      activeLearners: b.learners.size,
      enrolments: b.enrolments,
      newUsers: b.newUsers,
      revenue: Number(b.revenue.toFixed(2)),
    }));
  }
}
