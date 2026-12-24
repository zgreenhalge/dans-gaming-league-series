import { routeError } from '@/lib/util';

async function fetchClaimUrl(playerId: number): Promise<string> {
  const res = await fetch(`/api/players/${playerId}/claim-link`);
  if (!res.ok) throw new Error(await routeError(res, 'Failed to generate claim link'));
  const body = (await res.json().catch(() => ({}))) as { token?: string };
  if (!body.token) throw new Error('Failed to generate claim link');
  return `${window.location.origin}/?claim=${body.token}`;
}

/** Mints an admin claim link for an unlinked player and puts it on the clipboard. Call it straight
 *  from the click: Safari only allows a clipboard write started during the tap, so the write begins
 *  at once and takes the link as a promise. Throws the server's error message on a refusal, or a
 *  message carrying the link to copy by hand when the clipboard refuses, so a caller can hand it to
 *  `useAsyncAction().run()`. */
export async function copyClaimLink(playerId: number): Promise<void> {
  const url = fetchClaimUrl(playerId);
  try {
    if (typeof ClipboardItem === 'undefined') {
      await navigator.clipboard.writeText(await url);
    } else {
      const text = url.then((u) => new Blob([u], { type: 'text/plain' }));
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
    }
  } catch {
    // Rethrows the request's own error when that is what failed.
    const link = await url;
    throw new Error(`Couldn't copy. Claim link: ${link}`);
  }
}
