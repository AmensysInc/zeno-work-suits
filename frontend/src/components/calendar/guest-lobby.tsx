'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Copy, Link2, RefreshCw, UserCheck, UserX, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useMe } from '@/hooks/data';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Meeting, MeetingGuest } from '@/types';

/** How often the organizer's screen checks for guests knocking. */
const POLL_MS = 4000;

export const guestUrl = (code: string) =>
  `${typeof window === 'undefined' ? '' : window.location.origin}/join/${code}`;

/** The organizer and admins share the link and admit guests. */
export function useCanHost(meeting?: Pick<Meeting, 'organizer'> | null) {
  const me = useMe();
  return !!me.data && !!meeting && (me.data.id === meeting.organizer.id || me.data.role === 'ADMIN');
}

/** The lobby: guests waiting (PENDING) and those let in (ADMITTED). */
export function useLobby(meetingId: number, enabled: boolean) {
  return useQuery<MeetingGuest[]>({
    queryKey: [`/meetings/${meetingId}/guests`],
    queryFn: async () => (await api.get<MeetingGuest[]>(`/meetings/${meetingId}/guests`)).data,
    enabled,
    refetchInterval: enabled ? POLL_MS : false,
    refetchIntervalInBackground: true,
    staleTime: 0,
  });
}

function useDecide(meetingId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ guest, action }: { guest: MeetingGuest; action: 'admit' | 'deny' }) =>
      (await api.post<MeetingGuest>(`/meetings/${meetingId}/guests/${guest.id}/${action}`)).data,
    onSuccess: (_, { guest, action }) => {
      qc.invalidateQueries({ queryKey: [`/meetings/${meetingId}/guests`] });
      toast.success(
        action === 'admit'
          ? `${guest.name} can join now`
          : guest.status === 'ADMITTED'
            ? `${guest.name} was removed from the call`
            : `${guest.name} was turned away`,
      );
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** Waiting guests with Admit / Deny, and admitted ones with Remove. */
export function GuestList({ meetingId, guests, dark = false }: { meetingId: number; guests: MeetingGuest[]; dark?: boolean }) {
  const decide = useDecide(meetingId);
  const waiting = guests.filter((g) => g.status === 'PENDING');
  const admitted = guests.filter((g) => g.status === 'ADMITTED');
  const busy = (g: MeetingGuest) => decide.isPending && decide.variables?.guest.id === g.id;
  const muted = dark ? 'text-white/60' : 'text-ink-3';
  if (!guests.length) return <p className={cn('text-[12.5px]', muted)}>No guests are waiting.</p>;
  const row = 'flex items-center gap-2 text-[13px]';
  return (
    <div className="flex flex-col gap-3">
      {waiting.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className={cn('text-[11px] font-semibold uppercase tracking-wide', muted)}>Waiting · {waiting.length}</span>
          <ul className="flex flex-col gap-1.5">
            {waiting.map((g) => (
              <li key={g.id} className={row}>
                <span className="size-2 shrink-0 animate-pulse rounded-full bg-amber-500" />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <Button size="sm" variant="success" icon={<UserCheck />} loading={busy(g) && decide.variables?.action === 'admit'} onClick={() => decide.mutate({ guest: g, action: 'admit' })}>
                  Admit
                </Button>
                <Button size="sm" variant="danger" icon={<UserX />} loading={busy(g) && decide.variables?.action === 'deny'} onClick={() => decide.mutate({ guest: g, action: 'deny' })}>
                  Deny
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {admitted.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className={cn('text-[11px] font-semibold uppercase tracking-wide', muted)}>Admitted · {admitted.length}</span>
          <ul className="flex flex-col gap-1.5">
            {admitted.map((g) => (
              <li key={g.id} className={row}>
                <Check className="size-3.5 shrink-0 text-green-500" />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <Button size="sm" variant="ghost" loading={busy(g)} onClick={() => decide.mutate({ guest: g, action: 'deny' })} className={dark ? 'text-white/70 hover:bg-white/10 hover:text-white' : undefined}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function CopyLink({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const url = guestUrl(code);
  return (
    <div className="flex items-center gap-1.5">
      <Input size="sm" readOnly value={url} aria-label="Guest link" onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-[12px]" />
      <Button
        size="sm"
        icon={copied ? <Check /> : <Copy />}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          } catch {
            toast.error('Could not copy. Select the link and copy it yourself.');
          }
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/**
 * The Guests section of a meeting: the public link to share, and (for the
 * organizer and admins) turning it on or off and the lobby of people waiting.
 */
export function GuestLinkSection({ meeting }: { meeting: Meeting }) {
  const canHost = useCanHost(meeting);
  const qc = useQueryClient();
  const [code, setCode] = useState(meeting.guest_code);
  const lobby = useLobby(meeting.id, canHost && !!code);
  const change = useMutation({
    mutationFn: async (action: 'on' | 'renew' | 'off') =>
      (action === 'off'
        ? await api.delete<Meeting>(`/meetings/${meeting.id}/guest-link`)
        : await api.post<Meeting>(`/meetings/${meeting.id}/guest-link`, null, { params: action === 'renew' ? { renew: true } : {} })
      ).data,
    onSuccess: (saved, action) => {
      setCode(saved.guest_code);
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/meetings') });
      toast.success(action === 'off' ? 'Guest link turned off' : action === 'renew' ? 'New guest link made. The old one no longer works.' : 'Guest link is on');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const series = meeting.series_id ? ' Every date in this series uses the same link.' : '';

  if (!code) {
    if (!canHost) return null;
    return (
      <div className="flex flex-col gap-2">
        <span className="caps">Guests</span>
        <p className="text-[12.5px] text-ink-2">
          Invite people from outside the company with a link, like Google Meet or Zoom. They ask to join, and you or an admin let them in.{series}
        </p>
        <div>
          <Button icon={<Link2 />} loading={change.isPending} onClick={() => change.mutate('on')}>
            Create guest link
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="caps">Guest link</span>
      <CopyLink code={code} />
      <p className="text-[12px] text-ink-3">
        Anyone with this link can ask to join. {canHost ? 'You' : 'The organizer'} or an admin must admit them.{series}
      </p>
      {canHost && (
        <>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="ghost" icon={<RefreshCw />} loading={change.isPending && change.variables === 'renew'} onClick={() => change.mutate('renew')}>
              New link
            </Button>
            <Button size="sm" variant="ghost" loading={change.isPending && change.variables === 'off'} onClick={() => change.mutate('off')}>
              Turn off
            </Button>
          </div>
          <div className="mt-1 rounded-lg border border-line p-3">
            <GuestList meetingId={meeting.id} guests={lobby.data ?? []} />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * In a meeting's call, for the organizer and admins: a Guests button that
 * shows the lobby, and a pop-up whenever someone new starts waiting.
 */
export function CallLobby({ meetingId, mini }: { meetingId: number; mini: boolean }) {
  const meeting = useQuery<Meeting>({
    queryKey: [`/meetings/${meetingId}`],
    queryFn: async () => (await api.get<Meeting>(`/meetings/${meetingId}`)).data,
    refetchInterval: 30_000,
  });
  const canHost = useCanHost(meeting.data);
  const lobby = useLobby(meetingId, canHost && !!meeting.data?.guest_code);
  const [open, setOpen] = useState(false);
  const seen = useRef<Set<number> | null>(null);
  const guests = lobby.data ?? [];
  const waiting = guests.filter((g) => g.status === 'PENDING');

  // Announce each newly waiting guest once (not the ones already there on load).
  useEffect(() => {
    if (!lobby.data) return;
    const ids = lobby.data.filter((g) => g.status === 'PENDING').map((g) => g.id);
    if (seen.current) {
      const fresh = lobby.data.filter((g) => g.status === 'PENDING' && !seen.current!.has(g.id));
      if (fresh.length) {
        toast(`${fresh.map((g) => g.name).join(', ')} ${fresh.length > 1 ? 'are' : 'is'} asking to join`, {
          action: { label: 'Review', onClick: () => setOpen(true) },
        });
      }
    }
    seen.current = new Set([...(seen.current ?? []), ...ids]);
  }, [lobby.data]);

  if (!canHost || !meeting.data?.guest_code) return null;
  if (mini) {
    return waiting.length ? (
      <span title={`${waiting.length} waiting to join`} className="inline-flex h-5 shrink-0 items-center gap-1 rounded bg-amber-500 px-1.5 text-[11px] font-semibold text-black">
        <Users className="size-3" /> {waiting.length}
      </span>
    ) : null;
  }
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] text-white/85 hover:bg-white/10 hover:text-white',
          (open || waiting.length > 0) && 'bg-white/10 text-white',
        )}
      >
        <Users className="size-4" />
        Guests
        {waiting.length > 0 && <span className="rounded bg-amber-500 px-1.5 text-[11px] font-semibold text-black">{waiting.length}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-20 w-[340px] rounded-lg border border-white/10 bg-[#1c1c1f] p-3 shadow-2xl">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-semibold">Guests</span>
            <button type="button" onClick={() => setOpen(false)} className="text-[12px] text-white/60 hover:text-white">
              Close
            </button>
          </div>
          <GuestList meetingId={meetingId} guests={guests} dark />
          <div className="mt-3 border-t border-white/10 pt-2">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(guestUrl(meeting.data!.guest_code!))
                  .then(() => toast.success('Guest link copied'))
                  .catch(() => toast.error('Could not copy the link'));
              }}
              className="inline-flex items-center gap-1.5 text-[12px] text-white/70 hover:text-white"
            >
              <Copy className="size-3.5" /> Copy guest link
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
