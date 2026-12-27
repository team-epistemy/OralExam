import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Network, ClipboardList, Upload, Trash2, AlertTriangle, Eye, Loader2, Users, Copy, Check, Save, KeyRound, ChevronDown, ChevronRight, BarChart3, BookOpen, Pencil, XCircle, Flag, UserCog, ArrowUp, ArrowDown, Link2 } from 'lucide-react';
import { get, post, put, del } from '../../api/client';
import { Breadcrumbs } from '../../components/Breadcrumbs';
import { OverflowMenu } from '../../components/OverflowMenu';
import { useToast } from '../../components/Toast';
import type { Material } from '../../api/materials';
import { listMaterials, reorderMaterials, setMaterialWeek, MIN_WEEK, MAX_WEEK } from '../../api/materials';
import { createStudentsBatch, dropCourseStudent, resetStudentPassword, createJoinLink } from '../../api/students';
import { listStudents, deleteCourse, getSyllabus, type Syllabus } from '../../api/courses';
import { DEFAULT_ORG, appPath, CAUSAL_BRANCHES } from '../../config';
import CausalBranches from '../../components/CausalBranches';
import { getCoursePerformance, getCourseDrill, getCourseParticipation, summarizeClassView, orderDrillSeries, type TopicStat, type CoursePerformance, type SubtopicDrill } from '../../api/performance';
import { isActAs, getActAs, syncActAsEditable } from '../../lib/actAs';
import { listFlags, createFlag } from '../../api/flags';
import { getGapNote } from '../../api/gapNote';
import DocumentViewerModal from '../../components/DocumentViewerModal';
import DocumentGraphModal from '../../components/DocumentGraphModal';
import CoursePeople from './CoursePeople';

// Cytoscape is heavy — load it only when a graph is actually rendered.
const ConceptGraphCanvas = lazy(() => import('../../components/ConceptGraphCanvas'));
import type { Assignment } from '../../api/assignments';
import { listAssignments } from '../../api/assignments';
import StatusBadge from '../../components/StatusBadge';

interface Course {
  id: string;
  name: string;
  student_count: number;
  // No columns back these yet; the API returns empty values.
  code?: string;
  description?: string;
  join_code?: string;
  // Pilot: platform admins may edit this course while on (every change logged).
  admin_support?: boolean;
}

type Tab = 'graph' | 'assignments' | 'students' | 'people' | 'performance';

// Materials no longer has its own tab — it's Step 1 inside the Assignments tab.
const TABS: Tab[] = ['assignments', 'students', 'people', 'performance', 'graph'];

