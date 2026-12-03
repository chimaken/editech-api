import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Role, EnrolmentStatus, AiReviewStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { SaveLessonQuizDto } from './dto/save-quiz.dto.js';

@Injectable()
export class QuizzesService {
  private readonly logger = new Logger(QuizzesService.name);

  constructor(private readonly prisma: PrismaService) {}

  getHealth() {
    return { status: 'ok', module: 'quizzes' };
  }

  private formatAiReview(
    status: AiReviewStatus = AiReviewStatus.NONE,
    reviewedAt: Date | null = null,
  ) {
    const isPendingAiReview = status === AiReviewStatus.PENDING_REVIEW;
    return {
      aiReviewStatus: status,
      isPendingAiReview,
      reviewLabel: isPendingAiReview ? 'AI-Generated — Pending Review' : null,
      aiReviewedAt: reviewedAt,
    };
  }

  /**
   * SCRUM-45 / SCRUM-47: Save instructor-approved quiz questions for a lesson.
   * Upserts the lesson's quiz and replaces active questions atomically.
   * Saving reviewed/edited questions automatically clears PENDING_REVIEW unless aiPendingReview=true.
   */
  async saveLessonQuiz(
    lessonId: string,
    userId: string,
    role: Role,
    dto: SaveLessonQuizDto,
  ) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        course: {
          include: {
            instructor: true,
          },
        },
      },
    });

    if (!lesson || lesson.deletedAt !== null) {
      throw new NotFoundException({
        code: 'LESSON_NOT_FOUND',
        message: `Lesson '${lessonId}' not found`,
      });
    }

    if (role !== Role.ADMIN && lesson.course.instructor.userId !== userId) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You do not have permission to manage quizzes for this lesson',
      });
    }

    for (const [idx, q] of dto.questions.entries()) {
      if (q.correctOptionIndex >= q.options.length) {
        throw new BadRequestException({
          code: 'INVALID_CORRECT_OPTION_INDEX',
          message: `Question #${idx + 1} has correctOptionIndex=${q.correctOptionIndex} out of bounds for ${q.options.length} options`,
        });
      }
    }

    const nextReviewStatus = dto.aiPendingReview
      ? AiReviewStatus.PENDING_REVIEW
      : AiReviewStatus.APPROVED;
    const nextReviewedAt = dto.aiPendingReview ? null : new Date();

    const saved = await this.prisma.$transaction(async (tx) => {
      let quiz = await tx.quiz.findFirst({
        where: { lessonId, deletedAt: null },
      });

      if (quiz) {
        quiz = await tx.quiz.update({
          where: { id: quiz.id },
          data: {
            title: dto.title ?? quiz.title ?? `${lesson.title} Quiz`,
            passMark: dto.passMark ?? quiz.passMark,
            aiReviewStatus: nextReviewStatus,
            aiReviewedAt: nextReviewedAt,
          },
        });

        await tx.quizQuestion.updateMany({
          where: { quizId: quiz.id, deletedAt: null },
          data: { deletedAt: new Date() },
        });
      } else {
        quiz = await tx.quiz.create({
          data: {
            lessonId: lesson.id,
            courseId: lesson.courseId,
            title: dto.title ?? `${lesson.title} Quiz`,
            passMark: dto.passMark ?? 70,
            aiReviewStatus: nextReviewStatus,
            aiReviewedAt: nextReviewedAt,
          },
        });
      }

      const createdQuestions = [];
      for (const [idx, q] of dto.questions.entries()) {
        const question = await tx.quizQuestion.create({
          data: {
            quizId: quiz.id,
            questionText: q.questionText.trim(),
            options: q.options,
            correctOptionIndex: q.correctOptionIndex,
            explanation: q.explanation?.trim() ?? null,
            position: q.position ?? idx + 1,
          },
        });
        createdQuestions.push(question);
      }

      return {
        id: quiz.id,
        lessonId: quiz.lessonId,
        courseId: quiz.courseId,
        title: quiz.title,
        passMark: quiz.passMark,
        createdAt: quiz.createdAt,
        ...this.formatAiReview(quiz.aiReviewStatus, quiz.aiReviewedAt),
        questionsCount: createdQuestions.length,
        questions: createdQuestions.map((q) => ({
          id: q.id,
          questionText: q.questionText,
          options: q.options,
          correctOptionIndex: q.correctOptionIndex,
          explanation: q.explanation,
          position: q.position,
        })),
      };
    });

    this.logger.log(
      `Saved quiz ${saved.id} with ${saved.questionsCount} approved questions for lesson ${lessonId}`,
    );

    return saved;
  }

  /**
   * Retrieve the quiz for a lesson.
   * Instructors (owners) and admins receive answer keys & explanations.
   * Enrolled learners receive questions without answer keys.
   */
  async getLessonQuiz(lessonId: string, userId: string, role: Role) {
    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        course: {
          include: {
            instructor: true,
          },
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
      role === Role.ADMIN || lesson.course.instructor.userId === userId;

    if (!isOwnerOrAdmin && !lesson.isPreview) {
      const enrolment = await this.prisma.enrolment.findUnique({
        where: {
          learnerId_courseId: {
            learnerId: userId,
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
          message: 'You must be enrolled in this course to view this quiz',
        });
      }
    }

    const quiz = await this.prisma.quiz.findFirst({
      where: { lessonId, deletedAt: null },
      include: {
        questions: {
          where: { deletedAt: null },
          orderBy: { position: 'asc' },
        },
      },
    });

    if (!quiz) {
      return null;
    }

    return {
      id: quiz.id,
      lessonId: quiz.lessonId,
      courseId: quiz.courseId,
      title: quiz.title,
      passMark: quiz.passMark,
      ...(isOwnerOrAdmin
        ? this.formatAiReview(quiz.aiReviewStatus, quiz.aiReviewedAt)
        : {}),
      questionsCount: quiz.questions.length,
      questions: quiz.questions.map((q) => ({
        id: q.id,
        questionText: q.questionText,
        options: q.options,
        position: q.position,
        ...(isOwnerOrAdmin
          ? {
              correctOptionIndex: q.correctOptionIndex,
              explanation: q.explanation,
            }
          : {}),
      })),
    };
  }

  /**
   * Soft-delete a quiz (course owner or admin only)
   */
  async deleteQuiz(quizId: string, userId: string, role: Role) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      include: {
        course: {
          include: {
            instructor: true,
          },
        },
      },
    });

    if (!quiz || quiz.deletedAt !== null) {
      throw new NotFoundException({
        code: 'QUIZ_NOT_FOUND',
        message: `Quiz '${quizId}' not found`,
      });
    }

    if (role !== Role.ADMIN && quiz.course.instructor.userId !== userId) {
      throw new ForbiddenException({
        code: 'NOT_COURSE_OWNER',
        message: 'You do not have permission to delete this quiz',
      });
    }

    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.quizQuestion.updateMany({
        where: { quizId: quiz.id, deletedAt: null },
        data: { deletedAt: now },
      }),
      this.prisma.quiz.update({
        where: { id: quiz.id },
        data: { deletedAt: now },
      }),
    ]);

    return { deleted: true, quizId: quiz.id };
  }
}
