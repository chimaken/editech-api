import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { Role, UserStatus, EnrolmentStatus } from '@prisma/client';
import { QuizzesController } from '../../src/modules/quizzes/quizzes.controller.js';
import { QuizzesService } from '../../src/modules/quizzes/quizzes.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('QuizzesController', () => {
  let controller: QuizzesController;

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
      controllers: [QuizzesController],
      providers: [
        QuizzesService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
      ],
    }).compile();

    controller = module.get<QuizzesController>(QuizzesController);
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
});
