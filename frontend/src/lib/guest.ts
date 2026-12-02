import axios from 'axios';

/**
 * Calls for the public guest pages. A separate client from `api`: it sends no
 * sign-in token and never redirects to /login.
 */
export const guestApi = axios.create({ baseURL: '/api/guest' });

export type GuestMeeting = {
  title: string;
  organizer: string;
  starts_at: string;
  ends_at: string;
  state: 'EARLY' | 'OPEN' | 'ENDED';
  calls_enabled: boolean;
};

/** The guest's place in the lobby; the key proves the request is theirs. */
export type GuestTicket = { id: number; key: string; name: string };

export type GuestCheck = {
  status: 'PENDING' | 'ADMITTED' | 'DENIED' | 'CANCELLED' | 'ENDED';
  join: { url: string; token: string; room: string } | null;
};

const storageKey = (code: string) => `zeno_guest_${code}`;

/** Kept for this tab only, so a page reload keeps the guest's place in the lobby. */
export function savedTicket(code: string): GuestTicket | null {
  try {
    const raw = sessionStorage.getItem(storageKey(code));
    return raw ? (JSON.parse(raw) as GuestTicket) : null;
  } catch {
    return null;
  }
}

export function saveTicket(code: string, ticket: GuestTicket | null) {
  try {
    if (ticket) sessionStorage.setItem(storageKey(code), JSON.stringify(ticket));
    else sessionStorage.removeItem(storageKey(code));
  } catch {
    /* storage unavailable */
  }
}
