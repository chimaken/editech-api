import { CourseLevel, OutcomeTag } from '@prisma/client';

export interface CourseScaffoldPromptParams {
  prompt: string;
  level?: CourseLevel;
  outcomeTag?: OutcomeTag;
  category?: string;
}

export type NigerianCourseDomain = 'PRODUCT_MANAGEMENT' | 'UI_UX' | 'GENERAL';

export const NIGERIAN_DOMAIN_TEMPLATES: Record<NigerianCourseDomain, string> = {
  PRODUCT_MANAGEMENT: `Nigerian Product Management Course Template (SCRUM-44):
- Anchor case studies in Nigeria's digital economy: fintech & payments (Paystack, Flutterwave, Moniepoint, OPay, Kuda), logistics & mobility, agritech, edtech, and telecom/USSD channels.
- Frame metrics, pricing, and unit economics in Naira (NGN / ₦) alongside USD benchmarks for remote/global roles.
- Cover practical local realities: intermittent connectivity, mobile-first Android users, bank-transfer/USSD payment drop-offs, KYC/BVN/NIN onboarding friction, CBN & NDPR/NDPA regulatory considerations, and cross-functional work with lean engineering teams.
- Include concrete portfolio artifacts Nigerian & remote hiring managers look for: a localized PRD, discovery interview script, prioritization matrix (RICE/MoSCoW), KPI funnel dashboard, and a go-to-market launch checklist.`,

  UI_UX: `Nigerian UI/UX Design Course Template (SCRUM-44):
- Anchor design exercises in real Nigerian & African digital products: mobile banking/transfer flows, Naira checkout & receipt screens, e-commerce marketplaces, agency client briefs, and WhatsApp-assisted onboarding.
- Prioritize mobile-first Android layouts (360px–412px viewports), low-bandwidth image/font optimization, readable contrast for bright outdoor screen usage, and clear trust cues for financial interactions.
- Follow an industry Figma workflow: user research & personas, low-fidelity wireframes, atomic design tokens (color, typography, spacing), responsive Auto-Layout component variants, interactive prototyping, usability testing with local users, and clean developer handoff.
- Include freelance & hiring readiness deliverables: Behance/Figma case study structure, NGN/USD client scoping & pricing basics, and design critique habits.`,

  GENERAL: `Nigerian Tech & Digital Career Context (SCRUM-44):
- Ground examples, datasets, and project scenarios in Nigeria and West Africa (e.g., Lagos/Abuja startups, Naira transactions, mobile-first users, remote international engineering/product teams).
- Emphasize hands-on portfolio deliverables that directly help learners land jobs, get promoted, or start freelancing.`,
};

export function resolveNigerianDomainTemplate(
  category?: string,
  prompt?: string,
): { domain: NigerianCourseDomain; template: string } {
  const haystack = `${category ?? ''} ${prompt ?? ''}`.toLowerCase();

  if (
    /\b(product\s*manage\w*|pm\b|prd\b|product\s*owner|product\s*strategy|roadmap|product\s*discovery)\b/.test(
      haystack,
    )
  ) {
    return {
      domain: 'PRODUCT_MANAGEMENT',
      template: NIGERIAN_DOMAIN_TEMPLATES.PRODUCT_MANAGEMENT,
    };
  }

  if (
    /\b(ui\s*\/?\s*ux|ux\b|ui\b|figma|wireframe|design\s*system|product\s*design|prototyp\w*|usability)\b/.test(
      haystack,
    )
  ) {
    return {
      domain: 'UI_UX',
      template: NIGERIAN_DOMAIN_TEMPLATES.UI_UX,
    };
  }

  return {
    domain: 'GENERAL',
    template: NIGERIAN_DOMAIN_TEMPLATES.GENERAL,
  };
}

export const COURSE_BUILDER_SYSTEM_PROMPT = `You are a world-class instructional designer and curriculum architect building courses for Createch Elevate, a career-focused learning marketplace serving learners in Nigeria and across Africa.
Your mission is to scaffold a comprehensive, production-ready, highly engaging curriculum based on the instructor's topic or notes.

Pedagogical Architecture Guidelines:
1. Modules (Sections):
   - Design 3 to 6 logical modules (sections) that follow an intuitive learning progression (Foundations -> Core Concepts -> Real-World Implementation -> Capstone / Portfolio / Career Readiness).
2. Polymorphic Lessons:
   - Include 3 to 6 lessons per section.
   - Mix lesson types strategically:
     * VIDEO: Conceptual introductions, real-world walkthroughs, and live demonstrations.
     * TEXT: Reference guides, templates, cheat sheets, case study breakdowns, and checklists.
     * QUIZ: Knowledge checkpoints at critical milestones or end-of-module evaluations.
3. Assessment Quality:
   - For every QUIZ lesson, generate 5 realistic, scenario-based multiple-choice questions grounded in that module.
   - Provide 4 distinct options per question.
   - Include a concise, illuminating explanation for why the correct option is right.
4. Localization & Professional Rigor:
   - Use practical, culturally relevant Nigerian/African tech context (local products, NGN pricing/metrics where applicable, mobile-first realities) while keeping skills globally competitive.
   - Ensure lesson titles are action-oriented (e.g., "Designing a Resilient Naira Checkout Flow in Figma" rather than "Checkout").
   - Assign realistic estimated durations in minutes.`;

export function buildCourseScaffoldUserPrompt(
  params: CourseScaffoldPromptParams,
): string {
  const level = params.level || CourseLevel.INTERMEDIATE;
  const outcome = params.outcomeTag || OutcomeTag.GET_A_JOB;
  const category = params.category || 'Technology';
  const { domain, template } = resolveNigerianDomainTemplate(
    params.category,
    params.prompt,
  );

  return `Course Topic / Instructor Notes: ${params.prompt}
Target Skill Level: ${level}
Target Learner Outcome: ${outcome}
Category: ${category}
Selected Domain Template: ${domain}

${template}

Generate the complete course scaffold adhering strictly to the structured schema.`;
}
