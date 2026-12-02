'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { CalendarClock, Video } from 'lucide-react';
import { guestApi, type GuestMeeting } from '@/lib/guest';
import { errorMessage } from '@/lib/api';
import { dayLabel, time } from '@/lib/meetings';

// LiveKit is large and browser-only; it loads once the meeting is found.
const GuestCall = dynamic(() => import('@/components/calendar/guest-call'), { ssr: false });

/**
 * The public page behind a meeting's guest link. No sign-in: the guest gives
 * a name, waits in the lobby until the organizer or an admin admits them,
 * then joins the call.
 */
export default function JoinPage() {
  const { code } = useParams<{ code: string }>();
  const [meeting, setMeeting] = useState<GuestMeeting | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stop = false;
    const load = () =>
      guestApi
        .get<GuestMeeting>(`/meetings/${encodeURIComponent(code)}`)
        .then((r) => !stop && setMeeting(r.data))
        .catch((e) => !stop && setError(errorMessage(e)));
    void load();
    // A guest who comes early sees the page open by itself at the right time.
    const t = window.setInterval(() => void load(), 30_000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [code]);

  const shell = (body: React.ReactNode) => (
    <div className="flex min-h-dvh flex-col bg-[#111] text-white">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-white/10 px-5">
        <span className="flex size-[28px] items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-700 text-sm font-bold">Z</span>
        <span className="text-[14px] font-semibold">Zeno TeamSuite</span>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">{body}</main>
    </div>
  );

  if (error && !meeting)
    return shell(
      <div className="m-auto max-w-[420px] p-6 text-center">
        <Video className="mx-auto mb-3 size-8 text-white/40" />
        <h1 className="text-[18px] font-semibold">This link does not work</h1>
        <p className="mt-2 text-[13.5px] text-white/70">{error}</p>
        <p className="mt-1 text-[13px] text-white/50">Ask the person who sent it for a new link.</p>
      </div>,
    );
  if (!meeting) return shell(<p className="m-auto text-[13px] text-white/60">Loading the meeting…</p>);

  const when = `${dayLabel(new Date(meeting.starts_at))} · ${time(meeting.starts_at)} – ${time(meeting.ends_at)}`;
  const info = (
    <div className="flex flex-col items-center gap-1 text-center">
      <h1 className="text-[20px] font-semibold">{meeting.title}</h1>
      <p className="inline-flex items-center gap-1.5 text-[13px] text-white/70">
        <CalendarClock className="size-4" /> {when}
      </p>
      <p className="text-[12.5px] text-white/50">Hosted by {meeting.organizer}</p>
    </div>
  );

  if (meeting.state !== 'OPEN' || !meeting.calls_enabled)
    return shell(
      <div className="m-auto flex max-w-[460px] flex-col gap-4 p-6 text-center">
        {info}
        <p className="rounded-lg bg-white/5 px-4 py-3 text-[13.5px] text-white/80">
          {!meeting.calls_enabled
            ? 'Video calls are not available right now.'
            : meeting.state === 'EARLY'
              ? 'This meeting has not opened yet. You can join from 15 minutes before it starts; this page opens by itself.'
              : 'This meeting has ended.'}
        </p>
      </div>,
    );

  return shell(<GuestCall code={code} info={info} title={meeting.title} />);
}
