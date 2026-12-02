'use client';

import '@livekit/components-styles';
import '@/components/chat/call-room.css';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { LiveKitRoom, PreJoin, VideoConference, type LocalUserChoices } from '@livekit/components-react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { guestApi, saveTicket, savedTicket, type GuestCheck, type GuestTicket } from '@/lib/guest';

/** How often a waiting guest asks whether they have been let in. */
const POLL_MS = 3000;
const DEFAULT_CHOICES: LocalUserChoices = {
  username: '',
  videoEnabled: false,
  audioEnabled: true,
  videoDeviceId: '',
  audioDeviceId: '',
};

type Stage = 'setup' | 'waiting' | 'denied' | 'ended' | 'call' | 'left' | 'failed';

/**
 * A guest's way into a meeting: device check and name, then the lobby, then
 * the call once the organizer or an admin admits them.
 */
export default function GuestCall({ code, info, title }: { code: string; info: ReactNode; title: string }) {
  // After a reload, this tab picks up the place in the lobby it already had.
  const [ticket, setTicket] = useState<GuestTicket | null>(() => savedTicket(code));
  const [stage, setStage] = useState<Stage>(() => (savedTicket(code) ? 'waiting' : 'setup'));
  const [choices, setChoices] = useState<LocalUserChoices>(() => ({ ...DEFAULT_CHOICES, username: savedTicket(code)?.name ?? '' }));
  const [join, setJoin] = useState<GuestCheck['join']>(null);
  const [asking, setAsking] = useState(false);
  const [connected, setConnected] = useState(false);
  const check = useCallback(async () => {
    const t = ticket;
    if (!t) return;
    try {
      const { data } = await guestApi.get<GuestCheck>(`/requests/${t.id}`, { headers: { 'X-Guest-Key': t.key } });
      if (data.status === 'ADMITTED' && data.join) {
        setJoin(data.join);
        setStage('call');
      } else if (data.status === 'DENIED' || data.status === 'CANCELLED') {
        saveTicket(code, null);
        setStage('denied');
      } else if (data.status === 'ENDED') {
        saveTicket(code, null);
        setStage('ended');
      }
    } catch (e) {
      // The request is gone (for example, the meeting was cancelled).
      saveTicket(code, null);
      setStage('ended');
      toast.error(errorMessage(e));
    }
  }, [code, ticket]);

  useEffect(() => {
    if (stage !== 'waiting') return;
    const first = window.setTimeout(() => void check(), 0);
    const t = window.setInterval(() => void check(), POLL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(t);
    };
  }, [stage, check]);

  // A guest who closes the tab stops checking in, and the server drops them
  // from the host's lobby after 45 seconds; a reload keeps their place.

  const ask = async (values: LocalUserChoices) => {
    const name = values.username.trim();
    if (!name || asking) return;
    setAsking(true);
    try {
      const { data } = await guestApi.post<{ id: number; key: string }>(`/meetings/${encodeURIComponent(code)}/requests`, { name });
      const next = { id: data.id, key: data.key, name };
      saveTicket(code, next);
      setTicket(next);
      setChoices(values);
      setStage('waiting');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setAsking(false);
    }
  };

  const leaveLobby = async () => {
    const t = ticket;
    saveTicket(code, null);
    setTicket(null);
    setStage('setup');
    if (t) await guestApi.delete(`/requests/${t.id}`, { headers: { 'X-Guest-Key': t.key } }).catch(() => undefined);
  };

  const panel = (children: ReactNode) => (
    <div className="m-auto flex w-full max-w-[560px] flex-col gap-5 p-4">
      {info}
      {children}
    </div>
  );

  if (stage === 'call' && join)
    return (
      <div data-lk-theme="default" className="zeno-call flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center border-b border-white/10 px-4 text-[13.5px] font-semibold">
          <span className="truncate">{title} · Call</span>
        </div>
        <LiveKitRoom
          serverUrl={join.url}
          token={join.token}
          connect
          audio={choices.audioEnabled ? { deviceId: choices.audioDeviceId || undefined } : false}
          video={choices.videoEnabled ? { deviceId: choices.videoDeviceId || undefined } : false}
          onConnected={() => setConnected(true)}
          onDisconnected={() => {
            setJoin(null);
            setStage(connected ? 'left' : 'failed');
            setConnected(false);
          }}
          onError={(e) => toast.error(e.message)}
          className="relative min-h-0 flex-1"
        >
          <VideoConference />
        </LiveKitRoom>
      </div>
    );

  if (stage === 'waiting')
    return panel(
      <div className="flex flex-col items-center gap-3 rounded-xl bg-white/5 px-6 py-8 text-center">
        <Loader2 className="size-7 animate-spin text-indigo-300" />
        <p className="text-[15px] font-semibold">Asking to join…</p>
        <p className="text-[13px] text-white/70">You will join as soon as the host lets you in. Keep this page open.</p>
        <button type="button" onClick={() => void leaveLobby()} className="mt-1 text-[13px] text-white/60 underline-offset-2 hover:text-white hover:underline">
          Cancel
        </button>
      </div>,
    );

  if (stage === 'denied' || stage === 'ended' || stage === 'left' || stage === 'failed')
    return panel(
      <div className="flex flex-col items-center gap-3 rounded-xl bg-white/5 px-6 py-8 text-center">
        <p className="text-[15px] font-semibold">
          {stage === 'denied'
            ? 'You were not let in'
            : stage === 'ended'
              ? 'This meeting is closed'
              : stage === 'failed'
                ? 'Could not connect to the call'
                : 'You left the call'}
        </p>
        <p className="text-[13px] text-white/70">
          {stage === 'denied'
            ? 'The host did not admit you, or removed you from the call.'
            : stage === 'ended'
              ? 'The meeting has ended or its link was turned off.'
              : stage === 'failed'
                ? 'Check your internet connection and try again.'
                : 'You can rejoin while the meeting is open.'}
        </p>
        {(stage === 'left' || stage === 'failed') && (
          <button
            type="button"
            onClick={() => setStage(ticket ? 'waiting' : 'setup')}
            className="mt-1 rounded-md bg-indigo-600 px-4 py-2 text-[13px] font-semibold hover:bg-indigo-500"
          >
            {stage === 'failed' ? 'Try again' : 'Rejoin'}
          </button>
        )}
      </div>,
    );

  return panel(
    <div data-lk-theme="default" className="zeno-guest flex flex-col gap-3">
      <p className="text-center text-[13px] text-white/70">Enter your name and check your camera and microphone. The host will be asked to let you in.</p>
      <PreJoin
        defaults={{ username: choices.username, videoEnabled: false, audioEnabled: true }}
        userLabel="Your name"
        onValidate={(values) => values.username.trim().length > 0 && values.username.trim().length <= 60}
        onSubmit={(values) => void ask(values)}
        onError={(e) => toast.error(e.message)}
        joinLabel={asking ? 'Asking…' : 'Ask to join'}
        micLabel="Microphone"
        camLabel="Camera"
      />
    </div>,
  );
}
