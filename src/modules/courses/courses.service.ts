import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  Prisma,
  CourseStatus,
  InstructorStatus,
  EnrolmentStatus,
  AiReviewStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CourseQueryDto } from './dto/course-query.dto.js';
import { CourseSearchDto } from './dto/course-search.dto.js';
import { CreateReviewDto } from './dto/create-review.dto.js';
import { CreateCourseDto } from './dto/create-course.dto.js';
import { UpdateCourseDto } from './dto/update-course.dto.js';
import { CreateSectionDto } from './dto/create-section.dto.js';
import { UpdateSectionDto } from './dto/update-section.dto.js';
import { CreateLessonDto } from './dto/create-lesson.dto.js';
import { UpdateLessonDto } from './dto/update-lesson.dto.js';
import { ApproveAiReviewDto } from './dto/approve-ai-review.dto.js';
import { MeilisearchService } from '../search/meilisearch.service.js';

@Injectable()
export class CoursesService {
  private readonly logger = new Logger(CoursesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meilisearch: MeilisearchService,
  ) {}

  getHealth() {
    return { status: 'ok', module: 'courses' };
  }

  /**
   * Helper to format a course for marketplace listings (Section 4.1)
   */
  private formatCourseListItem(
    course: Prisma.CourseGetPayload<{
      include: {
        instructor: {
          include: {
            user: {
              select: {
                firstName: true;
                lastName: true;
                avatarUrl: true;
              };
            };
          };
        };
      };
    }>,
  ) {
    const instructorName =
      `${course.instructor.user.firstName} ${course.instructor.user.lastName}`.trim() ||
      'Instructor';

    return {
      id: course.id,
      title: course.title,
      slug: course.slug,
      thumbnailUrl: course.thumbnailUrl,
      instructor: {
        id: course.instructor.id,
        name: instructorName,
        avatarUrl: course.instructor.user.avatarUrl,
      },
      price: Number(course.price),
      isFree: course.isFree,
      level: course.level,
      category: course.category,
      outcomeTag: course.outcomeTag,
      averageRating: Number(course.averageRating),
      reviewCount: course.reviewCount,
      enrolmentCount: course.enrolmentCount,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
    };
  }

