// Causal branches (P-P-2.x): a prerequisite map on the Performance tab. The
// professor sees which earlier topic to review first and can check why. The links
// are suggested (not yet confirmed), so the whole view sits behind a feature flag
// — see config.CAUSAL_BRANCHES. All statistics come from the backend payload; this
// file only lays it out (layoutBranch) and presents it.
import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { layoutBranch, GRAPH } from '../lib/branchLayout';
import {
  getCourseBranches, levelOf, linkStyleOf, pathToReviewFirst, startingFocus, branchSentence,
  type CourseBranches, type BranchTopicStat,
} from '../api/performance';
import { createFlag } from '../api/flags';
import { isActAs } from '../lib/actAs';
import { useToast } from './Toast';

const CAPTION = 'Suggested topic map, not yet confirmed by you.';
const reduceMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ── Wrapper: fetch + flag mutation + states ─────────────────────────────────
export default function CausalBranches({
  courseId,
  renderTopicDetail,
}: {
  courseId: string;
  // Reused from the Performance tab: named-vs-mastered share, module trend, and
  // reasoning-error clusters for a topic. Kept as a render-prop so this view stays
  // decoupled from the heat-map's queries.
  renderTopicDetail?: (conceptId: string, label: string) => ReactNode;
}) {
  const toast = useToast();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['course-branches', courseId],
    queryFn: () => getCourseBranches(courseId),
    enabled: !!courseId,
  });
  const flag = useMutation({
    mutationFn: (t: BranchTopicStat) =>
      createFlag(courseId, { concept_id: t.concept_id, label: t.label, note: 'Flagged from causal branches' }),
    onSuccess: () => toast.success('Flagged to revisit'),
    onError: () => toast.error('Could not flag topic'),
  });

  if (isLoading)
    return <Shell><div className="p-8 text-sm text-gray-500">Loading causal branches…</div></Shell>;
  if (isError || !data)
    return (
      <Shell>
        <div className="p-8 text-sm text-gray-600 flex items-center gap-3">
          Could not load causal branches.
          <button className="btn-mini" onClick={() => refetch()}>Retry</button>
        </div>
      </Shell>
    );

  return (
    <CausalBranchesView
      data={data}
      canFlag={!isActAs(courseId)}
      onFlag={(t) => flag.mutate(t)}
      flagBusy={flag.isPending}
      renderTopicDetail={renderTopicDetail}
    />
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <section className="bg-white rounded-xl border border-gray-200 p-5">
      <h4 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1">Causal branches</h4>
      <p className="text-xs text-gray-500 mb-3">{CAPTION}</p>
      {children}
    </section>
  );
}

