import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  AiReviewStatus,
  CourseStatus,
  LessonType,
  Prisma,
  VideoProcessingStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { MeilisearchService } from '../search/meilisearch.service.js';
import type { AdminCoursesQueryDto } from './dto/admin-courses-query.dto.js';

const MIN_PAID_PRICE_NGN = 1_000;
const MAX_PAID_PRICE_NGN = 5_000_000;

export interface CourseChecklistItem {
  label: string;
  ok: boolean;
}

interface ChecklistSourceCourse {
  description: string | null;
  category: string | null;
  level: string | null;
  thumbnailUrl: string | null;
  price: Prisma.Decimal | number;
  isFree: boolean;
  sections: Array<{ id: string; aiReviewStatus: AiReviewStatus }>;
  lessons: Array<{
    id: string;
    type: LessonType;
    videoStatus: VideoProcessingStatus;
    isPublished: boolean;
    aiReviewStatus: AiReviewStatus;
  }>;
  quizzes: Array<{
    id: string;
    aiReviewStatus: AiReviewStatus;
    _count: { questions: number };
  }>;
}

@Injectable()
export class AdminCoursesService {
  private readonly logger = new Logger(AdminCoursesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meilisearch: MeilisearchService,
  ) {}

  private formatFullName(firstName: string, lastName: string): string {
    return `${firstName} ${lastName}`.trim() || 'Unknown';
  }

  private buildQualityChecklist(
    course: ChecklistSourceCourse,
  ): CourseChecklistItem[] {
    const videoLessons = course.lessons.filter(
      (l) => l.type === LessonType.VIDEO,
    );
    const videosReady =
      videoLessons.length === 0 ||
      videoLessons.every((l) => l.videoStatus === VideoProcessingStatus.READY);

    const publishedLessons = course.lessons.filter((l) => l.isPublished);
    const completeCurriculum =
      course.sections.length > 0 && publishedLessons.length > 0;

    const numericPrice = Number(course.price);
    const accuratePricing =
      course.isFree ||
      numericPrice === 0 ||
      (numericPrice >= MIN_PAID_PRICE_NGN &&
        numericPrice <= MAX_PAID_PRICE_NGN);

    const aiReviewed =
      course.sections.every(
        (s) => s.aiReviewStatus !== AiReviewStatus.PENDING_REVIEW,
      ) &&
      course.lessons.every(
        (l) => l.aiReviewStatus !== AiReviewStatus.PENDING_REVIEW,
      ) &&
      course.quizzes.every(
        (q) => q.aiReviewStatus !== AiReviewStatus.PENDING_REVIEW,
      );

    const hasQuizzes = course.quizzes.some((q) => q._count.questions > 0);

    const hasMetadata = Boolean(
      course.description?.trim() &&
      course.category?.trim() &&
      course.level &&
      course.thumbnailUrl?.trim(),
    );

    return [
      { label: 'Video quality (720p+)', ok: videosReady },
      { label: 'Complete curriculum', ok: completeCurriculum },
      { label: 'Accurate pricing', ok: accuratePricing },
      { label: 'AI content reviewed', ok: aiReviewed },
      { label: 'Quiz questions', ok: hasQuizzes },
      { label: 'Course metadata', ok: hasMetadata },
    ];
  }