  /**
   * 4.1 GET /api/v1/courses - List published courses with filters and pagination
   */
  async listCourses(query: CourseQueryDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: Prisma.CourseWhereInput = {
      status: CourseStatus.PUBLISHED,
      deletedAt: null,
      ...(query.category
        ? { category: { equals: query.category, mode: 'insensitive' } }
        : {}),
      ...(query.level ? { level: query.level } : {}),
      ...(query.outcomeTag ? { outcomeTag: query.outcomeTag } : {}),
      ...(query.minPrice !== undefined || query.maxPrice !== undefined
        ? {
            price: {
              ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}),
              ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}),
            },
          }
        : {}),
      ...(query.minRating !== undefined
        ? { averageRating: { gte: query.minRating } }
        : {}),
    };

    let orderBy: Prisma.CourseOrderByWithRelationInput = {
      createdAt: query.order || 'desc',
    };

    if (query.sort === 'enrolment_count') {
      orderBy = { enrolmentCount: query.order || 'desc' };
    } else if (query.sort === 'price') {
      orderBy = { price: query.order || 'asc' };
    } else if (query.sort === 'rating') {
      orderBy = { averageRating: query.order || 'desc' };
    } else if (query.sort === 'created_at') {
      orderBy = { createdAt: query.order || 'desc' };
    }

    const [courses, total] = await Promise.all([
      this.prisma.course.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        include: {
          instructor: {
            include: {
              user: {
                select: {
                  firstName: true,
                  lastName: true,
                  avatarUrl: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.course.count({ where }),
    ]);

    return {
      data: courses.map((c) => this.formatCourseListItem(c)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 4.2 GET /api/v1/courses/search - Full-text course search
   */
  async searchCourses(query: CourseSearchDto) {
    if (!query.q || !query.q.trim()) {
      throw new BadRequestException({
        code: 'MISSING_QUERY',
        message: 'Search query parameter q is required',
      });
    }

    const start = Date.now();
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;
    const term = query.q.trim();

    // 1. Attempt Meilisearch fast search (Phase 14 Table 4)
    try {
      const meiliResult = await this.meilisearch.searchCourses(term, {
        limit,
        offset: skip,
      });

      if (meiliResult.hits && meiliResult.hits.length > 0) {
        const courseIds = (meiliResult.hits as Array<{ id: string }>).map(
          (h) => h.id,
        );
        const courses = await this.prisma.course.findMany({
          where: {
            id: { in: courseIds },
            status: CourseStatus.PUBLISHED,
            deletedAt: null,
          },
          include: {
            instructor: {
              include: {
                user: {
                  select: {
                    firstName: true,
                    lastName: true,
                    avatarUrl: true,
                  },
                },
              },
            },
          },
        });

        // Retain ranking order from Meilisearch
        const courseMap = new Map(courses.map((c) => [c.id, c]));
        const orderedCourses = courseIds
          .map((id: string) => courseMap.get(id))
          .filter((c): c is (typeof courses)[0] => Boolean(c));

        return {
          data: {
            hits: orderedCourses.map((c) => this.formatCourseListItem(c)),
            query: term,
            processingTimeMs: Date.now() - start,
          },
          pagination: {
            page,
            limit,
            total: meiliResult.estimatedTotalHits || orderedCourses.length,
            totalPages:
              Math.ceil(
                (meiliResult.estimatedTotalHits || orderedCourses.length) /
                  limit,
              ) || 1,
          },
        };
      }
    } catch (err) {
      this.logger.warn(
        `Meilisearch query failed, falling back to PostgreSQL: ${err}`,
      );
    }

    // 2. Fallback to PostgreSQL database search
    const where: Prisma.CourseWhereInput = {
      status: CourseStatus.PUBLISHED,
      deletedAt: null,
      OR: [
        { title: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        { category: { contains: term, mode: 'insensitive' } },
        { tags: { has: term } },
      ],
    };

    const [courses, total] = await Promise.all([
      this.prisma.course.findMany({
        where,
        orderBy: { enrolmentCount: 'desc' },
        skip,
        take: limit,
        include: {
          instructor: {
            include: {
              user: {
                select: {
                  firstName: true,
                  lastName: true,
                  avatarUrl: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.course.count({ where }),
    ]);

    const processingTimeMs = Date.now() - start;

    return {
      data: {
        hits: courses.map((c) => this.formatCourseListItem(c)),
        query: term,
        processingTimeMs,
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * 4.x GET /api/v1/courses/featured - Featured published courses
   */
  async getFeaturedCourses() {
    let courses = await this.prisma.course.findMany({
      where: {
        status: CourseStatus.PUBLISHED,
        deletedAt: null,
        isFeatured: true,
      },
      take: 6,
      orderBy: { enrolmentCount: 'desc' },
      include: {
        instructor: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
                avatarUrl: true,
              },
            },
          },
        },
      },
    });

    // Fallback to top enrolled courses if none flagged as featured
    if (courses.length === 0) {
      courses = await this.prisma.course.findMany({
        where: {
          status: CourseStatus.PUBLISHED,
          deletedAt: null,
        },
        take: 6,
        orderBy: { enrolmentCount: 'desc' },
        include: {
          instructor: {
            include: {
              user: {
                select: {
                  firstName: true,
                  lastName: true,
                  avatarUrl: true,
                },
              },
            },
          },
        },
      });
    }

    return courses.map((c) => this.formatCourseListItem(c));
  }

  /**
   * 4.x GET /api/v1/categories - Distinct course categories with counts
   */
  async getCategories() {
    const groups = await this.prisma.course.groupBy({
      by: ['category'],
      where: {
        status: CourseStatus.PUBLISHED,
        deletedAt: null,
        category: { not: null },
      },
      _count: { id: true },
    });

    return groups.map((g) => ({
      name: g.category as string,
      courseCount: g._count.id,
    }));
  }

  /**
   * 4.3 GET /api/v1/courses/:slug - Full course detail with curriculum and enrolment status
   */
  async getCourseBySlug(slug: string, currentUserId?: string) {
    const course = await this.prisma.course.findUnique({
      where: { slug },
      include: {
        instructor: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
                avatarUrl: true,
              },
            },
          },
        },
        sections: {
          orderBy: { position: 'asc' },
          include: {
            lessons: {
              where: {
                isPublished: true,
                deletedAt: null,
              },
              orderBy: { position: 'asc' },
              include: {
                materials: {
                  orderBy: { createdAt: 'asc' },
                },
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
      },
    });

    if (
      !course ||
      course.deletedAt !== null ||
      course.status !== CourseStatus.PUBLISHED
    ) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course with slug '${slug}' not found`,
      });
    }

    let learnerEnrolment: {
      id: string;
      status: EnrolmentStatus;
      progress: number;
      enrolledAt: Date;
      completedAt: Date | null;
    } | null = null;

    const progressByLessonId = new Map<
      string,
      { isCompleted: boolean; watchTime: number }
    >();

    if (currentUserId) {
      const enrolment = await this.prisma.enrolment.findUnique({
        where: {
          learnerId_courseId: {
            learnerId: currentUserId,
            courseId: course.id,
          },
        },
      });

      if (enrolment) {
        learnerEnrolment = {
          id: enrolment.id,
          status: enrolment.status,
          progress: Number(enrolment.progress),
          enrolledAt: enrolment.enrolledAt,
          completedAt: enrolment.completedAt,
        };

        const progressRows = await this.prisma.lessonProgress.findMany({
          where: {
            learnerId: currentUserId,
            courseId: course.id,
          },
          select: {
            lessonId: true,
            isCompleted: true,
            watchTime: true,
          },
        });

        for (const row of progressRows) {
          progressByLessonId.set(row.lessonId, {
            isCompleted: row.isCompleted,
            watchTime: row.watchTime,
          });
        }
      }
    }

    const curriculum = course.sections.map((section) => ({
      id: section.id,
      title: section.title,
      position: section.position,
      lessons: section.lessons.map((lesson) => {
        const isLocked = !lesson.isPreview && !learnerEnrolment;
        const lessonProgress = progressByLessonId.get(lesson.id);
        const quiz = lesson.quizzes?.[0];
        return {
          id: lesson.id,
          title: lesson.title,
          position: lesson.position,
          type: lesson.type,
          duration: lesson.videoDuration || 0,
          isPreview: lesson.isPreview,
          isLocked,
          ...(learnerEnrolment
            ? {
                isCompleted: lessonProgress?.isCompleted ?? false,
                watchTime: lessonProgress?.watchTime ?? 0,
              }
            : {}),
          ...(!isLocked
            ? {
                videoUrl: lesson.videoUrl,
                videoStatus: lesson.videoStatus,
                videoQualities: lesson.videoQualities,
                content: lesson.content,
                materials: (lesson.materials ?? []).map((m) => ({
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
                      questionsCount: quiz._count.questions,
                    }
                  : null,
              }
            : {}),
        };
      }),
    }));

    const instructorName =
      `${course.instructor.user.firstName} ${course.instructor.user.lastName}`.trim() ||
      'Instructor';

    return {
      id: course.id,
      title: course.title,
      slug: course.slug,
      description: course.description,
      thumbnailUrl: course.thumbnailUrl,
      tags: course.tags,
      level: course.level,
      category: course.category,
      outcomeTag: course.outcomeTag,
      price: Number(course.price),
      isFree: course.isFree,
      averageRating: Number(course.averageRating),
      reviewCount: course.reviewCount,
      enrolmentCount: course.enrolmentCount,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
      instructor: {
        id: course.instructor.id,
        name: instructorName,
        bio: course.instructor.bio,
        avatarUrl: course.instructor.user.avatarUrl,
        totalStudents: course.instructor.totalStudents,
        averageRating: Number(course.instructor.averageRating),
      },
      curriculum,
      learnerEnrolment,
    };
  }

  /**
   * 4.x GET /api/v1/courses/:slug/preview - Preview lessons
   */
  async getCoursePreview(slug: string) {
    const course = await this.prisma.course.findUnique({
      where: { slug },
      include: {
        sections: {
          orderBy: { position: 'asc' },
          include: {
            lessons: {
              where: {
                isPreview: true,
                isPublished: true,
                deletedAt: null,
              },
              orderBy: { position: 'asc' },
            },
          },
        },
      },
    });

    if (
      !course ||
      course.deletedAt !== null ||
      course.status !== CourseStatus.PUBLISHED
    ) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course with slug '${slug}' not found`,
      });
    }

    return {
      courseId: course.id,
      title: course.title,
      slug: course.slug,
      previewSections: course.sections.map((s) => ({
        id: s.id,
        title: s.title,
        lessons: s.lessons.map((l) => ({
          id: l.id,
          title: l.title,
          type: l.type,
          videoUrl: l.videoUrl,
          duration: l.videoDuration || 0,
        })),
      })),
    };
  }

  /**
   * 4.x GET /api/v1/courses/:id/reviews - List reviews for a course
   */
  async getCourseReviews(courseId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;

    const [reviews, total] = await Promise.all([
      this.prisma.courseReview.findMany({
        where: { courseId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          learner: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              avatarUrl: true,
            },
          },
        },
      }),
      this.prisma.courseReview.count({
        where: { courseId, deletedAt: null },
      }),
    ]);

    return {
      data: reviews.map((r) => ({
        id: r.id,
        rating: r.rating,
        reviewText: r.reviewText,
        createdAt: r.createdAt,
        learner: {
          id: r.learner.id,
          name:
            `${r.learner.firstName} ${r.learner.lastName}`.trim() || 'Learner',
          avatarUrl: r.learner.avatarUrl,
        },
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
   * 4.4 POST /api/v1/courses/:id/reviews - Submit review (learner must have completed course)
   */
  async createReview(
    courseId: string,
    learnerUserId: string,
    dto: CreateReviewDto,
  ) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (dto.rating < 1 || dto.rating > 5) {
      throw new BadRequestException({
        code: 'INVALID_RATING',
        message: 'Rating must be an integer between 1 and 5',
      });
    }

    // Must be enrolled and completed
    const enrolment = await this.prisma.enrolment.findUnique({
      where: {
        learnerId_courseId: {
          learnerId: learnerUserId,
          courseId,
        },
      },
    });

    if (
      !enrolment ||
      (enrolment.status !== EnrolmentStatus.COMPLETED &&
        Number(enrolment.progress) < 100)
    ) {
      throw new ForbiddenException({
        code: 'COURSE_NOT_COMPLETED',
        message: 'You must complete the course before submitting a review.',
      });
    }

    // Duplicate check
    const existing = await this.prisma.courseReview.findUnique({
      where: {
        courseId_learnerId: {
          courseId,
          learnerId: learnerUserId,
        },
      },
    });

    if (existing && !existing.deletedAt) {
      throw new ConflictException({
        code: 'REVIEW_ALREADY_EXISTS',
        message: 'You have already submitted a review for this course.',
      });
    }

    const review = await this.prisma.courseReview.create({
      data: {
        courseId,
        learnerId: learnerUserId,
        rating: dto.rating,
        reviewText: dto.reviewText,
      },
    });

    // Recalculate average rating & review count
    const aggregates = await this.prisma.courseReview.aggregate({
      where: { courseId, deletedAt: null },
      _avg: { rating: true },
      _count: { rating: true },
    });

    await this.prisma.course.update({
      where: { id: courseId },
      data: {
        averageRating: aggregates._avg.rating || 0,
        reviewCount: aggregates._count.rating || 0,
      },
    });

    return {
      id: review.id,
      rating: review.rating,
      reviewText: review.reviewText,
      createdAt: review.createdAt,
    };
  }

  // ==========================================
  // INSTRUCTOR COURSE AUTHORING (EPIC-05)
  // ==========================================

  /**
   * Helper to resolve instructor profile
   */
  private async getInstructorProfileOrThrow(userId: string) {
    const profile = await this.prisma.instructorProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      throw new ForbiddenException({
        code: 'INSTRUCTOR_NOT_APPROVED',
        message: 'Instructor profile not found for this user',
      });
    }

    if (profile.status !== InstructorStatus.APPROVED) {
      throw new ForbiddenException({
        code: 'INSTRUCTOR_NOT_APPROVED',
        message:
          'Your instructor profile is not approved yet. Only approved instructors can author courses.',
      });
    }

    return profile;
  }

  private static readonly MIN_PAID_PRICE_NGN = 1000;
  private static readonly MAX_PAID_PRICE_NGN = 5000000;
  private static readonly AI_PENDING_REVIEW_LABEL =
    'AI-Generated — Pending Review';

  private formatAiReview(
    status: AiReviewStatus = AiReviewStatus.NONE,
    reviewedAt: Date | null = null,
  ) {
    const isPendingAiReview = status === AiReviewStatus.PENDING_REVIEW;
    return {
      aiReviewStatus: status,
      isPendingAiReview,
      reviewLabel: isPendingAiReview
        ? CoursesService.AI_PENDING_REVIEW_LABEL
        : null,
      aiReviewedAt: reviewedAt,
    };
  }

  /**
   * SCRUM-38: Validate Naira pricing range (0 for free, or 1,000–5,000,000 NGN)
   */
  private validatePricing(
    price?: number,
    isFree?: boolean,
  ): { price: number; isFree: boolean } | null {
    if (isFree === true) {
      return { price: 0, isFree: true };
    }

    if (price === undefined) {
      if (isFree === false) {
        throw new UnprocessableEntityException({
          code: 'PRICE_BELOW_MINIMUM',
          message: `Paid courses must have a price between NGN ${CoursesService.MIN_PAID_PRICE_NGN.toLocaleString()} and NGN ${CoursesService.MAX_PAID_PRICE_NGN.toLocaleString()}.`,
        });
      }
      return null;
    }

    if (price === 0) {
      return { price: 0, isFree: true };
    }

    if (price < CoursesService.MIN_PAID_PRICE_NGN) {
      throw new UnprocessableEntityException({
        code: 'PRICE_BELOW_MINIMUM',
        message: `Course price must be at least NGN ${CoursesService.MIN_PAID_PRICE_NGN.toLocaleString()} or set to 0 for free courses.`,
      });
    }

    if (price > CoursesService.MAX_PAID_PRICE_NGN) {
      throw new UnprocessableEntityException({
        code: 'PRICE_ABOVE_MAXIMUM',
        message: `Course price cannot exceed NGN ${CoursesService.MAX_PAID_PRICE_NGN.toLocaleString()}.`,
      });
    }

    return { price, isFree: false };
  }

  /**
   * 6.0 GET /api/v1/instructor/courses - List all courses authored by instructor
   */
  async listInstructorCourses(userId: string) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const courses = await this.prisma.course.findMany({
      where: {
        instructorId: instructor.id,
        deletedAt: null,
      },
      orderBy: { updatedAt: 'desc' },
    });

    return courses.map((course) => ({
      id: course.id,
      title: course.title,
      slug: course.slug,
      description: course.description,
      thumbnailUrl: course.thumbnailUrl,
      level: course.level,
      category: course.category,
      outcomeTag: course.outcomeTag,
      tags: course.tags,
      price: Number(course.price),
      isFree: course.isFree,
      status: course.status,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
      enrolmentCount: course.enrolmentCount,
      averageRating: Number(course.averageRating),
      reviewCount: course.reviewCount,
      publishedAt: course.publishedAt,
      createdAt: course.createdAt,
      updatedAt: course.updatedAt,
    }));
  }

  /**
   * 6.0b GET /api/v1/instructor/courses/:id - Full editable course detail for instructor
   */
  async getInstructorCourseById(courseId: string, userId: string) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: {
        sections: {
          orderBy: { position: 'asc' },
          include: {
            lessons: {
              where: { deletedAt: null },
              orderBy: { position: 'asc' },
              include: {
                materials: {
                  orderBy: { createdAt: 'asc' },
                },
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
      },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    let pendingAiReviewCount = 0;

    const sections = course.sections.map((section) => {
      if (section.aiReviewStatus === AiReviewStatus.PENDING_REVIEW) {
        pendingAiReviewCount += 1;
      }

      return {
        id: section.id,
        title: section.title,
        position: section.position,
        ...this.formatAiReview(section.aiReviewStatus, section.aiReviewedAt),
        lessons: section.lessons.map((lesson) => {
          if (lesson.aiReviewStatus === AiReviewStatus.PENDING_REVIEW) {
            pendingAiReviewCount += 1;
          }

          const quiz = lesson.quizzes[0];
          if (quiz?.aiReviewStatus === AiReviewStatus.PENDING_REVIEW) {
            pendingAiReviewCount += 1;
          }

          return {
            id: lesson.id,
            title: lesson.title,
            position: lesson.position,
            type: lesson.type,
            videoUrl: lesson.videoUrl,
            videoDuration: lesson.videoDuration || 0,
            videoStatus: lesson.videoStatus,
            videoQualities: lesson.videoQualities,
            videoError: lesson.videoError,
            content: lesson.content,
            isPreview: lesson.isPreview,
            isPublished: lesson.isPublished,
            ...this.formatAiReview(lesson.aiReviewStatus, lesson.aiReviewedAt),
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
                  questionsCount: quiz._count.questions,
                  ...this.formatAiReview(
                    quiz.aiReviewStatus,
                    quiz.aiReviewedAt,
                  ),
                }
              : null,
          };
        }),
      };
    });

    return {
      id: course.id,
      title: course.title,
      slug: course.slug,
      description: course.description,
      thumbnailUrl: course.thumbnailUrl,
      level: course.level,
      category: course.category,
      outcomeTag: course.outcomeTag,
      tags: course.tags,
      price: Number(course.price),
      isFree: course.isFree,
      status: course.status,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
      enrolmentCount: course.enrolmentCount,
      averageRating: Number(course.averageRating),
      reviewCount: course.reviewCount,
      pendingAiReviewCount,
      sections,
    };
  }

  /**
   * SCRUM-38: GET /api/v1/instructor/courses/:id/preview
   * Preview any owned course (including DRAFT / PENDING) in the exact learner course detail shape.
   */
  async previewCourseAsLearner(courseId: string, userId: string) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: {
        instructor: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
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
                materials: {
                  orderBy: { createdAt: 'asc' },
                },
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
      },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const instructorName =
      `${course.instructor.user.firstName} ${course.instructor.user.lastName}`.trim() ||
      'Instructor';

    return {
      id: course.id,
      title: course.title,
      slug: course.slug,
      status: course.status,
      isPreviewMode: true,
      description: course.description,
      thumbnailUrl: course.thumbnailUrl,
      tags: course.tags,
      level: course.level,
      category: course.category,
      outcomeTag: course.outcomeTag,
      price: Number(course.price),
      isFree: course.isFree,
      enrolmentPath: course.isFree ? 'FREE' : 'PAID',
      averageRating: Number(course.averageRating),
      reviewCount: course.reviewCount,
      enrolmentCount: course.enrolmentCount,
      totalLessons: course.totalLessons,
      totalDuration: course.totalDuration,
      instructor: {
        id: course.instructor.id,
        name: instructorName,
        bio: course.instructor.bio,
        avatarUrl: course.instructor.user.avatarUrl,
        totalStudents: course.instructor.totalStudents,
        averageRating: Number(course.instructor.averageRating),
      },
      curriculum: course.sections.map((section) => ({
        id: section.id,
        title: section.title,
        position: section.position,
        lessons: section.lessons.map((lesson) => ({
          id: lesson.id,
          title: lesson.title,
          position: lesson.position,
          type: lesson.type,
          duration: lesson.videoDuration || 0,
          isPreview: lesson.isPreview,
          isLocked: false,
          videoUrl: lesson.videoUrl,
          videoStatus: lesson.videoStatus,
          videoQualities: lesson.videoQualities,
          content: lesson.content,
          materials: lesson.materials.map((m) => ({
            id: m.id,
            title: m.title,
            fileName: m.fileName,
            fileUrl: m.fileUrl,
            mimeType: m.mimeType,
            fileSize: m.fileSize,
          })),
        })),
      })),
      learnerEnrolment: null,
    };
  }

  /**
   * 6.1 POST /api/v1/instructor/courses - Create course (draft)
   */
  async createCourse(userId: string, dto: CreateCourseDto) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const pricing = this.validatePricing(dto.price, dto.isFree) ?? {
      price: 0,
      isFree: true,
    };

    const baseSlug = dto.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const randomSuffix = Math.random().toString(36).substring(2, 7);
    const slug = `${baseSlug}-${randomSuffix}`;

    const course = await this.prisma.course.create({
      data: {
        instructorId: instructor.id,
        title: dto.title,
        slug,
        description: dto.description,
        level: dto.level,
        category: dto.category,
        outcomeTag: dto.outcomeTag,
        price: pricing.price,
        isFree: pricing.isFree,
        thumbnailUrl: dto.thumbnailUrl,
        tags: dto.tags ?? [],
        status: CourseStatus.DRAFT,
      },
    });

    return {
      id: course.id,
      slug: course.slug,
      status: course.status,
      price: Number(course.price),
      isFree: course.isFree,
    };
  }

  /**
   * 6.x PATCH /api/v1/instructor/courses/:id - Update course metadata
   */
  async updateCourse(courseId: string, userId: string, dto: UpdateCourseDto) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const pricing = this.validatePricing(dto.price, dto.isFree);

    const updated = await this.prisma.course.update({
      where: { id: courseId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.level !== undefined ? { level: dto.level } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.outcomeTag !== undefined ? { outcomeTag: dto.outcomeTag } : {}),
        ...(pricing !== null
          ? {
              price: pricing.price,
              isFree: pricing.isFree,
            }
          : {}),
        ...(dto.thumbnailUrl !== undefined
          ? { thumbnailUrl: dto.thumbnailUrl }
          : {}),
        ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
      },
    });

    return {
      id: updated.id,
      title: updated.title,
      slug: updated.slug,
      status: updated.status,
      price: Number(updated.price),
      isFree: updated.isFree,
    };
  }

  /**
   * 6.2 POST /api/v1/instructor/courses/:id/submit - Submit course for admin review
   * SCRUM-47 AC #3: Blocks submission if any AI-generated section, lesson, or quiz is still PENDING_REVIEW.
   */
  async submitCourseForReview(courseId: string, userId: string) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: {
        sections: {
          orderBy: { position: 'asc' },
        },
        lessons: {
          where: { deletedAt: null },
        },
        quizzes: {
          where: { deletedAt: null },
        },
      },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    if (!course.thumbnailUrl) {
      throw new UnprocessableEntityException({
        code: 'COURSE_MISSING_THUMBNAIL',
        message: 'Course must have a thumbnail before submitting for review.',
      });
    }

    if (course.lessons.length === 0) {
      throw new UnprocessableEntityException({
        code: 'COURSE_HAS_NO_LESSONS',
        message: 'Course must contain at least one lesson before submitting.',
      });
    }

    const pendingSections = (course.sections ?? []).filter(
      (s) => s.aiReviewStatus === AiReviewStatus.PENDING_REVIEW,
    );
    const pendingLessons = course.lessons.filter(
      (l) => l.aiReviewStatus === AiReviewStatus.PENDING_REVIEW,
    );
    const pendingQuizzes = (course.quizzes ?? []).filter(
      (q) => q.aiReviewStatus === AiReviewStatus.PENDING_REVIEW,
    );

    if (
      pendingSections.length > 0 ||
      pendingLessons.length > 0 ||
      pendingQuizzes.length > 0
    ) {
      throw new UnprocessableEntityException({
        code: 'COURSE_HAS_UNREVIEWED_AI_CONTENT',
        message:
          'Review, edit, or approve all AI-generated outlines and quizzes before publishing this course.',
        pendingItems: {
          sections: pendingSections.map((s) => ({ id: s.id, title: s.title })),
          lessons: pendingLessons.map((l) => ({ id: l.id, title: l.title })),
          quizzes: pendingQuizzes.map((q) => ({
            id: q.id,
            lessonId: q.lessonId,
            title: q.title,
          })),
        },
      });
    }

    if (course.status === CourseStatus.PENDING) {
      throw new UnprocessableEntityException({
        code: 'COURSE_ALREADY_SUBMITTED',
        message: 'Course has already been submitted for review.',
      });
    }

    const updated = await this.prisma.course.update({
      where: { id: courseId },
      data: { status: CourseStatus.PENDING },
    });

    return {
      courseId: updated.id,
      status: updated.status,
      message:
        'Your course has been submitted. Expect a decision within 48 hours.',
    };
  }

  /**
   * SCRUM-47: POST /api/v1/instructor/courses/:id/ai-review/approve
   * Explicitly approve specific AI-generated sections/lessons/quizzes or all pending items in a course.
   */
  async approveCourseAiContent(
    courseId: string,
    userId: string,
    dto: ApproveAiReviewDto,
  ) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const hasIds =
      (dto.sectionIds?.length ?? 0) > 0 ||
      (dto.lessonIds?.length ?? 0) > 0 ||
      (dto.quizIds?.length ?? 0) > 0;

    if (!dto.approveAll && !hasIds) {
      throw new BadRequestException({
        code: 'NO_ITEMS_SELECTED',
        message:
          'Provide sectionIds, lessonIds, or quizIds to approve, or set approveAll to true.',
      });
    }

    const now = new Date();

    const approved = await this.prisma.$transaction(async (tx) => {
      let sectionsApproved = 0;
      let lessonsApproved = 0;
      let quizzesApproved = 0;

      if (dto.approveAll || (dto.sectionIds && dto.sectionIds.length > 0)) {
        const res = await tx.courseSection.updateMany({
          where: {
            courseId,
            aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
            ...(dto.approveAll ? {} : { id: { in: dto.sectionIds } }),
          },
          data: {
            aiReviewStatus: AiReviewStatus.APPROVED,
            aiReviewedAt: now,
          },
        });
        sectionsApproved = res.count;
      }

      if (dto.approveAll || (dto.lessonIds && dto.lessonIds.length > 0)) {
        const res = await tx.lesson.updateMany({
          where: {
            courseId,
            deletedAt: null,
            aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
            ...(dto.approveAll ? {} : { id: { in: dto.lessonIds } }),
          },
          data: {
            aiReviewStatus: AiReviewStatus.APPROVED,
            aiReviewedAt: now,
          },
        });
        lessonsApproved = res.count;
      }

      if (dto.approveAll || (dto.quizIds && dto.quizIds.length > 0)) {
        const res = await tx.quiz.updateMany({
          where: {
            courseId,
            deletedAt: null,
            aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
            ...(dto.approveAll ? {} : { id: { in: dto.quizIds } }),
          },
          data: {
            aiReviewStatus: AiReviewStatus.APPROVED,
            aiReviewedAt: now,
          },
        });
        quizzesApproved = res.count;
      }

      const [remainingSections, remainingLessons, remainingQuizzes] =
        await Promise.all([
          tx.courseSection.count({
            where: { courseId, aiReviewStatus: AiReviewStatus.PENDING_REVIEW },
          }),
          tx.lesson.count({
            where: {
              courseId,
              deletedAt: null,
              aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
            },
          }),
          tx.quiz.count({
            where: {
              courseId,
              deletedAt: null,
              aiReviewStatus: AiReviewStatus.PENDING_REVIEW,
            },
          }),
        ]);

      return {
        courseId,
        approved: {
          sections: sectionsApproved,
          lessons: lessonsApproved,
          quizzes: quizzesApproved,
        },
        remainingPendingCount:
          remainingSections + remainingLessons + remainingQuizzes,
        reviewedAt: now,
      };
    });

    return approved;
  }

  /**
   * 6.x POST /api/v1/instructor/courses/:id/sections - Create course section
   */
  async addSection(courseId: string, userId: string, dto: CreateSectionDto) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: { sections: true },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const position = dto.position ?? course.sections.length + 1;
    const aiReviewStatus = dto.aiGenerated
      ? AiReviewStatus.PENDING_REVIEW
      : AiReviewStatus.NONE;

    const section = await this.prisma.courseSection.create({
      data: {
        courseId,
        title: dto.title,
        position,
        aiReviewStatus,
      },
    });

    return {
      ...section,
      ...this.formatAiReview(section.aiReviewStatus, section.aiReviewedAt),
    };
  }

  /**
   * SCRUM-47 AC #2: PATCH /api/v1/instructor/sections/:id
   * Inline edit section title/position; editing or setting approveAi clears AI-pending label.
   */
  async updateSection(
    sectionId: string,
    userId: string,
    dto: UpdateSectionDto,
  ) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      include: { course: true },
    });

    if (!section || section.course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'SECTION_NOT_FOUND',
        message: 'Section not found',
      });
    }

    if (section.course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const shouldApprove =
      section.aiReviewStatus === AiReviewStatus.PENDING_REVIEW &&
      (dto.title !== undefined || dto.approveAi === true);

    const updated = await this.prisma.courseSection.update({
      where: { id: sectionId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.position !== undefined ? { position: dto.position } : {}),
        ...(shouldApprove
          ? {
              aiReviewStatus: AiReviewStatus.APPROVED,
              aiReviewedAt: new Date(),
            }
          : {}),
      },
    });

    return {
      ...updated,
      ...this.formatAiReview(updated.aiReviewStatus, updated.aiReviewedAt),
    };
  }

  /**
   * 6.x POST /api/v1/instructor/sections/:id/lessons - Create lesson in section
   */
  async addLesson(sectionId: string, userId: string, dto: CreateLessonDto) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      include: {
        course: true,
        lessons: true,
      },
    });

    if (!section || section.course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'SECTION_NOT_FOUND',
        message: 'Section not found',
      });
    }

    if (section.course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const position = dto.position ?? section.lessons.length + 1;
    const aiReviewStatus = dto.aiGenerated
      ? AiReviewStatus.PENDING_REVIEW
      : AiReviewStatus.NONE;

    const lesson = await this.prisma.lesson.create({
      data: {
        sectionId,
        courseId: section.courseId,
        title: dto.title,
        position,
        type: dto.type,
        videoUrl: dto.videoUrl,
        videoDuration: dto.videoDuration ?? 0,
        content: dto.content,
        isPreview: dto.isPreview ?? false,
        aiReviewStatus,
      },
    });

    // Update aggregate totals on course
    await this.prisma.course.update({
      where: { id: section.courseId },
      data: {
        totalLessons: { increment: 1 },
        totalDuration: { increment: dto.videoDuration ?? 0 },
      },
    });

    return {
      ...lesson,
      ...this.formatAiReview(lesson.aiReviewStatus, lesson.aiReviewedAt),
    };
  }

  /**
   * SCRUM-47 AC #2: PATCH /api/v1/instructor/lessons/:id
   * Inline edit lesson fields; editing or setting approveAi clears AI-pending label.
   */
  async updateLesson(lessonId: string, userId: string, dto: UpdateLessonDto) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: { course: true },
    });

    if (
      !lesson ||
      lesson.deletedAt !== null ||
      lesson.course.deletedAt !== null
    ) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: 'Lesson not found',
      });
    }

    if (lesson.course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    const editedInline =
      dto.title !== undefined ||
      dto.content !== undefined ||
      dto.type !== undefined ||
      dto.videoUrl !== undefined ||
      dto.videoDuration !== undefined ||
      dto.isPreview !== undefined ||
      dto.isPublished !== undefined;

    const shouldApprove =
      lesson.aiReviewStatus === AiReviewStatus.PENDING_REVIEW &&
      (editedInline || dto.approveAi === true);

    const previousDuration = lesson.videoDuration ?? 0;
    const nextDuration =
      dto.videoDuration !== undefined ? dto.videoDuration : previousDuration;
    const durationDelta = nextDuration - previousDuration;

    const updated = await this.prisma.lesson.update({
      where: { id: lessonId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.position !== undefined ? { position: dto.position } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.videoUrl !== undefined ? { videoUrl: dto.videoUrl } : {}),
        ...(dto.videoDuration !== undefined
          ? { videoDuration: dto.videoDuration }
          : {}),
        ...(dto.content !== undefined ? { content: dto.content } : {}),
        ...(dto.isPreview !== undefined ? { isPreview: dto.isPreview } : {}),
        ...(dto.isPublished !== undefined
          ? { isPublished: dto.isPublished }
          : {}),
        ...(shouldApprove
          ? {
              aiReviewStatus: AiReviewStatus.APPROVED,
              aiReviewedAt: new Date(),
            }
          : {}),
      },
    });

    if (durationDelta !== 0) {
      await this.prisma.course.update({
        where: { id: lesson.courseId },
        data: {
          totalDuration: { increment: durationDelta },
        },
      });
    }

    return {
      ...updated,
      ...this.formatAiReview(updated.aiReviewStatus, updated.aiReviewedAt),
    };
  }

  /**
   * 6.x DELETE /api/v1/instructor/courses/:id - Soft-delete course
   */
  async deleteCourse(courseId: string, userId: string) {
    const instructor = await this.getInstructorProfileOrThrow(userId);

    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });

    if (!course || course.deletedAt !== null) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: 'Course not found',
      });
    }

    if (course.instructorId !== instructor.id) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You are not the owner of this course',
      });
    }

    await this.prisma.course.update({
      where: { id: courseId },
      data: { deletedAt: new Date() },
    });

    return { deleted: true };
  }
}