// ── Pure presentational view (no react-query — axe-gate renders this) ────────
export function CausalBranchesView({
  data,
  canFlag,
  onFlag,
  flagBusy,
  renderTopicDetail,
}: {
  data: CourseBranches;
  canFlag: boolean;
  onFlag?: (t: BranchTopicStat) => void;
  flagBusy?: boolean;
  renderTopicDetail?: (conceptId: string, label: string) => ReactNode;
}) {
  const topicById = useMemo(
    () => new Map(data.topics.map((t) => [t.concept_id, t])),
    [data.topics],
  );
  const labelOf = (id: string) => topicById.get(id)?.label ?? id;

  const [focus, setFocus] = useState<string | null>(() => startingFocus(data.topics));
  const [allMode, setAllMode] = useState(false);
  const [showDetail, setShowDetail] = useState(false);

  // Empty state: no topics at all (no completed tests).
  if (data.topics.length === 0)
    return (
      <Shell>
        <div className="text-sm text-gray-600">No completed tests yet, so there is nothing to map.</div>
      </Shell>
    );

  const focusTopic = focus ? topicById.get(focus) ?? null : null;
  const hasLinks = data.links.length > 0;

  return (
    <Shell>
      {!data.representative && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800 mb-3">
          Only {data.participants} student{data.participants === 1 ? '' : 's'} so far — fewer than the{' '}
          {data.min_participants} needed to read the class reliably. Read the branches as provisional.
        </div>
      )}

      <div className="flex flex-wrap gap-5 items-start">
        <div className="flex-[999_1_560px] min-w-0">
          {!hasLinks ? (
            <div className="text-sm text-gray-600 mb-3">
              No prerequisite links in this course yet — showing the topic index only.
            </div>
          ) : allMode || !focusTopic ? (
            <ShowAllTopics data={data} onPick={(id) => { setFocus(id); setAllMode(false); }} />
          ) : (
            <Graph data={data} focus={focusTopic} onPick={setFocus} />
          )}

          <CourseIndex
            data={data}
            focus={focusTopic}
            allMode={allMode || !focusTopic || !hasLinks}
            onPick={(id) => { setFocus(id); setAllMode(false); }}
          />

          {hasLinks && (
            <div className="flex items-center justify-between gap-4 mt-3 text-[13px] text-[#5F5E58]">
              <span className="flex items-center gap-2" style={{ visibility: allMode ? 'hidden' : 'visible' }}>
                <span className="inline-block" style={{ width: 24, height: 4, borderRadius: 2, background: '#1B1B1F' }} />
                Weak on both topics
              </span>
              <button
                className="btn-mini"
                aria-pressed={allMode}
                onClick={() => setAllMode((v) => !v)}
              >
                {allMode ? 'Back to branches' : 'Show all topics'}
              </button>
            </div>
          )}
        </div>

        <SidePanel
          data={data}
          focus={focusTopic}
          labelOf={labelOf}
          onGoTo={(id) => { setFocus(id); setAllMode(false); }}
          canFlag={canFlag}
          onFlag={onFlag}
          flagBusy={flagBusy}
          showDetail={showDetail}
          setShowDetail={setShowDetail}
          renderTopicDetail={renderTopicDetail}
        />
      </div>
    </Shell>
  );
}

