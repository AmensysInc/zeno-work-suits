'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Download, Folder, Search, ShieldAlert, X } from 'lucide-react';
import { useData, useMe, useProjects } from '@/hooks/data';
import { label, statuses, type Issue, type Sprint, type User } from '@/types';
import { PageBar, PageBody } from '@/components/layout/page';
import { Avatar, Empty, State } from '@/components/ui/display';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusIcon } from '@/components/ui/glyphs';
import { FilterChip } from '@/components/issues/filters';
import IssueList from '@/components/issues/issue-list';
import { exportIssuesXlsx } from '@/lib/export-issues';

/** URL params this page reads; each maps straight onto a GET /issues filter. */
const keys = ['q', 'project', 'assignee', 'reporter', 'sprint', 'status', 'from', 'to'] as const;
type Key = (typeof keys)[number];

const statusParam = (status: string) => (status === 'OPEN' ? statuses.filter((s) => s !== 'DONE') : status ? [status] : []);

/** Admins: every issue in the workspace, filtered by project, people, sprint, status and due date. */
export default function AllIssuesPage() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();
  const admin = me.data?.role === 'ADMIN';
  const get = (k: Key) => params.get(k) ?? '';

  const setParams = (patch: Partial<Record<Key, string>>) => {
    // Read the live URL, not this render's params: the search debounce may fire later.
    const next = new URLSearchParams(window.location.search);
    const project = next.get('project') ?? '';
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    // A sprint belongs to one project; drop it when the project changes.
    if ('project' in patch && patch.project !== project) next.delete('sprint');
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  // Type freely; the URL (and the request) follows after a short pause.
  const [text, setText] = useState(get('q'));
  useEffect(() => setText(get('q')), [params]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (text.trim() === get('q')) return;
    const t = setTimeout(() => setParams({ q: text.trim() }), 300);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const api = new URLSearchParams();
  if (get('q')) api.set('q', get('q'));
  if (get('project')) api.set('project_id', get('project'));
  if (get('assignee')) api.set('assignee', get('assignee'));
  if (get('reporter')) api.set('reporter_id', get('reporter'));
  if (get('sprint')) api.set('sprint', get('sprint'));
  statusParam(get('status')).forEach((s) => api.append('status', s));
  if (get('from')) api.set('due_from', get('from'));
  if (get('to')) api.set('due_to', get('to'));
  const query = useData<Issue[]>(`/issues?${api}`, admin);
  const projects = useProjects();
  const people = useData<User[]>('/auth/users', admin);
  const sprints = useData<Sprint[]>('/sprints', admin);
  const issues = useMemo(
    () => [...(query.data ?? [])].sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || b.id - a.id),
    [query.data],
  );

  if (me.data && !admin) {
    return (
      <>
        <PageBar crumbs={['All issues']} />
        <PageBody>
          <Empty icon={<ShieldAlert />} title="Admins only">Only workspace admins can search every issue.</Empty>
        </PageBody>
      </>
    );
  }

  const projectKey = new Map((projects.data ?? []).map((p) => [p.id, p.key]));
  const shownSprints = (sprints.data ?? []).filter((s) => !get('project') || String(s.project_id) === get('project'));
  const personChoices = (people.data ?? []).map((u) => ({ value: String(u.id), label: `${u.first_name} ${u.last_name}`, icon: <Avatar user={u} size={16} /> }));
  const active = keys.some((k) => get(k));
  const badRange = !!get('from') && !!get('to') && get('from') > get('to');

  return (
    <>
      <PageBar
        crumbs={['All issues']}
        actions={
          <Button icon={<Download />} disabled={!issues.length} onClick={() => exportIssuesXlsx({ filenameStem: 'all-issues', issues, sprints: sprints.data ?? [] })}>
            <span className="hidden sm:inline">Export</span>
          </Button>
        }
      />
      <div role="search" className="flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-3 py-1.5 sm:px-[18px]">
        <Input
          size="sm"
          className="w-full sm:w-[260px]"
          icon={<Search />}
          aria-label="Search issues"
          placeholder="Search summary or key…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          suffix={
            text ? (
              <button type="button" aria-label="Clear search" onClick={() => setText('')}>
                <X />
              </button>
            ) : undefined
          }
        />
        <FilterChip
          name="Project"
          value={get('project')}
          onChange={(v) => setParams({ project: v })}
          choices={(projects.data ?? []).map((p) => ({ value: String(p.id), label: `${p.key} · ${p.name}`, icon: <Folder className="size-3.5 text-ink-3" /> }))}
        />
        <FilterChip name="Assignee" value={get('assignee')} onChange={(v) => setParams({ assignee: v })} choices={[...personChoices, { value: 'none', label: 'Unassigned', icon: <Avatar user={null} size={16} /> }]} />
        <FilterChip name="Reporter" value={get('reporter')} onChange={(v) => setParams({ reporter: v })} choices={personChoices} />
        <FilterChip
          name="Sprint"
          value={get('sprint')}
          onChange={(v) => setParams({ sprint: v })}
          choices={[
            ...shownSprints.map((s) => ({ value: String(s.id), label: get('project') ? s.name : `${projectKey.get(s.project_id) ?? ''} · ${s.name}` })),
            { value: 'none', label: 'Backlog (no sprint)' },
          ]}
        />
        <FilterChip
          name="Status"
          value={get('status')}
          onChange={(v) => setParams({ status: v })}
          choices={[{ value: 'OPEN', label: 'Open (not done)', icon: <StatusIcon status="TODO" /> }, ...statuses.map((s) => ({ value: s, label: label(s), icon: <StatusIcon status={s} /> }))]}
        />
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
          Due
          <Input size="sm" type="date" aria-label="Due from" className="w-[132px]" value={get('from')} max={get('to') || undefined} onChange={(e) => setParams({ from: e.target.value })} />
        </label>
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
          to
          <Input size="sm" type="date" aria-label="Due to" className="w-[132px]" value={get('to')} min={get('from') || undefined} onChange={(e) => setParams({ to: e.target.value })} />
        </label>
        {active && (
          <button
            onClick={() => router.replace(pathname, { scroll: false })}
            className="px-1.5 text-[12.5px] text-ink-3 hover:text-ink"
          >
            Clear
          </button>
        )}
        <div className="flex-1" />
        {query.data && (
          <span className="text-[12.5px]">
            <b className="font-semibold">{issues.length}</b> <span className="text-ink-2">{issues.length === 1 ? 'issue' : 'issues'}</span>
            <span className="text-xs text-ink-3"> · {issues.filter((i) => i.status !== 'DONE').length} open</span>
          </span>
        )}
      </div>
      <PageBody padded={false}>
        <State loading={query.isLoading && query.fetchStatus !== 'idle'} error={query.error} />
        {badRange ? (
          <Empty icon={<X />} title="Check the due dates">The “from” date is after the “to” date.</Empty>
        ) : (
          query.data && (
            <IssueList
              showProject
              issues={issues}
              empty={
                <Empty icon={<Search />} title={active ? 'No matching issues' : 'No issues yet'}>
                  {active ? 'Try removing a filter or widening the due dates.' : 'Issues from every project show up here.'}
                </Empty>
              }
            />
          )
        )}
      </PageBody>
    </>
  );
}
