import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import {
  CourseStatus,
  EnrolmentStatus,
  TransactionStatus,
  Role,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { S3Service } from '../s3/s3.service.js';

@Injectable()
export class LearnerService {
  private readonly logger = new Logger(LearnerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3Service: S3Service,
  ) {}

  getHealth() {
    return { status: 'ok', module: 'learner' };
  }

  /**
   * Enroll a learner in a course by course ID or slug.
   * Free courses enroll immediately; paid courses verify successful transaction.
   */
  async enrollInCourse(
    learnerId: string,
    courseIdOrSlug: string,
    userRole?: Role,
  ) {
    this.logger.log(
      `Learner ${learnerId} enrolling in course ${courseIdOrSlug} (role: ${userRole ?? 'unknown'})`,
    );

    const course = await this.prisma.course.findFirst({
      where: {
        OR: [{ id: courseIdOrSlug }, { slug: courseIdOrSlug }],
        deletedAt: null,
      },
      include: {
        instructor: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
              },
            },
          },
        },
      },
    });

    if (!course) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseIdOrSlug}' not found`,
      });
    }

    if (course.status !== CourseStatus.PUBLISHED) {
      throw new BadRequestException({
        code: 'COURSE_NOT_PUBLISHED',
        message: 'Cannot enroll in an unpublished course',
      });
    }

    // Check existing enrolment (idempotent)
    const existingEnrolment = await this.prisma.enrolment.findUnique({
      where: {
        learnerId_courseId: {
          learnerId,
          courseId: course.id,
        },
      },
      include: {
        course: {
          select: {
            id: true,
            title: true,
            slug: true,
            thumbnailUrl: true,
            totalLessons: true,
            totalDuration: true,
          },
        },
      },
    });

    if (existingEnrolment) {
      return {
        message: 'Already enrolled in course',
        enrolment: {
          id: existingEnrolment.id,
          courseId: existingEnrolment.courseId,
          status: existingEnrolment.status,
          progress: Number(existingEnrolment.progress),
          progressPercentage: Math.round(Number(existingEnrolment.progress)),
          enrolledAt: existingEnrolment.enrolledAt,
          completedAt: existingEnrolment.completedAt,
          course: existingEnrolment.course,
        },
      };
    }

    // Check payment requirement
    const isFreeCourse = course.isFree || Number(course.price) === 0;
    if (!isFreeCourse) {
      const successfulTransaction = await this.prisma.transaction.findFirst({
        where: {
          learnerId,
          courseId: course.id,
          status: TransactionStatus.SUCCESS,
        },
      });

      const isInstructorOwner = course.instructor?.userId === learnerId;
      const isAdmin = userRole === Role.ADMIN;

      if (!successfulTransaction && !isInstructorOwner && !isAdmin) {
        throw new ForbiddenException({
          code: 'PAYMENT_REQUIRED',
          message: 'Payment is required to enroll in this course',
          courseId: course.id,
          price: Number(course.price),
        });
      }
    }

    // Create enrolment and increment enrolment counters atomically
    const enrolment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.enrolment.create({
        data: {
          learnerId,
          courseId: course.id,
          status: EnrolmentStatus.ACTIVE,
          progress: 0,
        },
        include: {
          course: {
            select: {
              id: true,
              title: true,
              slug: true,
              thumbnailUrl: true,
              totalLessons: true,
              totalDuration: true,
            },
          },
        },
      });

      await tx.course.update({
        where: { id: course.id },
        data: {
          enrolmentCount: { increment: 1 },
        },
      });

      if (course.instructorId) {
        await tx.instructorProfile.update({
          where: { id: course.instructorId },
          data: {
            totalStudents: { increment: 1 },
          },
        });
      }

      return created;
    });

    this.logger.log(
      `Learner ${learnerId} successfully enrolled in course ${course.slug} (${course.id})`,
    );

    return {
      message: 'Enrolled successfully',
      enrolment: {
        id: enrolment.id,
        courseId: enrolment.courseId,
        status: enrolment.status,
        progress: Number(enrolment.progress),
        progressPercentage: 0,
        enrolledAt: enrolment.enrolledAt,
        completedAt: enrolment.completedAt,
        course: enrolment.course,
      },
    };
  }

  /**
   * Retrieve all course enrolments with progress and course metadata for the learner.
   */
  async getEnrolments(learnerId: string) {
    const enrolments = await this.prisma.enrolment.findMany({
      where: { learnerId },
      include: {
        course: {
          select: {
            id: true,
            title: true,
            slug: true,
            description: true,
            thumbnailUrl: true,
            category: true,
            level: true,
            totalLessons: true,
            totalDuration: true,
            averageRating: true,
            reviewCount: true,
            instructor: {
              select: {
                id: true,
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
        },
      },
      orderBy: {
        enrolledAt: 'desc',
      },
    });

    return enrolments.map((e) => {
      const instructorUser = e.course?.instructor?.user;
      const instructorName = instructorUser
        ? `${instructorUser.firstName} ${instructorUser.lastName}`.trim()
        : 'Instructor';

      return {
        id: e.id,
        courseId: e.courseId,
        status: e.status,
        progress: Number(e.progress),
        progressPercentage: Math.round(Number(e.progress)),
        enrolledAt: e.enrolledAt,
        completedAt: e.completedAt,
        course: {
          id: e.course.id,
          title: e.course.title,
          slug: e.course.slug,
          description: e.course.description,
          thumbnailUrl: e.course.thumbnailUrl,
          category: e.course.category,
          level: e.course.level,
          totalLessons: e.course.totalLessons,
          totalDuration: e.course.totalDuration,
          averageRating: Number(e.course.averageRating),
          reviewCount: e.course.reviewCount,
          instructorName,
          instructorAvatar: instructorUser?.avatarUrl ?? null,
        },
      };
    });
  }

  /**
   * Check enrolment status for a single course.
   */
  async getEnrolmentByCourse(learnerId: string, courseIdOrSlug: string) {
    const course = await this.prisma.course.findFirst({
      where: {
        OR: [{ id: courseIdOrSlug }, { slug: courseIdOrSlug }],
        deletedAt: null,
      },
    });

    if (!course) {
      throw new NotFoundException({
        code: 'COURSE_NOT_FOUND',
        message: `Course '${courseIdOrSlug}' not found`,
      });
    }

    const enrolment = await this.prisma.enrolment.findUnique({
      where: {
        learnerId_courseId: {
          learnerId,
          courseId: course.id,
        },
      },
      include: {
        course: {
          select: {
            id: true,
            title: true,
            slug: true,
            thumbnailUrl: true,
            totalLessons: true,
            totalDuration: true,
          },
        },
      },
    });

    if (!enrolment) {
      return null;
    }

    return {
      id: enrolment.id,
      courseId: enrolment.courseId,
      status: enrolment.status,
      progress: Number(enrolment.progress),
      progressPercentage: Math.round(Number(enrolment.progress)),
      enrolledAt: enrolment.enrolledAt,
      completedAt: enrolment.completedAt,
      course: enrolment.course,
    };
  }

  /**
   * SCRUM-63 / SCRUM-64: Mark a lesson complete and recalculate course progress percentage.
   * Transitions enrolment status to COMPLETED when 100% of published lessons are completed.
   * Single source of truth reused by both POST /learner/lessons/:lessonId/complete and passing quizzes.
   */
  async markLessonCompleted(
    learnerId: string,
    lessonId: string,
    watchTime?: number,
  ) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        courseId: true,
        isPublished: true,
        deletedAt: true,
      },
    });

    if (!lesson || lesson.deletedAt !== null || !lesson.isPublished) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: `Lesson '${lessonId}' not found`,
      });
    }

    const enrolment = await this.prisma.enrolment.findUnique({
      where: {
        learnerId_courseId: {
          learnerId,
          courseId: lesson.courseId,
        },
      },
    });

    if (
      !enrolment ||
      (enrolment.status !== EnrolmentStatus.ACTIVE &&
        enrolment.status !== EnrolmentStatus.COMPLETED)
    ) {
      throw new ForbiddenException({
        code: 'ENROLMENT_REQUIRED',
        message: 'You must be enrolled in this course to track lesson progress',
      });
    }

    return this.persistLessonCompletion(
      learnerId,
      lesson.id,
      lesson.courseId,
      enrolment,
      watchTime,
    );
  }

  private async persistLessonCompletion(
    learnerId: string,
    lessonId: string,
    courseId: string,
    enrolment: {
      id: string;
      status: EnrolmentStatus;
      completedAt: Date | null;
    },
    watchTime?: number,
  ) {
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.lessonProgress.findUnique({
        where: {
          learnerId_lessonId: {
            learnerId,
            lessonId,
          },
        },
      });

      const completedAt = existing?.completedAt ?? now;
      const nextWatchTime =
        watchTime !== undefined ? watchTime : (existing?.watchTime ?? 0);

      await tx.lessonProgress.upsert({
        where: {
          learnerId_lessonId: {
            learnerId,
            lessonId,
          },
        },
        create: {
          learnerId,
          lessonId,
          courseId,
          enrolmentId: enrolment.id,
          watchTime: nextWatchTime,
          isCompleted: true,
          completedAt,
          lastWatchedAt: now,
        },
        update: {
          watchTime: nextWatchTime,
          isCompleted: true,
          completedAt,
          lastWatchedAt: now,
        },
      });

      const [totalLessons, completedLessons] = await Promise.all([
        tx.lesson.count({
          where: {
            courseId,
            isPublished: true,
            deletedAt: null,
          },
        }),
        tx.lessonProgress.count({
          where: {
            learnerId,
            courseId,
            isCompleted: true,
            lesson: {
              isPublished: true,
              deletedAt: null,
            },
          },
        }),
      ]);

      const progress =
        totalLessons > 0
          ? Math.min(
              100,
              Number(((completedLessons / totalLessons) * 100).toFixed(2)),
            )
          : 0;
      const isCourseComplete =
        totalLessons > 0 && completedLessons >= totalLessons;
      const nextStatus = isCourseComplete
        ? EnrolmentStatus.COMPLETED
        : enrolment.status;

      await tx.enrolment.update({
        where: { id: enrolment.id },
        data: {
          progress,
          ...(isCourseComplete
            ? {
                status: EnrolmentStatus.COMPLETED,
                completedAt: enrolment.completedAt ?? now,
              }
            : {}),
        },
      });

      return {
        lessonId,
        courseId,
        isCompleted: true,
        completedAt,
        completedLessons,
        totalLessons,
        courseProgress: progress,
        courseProgressPercentage: Math.round(progress),
        enrolmentStatus: nextStatus,
      };
    });

    this.logger.log(
      `Lesson ${lessonId} completed for learner ${learnerId} — course ${courseId} progress: ${result.courseProgressPercentage}% (${result.enrolmentStatus})`,
    );

    return result;
  }

  /**
   * SCRUM-63 / SCRUM-64: Save video watch-time heartbeat and auto-complete at >= 90% watched.
   */
  async updateLessonProgress(
    learnerId: string,
    lessonId: string,
    watchTime: number,
  ) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        id: true,
        courseId: true,
        videoDuration: true,
        isPublished: true,
        deletedAt: true,
      },
    });

    if (!lesson || lesson.deletedAt !== null || !lesson.isPublished) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: `Lesson '${lessonId}' not found`,
      });
    }

    const enrolment = await this.prisma.enrolment.findUnique({
      where: {
        learnerId_courseId: {
          learnerId,
          courseId: lesson.courseId,
        },
      },
    });

    if (
      !enrolment ||
      (enrolment.status !== EnrolmentStatus.ACTIVE &&
        enrolment.status !== EnrolmentStatus.COMPLETED)
    ) {
      throw new ForbiddenException({
        code: 'ENROLMENT_REQUIRED',
        message: 'You must be enrolled in this course to track lesson progress',
      });
    }

    const reachedAutoComplete =
      typeof lesson.videoDuration === 'number' &&
      lesson.videoDuration > 0 &&
      watchTime >= lesson.videoDuration * 0.9;

    if (reachedAutoComplete) {
      const completed = await this.persistLessonCompletion(
        learnerId,
        lesson.id,
        lesson.courseId,
        enrolment,
        watchTime,
      );
      return {
        lessonId: completed.lessonId,
        watchTime,
        isCompleted: true,
        courseProgressPercentage: completed.courseProgressPercentage,
        enrolmentStatus: completed.enrolmentStatus,
      };
    }

    const now = new Date();
    const progressRow = await this.prisma.lessonProgress.upsert({
      where: {
        learnerId_lessonId: {
          learnerId,
          lessonId: lesson.id,
        },
      },
      create: {
        learnerId,
        lessonId: lesson.id,
        courseId: lesson.courseId,
        enrolmentId: enrolment.id,
        watchTime,
        isCompleted: false,
        lastWatchedAt: now,
      },
      update: {
        watchTime,
        lastWatchedAt: now,
      },
    });

    return {
      lessonId: lesson.id,
      watchTime: progressRow.watchTime,
      isCompleted: progressRow.isCompleted,
      courseProgressPercentage: Math.round(Number(enrolment.progress)),
      enrolmentStatus: enrolment.status,
    };
  }

  /**
   * SCRUM-36 AC #3: Retrieve downloadable supporting materials (PDF / slides) for a lesson
   * for enrolled learners, preview lessons, course instructors, or admins.
   */
  async getLessonMaterials(learnerId: string, role: Role, lessonId: string) {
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
        message: `Lesson '${lessonId}' not found`,
      });
    }

    const isOwnerOrAdmin =
      role === Role.ADMIN || lesson.course.instructor.userId === learnerId;

    if (!isOwnerOrAdmin && !lesson.isPreview) {
      const enrolment = await this.prisma.enrolment.findUnique({
        where: {
          learnerId_courseId: {
            learnerId,
            courseId: lesson.courseId,
          },
        },
      });

      if (
        !enrolment ||
        (enrolment.status !== EnrolmentStatus.ACTIVE &&
          enrolment.status !== EnrolmentStatus.COMPLETED)
      ) {
        throw new ForbiddenException({
          code: 'ENROLMENT_REQUIRED',
          message:
            'You must be enrolled in this course to access lesson materials',
        });
      }
    }

    const items = await Promise.all(
      lesson.materials.map(async (m) => {
        let downloadUrl = m.fileUrl;
        if (this.s3Service.isConfigured()) {
          downloadUrl = await this.s3Service.getDownloadPresignedUrl(
            m.fileKey,
            m.fileName,
          );
        }

        return {
          id: m.id,
          title: m.title,
          fileName: m.fileName,
          mimeType: m.mimeType,
          fileSize: m.fileSize,
          viewUrl: m.fileUrl,
          downloadUrl,
          createdAt: m.createdAt,
        };
      }),
    );

    return {
      lessonId: lesson.id,
      materials: items,
    };
  }
}