// ── Graph (SVG edges + absolutely-positioned <button> nodes) ─────────────────
function Graph({
  data,
  focus,
  onPick,
}: {
  data: CourseBranches;
  focus: BranchTopicStat;
  onPick: (id: string) => void;
}) {
  const layout = useMemo(() => {
    const topics = data.topics.map((t) => ({ id: t.concept_id, pct: t.pct_mastered }));
    const links = data.links.map((l) => ({ src: l.src, dst: l.dst }));
    const path = pathToReviewFirst(focus.concept_id, data.links);
    return layoutBranch(focus.concept_id, topics, links, path);
  }, [data, focus.concept_id]);

  const posOf = new Map(layout.placed.map((p) => [p.id, p]));
  const linkByPair = new Map(data.links.map((l) => [`${l.src}>${l.dst}`, l]));
  const maxHeldBack = Math.max(
    1,
    ...data.links.filter((l) => l.label === 'likely_contributor').map((l) => l.held_back ?? 0),
  );
  const reviewFirst = focus.review_first;
  const animate = !reduceMotion();
  const transition = animate ? 'left 520ms ease-out, top 520ms ease-out, width 520ms ease-out, height 520ms ease-out' : undefined;

  const H = 470;
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ position: 'relative', width: GRAPH.width, height: H, margin: '0 auto' }}>
        <svg width={GRAPH.width} height={H} style={{ position: 'absolute', left: 0, top: 0 }} aria-hidden="true">
          {layout.links.map((lk) => {
            const s = posOf.get(lk.src)!, t = posOf.get(lk.dst)!;
            const meta = linkByPair.get(`${lk.src}>${lk.dst}`);
            const style = linkStyleOf(meta?.label ?? 'not_enough_data', meta?.held_back ?? null, maxHeldBack);
            const h = style.width >= 3 ? 8 : 5;
            const x1 = s.x + s.size / 2 + 5, x2 = t.x - t.size / 2 - 5;
            const xe = x2 - h * 1.4, m = (xe - x1) / 2;
            const f = (v: number) => v.toFixed(1);
            const d = `M${f(x1)} ${f(s.y)} C${f(x1 + m)} ${f(s.y)} ${f(xe - m)} ${f(t.y)} ${f(xe)} ${f(t.y)}`;
            const head = `M${f(xe - 1)} ${f(t.y - h)} L${f(x2)} ${f(t.y)} L${f(xe - 1)} ${f(t.y + h)} Z`;
            return (
              <g key={`${lk.src}>${lk.dst}`}>
                <path d={d} fill="none" stroke={style.color} strokeWidth={style.width} strokeLinecap="round"
                  strokeDasharray={style.dashed ? '2 5' : undefined} />
                {!style.dashed && <path d={head} fill={style.color} />}
              </g>
            );
          })}
        </svg>

        {layout.placed.map((p) => {
          const t = data.topics.find((x) => x.concept_id === p.id)!;
          const lv = levelOf(t.pct_mastered, t.low_evidence);
          const isFocus = p.id === focus.concept_id;
          const isReview = p.id === reviewFirst;
          const score = t.low_evidence ? '' : `${Math.round(t.pct_mastered * 100)}%`;
          const box = p.size;
          const fs = Math.max(12, p.size * 0.25);
          const aria = `${t.label}, ${t.low_evidence ? 'not enough evidence' : `${Math.round(t.pct_mastered * 100)} percent, ${lv.word}`}${isReview ? ', review first' : ''}`;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onPick(p.id)}
              aria-label={aria}
              aria-pressed={isFocus}
              style={{
                position: 'absolute', left: p.x - box / 2, top: p.y - box / 2, width: box, height: box,
                zIndex: 2, border: 0, background: 'transparent', cursor: 'pointer', padding: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center', transition,
              }}
            >
              <span aria-hidden="true" style={{
                width: p.size, height: p.size, borderRadius: '50%', boxSizing: 'border-box',
                background: lv.fill, border: `${isFocus ? 4 : 2}px solid ${isFocus ? '#1B1B1F' : lv.border}`,
                color: lv.textIn, fontSize: fs, fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>{score}</span>
              <span aria-hidden="true" style={{
                position: 'absolute', left: '50%', top: box / 2 + p.size / 2 + 6, width: 150,
                transform: 'translateX(-50%)', display: 'flex', flexDirection: 'column', gap: 1, textAlign: 'center',
              }}>
                <span style={{ fontSize: isFocus ? 15 : 13, fontWeight: 600, lineHeight: 1.25, color: '#1B1B1F' }}>{t.label}</span>
                <span style={{ fontSize: 12, fontWeight: 600, color: lv.label }}>
                  {lv.symbol ? `${lv.symbol} ${lv.word}` : lv.word}
                </span>
              </span>
              {isReview && (
                <span aria-hidden="true" style={{
                  position: 'absolute', left: '50%', top: box / 2 - p.size / 2 - 25, transform: 'translateX(-50%)',
                  padding: '3px 8px', borderRadius: 6, background: '#1B1B1F', color: '#fff',
                  fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap',
                }}>Review first</span>
              )}
            </button>
          );
        })}

        {layout.hidden.map((hdn) => (
          <div key={hdn.col} style={{
            position: 'absolute', left: hdn.x - 60, top: H - 12, width: 120, textAlign: 'center',
            fontSize: 12, color: '#5F5E58',
          }}>+{hdn.count} more</div>
        ))}
      </div>
    </div>
  );
}

