import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Role, EnrolmentStatus, AiReviewStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { LearnerService } from '../learner/learner.service.js';
import { SaveLessonQuizDto } from './dto/save-quiz.dto.js';
import { SubmitQuizAttemptDto } from './dto/submit-quiz-attempt.dto.js';

@Injectable()
export class QuizzesService {
  private readonly logger = new Logger(QuizzesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly learnerService: LearnerService,
  ) {}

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

  /**
   * SCRUM-61 / SCRUM-62: Submit quiz answers, grade immediately with explanations,
   * allow unlimited retries, and mark the lesson complete when passed.
   */
  async submitAttempt(
    quizId: string,
    userId: string,
    role: Role,
    dto: SubmitQuizAttemptDto,
  ) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      include: {
        lesson: {
          select: {
            id: true,
            isPreview: true,
            isPublished: true,
            deletedAt: true,
          },
        },
        course: {
          include: {
            instructor: true,
          },
        },
        questions: {
          where: { deletedAt: null },
          orderBy: { position: 'asc' },
        },
      },
    });

    if (!quiz || quiz.deletedAt !== null || quiz.lesson.deletedAt !== null) {
      throw new NotFoundException({
        code: 'QUIZ_NOT_FOUND',
        message: `Quiz '${quizId}' not found`,
      });
    }

    if (quiz.questions.length === 0) {
      throw new BadRequestException({
        code: 'QUIZ_HAS_NO_QUESTIONS',
        message: 'This quiz has no active questions to grade.',
      });
    }

    const isOwnerOrAdmin =
      role === Role.ADMIN || quiz.course.instructor.userId === userId;

    const enrolment = await this.prisma.enrolment.findUnique({
      where: {
        learnerId_courseId: {
          learnerId: userId,
          courseId: quiz.courseId,
        },
      },
    });

    const hasActiveEnrolment =
      enrolment !== null &&
      (enrolment.status === EnrolmentStatus.ACTIVE ||
        enrolment.status === EnrolmentStatus.COMPLETED);

    if (!isOwnerOrAdmin && !quiz.lesson.isPreview && !hasActiveEnrolment) {
      throw new ForbiddenException({
        code: 'ENROLMENT_REQUIRED',
        message: 'You must be enrolled in this course to take this quiz',
      });
    }

    const answerMap = new Map<string, number>();
    for (const ans of dto.answers ?? []) {
      answerMap.set(ans.questionId, ans.selectedOptionIndex);
    }

    let correctCount = 0;
    const results = quiz.questions.map((q) => {
      const selectedOptionIndex = answerMap.has(q.id)
        ? (answerMap.get(q.id) ?? null)
        : null;
      const isCorrect =
        selectedOptionIndex !== null &&
        selectedOptionIndex === q.correctOptionIndex;

      if (isCorrect) {
        correctCount += 1;
      }

      return {
        questionId: q.id,
        questionText: q.questionText,
        selectedOptionIndex,
        correctOptionIndex: q.correctOptionIndex,
        isCorrect,
        explanation: q.explanation,
      };
    });

    const totalQuestions = quiz.questions.length;
    const score = Math.round((correctCount / totalQuestions) * 100);
    const passed = score >= quiz.passMark;

    const storedAnswers = results.map((r) => ({
      questionId: r.questionId,
      selectedOptionIndex: r.selectedOptionIndex,
      isCorrect: r.isCorrect,
    }));

    const attempt = await this.prisma.quizAttempt.create({
      data: {
        learnerId: userId,
        quizId: quiz.id,
        answers: storedAnswers,
        score,
        passed,
        xpAwarded: 0,
      },
    });

    let lessonMarkedComplete = false;
    let courseProgressPercentage = enrolment
      ? Math.round(Number(enrolment.progress))
      : 0;
    let enrolmentStatus: EnrolmentStatus | null = enrolment?.status ?? null;

    if (passed && hasActiveEnrolment && quiz.lesson.isPublished) {
      const completion = await this.learnerService.markLessonCompleted(
        userId,
        quiz.lessonId,
      );
      lessonMarkedComplete = completion.isCompleted;
      courseProgressPercentage = completion.courseProgressPercentage;
      enrolmentStatus = completion.enrolmentStatus;
    }

    this.logger.log(
      `Quiz ${quiz.id} attempt ${attempt.id} by user ${userId}: ${score}% (${correctCount}/${totalQuestions}, passed=${passed})`,
    );

    return {
      attemptId: attempt.id,
      quizId: quiz.id,
      lessonId: quiz.lessonId,
      score,
      passMark: quiz.passMark,
      passed,
      correctCount,
      totalQuestions,
      lessonMarkedComplete,
      courseProgressPercentage,
      enrolmentStatus,
      attemptedAt: attempt.attemptedAt,
      results,
    };
  }

  /**
   * SCRUM-61: Retrieve learner's past attempts and best score for a quiz.
   */
  async getAttempts(quizId: string, userId: string, role: Role) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      include: {
        lesson: { select: { id: true, isPreview: true, deletedAt: true } },
        course: { include: { instructor: true } },
      },
    });

    if (!quiz || quiz.deletedAt !== null || quiz.lesson.deletedAt !== null) {
      throw new NotFoundException({
        code: 'QUIZ_NOT_FOUND',
        message: `Quiz '${quizId}' not found`,
      });
    }

    const isOwnerOrAdmin =
      role === Role.ADMIN || quiz.course.instructor.userId === userId;

    if (!isOwnerOrAdmin && !quiz.lesson.isPreview) {
      const enrolment = await this.prisma.enrolment.findUnique({
        where: {
          learnerId_courseId: {
            learnerId: userId,
            courseId: quiz.courseId,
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
            'You must be enrolled in this course to view quiz attempt history',
        });
      }
    }

    const attempts = await this.prisma.quizAttempt.findMany({
      where: { learnerId: userId, quizId: quiz.id },
      orderBy: { attemptedAt: 'desc' },
      take: 20,
    });

    const scores = attempts
      .map((a) => a.score)
      .filter((s): s is number => typeof s === 'number');
    const bestScore = scores.length > 0 ? Math.max(...scores) : null;
    const hasPassed = attempts.some((a) => a.passed === true);

    const formatted = attempts.map((a) => ({
      id: a.id,
      score: a.score ?? 0,
      passed: a.passed ?? false,
      xpAwarded: a.xpAwarded,
      attemptedAt: a.attemptedAt,
    }));

    return {
      quizId: quiz.id,
      lessonId: quiz.lessonId,
      passMark: quiz.passMark,
      attemptsCount: formatted.length,
      bestScore,
      hasPassed,
      latestAttempt: formatted[0] ?? null,
      attempts: formatted,
    };
  }
}