export default function CourseDetail() {
  const { courseId } = useParams<{ courseId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<Tab>(
    (TABS.includes((tabParam || '') as Tab) ? (tabParam as Tab) : 'assignments'),
  );

  // Selecting a tab also writes ?tab= to the URL (replace, no history spam) so a
  // full page refresh — e.g. after a destructive action — lands on the same tab.
  const selectTab = (id: Tab) => {
    setActiveTab(id);
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set('tab', id);
      return p;
    }, { replace: true });
  };

  // Keep the active tab in sync with ?tab= so the left-nav "Add Students" link
  // switches to the Students tab even when the course page is already mounted.
  useEffect(() => {
    const t = searchParams.get('tab');
    if (t && TABS.includes(t as Tab)) {
      setActiveTab(t as Tab);
    }
  }, [searchParams]);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data: course } = useQuery({
    queryKey: ['course', courseId],
    queryFn: () => get<Course>(`/api/courses/${courseId}`),
    enabled: !!courseId,
  });

  // Admin act-as: mirror the course's admin_support flag so every isActAs() check
  // (here and in the tabs) shows edit controls while support is on. The re-render
  // bump makes the change visible immediately.
  const [, bumpActAs] = useState(0);
  useEffect(() => {
    if (courseId && course && syncActAsEditable(courseId, !!course.admin_support)) {
      bumpActAs((n) => n + 1);
    }
  }, [courseId, course]);
  const actAs = isActAs(courseId);  // read-only admin act-as (P-S-5.2): read + test, no edits
  const adminActing = getActAs()?.course_id === courseId;  // any admin act-as on this course

  const adminSupport = useMutation({
    mutationFn: (enabled: boolean) =>
      put<{ admin_support: boolean }>(`/api/courses/${courseId}/admin-support`, { enabled }),
    onSuccess: (res) => {
      queryClient.setQueryData<Course>(['course', courseId], (c) => (c ? { ...c, admin_support: res.admin_support } : c));
      toast.success(res.admin_support ? 'Admin support turned on for this course' : 'Admin support turned off');
    },
    onError: () => toast.error('Could not change admin support. Please try again.'),
  });

  // Name-based list returns the REAL material_id (+ status); the courseId-only
  // fallback returns version ids, which won't join to a session's materials.
  const { data: materials = [] } = useQuery({
    queryKey: ['materials', courseId, course?.name],
    queryFn: () => listMaterials(DEFAULT_ORG, course!.name),
    enabled: !!course?.name,
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ['assignments', courseId],
    queryFn: () => listAssignments(courseId!),
    enabled: !!courseId,
  });

  // The syllabus is now OPTIONAL — it no longer gates the course. It's kept as a
  // viewable document (shown on the Materials tab); a course with no syllabus is
  // fully usable.
  const { data: syllabus } = useQuery({
    queryKey: ['syllabus', courseId],
    queryFn: () => getSyllabus(courseId!),
    enabled: !!courseId,
    refetchOnMount: 'always',
  });

  const handleRemoveCourse = async () => {
    if (!confirm(`Remove course "${course?.name || 'this course'}"? This deletes its materials, questions, exams, and results. This cannot be undone.`)) return;
    try {
      await deleteCourse(courseId!);
      // Hard navigation to the dashboard so it reloads with the course gone —
      // no chance of a stale list lingering after the removal.
      window.location.assign(appPath('/professor/dashboard'));
    } catch {
      toast.error('Could not remove the course. Please try again.');
    }
  };

  const tabs = [
    { id: 'assignments' as Tab, label: 'Assignments', icon: ClipboardList },
    { id: 'students' as Tab, label: 'Students', icon: Users },
    { id: 'people' as Tab, label: 'People', icon: UserCog },
    { id: 'performance' as Tab, label: 'Performance', icon: BarChart3 },
    { id: 'graph' as Tab, label: 'Concept Graph', icon: Network },
  ];

  return (
    <div className="space-y-6">
      {/* Breadcrumb trail + course-level actions. The destructive "Remove course"
          is demoted into an overflow menu so it can't be hit by accident. */}
      <div className="flex items-center justify-between gap-3">
        <Breadcrumbs items={[{ label: 'Courses', to: '/professor/dashboard' }, { label: course?.name || 'Course' }]} />
        <div className="flex-1" />
        {/* Admin view only for now (pilot): professors don't see the toggle. */}
        {course && adminActing && (
          <label
            className="inline-flex items-center gap-2 text-xs text-gray-600 cursor-pointer select-none"
            title="While on, platform admins can make changes to this course to help you (uploads, students, assignment settings, grading). Every admin change is logged. Turn off any time."
          >
            <input
              type="checkbox"
              className="rounded border-gray-300"
              checked={!!course.admin_support}
              disabled={adminSupport.isPending}
              onChange={(e) => adminSupport.mutate(e.target.checked)}
            />
            Allow admin support
          </label>
        )}
        {!actAs && (
          <OverflowMenu
            label="Course actions"
            actions={[{ label: 'Remove course', onSelect: handleRemoveCourse, icon: Trash2, danger: true }]}
          />
        )}
      </div>

      {/* Course header */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold text-gray-900">{course?.name || 'Course'}</h1>
            <p className="text-sm text-gray-500 mt-1">
              {course?.student_count ?? 0} {course?.student_count === 1 ? 'student' : 'students'}
            </p>
            {course?.description && (
              <p className="text-sm text-gray-600 mt-2">{course.description}</p>
            )}
          </div>
          {course?.join_code && (
            <div className="text-right">
              <p className="text-xs text-gray-500">Join Code</p>
              <p className="text-lg font-mono font-bold text-blue-600">{course.join_code}</p>
            </div>
          )}
        </div>
      </div>


      {/* Tabs */}
      <div className="border-b border-gray-200">
        <nav className="flex gap-6">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => selectTab(tab.id)}
              className={`flex items-center gap-2 pb-3 px-1 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab.id
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              <tab.icon className="w-4 h-4" />
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab content */}
      {activeTab === 'graph' && <GraphTab courseId={courseId!} />}
      {activeTab === 'assignments' && (
        <AssignmentsTab assignments={assignments} courseId={courseId!} courseName={course?.name || ''}
          materials={materials} syllabus={syllabus} queryClient={queryClient} />
      )}
      {activeTab === 'students' && <StudentsTab courseId={courseId!} />}
      {activeTab === 'people' && <CoursePeople courseId={courseId!} />}
      {activeTab === 'performance' && (
        <>
          <ParticipationPanel courseId={courseId!} />
          <PerformanceTab courseId={courseId!} />
        </>
      )}
    </div>
  );
}

export function MaterialsTab({ materials, courseId, courseName, syllabus, queryClient }: {
  materials: Material[]; courseId: string; courseName: string;
  syllabus?: Syllabus | null;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const [viewing, setViewing] = useState<{ id: string; name: string } | null>(null);
  const [graphViewing, setGraphViewing] = useState<{ id: string; name: string } | null>(null);
  const [buildingIds, setBuildingIds] = useState<Set<string>>(new Set());
  const [listOpen, setListOpen] = useState(true);   // uploaded-materials list is collapsible
  const toast = useToast();
  const actAs = isActAs(courseId);  // admin act-as: materials are view-only

  // Which documents have a per-document concept graph (mapping 1) → material_version_id -> concept_count.
  const { data: docGraphData } = useQuery({
    queryKey: ['graph-documents', courseId],
    queryFn: () => get<{ documents: Array<{ material_version_id: string; file_name: string; concept_count: number }> }>(
      `/api/courses/${courseId}/graph/documents`),
    enabled: !!courseId,
  });
  const conceptCounts = new Map<string, number>(
    (docGraphData?.documents ?? []).map((d) => [d.material_version_id, d.concept_count]));

  const handleDelete = async (materialId: string) => {
    if (!confirm('Delete this material? This will also remove its chunks and embeddings.')) return;
    try {
      await del(`/api/materials/${materialId}`);
      queryClient.invalidateQueries({ queryKey: ['materials', courseId] });
      toast.success('Material deleted');
    } catch (err: any) {
      toast.error('Could not delete the material. Please try again.');
    }
  };

  // Manually (re)build a document's concept graph — for materials that finished
  // ingest but have no graph (inline build produced nothing). Async on the
  // backend; poll graph-documents until the concept count appears.
  const buildGraph = async (versionId: string) => {
    setBuildingIds((prev) => new Set(prev).add(versionId));
    try {
      const res = await post<{ status?: string; message?: string }>(
        `/api/courses/${courseId}/materials/${versionId}/graph/build`, {});
      if (res?.status && res.status !== 'building') {
        toast.error(res.message || 'Could not build the concept graph.');
        return;
      }
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        await queryClient.invalidateQueries({ queryKey: ['graph-documents', courseId] });
        const data = queryClient.getQueryData<{ documents: Array<{ material_version_id: string; concept_count: number }> }>(['graph-documents', courseId]);
        const found = data?.documents?.find((doc) => doc.material_version_id === versionId);
        if (found && found.concept_count > 0) break;
      }
    } catch (err: any) {
      toast.error('Could not build the concept graph. Please try again.');
    } finally {
      setBuildingIds((prev) => { const n = new Set(prev); n.delete(versionId); return n; });
    }
  };

  const materialId = (m: any) => m.material_id || m.id;

  // The syllabus is a material too, but it's shown only in the strip above — keep
  // it out of the documents list (and it never contributes concepts).
  const isSyllabusMaterial = (m: any) => {
    const mid = materialId(m);
    const vid = m.current_version_id || mid;
    return !!syllabus && (
      (!!syllabus.material_id && mid === syllabus.material_id) ||
      (!!syllabus.version_id && (vid === syllabus.version_id || mid === syllabus.version_id))
    );
  };
  const listedMaterials = materials.filter((m) => !isSyllabusMaterial(m));

  // Professor-chosen display order (UX only — the concept graph ignores it).
  // Optimistic: reorder the cached list now, persist, revert on failure.
  const materialsKey = ['materials', courseId, courseName];
  const reorder = useMutation({
    mutationKey: ['reorder-materials', courseId],
    mutationFn: (ids: string[]) => reorderMaterials(courseId, ids),
    onMutate: async (ids: string[]) => {
      await queryClient.cancelQueries({ queryKey: materialsKey });
      const prev = queryClient.getQueryData<Material[]>(materialsKey);
      if (prev) {
        const pos = new Map(ids.map((id, i) => [id, i]));
        const rank = (m: Material) => pos.get(materialId(m)) ?? ids.length;
        queryClient.setQueryData<Material[]>(materialsKey, [...prev].sort((a, b) => rank(a) - rank(b)));
      }
      return { prev };
    },
    onError: (_err, _ids, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(materialsKey, ctx.prev);
      toast.error('Could not save the new order. Please try again.');
    },
    onSettled: () => {
      // Only refetch once the last in-flight reorder lands, so a quick second
      // move isn't overwritten by a refetch of the first.
      if (queryClient.isMutating({ mutationKey: ['reorder-materials', courseId] }) <= 1) {
        queryClient.invalidateQueries({ queryKey: ['materials', courseId] });
      }
    },
  });
  // Professor-assigned week (0–30, optional; unassigned = week 0). Optimistic.
  const weekMutation = useMutation({
    mutationFn: ({ id, week }: { id: string; week: number }) => setMaterialWeek(id, week),
    onMutate: async ({ id, week }) => {
      await queryClient.cancelQueries({ queryKey: materialsKey });
      const prev = queryClient.getQueryData<Material[]>(materialsKey);
      if (prev) {
        queryClient.setQueryData<Material[]>(materialsKey,
          prev.map((m) => (materialId(m) === id ? { ...m, week } : m)));
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(materialsKey, ctx.prev);
      toast.error('Could not save the week. Please try again.');
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['materials', courseId] }),
  });
  const weekOptions = Array.from({ length: MAX_WEEK - MIN_WEEK + 1 }, (_, k) => MIN_WEEK + k);

  const moveMaterial = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= listedMaterials.length) return;
    const ids = listedMaterials.map(materialId);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorder.mutate(ids);
  };

  // CSV/XLSX are ingested but never graphed, so "ready" is their final state.
  const graphEligible = (m: any) => !['csv', 'xlsx'].includes((m.source_type || '').toLowerCase());

  const renderRow = (material: any, i: number) => {
    const mvid = materialId(material);
    // The graph is keyed by material_version_id; the name-based list returns it as
    // current_version_id (the dashboard path already puts the version id in material_id).
    const versionId = material.current_version_id || mvid;
    const name = material.display_name || material.filename || material.file_name || 'Document';
    const conceptCount = versionId ? conceptCounts.get(versionId) : undefined;
    const raw = material.status || 'ready';
    // Don't call it "Ready" until the concept graph is built (for graph-eligible
    // docs). Ingest-done-but-no-graph shows "Building graph" instead.
    const buildingGraph = raw === 'ready' && graphEligible(material) && !conceptCount;
    return (
    <div key={mvid || i} className="flex items-center gap-4 px-5 py-3">
      {/* Reorder — up/down buttons (no drag-and-drop dependency) */}
      <div className={`flex flex-col -my-1 ${actAs ? 'hidden' : ''}`}>
        <button onClick={() => moveMaterial(i, -1)} disabled={i === 0} title="Move up"
          aria-label={`Move ${name} up`}
          className="p-0.5 text-gray-400 hover:text-gray-700 disabled:opacity-25 disabled:cursor-not-allowed rounded transition-colors">
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button onClick={() => moveMaterial(i, 1)} disabled={i === listedMaterials.length - 1} title="Move down"
          aria-label={`Move ${name} down`}
          className="p-0.5 text-gray-400 hover:text-gray-700 disabled:opacity-25 disabled:cursor-not-allowed rounded transition-colors">
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
      </div>
      <FileText className="w-4 h-4 text-gray-400" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-gray-900 truncate">{name}</p>
        <p className="text-xs text-gray-500">{material.created_at ? new Date(material.created_at).toLocaleDateString() : ''}</p>
      </div>
      {actAs ? (
        <span className="text-xs text-gray-500 shrink-0">Week {material.week ?? 0}</span>
      ) : (
        <select
          value={material.week ?? 0}
          onChange={(e) => weekMutation.mutate({ id: mvid, week: Number(e.target.value) })}
          aria-label={`Week for ${name}`}
          title="Which course week this material belongs to (optional — defaults to Week 0)"
          className="shrink-0 border border-gray-300 rounded-md px-2 py-1 text-xs text-gray-700 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {weekOptions.map((w) => <option key={w} value={w}>Week {w}</option>)}
        </select>
      )}
      {/* Status + graph action are mutually exclusive:
          - graph built            → "Ready" badge + view-graph button
          - build in progress      → "Building graph" chip only (no trigger)
          - ingested, no graph      → "Build graph" button only
          - still ingesting/failed → the raw status badge */}
      {conceptCount ? (
        <>
          <StatusBadge status="ready" />
          <button
            onClick={() => setGraphViewing({ id: versionId, name })}
            className="inline-flex items-center gap-1 p-1.5 text-purple-600 hover:bg-purple-50 rounded transition-colors"
            title={`View concept graph (${conceptCount} concept${conceptCount === 1 ? '' : 's'})`}
          >
            <Network className="w-4 h-4" />
            <span className="text-xs">{conceptCount}</span>
          </button>
        </>
      ) : buildingGraph ? (
        buildingIds.has(versionId) ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
            <Loader2 className="w-3 h-3 animate-spin" /> Building graph
          </span>
        ) : (
          <button
            onClick={() => buildGraph(versionId)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-purple-600 hover:bg-purple-50 transition-colors"
            title="Build the concept graph for this document"
          >
            <Network className="w-4 h-4" /> Build graph
          </button>
        )
      ) : (
        <StatusBadge status={raw} />
      )}
      <button
        onClick={() => setViewing({ id: mvid, name })}
        className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors"
        title="View document"
      >
        <Eye className="w-4 h-4" />
      </button>
      {!actAs && (
        <OverflowMenu
          label="Material actions"
          actions={[{ label: 'Delete material', onSelect: () => handleDelete(mvid), icon: Trash2, danger: true }]}
        />
      )}
    </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Syllabus — optional, viewable. Upload if absent; view if present. */}
      <div className="flex items-center justify-between bg-white rounded-xl border border-gray-200 px-5 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-gray-400 shrink-0" />
          {syllabus ? (
            <span className="text-sm text-gray-700 truncate">
              Syllabus: <span className="font-medium">{syllabus.file_name || 'document'}</span>
            </span>
          ) : (
            <span className="text-sm text-gray-500">No syllabus uploaded (optional)</span>
          )}
        </div>
        {syllabus && syllabus.version_id ? (
          <button
            onClick={() => setViewing({ id: syllabus.version_id!, name: syllabus.file_name || 'Syllabus' })}
            className="inline-flex items-center gap-1.5 text-sm text-blue-600 hover:underline shrink-0"
          >
            <Eye className="w-4 h-4" /> View
          </button>
        ) : !actAs ? (
          <Link
            to={`/professor/upload?syllabus=1&course=${encodeURIComponent(courseName)}&courseId=${courseId}`}
            className="inline-flex items-center gap-1.5 text-sm text-blue-600 hover:underline shrink-0"
          >
            <Upload className="w-4 h-4" /> Upload syllabus
          </Link>
        ) : null}
      </div>

      {!actAs && (
        <div className="flex justify-end">
          <Link
            to={`/professor/upload?course=${encodeURIComponent(courseName)}&courseId=${courseId}`}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
          >
            <Upload className="w-4 h-4" />
            Upload Material
          </Link>
        </div>
      )}
      {listedMaterials.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
          <FileText className="w-8 h-8 text-gray-300 mx-auto mb-3" />
          <p className="text-sm text-gray-500">No materials uploaded yet</p>
          <p className="text-xs text-gray-400 mt-1 mb-4">Upload course materials to build the concept graph that questions come from.</p>
          {!actAs && (
            <Link
              to={`/professor/upload?course=${encodeURIComponent(courseName)}&courseId=${courseId}`}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
            >
              <Upload className="w-4 h-4" /> Upload materials
            </Link>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200">
          {/* No overflow-hidden on this card: a row's overflow-menu popover must
              be able to extend past the card's bottom edge without being clipped.
              Collapsible list of uploaded materials. */}
          <button
            type="button"
            onClick={() => setListOpen((v) => !v)}
            className="w-full flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors rounded-t-xl"
          >
            {listOpen ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
            Uploaded materials ({listedMaterials.length})
          </button>
          {listOpen && (
            <div className="border-t border-gray-100">
              {listedMaterials.length > 1 && (
                <p className="px-5 pt-2 text-xs text-gray-400">
                  Use the arrows to reorder. This only changes how the list is shown — not the concept graph.
                </p>
              )}
              {!actAs && (
                <p className="px-5 pt-1 text-xs text-gray-400">
                  Pick a week (0–30) for each material. Optional — anything unassigned is Week 0.
                </p>
              )}
              <div className="divide-y divide-gray-100">{listedMaterials.map(renderRow)}</div>
            </div>
          )}
        </div>
      )}
      {viewing && (
        <DocumentViewerModal
          materialId={viewing.id}
          fallbackName={viewing.name}
          onClose={() => setViewing(null)}
        />
      )}
      {graphViewing && (
        <DocumentGraphModal
          materialVersionId={graphViewing.id}
          fallbackName={graphViewing.name}
          onClose={() => setGraphViewing(null)}
        />
      )}
    </div>
  );
}

function GraphTab({ courseId }: { courseId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const actAs = isActAs(courseId);  // admin act-as: graph is view-only (no rebuild/edit)
  const { data: graphData, isLoading } = useQuery({
    queryKey: ['course-graph', courseId],
    queryFn: () => get<any>(`/api/courses/${courseId}/graph`),
    enabled: !!courseId,
    // A post-delete rebuild runs in the background; poll while it's in flight.
    refetchInterval: (query) => (query.state.data?.is_stale ? 8000 : false),
  });

  const rawConcepts = graphData?.concepts || [];
  const nodeCount = graphData?.node_count || rawConcepts.length;
  const isStale = Boolean(graphData?.is_stale);

  const rebuildMutation = useMutation({
    mutationFn: () => post(`/api/courses/${courseId}/graph/rebuild`, { domain: 'general' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['course-graph', courseId] }),
  });

  // Local state for curating concepts
  const [concepts, setConcepts] = useState<Array<{ id: string; label: string }>>([]);
  const [newConcept, setNewConcept] = useState('');
  const [dirty, setDirty] = useState(false);

  // Sync local state when graphData loads/changes (and clear the dirty flag —
  // the server copy is now the source of truth).
  useEffect(() => {
    if (rawConcepts.length > 0) {
      setConcepts(rawConcepts.map((c: any, i: number) => ({
        id: c.id || c.concept_id || `concept-${i}`,
        label: c.label,
      })));
      setDirty(false);
    }
  }, [rawConcepts]);

  // Persist the curated set so exam generation honors it (removed concepts stop
  // being quizzed; added ones get questions generated per assignment).
  const saveConcepts = useMutation({
    mutationFn: () => put(`/api/courses/${courseId}/graph/concepts`, { concepts }),
    onSuccess: () => {
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: ['course-graph', courseId] });
      toast.success('Changes saved');
    },
    onError: () => toast.error("Couldn't save the concept changes. Please try again."),
  });

  const removeConcept = (id: string) => {
    setConcepts(prev => prev.filter(c => c.id !== id));
    setDirty(true);
  };

  const addConcept = () => {
    const trimmed = newConcept.trim();
    if (!trimmed) return;
    setConcepts(prev => [...prev, { id: `custom-${Date.now()}`, label: trimmed }]);
    setNewConcept('');
    setDirty(true);
  };

  // Per-document concept graph: the cumulative course graph is the union of each
  // document's own graph. This selector lets the professor view one document's
  // graph (mapping: document -> concept-list -> graph). Read-only.
  const [docId, setDocId] = useState('');
  const { data: docsData } = useQuery({
    queryKey: ['graph-documents', courseId],
    queryFn: () => get<{ documents: Array<{ material_version_id: string; file_name: string; concept_count: number }> }>(
      `/api/courses/${courseId}/graph/documents`),
    enabled: !!courseId,
  });
  const documents = docsData?.documents ?? [];
  const { data: docGraph } = useQuery<any>({
    queryKey: ['material-graph', docId],
    queryFn: () => get<any>(`/api/materials/${docId}/graph`),
    enabled: !!docId,
  });
  const viewingDoc = !!docId;
  const view = viewingDoc ? docGraph : graphData;
  const viewConcepts = view?.concepts || [];
  const viewEdges = view?.edges || [];
  const viewNodeCount = view?.node_count ?? viewConcepts.length;

  const DocSelect = documents.length > 0 ? (
    <div className="flex items-center gap-2">
      <label className="text-xs font-medium text-gray-600">Graph for</label>
      <select
        value={docId}
        onChange={(e) => setDocId(e.target.value)}
        className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      >
        <option value="">Whole course (cumulative)</option>
        {documents.map((dc) => (
          <option key={dc.material_version_id} value={dc.material_version_id}>
            {dc.file_name} ({dc.concept_count})
          </option>
        ))}
      </select>
    </div>
  ) : null;

  if (isLoading) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
        <p className="text-sm text-gray-500">Loading graph...</p>
      </div>
    );
  }

  if (nodeCount > 0) {
    return (
      <div className="space-y-4">
        {DocSelect && (
          <div className="flex items-center justify-between gap-3 flex-wrap">
            {DocSelect}
            {viewingDoc && (
              <span className="text-xs text-gray-400">Read-only · document graph{view?.source ? ` · ${view.source}` : ''}</span>
            )}
          </div>
        )}
        {!viewingDoc && isStale && (
          <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
            <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              <p className="text-sm font-medium text-amber-900">This graph may be out of date</p>
              <p className="text-xs text-amber-700 mt-0.5">
                Material was deleted since it was built. A rebuild runs automatically —
                if these concepts still look wrong, rebuild manually.
              </p>
            </div>
            {!actAs && (
              <button
                onClick={() => rebuildMutation.mutate()}
                disabled={rebuildMutation.isPending}
                className="flex-shrink-0 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-medium hover:bg-amber-700 disabled:opacity-50"
              >
                {rebuildMutation.isPending ? 'Rebuilding...' : 'Rebuild now'}
              </button>
            )}
          </div>
        )}

        {/* Graph stats */}
        <div className="flex items-center justify-center gap-8 py-4">
          <div className="text-center">
            <p className="text-3xl font-bold text-blue-600">{viewNodeCount}</p>
            <p className="text-xs text-gray-500">Concepts</p>
          </div>
          <div className="text-center">
            <p className="text-3xl font-bold text-purple-600">{viewEdges.length}</p>
            <p className="text-xs text-gray-500">Connections</p>
          </div>
        </div>

        {/* Zoomable concept map */}
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-medium text-gray-700 mb-3">Concept Map</h3>
          <Suspense fallback={<div className="h-[520px] flex items-center justify-center text-sm text-gray-400">Loading map…</div>}>
            <ConceptGraphCanvas concepts={viewConcepts} edges={viewEdges} />
          </Suspense>
        </div>

        {viewingDoc && (
          <div className="bg-white rounded-xl border border-gray-200 p-4 text-sm text-gray-600">
            Concepts extracted from this one document. Curation &amp; rebuild apply to the cumulative course graph — switch to <span className="font-medium">Whole course</span> to edit.
          </div>
        )}

        {/* Concept chips - Review & Curate (cumulative course graph only) */}
        {!viewingDoc && (
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-medium text-gray-700 mb-1">Concept Graph — Review & Curate</h3>
          <p className="text-xs text-gray-500 mb-4 leading-relaxed">
            These concepts were extracted from your materials. Remove anything you don't cover, or add a concept the extractor missed, then <span className="font-medium">Save changes</span> — the saved set is what questions are generated from.
          </p>

          {/* Chip grid */}
          <div className="flex flex-wrap gap-2">
            {concepts.map((c) => (
              <span
                key={c.id}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 text-white rounded-full text-xs font-medium"
              >
                <svg className="w-3 h-3 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                </svg>
                {c.label}
                {!actAs && (
                  <button
                    onClick={() => removeConcept(c.id)}
                    className="ml-0.5 hover:bg-blue-700 rounded-full w-4 h-4 flex items-center justify-center text-white/80 hover:text-white transition-colors"
                    title="Remove concept"
                  >
                    &times;
                  </button>
                )}
              </span>
            ))}
          </div>

          {/* Add a concept input */}
          {!actAs && (
          <div className="flex gap-2 mt-4">
            <input
              type="text"
              value={newConcept}
              onChange={(e) => setNewConcept(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addConcept(); }}
              placeholder="Add a concept the extractor missed..."
              className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            <button
              onClick={addConcept}
              disabled={!newConcept.trim()}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              + Add
            </button>
          </div>
          )}

          {/* Count footer + Save */}
          {!actAs && (
          <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between gap-3">
            <p className="text-xs text-gray-500">{concepts.length} concept{concepts.length === 1 ? '' : 's'} selected</p>
            <div className="flex items-center gap-3">
              {saveConcepts.isError && (
                <span className="text-xs text-red-600">Couldn't save — try again.</span>
              )}
              {!dirty && saveConcepts.isSuccess && (
                <span className="inline-flex items-center gap-1 text-xs text-green-600"><Check className="w-3.5 h-3.5" /> Saved</span>
              )}
              {dirty && <span className="text-xs text-amber-600">Unsaved changes</span>}
              <button
                onClick={() => saveConcepts.mutate()}
                disabled={!dirty || saveConcepts.isPending || concepts.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {saveConcepts.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                {saveConcepts.isPending ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
          )}
        </div>
        )}

      </div>
    );
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
      <Network className="w-12 h-12 text-gray-300 mx-auto mb-4" />
      <h3 className="text-lg font-medium text-gray-900 mb-2">No concept graph yet</h3>
      <p className="text-sm text-gray-500 max-w-md mx-auto">
        The concept graph builds automatically after you upload materials. If you've already added materials, you can build it now.
      </p>
      {!actAs && (
      <button
        onClick={() => rebuildMutation.mutate()}
        disabled={rebuildMutation.isPending}
        className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors disabled:opacity-50"
      >
        {rebuildMutation.isPending
          ? <><Loader2 className="w-4 h-4 animate-spin" /> Building…</>
          : <><Network className="w-4 h-4" /> Build concept graph</>}
      </button>
      )}
    </div>
  );
}

function AssignmentsTab({ assignments, courseId, courseName, materials, syllabus, queryClient }: {
  assignments: Assignment[]; courseId: string; courseName: string;
  materials: Material[]; syllabus?: Syllabus | null;
  queryClient: ReturnType<typeof useQueryClient>;
}) {
  const toast = useToast();
  const actAs = isActAs(courseId);  // admin act-as: no create/edit/close/delete

  const handleClose = async (assignmentId: string) => {
    if (!confirm('Close this assignment? Students will no longer be able to start new exams.')) return;
    try {
      await post(`/api/assignments/${assignmentId}/close`, {});
      queryClient.invalidateQueries({ queryKey: ['assignments', courseId] });
      toast.success('Assignment closed');
    } catch (err) {
      toast.error('Could not close the assignment. Please try again.');
    }
  };

  const handleDelete = async (assignmentId: string) => {
    if (!confirm('Delete this assignment? This will remove all student sessions and grades for this assignment.')) return;
    try {
      await del(`/api/assignments/${assignmentId}`);
      toast.success('Assignment deleted');
      // Refresh the page so the assignment (and its now-removed sessions/grades)
      // clears everywhere. The active tab is preserved via ?tab= in the URL.
      window.location.reload();
    } catch (err: any) {
      toast.error('Could not delete the assignment. Please try again.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Step 1 — course materials feed the concept graph that questions come from. */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">1</span>
          <h2 className="text-sm font-semibold text-gray-900">Add course materials</h2>
          <span className="text-xs text-gray-500">— questions are generated from these</span>
        </div>
        <MaterialsTab materials={materials} courseId={courseId} courseName={courseName}
          syllabus={syllabus} queryClient={queryClient} />
      </section>

      {/* Step 2 — create the assignment from those materials' topics. */}
      <section className="space-y-3 border-t border-gray-200 pt-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">2</span>
            <h2 className="text-sm font-semibold text-gray-900">Create an assignment</h2>
          </div>
          {!actAs && (
            <Link
              to={`/professor/assignments/new?course=${courseId}`}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
            >
              <ClipboardList className="w-4 h-4" />
              Create Assignment
            </Link>
          )}
        </div>
      {assignments.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
          <ClipboardList className="w-8 h-8 text-gray-300 mx-auto mb-3" />
          <p className="text-sm text-gray-500">No assignments created yet</p>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100">
          {(assignments as any[]).map((a, i) => (
            <div
              key={a.assignment_id || a.id || i}
              className="flex items-center gap-4 px-5 py-3"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-900">{a.title}</p>
                <p className="text-xs text-gray-500">
                  {a.created_at ? new Date(a.created_at).toLocaleDateString() : ''} · {a.config?.difficulty || 'balanced'} · {a.config?.duration_minutes || 30} min
                </p>
              </div>
              <StatusBadge status={a.status || 'active'} />
              {/* Draft assignments were started but never published — the primary
                  action is to resume editing them, not to preview/grade. */}
              {a.status === 'draft' && !actAs && (
                <Link
                  to={`/professor/assignments/new?course=${courseId}&draft=${a.assignment_id || a.id}`}
                  className="inline-flex items-center gap-1 text-xs px-3 py-1 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                  title="Reopen this draft to edit and publish it"
                >
                  <Pencil className="w-3.5 h-3.5" /> Continue editing
                </Link>
              )}
              <Link
                to={`/professor/assignments/${a.assignment_id || a.id}/preview`}
                // Pass the course context so the preview's "Exit preview" returns
                // here and "Edit assignment" opens the editor with the course set.
                state={{
                  backTo: `/professor/courses/${courseId}?tab=assignments`,
                  editTo: `/professor/assignments/new?course=${courseId}&draft=${a.assignment_id || a.id}`,
                }}
                className="inline-flex items-center gap-1 text-xs px-3 py-1 border border-purple-200 text-purple-600 rounded-lg hover:bg-purple-50 transition-colors"
                title="See exactly what the student sees"
              >
                <Eye className="w-3.5 h-3.5" /> Preview
              </Link>
              {a.status !== 'draft' && (
                <Link
                  to={`/professor/assignments/${a.assignment_id || a.id}/grades`}
                  className="text-xs px-3 py-1 border border-blue-200 text-blue-600 rounded-lg hover:bg-blue-50 transition-colors"
                >
                  View Grades
                </Link>
              )}
              {!actAs && (
                <OverflowMenu
                  label="Assignment actions"
                  actions={[
                    ...(a.status === 'active'
                      ? [{ label: 'Close assignment', onSelect: () => handleClose(a.assignment_id || a.id), icon: XCircle }]
                      : []),
                    { label: 'Delete assignment', onSelect: () => handleDelete(a.assignment_id || a.id), icon: Trash2, danger: true },
                  ]}
                />
              )}
            </div>
          ))}
        </div>
      )}
      </section>
    </div>
  );
}

interface Roster { email: string; password: string; }

// Provision student accounts for this course: each email becomes a Cognito user
// enrolled in the course, with a one-time temp password to hand out (no signup).
function StudentsTab({ courseId }: { courseId: string }) {
  const [emails, setEmails] = useState('');
  const [busy, setBusy] = useState(false);
  const [roster, setRoster] = useState<Roster[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvNote, setCsvNote] = useState('');
  const [dropping, setDropping] = useState<string | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const actAs = isActAs(courseId);  // admin act-as: roster is view-only
  const queryClient = useQueryClient();
  const toast = useToast();

  const { data: enrolled = [] } = useQuery({
    queryKey: ['course-roster', courseId],
    queryFn: () => listStudents(courseId),
    enabled: !!courseId,
  });

  const handleDrop = async (email: string) => {
    if (!confirm(`Remove ${email} from this course? They'll lose access to its assignments.`)) return;
    setDropping(email);
    setErrors([]);
    try {
      await dropCourseStudent(courseId, email);
      queryClient.invalidateQueries({ queryKey: ['course-roster', courseId] });
      toast.success(`Removed ${email} from the course`);
    } catch {
      setErrors((e) => [...e, `Could not remove ${email}. Please try again.`]);
      toast.error(`Could not remove ${email}. Please try again.`);
    } finally {
      setDropping(null);
    }
  };

  // Mint a credential-free join link and copy it to the clipboard to share with the
  // student — one click, no password, lands straight in the first check (S-E-1.1).
  const handleJoinLink = async (email: string) => {
    setLinking(email);
    setErrors([]);
    try {
      const res = await createJoinLink(courseId, email);
      await navigator.clipboard?.writeText(res.url);
      toast.success(`Join link for ${email} copied to clipboard`);
    } catch {
      setErrors((e) => [...e, `Could not create a join link for ${email}.`]);
      toast.error(`Could not create a join link for ${email}.`);
    } finally {
      setLinking(null);
    }
  };

  // Reset & reveal: mint a fresh temp password and surface it in the credentials
  // panel (newest first, deduped by email) so a lost password is always recoverable.
  const handleReset = async (email: string) => {
    if (!confirm(`Reset the password for ${email}? Their old temporary password stops working; a new one will be shown to share.`)) return;
    setResetting(email);
    setErrors([]);
    try {
      const res = await resetStudentPassword(email);
      setRoster((prev) => [{ email: res.email, password: res.password }, ...prev.filter((r) => r.email !== res.email)]);
      toast.success(`New password generated for ${email}`);
    } catch {
      setErrors((e) => [...e, `Could not reset the password for ${email}.`]);
      toast.error(`Could not reset the password for ${email}.`);
    } finally {
      setResetting(null);
    }
  };

  // Pull every email-looking token out of a CSV/text file, regardless of column
  // layout or header row, and merge them (deduped) into the textarea for review.
  const loadCsv = async (file?: File) => {
    if (!file) return;
    setCsvNote('');
    const text = await file.text();
    const found = Array.from(new Set(
      (text.match(/[^\s,;"']+@[^\s,;"']+\.[^\s,;"']+/g) || []).map((e) => e.trim().toLowerCase())
    ));
    if (found.length === 0) {
      setCsvNote(`No email addresses found in ${file.name}.`);
      return;
    }
    setEmails((prev) => {
      const have = new Set(prev.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean));
      return [...have, ...found.filter((e) => !have.has(e))].join('\n');
    });
    setCsvNote(`Loaded ${found.length} email${found.length === 1 ? '' : 's'} from ${file.name}. Review below, then Add students.`);
  };

  const addStudents = async () => {
    const list = Array.from(new Set(
      emails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)
    ));
    if (list.length === 0) return;
    setBusy(true);
    setErrors([]);
    const added: Roster[] = [];
    const failed: string[] = [];
    let existing = 0;
    let skipped = 0;
    let done = 0;
    // Chunk large rosters so each request stays well under the edge timeout and
    // the professor sees progress; the batch endpoint handles each row resiliently.
    const CHUNK = 25;
    for (let i = 0; i < list.length; i += CHUNK) {
      const chunk = list.slice(i, i + CHUNK);
      try {
        const res = await createStudentsBatch(chunk, courseId);
        for (const r of res.results) {
          if (r.status === 'created' && r.password) added.push({ email: r.email, password: r.password });
          else if (r.status === 'exists') existing += 1;
          else if (r.status === 'skipped') skipped += 1;
          else if (r.status === 'failed') failed.push(`${r.email}: ${r.error || 'failed'}`);
        }
      } catch (err: any) {
        failed.push(...chunk.map((e) => `${e}: ${err?.message || 'request failed'}`));
      }
      done = Math.min(done + chunk.length, list.length);
      if (list.length > CHUNK) setCsvNote(`Provisioning ${done}/${list.length}…`);
    }
    setRoster((prev) => [...added, ...prev]);
    setErrors(failed);
    setEmails('');
    setCsvNote(`Done — ${added.length} new, ${existing} already enrolled${skipped ? `, ${skipped} skipped (already staff)` : ''}, ${failed.length} failed.`);
    if (added.length > 0) toast.success(`Added ${added.length} student${added.length === 1 ? '' : 's'}`);
    if (failed.length > 0) toast.error(`${failed.length} student${failed.length === 1 ? '' : 's'} could not be added — see details below.`);
    queryClient.invalidateQueries({ queryKey: ['course-roster', courseId] });
    queryClient.invalidateQueries({ queryKey: ['course', courseId] });
    setBusy(false);
  };

  const loginUrl = `${window.location.origin}${import.meta.env.BASE_URL}login`;

  const copyRow = (r: Roster) => {
    navigator.clipboard?.writeText(`Email: ${r.email}\nPassword: ${r.password}\nSign in: ${loginUrl}`);
  };
  const copyAll = () => {
    const text = roster.map((r) =>
      `Email: ${r.email}\nPassword: ${r.password}\nSign in: ${loginUrl}\n`).join('\n');
    navigator.clipboard?.writeText(text);
  };

  return (
    <div className="space-y-4">
      {!actAs && (
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
        <div>
          <h3 className="text-sm font-medium text-gray-700">Add Students</h3>
          <p className="text-xs text-gray-500 mt-1">
            Paste student emails (one per line, or comma-separated), or upload a CSV. Each gets an
            account enrolled in this course and a temporary password to share — no signup needed.
          </p>
        </div>
        <textarea
          value={emails}
          onChange={(e) => setEmails(e.target.value)}
          rows={4}
          placeholder={"student1@berkeley.edu\nstudent2@berkeley.edu"}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-y font-mono"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={addStudents}
            disabled={busy || !emails.trim()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}
            {busy ? 'Adding...' : 'Add students'}
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors disabled:opacity-50"
          >
            <Upload className="w-4 h-4" /> Upload CSV
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.txt"
            className="hidden"
            onChange={(e) => { loadCsv(e.target.files?.[0] ?? undefined); e.target.value = ''; }}
          />
        </div>
        {csvNote && <p className="text-xs text-gray-500">{csvNote}</p>}
      </div>
      )}

      {errors.length > 0 && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700 space-y-1">
          {errors.map((e, i) => <p key={i}>{e}</p>)}
        </div>
      )}

      {enrolled.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-5">
          <h3 className="text-sm font-medium text-gray-700 mb-3">Enrolled students ({enrolled.length})</h3>
          <div className="divide-y divide-gray-100 max-h-72 overflow-auto">
            {enrolled.map((s) => (
              <div key={s.email} className="flex items-center gap-3 py-2">
                <span className="flex-1 min-w-0 truncate text-sm text-gray-900">{s.email}</span>
                {!actAs && (
                <button
                  onClick={() => handleJoinLink(s.email)}
                  disabled={linking === s.email}
                  className="p-1.5 text-navy hover:bg-navy/5 rounded transition-colors disabled:opacity-50"
                  title="Copy a one-click join link (no password) to share with this student"
                >
                  {linking === s.email ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                </button>
                )}
                {!actAs && (
                <button
                  onClick={() => handleReset(s.email)}
                  disabled={resetting === s.email}
                  className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors disabled:opacity-50"
                  title="Reset & reveal a new temporary password"
                >
                  {resetting === s.email ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                </button>
                )}
                {!actAs && (
                <button
                  onClick={() => handleDrop(s.email)}
                  disabled={dropping === s.email}
                  className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-50"
                  title="Remove this student from the course"
                >
                  {dropping === s.email ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {roster.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-medium text-gray-700">Credentials to share</h3>
              <p className="text-xs text-amber-600 mt-0.5">
                Copy and share these now. They stay here until you dismiss them — and you can always
                Reset a student (key icon) to reveal a fresh password. Students sign in at {loginUrl}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                onClick={copyAll}
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 transition-colors"
              >
                <Copy className="w-3.5 h-3.5" /> Copy all
              </button>
              <button
                onClick={() => setRoster([])}
                className="text-xs px-3 py-1.5 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 transition-colors"
              >
                Dismiss
              </button>
            </div>
          </div>
          <div className="divide-y divide-gray-100">
            {roster.map((r, i) => (
              <div key={i} className="flex items-center gap-4 py-2">
                <span className="text-sm text-gray-900 flex-1 min-w-0 truncate">{r.email}</span>
                <span className="text-sm font-mono text-gray-600">{r.password}</span>
                <button
                  onClick={() => copyRow(r)}
                  className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors"
                  title="Copy this student's credentials"
                >
                  <Copy className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Performance tab: anonymized class practice analytics ─────────────────────
const _pct = (x: number) => `${Math.round((x || 0) * 100)}%`;
const ASPECT_COLOR: Record<string, string> = {
  recall: 'bg-blue-500', application: 'bg-purple-500', depth: 'bg-amber-500', authenticity: 'bg-green-500',
};

// Gap note for a weak sub-topic (P-P-2.1): likely cause + evidence, fetched lazily
// when the topic's drill is open. Isolated so each weak topic fetches its own note.
// `clustersOnly` shows just the recurring reasoning-error clusters (with quotes),
// hiding the "likely cause" headline and prerequisite chips. The causal-branches
// side panel uses it — its contributor claim comes from the regression, not from
// these averages, so showing a second, averages-based cause there would mislead.
function GapNotePanel({ courseId, conceptId, clustersOnly = false }: { courseId: string; conceptId: string; clustersOnly?: boolean }) {
  const { data: note, isLoading } = useQuery({
    queryKey: ['gap-note', courseId, conceptId],
    queryFn: () => getGapNote(courseId, conceptId),
    enabled: !!courseId && !!conceptId,
    staleTime: 5 * 60 * 1000,
  });

  if (isLoading) {
    return <p className="text-xs text-gray-400 py-2">Analyzing the gap…</p>;
  }
  if (!note) return null;

  return (
    <div className={clustersOnly ? '' : 'mt-3 pt-3 border-t border-gray-100'}>
      {!clustersOnly && <p className="text-[11px] uppercase tracking-wide text-rose-400 mb-1">Gap note — likely cause</p>}
      {!clustersOnly && <p className="text-sm text-gray-800 font-medium mb-2">{note.headline}</p>}

      {!clustersOnly && note.prereq_causes.length > 0 && (
        <div className="mb-2">
          <p className="text-[11px] text-gray-400 mb-1">Weak prerequisites</p>
          <ul className="flex flex-wrap gap-1.5">
            {note.prereq_causes.map((p) => (
              <li key={p.label} className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-100 px-2 py-0.5 text-[11px] text-rose-700">
                {p.label} <span className="text-rose-400">{_pct(p.mastery)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {note.error_clusters.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] text-gray-400">Recurring reasoning errors</p>
          {note.error_clusters.slice(0, 3).map((c) => (
            <div key={c.cause} className="rounded-lg bg-gray-50 border border-gray-100 px-3 py-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-gray-800">{c.cause}</span>
                <span className="text-[11px] text-gray-500 tabular-nums">{c.students} student{c.students === 1 ? '' : 's'}</span>
              </div>
              {c.evidence.length > 0 && (
                <ul className="mt-1 space-y-1">
                  {c.evidence.map((ex, i) => (
                    <li key={i} className="text-[11px] text-gray-500 italic border-l-2 border-gray-200 pl-2">“{ex}”</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      ) : note.clustering_unavailable ? (
        <p className="text-[11px] text-gray-400 italic">Error analysis unavailable right now — prerequisite trace shown above.</p>
      ) : note.prereq_causes.length === 0 ? (
        <p className="text-[11px] text-gray-400 italic">No single cause stands out yet ({note.evidence_count} weak response{note.evidence_count === 1 ? '' : 's'} examined).</p>
      ) : null}
    </div>
  );
}

// Mastery across modules for one sub-topic (P-P-1.4). Reused by the heat-map drill
// and the causal-branches side panel.
function ModuleTrend({ sub, modules }: { sub: SubtopicDrill; modules: string[] }) {
  const fill = (p: number) => (p >= 0.7 ? 'bg-emerald-500' : p >= 0.4 ? 'bg-amber-400' : 'bg-rose-500');
  return (
    <div className="flex items-end gap-2">
      {orderDrillSeries(sub, modules).map((m) => (
        <div key={m.module} className="flex flex-col items-center gap-1 w-16">
          <div className="w-full h-16 bg-gray-100 rounded flex items-end overflow-hidden" title={`${_pct(m.pct_mastered)} mastered · n=${m.n_students}`}>
            <div className={`w-full ${fill(m.pct_mastered)}`} style={{ height: _pct(m.pct_mastered) }} />
          </div>
          <span className="text-[10px] text-gray-500 truncate w-full text-center" title={m.module}>{m.module}</span>
          <span className="text-[10px] font-mono text-gray-600">{_pct(m.pct_mastered)}</span>
        </div>
      ))}
    </div>
  );
}

// The per-topic detail the causal-branches side panel reuses from the old heat-map:
// named-vs-mastered share, the module trend (lazily fetched), and reasoning-error
// clusters. Keeps those four capabilities reachable once the heat-map is gated off.
function TopicDetail({ courseId, conceptId, label, perf }: { courseId: string; conceptId: string; label: string; perf: CoursePerformance }) {
  const stat = perf.topics.find((t) => (t.concept_id ?? t.label) === conceptId) ?? perf.topics.find((t) => t.label === label);
  const [showTrend, setShowTrend] = useState(false);
  const { data: drill } = useQuery({
    queryKey: ['course-drill', courseId],
    queryFn: () => getCourseDrill(courseId),
    enabled: !!courseId && showTrend,
  });
  const sub = drill?.subtopics.find((s) => s.label === (stat?.label ?? label));

  return (
    <div className="space-y-3">
      {stat && !stat.low_evidence && (
        <div>
          <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">Named vs mastered</p>
          <div className="h-2.5 bg-gray-100 rounded-full overflow-hidden relative">
            <div className="absolute inset-y-0 left-0 rounded-full bg-gray-300" style={{ width: _pct(stat.pct_named ?? stat.pct_students) }} />
            <div className="absolute inset-y-0 left-0 rounded-full bg-emerald-500" style={{ width: _pct(stat.pct_mastered ?? 0) }} />
          </div>
          <p className="text-[11px] text-gray-500 mt-1 tabular-nums">
            <span className="font-semibold text-emerald-700">{_pct(stat.pct_mastered ?? 0)}</span> mastered ·{' '}
            {_pct(stat.pct_named ?? stat.pct_students)} merely named
          </p>
        </div>
      )}

      <div>
        <button type="button" aria-expanded={showTrend} onClick={() => setShowTrend((v) => !v)}
          className="text-[12px] font-medium text-gray-600">
          {showTrend ? '▾' : '▸'} Mastery across modules
        </button>
        {showTrend && (
          <div className="mt-2">
            {!drill ? (
              <p className="text-xs text-gray-400">Loading trend…</p>
            ) : !sub || sub.by_module.length === 0 ? (
              <p className="text-xs text-gray-400">No cross-module data for this topic yet.</p>
            ) : (
              <ModuleTrend sub={sub} modules={drill.modules} />
            )}
          </div>
        )}
      </div>

      <div>
        <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">Recurring reasoning errors</p>
        <GapNotePanel courseId={courseId} conceptId={conceptId} clustersOnly />
      </div>
    </div>
  );
}

// Participation pull (T-I-1.1): unique starters / completers / repeat users,
// separable per check and over time. Shown above the practice-test analytics.
function ParticipationPanel({ courseId }: { courseId: string }) {
  const { data } = useQuery({
    queryKey: ['course-participation', courseId],
    queryFn: () => getCourseParticipation(courseId),
    enabled: !!courseId,
  });
  if (!data || data.totals.checks === 0) return null;
  const t = data.totals;
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5 mb-4">
      <div className="flex items-baseline justify-between mb-3">
        <h3 className="text-sm font-semibold text-gray-900">Participation</h3>
        <span className="text-xs text-gray-500 tabular-nums">
          {t.unique_students} student{t.unique_students === 1 ? '' : 's'} ·{' '}
          {t.returning_students} returning across checks
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 border-b border-gray-100">
              <th className="py-1.5 pr-3 font-medium">Check</th>
              <th className="py-1.5 px-3 font-medium text-right">Started</th>
              <th className="py-1.5 px-3 font-medium text-right">Completed</th>
              <th className="py-1.5 px-3 font-medium text-right">Completion</th>
              <th className="py-1.5 pl-3 font-medium text-right" title="Students who started this check more than once">Repeat</th>
            </tr>
          </thead>
          <tbody>
            {data.checks.map((c) => (
              <tr key={c.assignment_id} className="border-b border-gray-50 last:border-0">
                <td className="py-1.5 pr-3 text-gray-900">{c.assignment_title || 'Untitled check'}</td>
                <td className="py-1.5 px-3 text-right tabular-nums text-gray-700">{c.starters}</td>
                <td className="py-1.5 px-3 text-right tabular-nums text-gray-700">{c.completers}</td>
                <td className="py-1.5 px-3 text-right tabular-nums text-gray-700">{Math.round(c.completion_rate * 100)}%</td>
                <td className="py-1.5 pl-3 text-right tabular-nums text-gray-700">{c.repeat}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PerformanceTab({ courseId }: { courseId: string }) {
  const actAs = isActAs(courseId);  // admin act-as: analytics are view-only (no flagging)
  const { data, isLoading } = useQuery({
    queryKey: ['course-performance', courseId],
    queryFn: () => getCoursePerformance(courseId),
    enabled: !!courseId,
  });
  // Drill-down: clicking a topic reveals its mastery across modules (P-P-1.4).
  const [drillTopic, setDrillTopic] = useState<string | null>(null);
  const { data: drill } = useQuery({
    queryKey: ['course-drill', courseId],
    queryFn: () => getCourseDrill(courseId),
    enabled: !!courseId && drillTopic !== null,
  });

  // Topics flagged to revisit (P-P-4.1).
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data: flagData } = useQuery({
    queryKey: ['course-flags', courseId],
    queryFn: () => listFlags(courseId),
    enabled: !!courseId,
  });
  const flags = flagData?.flags ?? [];
  const flaggedIds = new Set(flags.map((f) => f.concept_id));
  const flagMutation = useMutation({
    mutationFn: (t: TopicStat) =>
      createFlag(courseId, { concept_id: t.concept_id ?? t.label, label: t.label }),
    onSuccess: (_res, t) => {
      queryClient.invalidateQueries({ queryKey: ['course-flags', courseId] });
      toast.success(`Flagged "${t.label}" to revisit`);
    },
    onError: () => toast.error('Could not flag this topic'),
  });

  if (isLoading) {
    return <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-sm text-gray-500">Loading performance…</div>;
  }

  const n = data?.practice_takers ?? 0;
  if (!data || n === 0) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
        <BarChart3 className="w-12 h-12 text-gray-300 mx-auto mb-4" />
        <h3 className="text-lg font-medium text-gray-900 mb-2">No completed tests yet</h3>
        <p className="text-sm text-gray-500 max-w-md mx-auto">
          Once students complete a <span className="font-medium">test</span> (practice, assignment, or exam), this shows
          anonymized class performance — topic coverage and how many students reach recall, application, and in-depth understanding.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-900">Class performance</h3>
        <span className="text-xs text-gray-500">Anonymized · n = {n} student{n === 1 ? '' : 's'}</span>
      </div>

      {/* Causal branches (P-P-2.x) — behind a flag until confirmed links exist.
          When on, it replaces the heat-map + top-gaps below; those four
          capabilities (named-vs-mastered, module trend, flagging, error clusters)
          stay reachable via its side panel. */}
      {CAUSAL_BRANCHES && (
        <CausalBranches
          courseId={courseId}
          renderTopicDetail={(conceptId, label) => (
            <TopicDetail courseId={courseId} conceptId={conceptId} label={label} perf={data} />
          )}
        />
      )}

      {/* Participation warning + top gaps / class-even note (P-P-5.2 / 1.1 / 1.2) */}
      {(() => {
        const s = summarizeClassView(data);
        return (
          <>
            {s.participationWarning && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
                {s.participationWarning}
              </div>
            )}
            {s.even ? (
              <div className="rounded-lg bg-blue-50 border border-blue-100 px-3 py-2 text-xs text-blue-800">
                {s.evenMessage}
              </div>
            ) : !CAUSAL_BRANCHES && s.gaps.length > 0 ? (
              <div className="bg-white rounded-xl border border-gray-200 p-5">
                <h4 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-2">Top gaps to discuss</h4>
                <ol className="space-y-1">
                  {s.gaps.map((t) => (
                    <li key={t.label} className="flex items-center justify-between text-sm">
                      <span className="text-gray-800">{t.label}</span>
                      <span className="text-xs text-rose-600">{_pct(t.pct_mastered ?? 0)} mastered</span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </>
        );
      })()}

      {/* Flagged to revisit (P-P-4.1) */}
      {flags.length > 0 && (
        <div className="bg-white rounded-xl border border-amber-200 p-5">
          <h4 className="text-xs font-bold uppercase tracking-wide text-amber-600 mb-2 flex items-center gap-1.5">
            <Flag className="w-3.5 h-3.5" fill="currentColor" /> Flagged to revisit
          </h4>
          <ul className="flex flex-wrap gap-2">
            {flags.map((f) => (
              <li key={f.flag_id} className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs text-amber-800">
                {f.label ?? f.concept_id}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-gray-400 mt-2">
            These carry over to the GSI section view once that role ships.
          </p>
        </div>
      )}

      {/* Cognitive aspects */}
      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <h4 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1">Cognitive aspects</h4>
        <p className="text-xs text-gray-500 mb-4">Bar = share of students reaching the aspect; number is the class average.</p>
        <div className="space-y-4">
          {data.aspects.map((a) => (
            <div key={a.key}>
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-gray-800">{a.label}</span>
                <span className="text-xs text-gray-500">{_pct(a.pct_students)} of students · avg {_pct(a.avg_score)}</span>
              </div>
              <p className="text-xs text-gray-400 mb-1">{a.description}</p>
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                <div className={`h-full rounded-full ${ASPECT_COLOR[a.key] ?? 'bg-blue-500'}`} style={{ width: _pct(a.pct_students) }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Topic heat-map — Mastered % per topic, colored by band; Named shown behind.
          Replaced by the causal-branches view when CAUSAL_BRANCHES is on. */}
      {!CAUSAL_BRANCHES && (() => {
        // Heat-map bands (by mastery). Fall back to pct_mastered when band absent.
        const bandOf = (t: TopicStat) => t.band ?? (
          (t.pct_mastered ?? 0) >= 0.7 ? 'well_understood'
          : (t.pct_mastered ?? 0) >= 0.4 ? 'developing' : 'needs_revision');
        const fill: Record<string, string> = {
          well_understood: 'bg-emerald-500', developing: 'bg-amber-400', needs_revision: 'bg-rose-500',
        };
        const textc: Record<string, string> = {
          well_understood: 'text-emerald-600', developing: 'text-amber-600', needs_revision: 'text-rose-600',
        };
        // Topics flagged for class discussion: needs_revision with enough evidence.
        const revise = data.topics.filter((t) => bandOf(t) === 'needs_revision' && !t.low_evidence);
        return (
          <div className="bg-white rounded-xl border border-gray-200 p-5">
            <div className="flex items-baseline justify-between mb-1">
              <h4 className="text-xs font-bold uppercase tracking-wide text-gray-400">Topic heat-map</h4>
              <div className="flex items-center gap-3 text-[11px] text-gray-500">
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" /> understood</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block" /> developing</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block" /> needs revision</span>
              </div>
            </div>
            <p className="text-xs text-gray-500 mb-3">
              Each bar = % of students who <span className="font-medium text-emerald-700">mastered</span> the topic
              (full reasoning, EDS &ge; {_pct(data.bar)}); the faint bar behind is % who merely <span className="font-medium">named</span> it.
            </p>
            {revise.length > 0 && (
              <div className="mb-4 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                <span className="font-semibold">Needs class discussion:</span>{' '}
                {revise.map((t) => t.label).join(', ')} — students name these but can't yet explain the reasoning.
              </div>
            )}
            {data.topics.length === 0 ? (
              <p className="text-sm text-gray-400">No graded topics yet.</p>
            ) : (
              <div className="space-y-3">
                {data.topics.map((t) => {
                  const b = bandOf(t);
                  const open = drillTopic === t.label;
                  const sub = drill?.subtopics.find((s) => s.label === t.label);
                  const flagged = flaggedIds.has(t.concept_id ?? t.label);
                  return (
                    <div key={t.label}>
                     <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setDrillTopic(open ? null : t.label)}
                        title="Show mastery across modules"
                        className="flex-1 min-w-0 flex items-center gap-3 text-left rounded px-1 py-0.5 hover:bg-gray-50"
                      >
                        <span className="text-sm text-gray-700 w-44 flex-shrink-0 truncate flex items-center gap-1">
                          {open ? <ChevronDown className="w-3 h-3 text-gray-400" /> : <ChevronRight className="w-3 h-3 text-gray-300" />}
                          <span className="truncate" title={t.label}>{t.label}</span>
                        </span>
                        <div className="flex-1 h-2.5 bg-gray-100 rounded-full overflow-hidden relative">
                          <div className="absolute inset-y-0 left-0 rounded-full bg-gray-300" style={{ width: _pct(t.pct_named ?? t.pct_students) }} />
                          <div className={`absolute inset-y-0 left-0 rounded-full ${fill[b]}`} style={{ width: _pct(t.pct_mastered ?? 0) }} />
                        </div>
                        {t.low_evidence ? (
                          <span className="text-[11px] text-gray-400 w-28 text-right italic" title={`only ${t.n_attempted} response(s)`}>not enough evidence</span>
                        ) : (
                          <span className="text-xs font-mono w-28 text-right tabular-nums">
                            <span className={`${textc[b]} font-semibold`}>{_pct(t.pct_mastered ?? 0)}</span>
                            <span className="text-gray-400"> / {_pct(t.pct_named ?? t.pct_students)}</span>
                          </span>
                        )}
                      </button>
                      {!actAs && (
                      <button
                        type="button"
                        disabled={flagged || flagMutation.isPending}
                        onClick={() => flagMutation.mutate(t)}
                        title={flagged ? 'Already flagged to revisit' : 'Flag this topic to revisit'}
                        aria-label={flagged ? `${t.label} flagged to revisit` : `Flag ${t.label} to revisit`}
                        className={`flex-shrink-0 p-1 rounded hover:bg-gray-100 ${flagged ? 'text-amber-500 cursor-default' : 'text-gray-300 hover:text-amber-500'}`}
                      >
                        <Flag className="w-3.5 h-3.5" fill={flagged ? 'currentColor' : 'none'} />
                      </button>
                      )}
                     </div>
                      {open && (
                        <div className="mt-1 ml-5 pl-3 border-l-2 border-gray-100">
                          {!drill ? (
                            <p className="text-xs text-gray-400 py-1">Loading trend…</p>
                          ) : !sub || sub.by_module.length === 0 ? (
                            <p className="text-xs text-gray-400 py-1">No cross-module data for this topic yet.</p>
                          ) : (
                            <div className="py-1">
                              <p className="text-[11px] uppercase tracking-wide text-gray-400 mb-2">Mastery across modules</p>
                              <ModuleTrend sub={sub} modules={drill.modules} />
                            </div>
                          )}
                          {b === 'needs_revision' && !t.low_evidence && (
                            <GapNotePanel courseId={courseId} conceptId={t.concept_id ?? t.label} />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      <p className="text-xs text-gray-400 leading-relaxed">
        <span className="font-medium">Named</span> = recalled the topic's concepts; <span className="font-medium">Mastered</span> =
        demonstrated it on the full EDS rubric (concepts + causal links), the same score students receive. A student can name a topic
        without mastering it, so Mastered is the stricter, truer figure. Aspects: <span className="font-medium">Recall</span> = concepts named,
        <span className="font-medium"> Application</span> = causal links. Mastery bar = {_pct(data.bar)}. All figures are aggregated
        across students — no individual results are shown.
      </p>
    </div>
  );
}
