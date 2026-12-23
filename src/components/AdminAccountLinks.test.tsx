// @vitest-environment jsdom
/**
 * Component tests for `AdminAccountLinks`: the modal opens from its button; an unlinked account takes
 * an id and sends it to the player route only once it's well-formed; a linked account offers Unlink,
 * confirmed by a second click, instead of an input; a refused write shows the server's error.
 * Run: npx vitest run src/components/AdminAccountLinks.test.tsx
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AdminAccountLinks from './AdminAccountLinks';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const DISCORD_ID = '123456789012345678';

async function openModal(props: { discordId?: string | null; steamId?: string | null; isSelf?: boolean } = {}) {
  const user = userEvent.setup();
  render(
    <AdminAccountLinks
      playerId={7}
      playerName="Grace"
      discordId={props.discordId ?? null}
      steamId={props.steamId ?? null}
      steamNickname={null}
      isSelf={props.isSelf ?? false}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Manage accounts' }));
  return user;
}

function stubFetch(status = 200, body: unknown = { ok: true }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('AdminAccountLinks', () => {
  test('links a Discord id once it is well-formed', async () => {
    const fetchMock = stubFetch();
    const user = await openModal();
    const link = screen.getByRole('button', { name: 'Link Discord' });
    await user.type(screen.getByLabelText('Discord'), '123');
    expect(link).toHaveProperty('disabled', true);

    await user.clear(screen.getByLabelText('Discord'));
    await user.type(screen.getByLabelText('Discord'), DISCORD_ID);
    await user.click(link);

    expect(fetchMock).toHaveBeenCalledWith('/api/players/7', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ discord_id: DISCORD_ID }),
    }));
  });

  test('offers only Unlink for a linked account', async () => {
    const fetchMock = stubFetch();
    const user = await openModal({ discordId: DISCORD_ID });
    expect(screen.queryByLabelText('Discord')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Unlink Discord' }));
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm unlink' }));

    expect(fetchMock).toHaveBeenCalledWith('/api/players/7', expect.objectContaining({
      body: JSON.stringify({ discord_id: null }),
    }));
  });

  test('offers no Steam unlink on your own profile', async () => {
    await openModal({ steamId: '76500000000000001', isSelf: true });
    expect(screen.queryByRole('button', { name: 'Unlink Steam' })).toBeNull();
    expect(screen.getByText("You can't unlink your own Steam account.")).toBeTruthy();
  });

  test('shows the server error when a write is refused', async () => {
    stubFetch(409, { error: 'That Discord account is already linked to another player.' });
    const user = await openModal();
    await user.type(screen.getByLabelText('Discord'), DISCORD_ID);
    await user.click(screen.getByRole('button', { name: 'Link Discord' }));

    expect(await screen.findByText('That Discord account is already linked to another player.')).toBeTruthy();
    expect(screen.getByLabelText('Discord')).toHaveProperty('value', DISCORD_ID);
  });
});
