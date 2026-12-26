import { describe, it, expect, beforeEach } from 'vitest';
import { setActAs, isActAs, syncActAsEditable, getActAs, clearActAs } from './actAs';

describe('admin act-as edit mode', () => {
  beforeEach(() => { clearActAs(); setActAs({ course_id: 'c1', course_name: 'CS101' }); });

  it('is read-only by default', () => {
    expect(isActAs('c1')).toBe(true);
    expect(isActAs()).toBe(true);
  });

  it('shows edit controls once the course has admin support on', () => {
    expect(syncActAsEditable('c1', true)).toBe(true);
    expect(isActAs('c1')).toBe(false);
    expect(getActAs()?.editable).toBe(true);
    expect(syncActAsEditable('c1', true)).toBe(false);   // no-op when unchanged
  });

  it('goes back to read-only when support is turned off', () => {
    syncActAsEditable('c1', true);
    syncActAsEditable('c1', false);
    expect(isActAs('c1')).toBe(true);
  });

  it('ignores other courses and normal (non-act-as) sessions', () => {
    expect(syncActAsEditable('c2', true)).toBe(false);
    expect(isActAs('c2')).toBe(false);
    clearActAs();
    expect(syncActAsEditable('c1', true)).toBe(false);
    expect(isActAs('c1')).toBe(false);
  });
});
