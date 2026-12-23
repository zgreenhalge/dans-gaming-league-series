// @vitest-environment jsdom
/**
 * Tests for `copyClaimLink()`: the clipboard write starts before the claim-link request answers, a
 * refused clipboard still hands the link to the caller, and a refused request keeps the server's error.
 * Run: npx vitest run src/components/copyClaimLink.test.ts
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { copyClaimLink } from './copyClaimLink';

function stubClipboard(write: (items: unknown[]) => Promise<void>) {
  vi.stubGlobal('ClipboardItem', class {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  });
  Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
}

const stubFetch = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

/** Reads what the write was handed, as a browser does. */
const consume = (items: unknown[]) => (items[0] as { data: Record<string, Promise<Blob>> }).data['text/plain'];

afterEach(() => vi.unstubAllGlobals());

describe('copyClaimLink', () => {
  test('starts the clipboard write during the call itself', async () => {
    stubFetch(200, { token: 'abc' });
    const write = vi.fn(async (items: unknown[]) => void (await consume(items)));
    stubClipboard(write);
    const done = copyClaimLink(7);
    expect(write).toHaveBeenCalledTimes(1);
    await done;
  });

  test('gives the link to copy by hand when the clipboard refuses', async () => {
    stubFetch(200, { token: 'abc' });
    stubClipboard(async () => { throw new Error('NotAllowedError'); });
    await expect(copyClaimLink(7)).rejects.toThrow(`${window.location.origin}/?claim=abc`);
  });

  test("keeps the server's error when the request is refused", async () => {
    stubFetch(400, { error: 'Player is already linked.' });
    stubClipboard(async (items) => void (await consume(items)));
    await expect(copyClaimLink(7)).rejects.toThrow('Player is already linked.');
  });
});
