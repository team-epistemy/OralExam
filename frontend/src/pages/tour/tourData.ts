// Scripted sample data for the Epistemy product tour (UGBA 103 Finance). All illustrative
// — the tour is a self-contained animation, no backend.

export const SCHEDULE: { week: string; topic: string }[] = [
  { week: 'Week 1', topic: 'Time Value of Money' },
  { week: 'Week 2', topic: 'Interest Rates & Discounting' },
  { week: 'Week 3', topic: 'Bond Pricing' },
  { week: 'Week 4', topic: 'Stock Valuation' },
  { week: 'Week 5', topic: 'Diversification & CAPM' },
  { week: 'Week 6', topic: 'Taxes & Capital Structure' },
];

// Concept-graph nodes positioned in a 480×280 viewBox; edges are prerequisite links.
export const CONCEPTS: { id: string; label: string; x: number; y: number }[] = [
  { id: 'ir', label: 'Interest Rates', x: 70, y: 150 },
  { id: 'tvm', label: 'Time Value of Money', x: 80, y: 60 },
  { id: 'disc', label: 'Discounting', x: 210, y: 55 },
  { id: 'bonds', label: 'Bond Pricing', x: 210, y: 150 },
  { id: 'ddm', label: 'Dividend Discount', x: 350, y: 55 },
  { id: 'stocks', label: 'Stock Valuation', x: 350, y: 140 },
  { id: 'capm', label: 'CAPM', x: 350, y: 225 },
  { id: 'beta', label: 'Beta & Risk', x: 210, y: 230 },
];
export const EDGES: { from: string; to: string }[] = [
  { from: 'ir', to: 'tvm' }, { from: 'tvm', to: 'disc' }, { from: 'disc', to: 'bonds' },
  { from: 'ir', to: 'bonds' }, { from: 'disc', to: 'ddm' }, { from: 'ddm', to: 'stocks' },
  { from: 'beta', to: 'capm' }, { from: 'capm', to: 'stocks' },
];

export interface TourQuestion { id: string; topic: string; text: string; source: string; }
export const QUESTIONS: TourQuestion[] = [
  { id: 'q1', topic: 'Time Value of Money', text: 'Explain why a dollar today is worth more than a dollar next year.', source: 'Lecture 1, slide 12' },
  { id: 'q2', topic: 'Bond Pricing', text: 'How does a rise in interest rates affect the price of an existing bond?', source: 'Notes §3.2' },
  { id: 'q3', topic: 'Bond Pricing', text: 'Define yield to maturity.', source: 'Notes §3.4' },
  { id: 'q4', topic: 'Diversification & CAPM', text: 'What does beta measure in the CAPM?', source: 'Lecture 5, slide 7' },
  { id: 'q5', topic: 'Diversification & CAPM', text: 'Distinguish systematic from unsystematic risk.', source: 'Lecture 5, slide 10' },
];

// Student practice-test exchange (Act 3), incl. a clarifying question.
export interface TourTurn { speaker: 'examiner' | 'student'; text: string; kind?: 'clarify' | 'rephrase'; }
export const STUDENT_EXAM: TourTurn[] = [
  { speaker: 'examiner', text: 'Explain why a dollar today is worth more than a dollar next year.' },
  { speaker: 'student', text: 'Because you could invest it and earn interest, so a dollar today grows — and inflation erodes future dollars.' },
  { speaker: 'examiner', text: 'How does a rise in interest rates affect the price of an existing bond?' },
  { speaker: 'student', text: 'Could you clarify — do you mean a fixed-coupon bond?', kind: 'clarify' },
  { speaker: 'examiner', text: 'Yes, a fixed-coupon bond already issued.', kind: 'rephrase' },
  { speaker: 'student', text: 'Then its price falls — the fixed coupons are discounted at the new higher rate, so the present value drops.' },
];
export const STUDENT_SCORE = {
  overall: 82,
  topics: [
    { topic: 'Time Value of Money', band: 'strong' as const },
    { topic: 'Bond Pricing', band: 'developing' as const },
  ],
};

// Class performance (Act 4): per-topic mastery 0..1.
export const CLASS_PERF: { topic: string; mastery: number }[] = [
  { topic: 'Time Value of Money', mastery: 0.88 },
  { topic: 'Interest Rates & Discounting', mastery: 0.79 },
  { topic: 'Bond Pricing', mastery: 0.64 },
  { topic: 'Stock Valuation', mastery: 0.71 },
  { topic: 'Diversification & CAPM', mastery: 0.41 },
  { topic: 'Taxes & Capital Structure', mastery: 0.58 },
];
export const WEAK_TOPIC = 'Diversification & CAPM';
export const SUBTOPICS: { label: string; mastery: number }[] = [
  { label: 'Beta (systematic risk)', mastery: 0.35 },
  { label: 'Systematic vs unsystematic risk', mastery: 0.29 },
  { label: 'Security market line', mastery: 0.44 },
  { label: 'Risk premium', mastery: 0.57 },
];
export const RECOMMENDATION = {
  headline: 'Students conflate systematic and unsystematic risk',
  detail:
    'Across 31 completed checks, the weakest sub-topic is "systematic vs unsystematic risk" (29% mastery). ' +
    'Transcripts show students describe beta correctly but then claim diversification removes all risk — ' +
    'missing that systematic risk is undiversifiable.',
  action: 'Suggested: a 10-minute re-teach on why beta captures only undiversifiable risk, with the SML as the anchor.',
  evidence: '"…if you diversify enough, the portfolio has basically no risk." — 7 students',
};
