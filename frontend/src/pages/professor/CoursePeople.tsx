import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Trash2, UserPlus } from 'lucide-react';
import { useToast } from '../../components/Toast';
import { addMember, listMembers, removeMember, type MemberRole } from '../../api/members';
import { isActAs } from '../../lib/actAs';

const ROLE_LABEL: Record<MemberRole, string> = { instructor: 'Instructor', gsi: 'GSI' };
const ROLE_BADGE: Record<MemberRole, string> = {
  instructor: 'bg-blue-100 text-blue-800',
  gsi: 'bg-purple-100 text-purple-800',
};

const errMsg = (e: unknown, fallback: string) =>
  (e instanceof Error && e.message) ? e.message : fallback;

// Course staff: everyone listed has full access to the course. Professors can
// add a colleague/GSI by email (the account must already exist) or remove one.
export default function CoursePeople({ courseId }: { courseId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MemberRole>('instructor');
  const [confirming, setConfirming] = useState<string | null>(null);
  const actAs = isActAs(courseId);  // admin act-as: staff list is view-only

  const queryKey = ['course-members', courseId];
  const { data: members = [], isLoading, error: loadError } = useQuery({
    queryKey,
    queryFn: () => listMembers(courseId),
    enabled: !!courseId,
  });

  const add = useMutation({
    mutationFn: () => addMember(courseId, email, role),
    onSuccess: (res) => {
      setEmail('');
      setRole('instructor');
      queryClient.invalidateQueries({ queryKey });
      toast.success(`Added ${res.email}`);
    },
  });

  const remove = useMutation({
    mutationFn: (appUserId: string) => removeMember(courseId, appUserId),
    onSuccess: () => {
      setConfirming(null);
      queryClient.invalidateQueries({ queryKey });
      toast.success('Removed from the course');
    },
  });

  const instructorCount = members.filter((m) => m.role === 'instructor').length;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || add.isPending) return;
    add.mutate();
  };

  return (
    <div className="space-y-4">
      {!actAs && (
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
        <div>
          <h3 className="text-sm font-medium text-gray-700">Add someone</h3>
          <p className="text-xs text-gray-500 mt-1">
            Add a co-instructor or GSI by the email of their existing staff account.
          </p>
        </div>
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
          <input
            type="email"
            value={email}
            onChange={(e) => { setEmail(e.target.value); if (add.isError) add.reset(); }}
            placeholder="colleague@berkeley.edu"
            aria-label="Email"
            className="flex-1 min-w-[14rem] px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as MemberRole)}
            aria-label="Role"
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="instructor">Instructor</option>
            <option value="gsi">GSI</option>
          </select>
          <button
            type="submit"
            disabled={!email.trim() || add.isPending}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            {add.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
            {add.isPending ? 'Adding...' : 'Add'}
          </button>
        </form>
        {add.isError && (
          <p role="alert" className="text-xs text-red-600">{errMsg(add.error, 'Could not add this person.')}</p>
        )}
      </div>
      )}

      <div className="bg-white rounded-xl border border-gray-200 p-5">
        <h3 className="text-sm font-medium text-gray-700">People ({members.length})</h3>
        <p className="text-xs text-gray-500 mt-1 mb-3">Everyone listed here has full access to this course.</p>
        {isLoading ? (
          <p className="text-sm text-gray-500">Loading...</p>
        ) : loadError ? (
          <p role="alert" className="text-sm text-red-600">{errMsg(loadError, 'Could not load people.')}</p>
        ) : (
          <div className="divide-y divide-gray-100">
            {members.map((m) => {
              const lastInstructor = m.role === 'instructor' && instructorCount <= 1;
              const isConfirming = confirming === m.app_user_id;
              const removing = remove.isPending && remove.variables === m.app_user_id;
              return (
                <div key={m.app_user_id} className="py-2">
                  <div className="flex items-center gap-3">
                    <span className="flex-1 min-w-0 truncate text-sm text-gray-900">{m.email}</span>
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${ROLE_BADGE[m.role] ?? 'bg-gray-100 text-gray-700'}`}>
                      {ROLE_LABEL[m.role] ?? m.role}
                    </span>
                    {!actAs && (isConfirming ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-gray-600">Remove?</span>
                        <button
                          onClick={() => remove.mutate(m.app_user_id)}
                          disabled={removing}
                          className="inline-flex items-center gap-1 text-xs px-2 py-1 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
                        >
                          {removing && <Loader2 className="w-3 h-3 animate-spin" />} Confirm
                        </button>
                        <button
                          onClick={() => { setConfirming(null); remove.reset(); }}
                          disabled={removing}
                          className="text-xs px-2 py-1 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => { remove.reset(); setConfirming(m.app_user_id); }}
                        disabled={lastInstructor}
                        aria-label={`Remove ${m.email}`}
                        className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                        title={lastInstructor ? 'A course must keep at least one instructor' : 'Remove from this course'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ))}
                  </div>
                  {isConfirming && remove.isError && (
                    <p role="alert" className="text-xs text-red-600 mt-1">{errMsg(remove.error, 'Could not remove this person.')}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
