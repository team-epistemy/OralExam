import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialsTab } from './CourseDetail';
import { ToastProvider } from '../../components/Toast';
import type { Material } from '../../api/materials';

let server: Material[];
let putFails: boolean;
let puts: { id: string; week: number }[];
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function installFetch() {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    const path = decodeURIComponent(new URL(url, 'http://x').pathname);
    if (method === 'GET' && path.endsWith('/api/courses/c1/graph/documents')) return json({ documents: [] });
    if (method === 'GET' && path.endsWith('/courses/CS101/materials')) return json(server);
    const m = path.match(/\/api\/materials\/([^/]+)\/week$/);
    if (method === 'PUT' && m) {
      const week = JSON.parse(String(init?.body)).week;
      puts.push({ id: m[1], week });
      if (putFails) return json({ detail: 'Bad request' }, 400);
      server = server.map((x) => (x.material_id === m[1] ? { ...x, week } : x));
      return json({ material_id: m[1], week });
    }
    return json({ detail: 'not found' }, 404);
  });
}

function Harness() {
  const queryClient = useQueryClient();
  const { data: materials = [] } = useQuery({
    queryKey: ['materials', 'c1', 'CS101'],
    queryFn: async () => (await fetch('/orgs/o/courses/CS101/materials')).json() as Promise<Material[]>,
  });
  return <MaterialsTab materials={materials} courseId="c1" courseName="CS101" syllabus={null} queryClient={queryClient} />;
}

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider><MemoryRouter><Harness /></MemoryRouter></ToastProvider>
    </QueryClientProvider>,
  );
}

const picker = (name: string) => screen.findByLabelText(`Week for ${name}`) as Promise<HTMLSelectElement>;

describe('MaterialsTab week picker', () => {
  beforeEach(() => {
    server = [
      { material_id: 'a', display_name: 'Doc A', current_version_id: 'v-a', status: 'ready', source_type: 'csv' },
      { material_id: 'b', display_name: 'Doc B', current_version_id: 'v-b', status: 'ready', source_type: 'csv', week: 4 },
    ];
    putFails = false;
    puts = [];
    installFetch();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('defaults unassigned materials to Week 0 and offers weeks 0–30', async () => {
    renderTab();
    const a = await picker('Doc A');
    expect(a.value).toBe('0');
    expect((await picker('Doc B')).value).toBe('4');
    const opts = Array.from(a.options).map((o) => o.value);
    expect(opts[0]).toBe('0');
    expect(opts[opts.length - 1]).toBe('30');
    expect(opts).toHaveLength(31);
  });

  it('saves the chosen week', async () => {
    renderTab();
    fireEvent.change(await picker('Doc A'), { target: { value: '12' } });
    await waitFor(() => expect(puts).toEqual([{ id: 'a', week: 12 }]));
    await waitFor(async () => expect((await picker('Doc A')).value).toBe('12'));
  });

  it('reverts and warns when the save fails', async () => {
    putFails = true;
    renderTab();
    fireEvent.change(await picker('Doc B'), { target: { value: '9' } });
    await screen.findByText(/Could not save the week/);
    await waitFor(async () => expect((await picker('Doc B')).value).toBe('4'));
  });
});
