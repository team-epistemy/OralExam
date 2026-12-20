import { FileText } from 'lucide-react';
import type { QuestionSource } from '../api/exam';
import { formatQuestionSources } from '../questionSources';

// Muted provenance line shown under a question prompt in PROFESSOR views only.
// Renders nothing when the question has no known source.
export default function QuestionSourceLine({ sources, className = '' }: { sources?: QuestionSource[] | null; className?: string }) {
  const label = formatQuestionSources(sources);
  if (!label) return null;
  return (
    <p className={`flex items-start gap-1 text-xs text-muted mt-1 ${className}`} data-testid="question-source" title={`Source: ${label}`}>
      <FileText className="w-3.5 h-3.5 mt-px flex-shrink-0" aria-hidden="true" />
      <span className="break-words"><span className="sr-only">Source: </span>{label}</span>
    </p>
  );
}
