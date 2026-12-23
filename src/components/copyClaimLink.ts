import { routeError } from '@/lib/util';

/** Mints an admin claim link for an unlinked player and puts it on the clipboard. Throws the server's
 *  error message on a refusal, so a caller can hand it to `useAsyncAction().run()`. */
export async function copyClaimLink(playerId: number): Promise<void> {
  const res = await fetch(`/api/players/${playerId}/claim-link`);
  if (!res.ok) throw new Error(await routeError(res, 'Failed to generate claim link'));
  const body = (await res.json().catch(() => ({}))) as { token?: string };
  if (!body.token) throw new Error('Failed to generate claim link');
  await navigator.clipboard.writeText(`${window.location.origin}/?claim=${body.token}`);
}
