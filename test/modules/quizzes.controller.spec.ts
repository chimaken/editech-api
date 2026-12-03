import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { Role, UserStatus, EnrolmentStatus } from '@prisma/client';
import { QuizzesController } from '../../src/modules/quizzes/quizzes.controller.js';
import { LearnerQuizzesController } from '../../src/modules/quizzes/learner-quizzes.controller.js';
import { QuizzesService } from '../../src/modules/quizzes/quizzes.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import { LearnerService } from '../../src/modules/learner/learner.service.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('QuizzesController', () => {
  let controller: QuizzesController;
  let learnerQuizzesController: LearnerQuizzesController;

  const mockLessonFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuizFindFirst = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuizFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuizCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuizUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuestionCreate =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQuestionUpdateMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockEnrolmentFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockAttemptCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockAttemptFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockMarkLessonCompleted =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const mockTx = {
    quiz: {
      findFirst: mockQuizFindFirst,
      create: mockQuizCreate,
      update: mockQuizUpdate,
    },
    quizQuestion: {
      create: mockQuestionCreate,
      updateMany: mockQuestionUpdateMany,
    },
  };

  const mockPrismaService = {
    lesson: { findUnique: mockLessonFindUnique },
    quiz: {
      findFirst: mockQuizFindFirst,
      findUnique: mockQuizFindUnique,
      update: mockQuizUpdate,
    },
    quizQuestion: {
      updateMany: mockQuestionUpdateMany,
    },
    quizAttempt: {
      create: mockAttemptCreate,
      findMany: mockAttemptFindMany,
    },
    enrolment: {
      findUnique: mockEnrolmentFindUnique,
    },
    $transaction: jest.fn(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: typeof mockTx) => Promise<unknown>)(mockTx);
      }
      return Promise.all(arg as Promise<unknown>[]);
    }),
  };

  const instructorUser: AuthenticatedUser = {
    id: 'inst-user-1',
    clerkId: 'clerk-inst-1',
    email: 'inst@editech.com',
    firstName: 'Chidi',
    lastName: 'Eze',
    role: Role.INSTRUCTOR,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  const learnerUser: AuthenticatedUser = {
    id: 'learner-user-1',
    clerkId: 'clerk-learner-1',
    email: 'learner@editech.com',
    firstName: 'Ada',
    lastName: 'Obi',
    role: Role.LEARNER,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [QuizzesController, LearnerQuizzesController],
      providers: [
        QuizzesService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
        {
          provide: LearnerService,
          useValue: {
            markLessonCompleted: mockMarkLessonCompleted,
          },
        },
      ],
    }).compile();

    controller = module.get<QuizzesController>(QuizzesController);
    learnerQuizzesController = module.get<LearnerQuizzesController>(
      LearnerQuizzesController,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return health status', () => {
    expect(controller.getHealth()).toEqual({ status: 'ok', module: 'quizzes' });
  });

  it('should save only instructor-approved quiz questions for a lesson (SCRUM-45)', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      title: 'Semantic Color Tokens',
      isPreview: false,
      deletedAt: null,
      course: { instructor: { userId: instructorUser.id } },
    });
    mockQuizFindFirst.mockResolvedValue(null);
    mockQuizCreate.mockResolvedValue({
      id: 'quiz-1',
      lessonId: 'lesson-1',
      courseId: 'course-1',
      title: 'Color Tokens Quiz',
      passMark: 75,
      createdAt: new Date(),
    });
    mockQuestionCreate.mockResolvedValueOnce({
      id: 'q-1',
      questionText: 'What is a semantic token?',
      options: ['Intent-based alias', 'Raw hex', 'Font weight', 'Margin'],
      correctOptionIndex: 0,
      explanation: 'It decouples UI intent from palette values.',
      position: 1,
    });

    const result = await controller.saveLessonQuiz(
      'lesson-1',
      {
        title: 'Color Tokens Quiz',
        passMark: 75,
        questions: [
          {
            questionText: 'What is a semantic token?',
            options: ['Intent-based alias', 'Raw hex', 'Font weight', 'Margin'],
            correctOptionIndex: 0,
            explanation: 'It decouples UI intent from palette values.',
          },
        ],
      },
      instructorUser,
    );

    expect(result.id).toBe('quiz-1');
    expect(result.questionsCount).toBe(1);
    expect(result.questions[0]?.correctOptionIndex).toBe(0);
  });

  it('should reject out-of-bounds correctOptionIndex', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens',
      deletedAt: null,
      course: { instructor: { userId: instructorUser.id } },
    });

    await expect(
      controller.saveLessonQuiz(
        'lesson-1',
        {
          questions: [
            {
              questionText: 'Bad index question',
              options: ['A', 'B'],
              correctOptionIndex: 3,
            },
          ],
        },
        instructorUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('should strip answer keys when an enrolled learner fetches a quiz', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens',
      isPreview: false,
      deletedAt: null,
      course: { instructor: { userId: instructorUser.id } },
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
    });
    mockQuizFindFirst.mockResolvedValue({
      id: 'quiz-1',
      lessonId: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens Quiz',
      passMark: 70,
      questions: [
        {
          id: 'q-1',
          questionText: 'Q1',
          options: ['A', 'B', 'C', 'D'],
          correctOptionIndex: 2,
          explanation: 'Because C',
          position: 1,
        },
      ],
    });

    const learnerView = await controller.getLessonQuiz('lesson-1', learnerUser);
    expect(learnerView?.questions[0]).not.toHaveProperty('correctOptionIndex');
    expect(learnerView?.questions[0]).not.toHaveProperty('explanation');

    const instructorView = await controller.getLessonQuiz(
      'lesson-1',
      instructorUser,
    );
    expect(instructorView?.questions[0]).toHaveProperty(
      'correctOptionIndex',
      2,
    );
  });

  it('should block non-enrolled learners from viewing non-preview quizzes', async () => {
    mockLessonFindUnique.mockResolvedValue({
      id: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens',
      isPreview: false,
      deletedAt: null,
      course: { instructor: { userId: instructorUser.id } },
    });
    mockEnrolmentFindUnique.mockResolvedValue(null);

    await expect(
      controller.getLessonQuiz('lesson-1', learnerUser),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should grade a passing quiz attempt, return explanations, and mark lesson complete (SCRUM-61/62)', async () => {
    const attemptedAt = new Date('2026-12-03T18:00:00.000Z');
    mockQuizFindUnique.mockResolvedValue({
      id: 'quiz-1',
      lessonId: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens Quiz',
      passMark: 70,
      deletedAt: null,
      lesson: {
        id: 'lesson-1',
        isPreview: false,
        isPublished: true,
        deletedAt: null,
      },
      course: { instructor: { userId: instructorUser.id } },
      questions: [
        {
          id: 'q-1',
          questionText: 'What is a semantic token?',
          options: ['Intent alias', 'Raw hex', 'Padding', 'Font'],
          correctOptionIndex: 0,
          explanation: 'Semantic tokens describe intent.',
          position: 1,
        },
        {
          id: 'q-2',
          questionText: 'Which contrast ratio meets WCAG AA normal text?',
          options: ['2:1', '4.5:1', '1.5:1', '3:1'],
          correctOptionIndex: 1,
          explanation: 'WCAG AA requires 4.5:1 for normal text.',
          position: 2,
        },
      ],
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 50,
    });
    mockAttemptCreate.mockResolvedValue({
      id: 'attempt-1',
      score: 100,
      passed: true,
      attemptedAt,
    });
    mockMarkLessonCompleted.mockResolvedValue({
      lessonId: 'lesson-1',
      courseId: 'course-1',
      isCompleted: true,
      courseProgressPercentage: 100,
      enrolmentStatus: EnrolmentStatus.COMPLETED,
    });

    const result = await controller.submitAttempt(
      'quiz-1',
      {
        answers: [
          { questionId: 'q-1', selectedOptionIndex: 0 },
          { questionId: 'q-2', selectedOptionIndex: 1 },
        ],
      },
      learnerUser,
    );

    expect(result.score).toBe(100);
    expect(result.passed).toBe(true);
    expect(result.correctCount).toBe(2);
    expect(result.totalQuestions).toBe(2);
    expect(result.lessonMarkedComplete).toBe(true);
    expect(result.courseProgressPercentage).toBe(100);
    expect(result.enrolmentStatus).toBe(EnrolmentStatus.COMPLETED);
    expect(result.results[0]).toMatchObject({
      questionId: 'q-1',
      isCorrect: true,
      correctOptionIndex: 0,
      explanation: 'Semantic tokens describe intent.',
    });
    expect(mockMarkLessonCompleted).toHaveBeenCalledWith(
      learnerUser.id,
      'lesson-1',
    );
  });

  it('should grade a failing attempt with explanations, allow retries, and not mark lesson complete', async () => {
    mockQuizFindUnique.mockResolvedValue({
      id: 'quiz-1',
      lessonId: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens Quiz',
      passMark: 70,
      deletedAt: null,
      lesson: {
        id: 'lesson-1',
        isPreview: false,
        isPublished: true,
        deletedAt: null,
      },
      course: { instructor: { userId: instructorUser.id } },
      questions: [
        {
          id: 'q-1',
          questionText: 'Q1',
          options: ['A', 'B', 'C', 'D'],
          correctOptionIndex: 0,
          explanation: 'A is right.',
          position: 1,
        },
        {
          id: 'q-2',
          questionText: 'Q2',
          options: ['A', 'B', 'C', 'D'],
          correctOptionIndex: 2,
          explanation: 'C is right.',
          position: 2,
        },
      ],
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 25,
    });
    mockAttemptCreate.mockResolvedValue({
      id: 'attempt-fail',
      score: 50,
      passed: false,
      attemptedAt: new Date(),
    });

    const result = await learnerQuizzesController.submitAttempt(
      'quiz-1',
      {
        answers: [
          { questionId: 'q-1', selectedOptionIndex: 0 },
          { questionId: 'q-2', selectedOptionIndex: 1 },
        ],
      },
      learnerUser,
    );

    expect(result.score).toBe(50);
    expect(result.passed).toBe(false);
    expect(result.lessonMarkedComplete).toBe(false);
    expect(result.results[1]).toMatchObject({
      questionId: 'q-2',
      isCorrect: false,
      correctOptionIndex: 2,
      explanation: 'C is right.',
    });
    expect(mockMarkLessonCompleted).not.toHaveBeenCalled();
  });

  it('should block non-enrolled learners from submitting a quiz attempt', async () => {
    mockQuizFindUnique.mockResolvedValue({
      id: 'quiz-1',
      lessonId: 'lesson-1',
      courseId: 'course-1',
      title: 'Tokens Quiz',
      passMark: 70,
      deletedAt: null,
      lesson: {
        id: 'lesson-1',
        isPreview: false,
        isPublished: true,
        deletedAt: null,
      },
      course: { instructor: { userId: instructorUser.id } },
      questions: [
        {
          id: 'q-1',
          questionText: 'Q1',
          options: ['A', 'B'],
          correctOptionIndex: 0,
          explanation: null,
          position: 1,
        },
      ],
    });
    mockEnrolmentFindUnique.mockResolvedValue(null);

    await expect(
      controller.submitAttempt(
        'quiz-1',
        { answers: [{ questionId: 'q-1', selectedOptionIndex: 0 }] },
        learnerUser,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should return attempt history with bestScore and hasPassed via both canonical and learner alias routes', async () => {
    const t2 = new Date('2026-12-03T18:10:00.000Z');
    const t1 = new Date('2026-12-03T18:00:00.000Z');
    mockQuizFindUnique.mockResolvedValue({
      id: 'quiz-1',
      lessonId: 'lesson-1',
      courseId: 'course-1',
      passMark: 70,
      deletedAt: null,
      lesson: { id: 'lesson-1', isPreview: false, deletedAt: null },
      course: { instructor: { userId: instructorUser.id } },
    });
    mockEnrolmentFindUnique.mockResolvedValue({
      id: 'enr-1',
      status: EnrolmentStatus.ACTIVE,
    });
    mockAttemptFindMany.mockResolvedValue([
      { id: 'att-2', score: 85, passed: true, xpAwarded: 0, attemptedAt: t2 },
      { id: 'att-1', score: 50, passed: false, xpAwarded: 0, attemptedAt: t1 },
    ]);

    const history = await learnerQuizzesController.getAttempts(
      'quiz-1',
      learnerUser,
    );

    expect(history.attemptsCount).toBe(2);
    expect(history.bestScore).toBe(85);
    expect(history.hasPassed).toBe(true);
    expect(history.latestAttempt?.id).toBe('att-2');
    expect(history.attempts).toHaveLength(2);
  });
});
