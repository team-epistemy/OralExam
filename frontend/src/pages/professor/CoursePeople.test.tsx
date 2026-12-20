import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CoursePeople from './CoursePeople';
import { addMember, listMembers, removeMember } from '../../api/members';

type Member = { app_user_id: string; email: string; role: 'instructor' | 'gsi'; created_at: string | null };

let members: Member[];
const fetchMock = vi.fn();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Minimal fake of the members endpoints, backed by the `members` array.
function installFetch() {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    const path = new URL(url, 'http://x').pathname;
    if (method === 'GET' && path.endsWith('/api/courses/c1/members')) return json({ members });
    if (method === 'POST' && path.endsWith('/api/courses/c1/members')) {
      const body = JSON.parse(String(init?.body));
      if (body.email === 'nobody@x.edu') {
        return json({ detail: 'no account with that email in this organization; ask a platform admin to create it first' }, 400);
      }
      const m: Member = { app_user_id: `u${members.length + 1}`, email: body.email, role: body.role, created_at: null };
      members = [...members, m];
      return json({ app_user_id: m.app_user_id, email: m.email, role: m.role });
    }
    const del = path.match(/\/api\/courses\/c1\/members\/([^/]+)$/);
    if (method === 'DELETE' && del) {
      members = members.filter((m) => m.app_user_id !== del[1]);
      return json({ removed: del[1] });
    }
    return json({ detail: 'not found' }, 404);
  });
}

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CoursePeople courseId="c1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  members = [
    { app_user_id: 'u1', email: 'prof@x.edu', role: 'instructor', created_at: null },
    { app_user_id: 'u2', email: 'gsi@x.edu', role: 'gsi', created_at: null },
  ];
  fetchMock.mockReset();
  installFetch();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('members API', () => {
  it('lists, adds and removes via the course members endpoints', async () => {
    expect((await listMembers('c1')).map((m) => m.email)).toEqual(['prof@x.edu', 'gsi@x.edu']);
    await addMember('c1', '  new@x.edu ', 'gsi');
    const [, postInit] = fetchMock.mock.calls[1];
    expect(postInit.method).toBe('POST');
    expect(JSON.parse(postInit.body)).toEqual({ email: 'new@x.edu', role: 'gsi' });
    expect(await removeMember('c1', 'u2')).toEqual({ removed: 'u2' });
    expect(fetchMock.mock.calls[2][1].method).toBe('DELETE');
  });

  it('surfaces the backend detail as the error message', async () => {
    await expect(addMember('c1', 'nobody@x.edu', 'instructor')).rejects.toThrow(/no account with that email/);
  });
});

describe('CoursePeople panel', () => {
  it('renders members with role badges and the access note', async () => {
    renderPanel();
    expect(await screen.findByText('prof@x.edu')).toBeInTheDocument();
    expect(screen.getByText('gsi@x.edu')).toBeInTheDocument();
    expect(screen.getByText('Instructor', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('GSI', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('Everyone listed here has full access to this course.')).toBeInTheDocument();
  });

  it('disables removing the last remaining instructor', async () => {
    renderPanel();
    expect(await screen.findByRole('button', { name: 'Remove prof@x.edu' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove gsi@x.edu' })).toBeEnabled();
  });

  it('adds a member (role defaults to Instructor) and refreshes the list', async () => {
    renderPanel();
    await screen.findByText('prof@x.edu');
    expect((screen.getByLabelText('Role') as HTMLSelectElement).value).toBe('instructor');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'co@x.edu' } });
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));
    expect(await screen.findByText('co@x.edu')).toBeInTheDocument();
    // With a second instructor, the first one becomes removable.
    expect(screen.getByRole('button', { name: 'Remove prof@x.edu' })).toBeEnabled();
  });

  it('shows the backend detail inline when adding fails', async () => {
    renderPanel();
    await screen.findByText('prof@x.edu');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'nobody@x.edu' } });
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/ask a platform admin to create it first/);
  });

  it('removes a member only after confirming', async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove gsi@x.edu' }));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByText('gsi@x.edu')).not.toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([u, init]) => init?.method === 'DELETE' && String(u).endsWith('/members/u2'))).toBe(true);
  });
});