  /**
   * GET /api/v1/admin/courses (SCRUM-35)
   * Course review queue and full admin course catalog with live quality checklists.
   */
  async listCourses(query: AdminCoursesQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const statusFilter = query.status ?? 'PENDING';
    const term = query.search?.trim();

    const where: Prisma.CourseWhereInput = {
      deletedAt: null,
      ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
      ...(term
        ? {
            OR: [
              { title: { contains: term, mode: 'insensitive' } },
              { category: { contains: term, mode: 'insensitive' } },
              {
                instructor: {
                  user: {
                    OR: [
                      { firstName: { contains: term, mode: 'insensitive' } },
                      { lastName: { contains: term, mode: 'insensitive' } },
                      { email: { contains: term, mode: 'insensitive' } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [statusGroups, total, courses] = await Promise.all([
      this.prisma.course.groupBy({
        by: ['status'],
        where: { deletedAt: null },
        _count: { id: true },
      }),
      this.prisma.course.count({ where }),
      this.prisma.course.findMany({
        where,
        skip,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          instructor: {
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  avatarUrl: true,
                },
              },
            },
          },
          sections: {
            select: { id: true, aiReviewStatus: true },
          },
          lessons: {
            where: { deletedAt: null },
            select: {
              id: true,
              type: true,
              videoStatus: true,
              isPublished: true,
              aiReviewStatus: true,
            },
          },
          quizzes: {
            where: { deletedAt: null },
            select: {
              id: true,
              aiReviewStatus: true,
              _count: {
                select: {
                  questions: { where: { deletedAt: null } },
                },
              },
            },
          },
        },
      }),
    ]);

    const counts = {
      pending: 0,
      published: 0,
      rejected: 0,
      draft: 0,
      total: 0,
    };

    for (const g of statusGroups) {
      counts.total += g._count.id;
      if (g.status === CourseStatus.PENDING) counts.pending = g._count.id;
      else if (g.status === CourseStatus.PUBLISHED)
        counts.published = g._count.id;
      else if (g.status === CourseStatus.REJECTED)
        counts.rejected = g._count.id;
      else if (g.status === CourseStatus.DRAFT) counts.draft = g._count.id;
    }

    const items = courses.map((course) => ({
      id: course.id,
      title: course.title,
      slug: course.slug,
      description: course.description,
      thumbnailUrl: course.thumbnailUrl,
      category: course.category,
      level: course.level,
      price: Number(course.price),
      isFree: course.isFree,
      status: course.status,
      isFeatured: course.isFeatured,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
      enrolmentCount: course.enrolmentCount,
      createdAt: course.createdAt,
      updatedAt: course.updatedAt,
      publishedAt: course.publishedAt,
      instructor: {
        id: course.instructor.id,
        userId: course.instructor.user.id,
        name: this.formatFullName(
          course.instructor.user.firstName,
          course.instructor.user.lastName,
        ),
        email: course.instructor.user.email,
        avatarUrl: course.instructor.user.avatarUrl,
        status: course.instructor.status,
      },
      checklist: this.buildQualityChecklist(course),
    }));

    return {
      counts,
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * GET /api/v1/admin/courses/:id (SCRUM-35)
   * Full inspection payload of any course regardless of publish status.
   */
  async getCourseDetail(courseId: string) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: {
        instructor: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                avatarUrl: true,
              },
            },
          },
        },
        sections: {
          orderBy: { position: 'asc' },
          include: {
            lessons: {
              where: { deletedAt: null },
              orderBy: { position: 'asc' },
              include: {
                materials: { orderBy: { createdAt: 'asc' } },
                quizzes: {
                  where: { deletedAt: null },
                  include: {
                    _count: {
                      select: {
                        questions: { where: { deletedAt: null } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        lessons: {
          where: { deletedAt: null },
          select: {
            id: true,
            type: true,
            videoStatus: true,
            isPublished: true,
            aiReviewStatus: true,
          },
        },
        quizzes: {
          where: { deletedAt: null },
          select: {
            id: true,
            aiReviewStatus: true,
            _count: {
              select: {
                questions: { where: { deletedAt: null } },
              },
            },
          },
        },
      },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseId}' not found`,
      });
    }

    return {
      id: course.id,
      title: course.title,
      slug: course.slug,
      description: course.description,
      thumbnailUrl: course.thumbnailUrl,
      category: course.category,
      level: course.level,
      outcomeTag: course.outcomeTag,
      tags: course.tags,
      price: Number(course.price),
      isFree: course.isFree,
      status: course.status,
      isFeatured: course.isFeatured,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
      enrolmentCount: course.enrolmentCount,
      averageRating: Number(course.averageRating),
      reviewCount: course.reviewCount,
      createdAt: course.createdAt,
      updatedAt: course.updatedAt,
      publishedAt: course.publishedAt,
      instructor: {
        id: course.instructor.id,
        userId: course.instructor.user.id,
        name: this.formatFullName(
          course.instructor.user.firstName,
          course.instructor.user.lastName,
        ),
        email: course.instructor.user.email,
        avatarUrl: course.instructor.user.avatarUrl,
        status: course.instructor.status,
      },
      checklist: this.buildQualityChecklist(course),
      sections: course.sections.map((section) => ({
        id: section.id,
        title: section.title,
        position: section.position,
        aiReviewStatus: section.aiReviewStatus,
        lessons: section.lessons.map((lesson) => {
          const quiz = lesson.quizzes[0];
          return {
            id: lesson.id,
            title: lesson.title,
            position: lesson.position,
            type: lesson.type,
            videoUrl: lesson.videoUrl,
            videoDuration: lesson.videoDuration ?? 0,
            videoStatus: lesson.videoStatus,
            videoError: lesson.videoError,
            content: lesson.content,
            isPreview: lesson.isPreview,
            isPublished: lesson.isPublished,
            aiReviewStatus: lesson.aiReviewStatus,
            materials: lesson.materials.map((m) => ({
              id: m.id,
              title: m.title,
              fileName: m.fileName,
              fileUrl: m.fileUrl,
              mimeType: m.mimeType,
              fileSize: m.fileSize,
            })),
            quiz: quiz
              ? {
                  id: quiz.id,
                  title: quiz.title,
                  passMark: quiz.passMark,
                  aiReviewStatus: quiz.aiReviewStatus,
                  questionsCount: quiz._count.questions,
                }
              : null,
          };
        }),
      })),
    };
  }

  /**
   * PATCH /api/v1/admin/courses/:id/approve (SCRUM-35)
   * Publishes the course and indexes it in Meilisearch.
   */
  async approveCourse(courseId: string) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: {
        instructor: {
          include: {
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseId}' not found`,
      });
    }

    const publishedAt = course.publishedAt ?? new Date();
    const updated = await this.prisma.course.update({
      where: { id: course.id },
      data: {
        status: CourseStatus.PUBLISHED,
        publishedAt,
      },
    });

    const instructorName = this.formatFullName(
      course.instructor.user.firstName,
      course.instructor.user.lastName,
    );

    await this.meilisearch.indexCourse({
      id: updated.id,
      title: updated.title,
      description: updated.description ?? '',
      category: updated.category ?? '',
      level: updated.level ?? 'BEGINNER',
      price: Number(updated.price),
      instructorName,
      published: true,
    });

    this.logger.log(`Admin approved and published course ${updated.id}`);

    return {
      id: updated.id,
      title: updated.title,
      slug: updated.slug,
      status: updated.status,
      publishedAt: updated.publishedAt,
      message: 'Course approved and published',
    };
  }

  /**
   * PATCH /api/v1/admin/courses/:id/reject (SCRUM-35)
   * Marks the course REJECTED and removes it from Meilisearch.
   */
  async rejectCourse(courseId: string, reason?: string) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseId}' not found`,
      });
    }

    const updated = await this.prisma.course.update({
      where: { id: course.id },
      data: { status: CourseStatus.REJECTED },
    });

    await this.meilisearch.removeCourse(updated.id);

    this.logger.log(
      `Admin rejected course ${updated.id}${reason ? ` (reason: ${reason})` : ''}`,
    );

    return {
      id: updated.id,
      title: updated.title,
      status: updated.status,
      reason: reason?.trim() || null,
      message: 'Course rejected and returned to instructor',
    };
  }

  /**
   * PATCH /api/v1/admin/courses/:id/unpublish (SCRUM-35)
   * Reverts a published course to DRAFT and removes it from Meilisearch.
   */
  async unpublishCourse(courseId: string) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseId}' not found`,
      });
    }

    const updated = await this.prisma.course.update({
      where: { id: course.id },
      data: { status: CourseStatus.DRAFT },
    });

    await this.meilisearch.removeCourse(updated.id);

    this.logger.log(`Admin unpublished course ${updated.id}`);

    return {
      id: updated.id,
      title: updated.title,
      status: updated.status,
      message: 'Course unpublished',
    };
  }

  /**
   * PATCH /api/v1/admin/courses/:id/feature
   * Toggles featured visibility on the public homepage.
   */
  async toggleFeaturedCourse(courseId: string, isFeatured: boolean) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseId}' not found`,
      });
    }

    const updated = await this.prisma.course.update({
      where: { id: course.id },
      data: { isFeatured },
    });

    return {
      id: updated.id,
      isFeatured: updated.isFeatured,
    };
  }
}
