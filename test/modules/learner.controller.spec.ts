/* eslint-disable @typescript-eslint/unbound-method */
import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { Role, EnrolmentStatus, UserStatus } from '@prisma/client';
import { LearnerController } from '../../src/modules/learner/learner.controller.js';
import { LearnerService } from '../../src/modules/learner/learner.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('LearnerController', () => {
  let controller: LearnerController;
  let service: LearnerService;

  const mockUser: AuthenticatedUser = {
    id: 'user-uuid-123',
    clerkId: 'user_clerk_123',
    email: 'learner@editech.com',
    firstName: 'Tunde',
    lastName: 'Ade',
    role: Role.LEARNER,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  const mockEnrolmentResponse = {
    message: 'Enrolled successfully',
    enrolment: {
      id: 'enrolment-uuid-1',
      courseId: 'course-uuid-1',
      status: EnrolmentStatus.ACTIVE,
      progress: 0,
      progressPercentage: 0,
      enrolledAt: new Date(),
      completedAt: null,
      course: {
        id: 'course-uuid-1',
        title: 'UI/UX Design Systems',
        slug: 'ui-ux-design-systems',
        thumbnailUrl: '/learner/course-uiux.jpg',
        totalLessons: 10,
        totalDuration: 5200,
      },
    },
  };

  const mockLearnerService = {
    getHealth: jest.fn(() => ({ status: 'ok', module: 'learner' })),
    getEnrolments: jest.fn(async () => [
      {
        id: 'enrolment-uuid-1',
        courseId: 'course-uuid-1',
        status: EnrolmentStatus.ACTIVE,
        progress: 0,
        progressPercentage: 0,
        enrolledAt: new Date(),
        completedAt: null,
        course: {
          id: 'course-uuid-1',
          title: 'UI/UX Design Systems',
          slug: 'ui-ux-design-systems',
          description: 'Figma design systems',
          thumbnailUrl: '/learner/course-uiux.jpg',
          category: 'UI/UX Design',
          level: 'BEGINNER',
          totalLessons: 10,
          totalDuration: 5200,
          averageRating: 4.8,
          reviewCount: 40,
          instructorName: 'Chidi Eze',
          instructorAvatar: null,
        },
      },
    ]),
    getEnrolmentByCourse: jest.fn(async () => mockEnrolmentResponse.enrolment),
    enrollInCourse: jest.fn(async () => mockEnrolmentResponse),
    updateLessonProgress: jest.fn(async () => ({
      lessonId: 'lesson-1',
      watchTime: 540,
      isCompleted: true,
      courseProgressPercentage: 50,
      enrolmentStatus: EnrolmentStatus.ACTIVE,
    })),
    markLessonCompleted: jest.fn(async () => ({
      lessonId: 'lesson-1',
      courseId: 'course-uuid-1',
      isCompleted: true,
      completedAt: new Date(),
      completedLessons: 1,
      totalLessons: 2,
      courseProgress: 50,
      courseProgressPercentage: 50,
      enrolmentStatus: EnrolmentStatus.ACTIVE,
    })),
    getLessonMaterials: jest.fn(async () => ({
      lessonId: 'lesson-1',
      materials: [
        {
          id: 'mat-1',
          title: 'Lesson Slides',
          fileName: 'slides.pdf',
          mimeType: 'application/pdf',
          fileSize: 2048,
          viewUrl: 'https://pub.r2.dev/slides.pdf',
          downloadUrl: 'https://pub.r2.dev/slides.pdf',
        },
      ],
    })),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [LearnerController],
      providers: [
        {
          provide: LearnerService,
          useValue: mockLearnerService,
        },
        {
          provide: PrismaService,
          useValue: {},
        },
      ],
    }).compile();

    controller = module.get<LearnerController>(LearnerController);
    service = module.get<LearnerService>(LearnerService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return health status', () => {
    expect(controller.getHealth()).toEqual({ status: 'ok', module: 'learner' });
  });

  it('should get all enrolments for authenticated learner', async () => {
    const result = await controller.getEnrolments(mockUser);
    expect(service.getEnrolments).toHaveBeenCalledWith(mockUser.id);
    expect(result).toHaveLength(1);
    expect(result[0].course.slug).toBe('ui-ux-design-systems');
  });

  it('should get single course enrolment status', async () => {
    const result = await controller.getEnrolmentByCourse(
      'ui-ux-design-systems',
      mockUser,
    );
    expect(service.getEnrolmentByCourse).toHaveBeenCalledWith(
      mockUser.id,
      'ui-ux-design-systems',
    );
    expect(result?.courseId).toBe('course-uuid-1');
  });

  it('should enroll in course via URL parameter', async () => {
    const result = await controller.enrollInCourseByParam(
      'ui-ux-design-systems',
      mockUser,
    );
    expect(service.enrollInCourse).toHaveBeenCalledWith(
      mockUser.id,
      'ui-ux-design-systems',
      mockUser.role,
    );
    expect(result.message).toBe('Enrolled successfully');
  });

  it('should enroll in course via body payload', async () => {
    const result = await controller.enrollInCourseByBody(
      { courseId: 'ui-ux-design-systems' },
      mockUser,
    );
    expect(service.enrollInCourse).toHaveBeenCalledWith(
      mockUser.id,
      'ui-ux-design-systems',
      mockUser.role,
    );
    expect(result.message).toBe('Enrolled successfully');
  });

  it('should return supporting materials for a lesson (SCRUM-36)', async () => {
    const result = await controller.getLessonMaterials('lesson-1', mockUser);
    expect(service.getLessonMaterials).toHaveBeenCalledWith(
      mockUser.id,
      mockUser.role,
      'lesson-1',
    );
    expect(result.materials).toHaveLength(1);
    expect(result.materials[0]?.fileName).toBe('slides.pdf');
  });

  it('should update lesson watch-time progress heartbeat (SCRUM-63/64)', async () => {
    const result = await controller.updateLessonProgress(
      'lesson-1',
      { watchTime: 540 },
      mockUser,
    );
    expect(service.updateLessonProgress).toHaveBeenCalledWith(
      mockUser.id,
      'lesson-1',
      540,
    );
    expect(result.isCompleted).toBe(true);
    expect(result.courseProgressPercentage).toBe(50);
  });

  it('should mark a lesson complete (SCRUM-63/64)', async () => {
    const result = await controller.completeLesson('lesson-1', mockUser);
    expect(service.markLessonCompleted).toHaveBeenCalledWith(
      mockUser.id,
      'lesson-1',
    );
    expect(result.isCompleted).toBe(true);
    expect(result.courseProgressPercentage).toBe(50);
  });
});
