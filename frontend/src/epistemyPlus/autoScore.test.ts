import { describe, it, expect } from 'vitest';
import { scoreQuestion, scoreExam, scoreCohort, band } from './autoScore';
import { SAMPLE_EXAMS } from './sampleExam';

const QA = {
  question: 'Mechanism?',
  answer: 'Warfarin inhibits vitamin K epoxide reductase and lowers clotting factors.',
  criteria: [
    { id: 'a', label: 'enzyme', keywords: ['epoxide reductase'] },
    { id: 'b', label: 'factors', keywords: ['clotting factor'] },
    { id: 'c', label: 'missed', keywords: ['bleeding'] },
  ],
};

describe('auto rubric scorer', () => {
  it('marks a criterion met iff a keyword appears, and grounds the quote in the answer', () => {
    const sq = scoreQuestion(QA);
    expect(sq.score).toBe(2);
    expect(sq.max).toBe(3);
    const a = sq.criteria.find((c) => c.id === 'a')!;
    expect(a.met).toBe(true);
    expect(a.quote).toBe(QA.answer);          // grounded in the student's own words
    expect(sq.criteria.find((c) => c.id === 'c')!.met).toBe(false);
    expect(sq.criteria.find((c) => c.id === 'c')!.quote).toBeNull();
  });

  it('is case-insensitive', () => {
    const sq = scoreQuestion({ ...QA, answer: 'EPOXIDE REDUCTASE and CLOTTING FACTOR' });
    expect(sq.score).toBe(2);
  });

  it('percent reflects covered / total across questions', () => {
    const ada = scoreExam(SAMPLE_EXAMS[0]);   // strong answers
    const dara = scoreExam(SAMPLE_EXAMS[3]);  // weak answers
    expect(ada.percent).toBeGreaterThan(dara.percent);
    expect(ada.max).toBe(9);                  // 2 + 2 + 3 + 2 criteria across 4 questions
  });

  it('bands by percent', () => {
    expect(band(90)).toBe('strong');
    expect(band(65)).toBe('developing');
    expect(band(30)).toBe('needs work');
  });

  it('scores the whole cohort with an average', () => {
    const { results, average } = scoreCohort(SAMPLE_EXAMS);
    expect(results).toHaveLength(4);
    expect(average).toBeGreaterThan(0);
    expect(average).toBeLessThanOrEqual(100);
  });
});
