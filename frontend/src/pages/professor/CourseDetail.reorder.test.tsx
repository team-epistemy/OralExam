import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialsTab } from './CourseDetail';
import { ToastProvider } from '../../components/Toast';
import type { Material } from '../../api/materials';

const mk = (id: string, name: string): Material => ({
  material_id: id, display_name: name, current_version_id: `v-${id}`, status: 'ready', source_type: 'csv',
});

let serverOrder: Material[];
let putFails: boolean;
let putBodies: string[][];
const fetchMock = vi.fn();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function installFetch() {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    const path = decodeURIComponent(new URL(url, 'http://x').pathname);
    if (method === 'GET' && path.endsWith('/api/courses/c1/graph/documents')) return json({ documents: [] });
    if (method === 'GET' && path.endsWith('/courses/CS101/materials')) return json(serverOrder);
    if (method === 'PUT' && path.endsWith('/api/courses/c1/materials/order')) {
      const ids: string[] = JSON.parse(String(init?.body)).material_ids;
      putBodies.push(ids);
      if (putFails) return json({ detail: 'Bad request' }, 400);
      serverOrder = ids.map((id) => serverOrder.find((m) => m.material_id === id)!);
      return json({ material_ids: ids });
    }
    return json({ detail: 'not found' }, 404);
  });
}

// Mirrors CourseDetail: the list comes from the ['materials', courseId, name] query.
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
      <ToastProvider>
        <MemoryRouter><Harness /></MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const names = () => screen.getAllByText(/^Doc [ABC]$/).map((el) => el.textContent);

beforeEach(() => {
  serverOrder = [mk('a', 'Doc A'), mk('b', 'Doc B'), mk('c', 'Doc C')];
  putFails = false;
  putBodies = [];
  fetchMock.mockReset();
  installFetch();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('MaterialsTab reorder', () => {
  it('disables up on the first row and down on the last', async () => {
    renderTab();
    await waitFor(() => expect(names()).toEqual(['Doc A', 'Doc B', 'Doc C']));
    expect(screen.getByRole('button', { name: 'Move Doc A up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Doc C down' })).toBeDisabled();
    expect(screen.getByText(/only changes how the list is shown/)).toBeInTheDocument();
  });

  it('moves a document and persists the full order', async () => {
    renderTab();
    await waitFor(() => expect(names()).toEqual(['Doc A', 'Doc B', 'Doc C']));
    fireEvent.click(screen.getByRole('button', { name: 'Move Doc C up' }));
    await waitFor(() => expect(names()).toEqual(['Doc A', 'Doc C', 'Doc B']));
    await waitFor(() => expect(putBodies).toEqual([['a', 'c', 'b']]));
    // After the refetch the server's (now saved) order is shown.
    await waitFor(() => expect(names()).toEqual(['Doc A', 'Doc C', 'Doc B']));
  });

  it('reverts and shows an error when saving fails', async () => {
    putFails = true;
    renderTab();
    await waitFor(() => expect(names()).toEqual(['Doc A', 'Doc B', 'Doc C']));
    fireEvent.click(screen.getByRole('button', { name: 'Move Doc A down' }));
    await waitFor(() => expect(putBodies).toEqual([['b', 'a', 'c']]));
    await waitFor(() => expect(screen.getByText(/Could not save the new order/)).toBeInTheDocument());
    await waitFor(() => expect(names()).toEqual(['Doc A', 'Doc B', 'Doc C']));
  });

  it('hides the reorder hint for a single document', async () => {
    serverOrder = [mk('a', 'Doc A')];
    renderTab();
    await waitFor(() => expect(names()).toEqual(['Doc A']));
    const row = screen.getByText('Doc A').closest('div.flex.items-center') as HTMLElement;
    expect(within(row).getByRole('button', { name: 'Move Doc A up' })).toBeDisabled();
    expect(screen.queryByText(/only changes how the list is shown/)).not.toBeInTheDocument();
  });
});
