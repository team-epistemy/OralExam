import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import QuestionSourceLine from './QuestionSourceLine';
import { formatQuestionSources } from '../questionSources';
import type { QuestionSource } from '../api/exam';

const ppt: QuestionSource = { file_name: 'Lecture3.pptx', material_version_id: 'mv1', source_type: 'pptx', locator: 'Slide 12' };
const pdf: QuestionSource = { file_name: 'Reading.pdf', material_version_id: 'mv2', source_type: 'pdf', locator: 'Pages 4–5' };
const fileOnly: QuestionSource = { file_name: 'Notes.docx', material_version_id: 'mv3', source_type: 'docx', locator: null };

describe('formatQuestionSources', () => {
  it('joins file name and locator, and lists multiple files', () => {
    expect(formatQuestionSources([ppt])).toBe('Lecture3.pptx · Slide 12');
    expect(formatQuestionSources([pdf, fileOnly])).toBe('Reading.pdf · Pages 4–5; Notes.docx');
  });

  it('never invents a page when the locator is unknown', () => {
    expect(formatQuestionSources([fileOnly])).toBe('Notes.docx');
  });

  it('is empty for missing/blank sources', () => {
    expect(formatQuestionSources(undefined)).toBe('');
    expect(formatQuestionSources([])).toBe('');
    expect(formatQuestionSources([{ ...ppt, file_name: '' }])).toBe('');
  });
});

describe('QuestionSourceLine', () => {
  it('renders the muted source line', () => {
    render(<QuestionSourceLine sources={[ppt]} />);
    const line = screen.getByTestId('question-source');
    expect(line).toHaveTextContent('Lecture3.pptx · Slide 12');
    expect(line).toHaveClass('text-muted');
  });

  it('renders nothing when there is no source (old questions)', () => {
    const { container } = render(<QuestionSourceLine sources={[]} />);
    expect(container).toBeEmptyDOMElement();
    render(<QuestionSourceLine />);
    expect(screen.queryByTestId('question-source')).toBeNull();
  });
});