// ── Show all topics: list by group and week, no lines ───────────────────────
function ShowAllTopics({ data, onPick }: { data: CourseBranches; onPick: (id: string) => void }) {
  const groups = groupsWithOther(data);
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <div key={g.key}>
          <div className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-2">{g.title}</div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {topicsInGroup(data, g).map((t) => {
              const lv = levelOf(t.pct_mastered, t.low_evidence);
              return (
                <button key={t.concept_id} type="button" onClick={() => onPick(t.concept_id)}
                  className="text-left text-sm"
                  style={{ color: '#1B1B1F', fontWeight: t.weak ? 600 : 400 }}>
                  {t.label}
                  {t.weak && !t.low_evidence && (
                    <span style={{ color: lv.label, fontWeight: 600 }}>{'  '}{Math.round(t.pct_mastered * 100)}% {lv.symbol}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Course index (tabs per group → week columns → topic buttons) ─────────────
function CourseIndex({
  data,
  focus,
  allMode,
  onPick,
}: {
  data: CourseBranches;
  focus: BranchTopicStat | null;
  allMode: boolean;
  onPick: (id: string) => void;
}) {
  const groups = groupsWithOther(data);
  const focusKey = focus ? groupKeyOf(data, focus) : null;
  const [tab, setTab] = useState<string>(() => focusKey ?? groups[0]?.key ?? 'other');
  const active = groups.find((g) => g.key === tab) ?? groups[0];
  if (!active) return null;

  // In graph mode, which topics are already on the graph (shown dimmed, keeping their slot).
  const placed = focus && !allMode ? placedIds(data, focus) : new Set<string>();

  const weeks =
    active.key === 'other'
      ? [null]
      : Array.from({ length: active.to! - active.from! + 1 }, (_, i) => active.from! + i);

  return (
    <div role="group" aria-label="Course index" className="mt-4 rounded-lg p-1" style={{ background: '#F1EFEA' }}>
      <div className="flex flex-wrap gap-1 mb-1">
        {groups.map((g) => (
          <button key={g.key} type="button" aria-pressed={g.key === tab} onClick={() => setTab(g.key)}
            className="rounded-md px-3 py-1.5 text-[13px]"
            style={{ background: g.key === tab ? '#fff' : 'transparent', fontWeight: g.key === tab ? 600 : 400, color: '#1B1B1F' }}>
            {g.title}
          </button>
        ))}
      </div>
      <div className="grid gap-2 p-2" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}>
        {weeks.map((w) => {
          const inWeek = data.topics
            .filter((t) => (w === null ? t.week == null : t.week === w))
            .sort((a, b) => a.pct_mastered - b.pct_mastered || a.label.localeCompare(b.label));
          const shown = inWeek.slice(0, 4);
          const extra = inWeek.length - shown.length;
          return (
            <div key={w ?? 'none'}>
              {w !== null && <div className="text-[11.5px] text-[#5F5E58] mb-1">Week {w}</div>}
              <div className="flex flex-col gap-1">
                {shown.map((t) => {
                  const dim = placed.has(t.concept_id);
                  return (
                    <button key={t.concept_id} type="button" onClick={() => onPick(t.concept_id)}
                      aria-label={dim ? `${t.label} (shown in the graph above)` : t.label}
                      className="text-left text-[12.5px]"
                      style={{ color: dim ? '#A9A59B' : '#1B1B1F', fontWeight: t.weak ? 600 : 400 }}>
                      {t.label}
                    </button>
                  );
                })}
                {extra > 0 && (
                  <button type="button" onClick={() => onPick(shown[0]?.concept_id ?? inWeek[0].concept_id)}
                    className="text-left text-[12px] text-[#5F5E58]">+{extra} more</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Side panel ──────────────────────────────────────────────────────────────
function SidePanel({
  data,
  focus,
  labelOf,
  onGoTo,
  canFlag,
  onFlag,
  flagBusy,
  showDetail,
  setShowDetail,
  renderTopicDetail,
}: {
  data: CourseBranches;
  focus: BranchTopicStat | null;
  labelOf: (id: string) => string;
  onGoTo: (id: string) => void;
  canFlag: boolean;
  onFlag?: (t: BranchTopicStat) => void;
  flagBusy?: boolean;
  showDetail: boolean;
  setShowDetail: (v: boolean) => void;
  renderTopicDetail?: (conceptId: string, label: string) => ReactNode;
}) {
  if (!focus)
    return (
      <aside aria-label="About this topic" className="flex-[1_1_280px] min-w-0 bg-white rounded-xl border border-gray-200 p-5">
        <p className="text-sm text-gray-600">Pick a topic to see what it builds on and what builds on it.</p>
      </aside>
    );

  const lv = levelOf(focus.pct_mastered, focus.low_evidence);
  const sentence = branchSentence(focus, data.links, labelOf, data.target);
  const incoming = data.links.filter((l) => l.dst === focus.concept_id);
  const strongest = incoming
    .filter((l) => l.label === 'likely_contributor' || l.label === 'weak_together')
    .sort((a, b) => (b.held_back ?? 0) - (a.held_back ?? 0))[0];

  const weekLabel =
    focus.week == null ? 'No week recorded' : `Week ${focus.week}${groupTitleFor(data, focus.week) ? `, ${groupTitleFor(data, focus.week)}` : ''}`;

  return (
    <aside aria-label="About this topic" aria-live="polite"
      className="flex-[1_1_280px] min-w-0 bg-white rounded-xl border border-gray-200 p-5 flex flex-col gap-3">
      <div className="text-[13px] text-[#5F5E58]">{weekLabel}</div>
      <h2 className="text-xl leading-tight font-semibold text-gray-900 m-0">{focus.label}</h2>
      <div className="text-[15px] font-bold" style={{ color: lv.label }}>
        {focus.low_evidence ? 'Not enough evidence' : `${Math.round(focus.pct_mastered * 100)}% ${lv.symbol} ${lv.word}`}
      </div>
      <p className="text-[15px] leading-relaxed text-[#3B3A36] m-0">{sentence}</p>

      {strongest && strongest.weak_both != null && (
        <p className="text-[13px] leading-relaxed text-[#5F5E58] m-0">
          {strongest.weak_both} of {strongest.weak_src} students weak on {labelOf(strongest.src)} are weak on {focus.label}.
          {strongest.effect != null && ` That is ${Math.round(strongest.effect * 100)} points more than similar students.`}
          {strongest.n != null && ` ${strongest.n} students answered both topics.`}
        </p>
      )}

      {focus.review_first && focus.review_first !== focus.concept_id && (
        <button type="button" className="btn-primary self-start" onClick={() => onGoTo(focus.review_first!)}>
          Go to {labelOf(focus.review_first)}
        </button>
      )}

      {canFlag && onFlag && (
        <button type="button" className="btn-ghost self-start" disabled={flagBusy} onClick={() => onFlag(focus)}>
          {flagBusy ? 'Flagging…' : 'Flag to revisit'}
        </button>
      )}

      {renderTopicDetail && (
        <div className="border-t border-gray-100 pt-3">
          <button type="button" className="text-[13px] font-semibold text-gray-700"
            aria-expanded={showDetail} onClick={() => setShowDetail(!showDetail)}>
            {showDetail ? '▾' : '▸'} Named vs mastered, module trend, reasoning errors
          </button>
          {showDetail && <div className="mt-2">{renderTopicDetail(focus.concept_id, focus.label)}</div>}
        </div>
      )}
    </aside>
  );
}

// ── Group helpers ────────────────────────────────────────────────────────────
interface Grp { key: string; title: string; from: number | null; to: number | null }

function groupsWithOther(data: CourseBranches): Grp[] {
  const grps: Grp[] = data.groups.map((g) => ({
    key: `${g.from}-${g.to}`, title: `Weeks ${g.from}–${g.to}`, from: g.from, to: g.to,
  }));
  if (data.topics.some((t) => t.week == null)) grps.push({ key: 'other', title: 'Other topics', from: null, to: null });
  return grps.length ? grps : [{ key: 'other', title: 'Other topics', from: null, to: null }];
}

function groupKeyOf(data: CourseBranches, t: BranchTopicStat): string {
  if (t.week == null) return 'other';
  const g = data.groups.find((x) => t.week! >= x.from && t.week! <= x.to);
  return g ? `${g.from}-${g.to}` : 'other';
}

function groupTitleFor(data: CourseBranches, week: number): string {
  const g = data.groups.find((x) => week >= x.from && week <= x.to);
  return g ? `Weeks ${g.from}–${g.to}` : '';
}

function topicsInGroup(data: CourseBranches, g: Grp): BranchTopicStat[] {
  return data.topics
    .filter((t) => (g.key === 'other' ? t.week == null : t.week != null && t.week >= g.from! && t.week <= g.to!))
    .sort((a, b) => (a.week ?? 1e9) - (b.week ?? 1e9) || a.pct_mastered - b.pct_mastered || a.label.localeCompare(b.label));
}

function placedIds(data: CourseBranches, focus: BranchTopicStat): Set<string> {
  const topics = data.topics.map((t) => ({ id: t.concept_id, pct: t.pct_mastered }));
  const links = data.links.map((l) => ({ src: l.src, dst: l.dst }));
  const path = pathToReviewFirst(focus.concept_id, data.links);
  return new Set(layoutBranch(focus.concept_id, topics, links, path).placed.map((p) => p.id));
}
