import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { recordNameChange, recordNameHistoryLogError, renameFields } from '@/lib/player-name-history';
import { isDiscordIdTaken } from '@/lib/discord-link';
import { syncParticipantRoleForPlayer, createNameRole, renameNameRole, deleteNameRole, getStoredNameRoleId } from '@/lib/discord-roles';
import { afterBestEffort } from '@/lib/after';
import { DISCORD_UNLINK_FIELDS, PlayerIdentityTakenError, updatePlayer, type PlayerUpdate } from '@/lib/player-identity';
import { DISCORD_ID_RE, STEAM_ID_RE, parsePlayerName, parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';
import { internalError } from '@/lib/route-errors';

// Admin player management: edit a player's display name, toggle their `is_admin` flag, or
// change their Steam link (unlink, or set a SteamID64 by hand). Admin-only. A new name follows the
// same rule as registration and the self-service rename (`parsePlayerName()`). All three edits go
// through this one route with a whitelisted body — there are no side effects to isolate the way the
// match /score and /veto routes have, so a single partial-update route is simpler than three.

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Resolved per-request, not at module scope, so a test can inject a fresh fake client
  // (getAdminClient() resolves once at import time otherwise, before any override could take effect).
  const supabaseAdmin = getAdminClient();

  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);
  const callerId = access.playerId;

  const { id } = await params;
  const targetId = parseRouteId(id);
  if (targetId === null) {
    return NextResponse.json({ error: 'Invalid player ID' }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as
    | { name?: unknown; is_admin?: unknown; steam_id?: unknown; discord_id?: unknown; seed_ehog?: unknown }
    | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  const update: PlayerUpdate = {};
  let renamedFrom: string | null = null;
  let unlinkingNameRoleId: string | null = null;

  // Display name
  if ('name' in body) {
    const parsed = parsePlayerName(body.name);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const trimmed = parsed.name;

    const { data: existing, error: existingError } = await supabaseAdmin
      .from('players')
      .select('name')
      .eq('id', targetId)
      .maybeSingle();
    if (existingError) {
      // Can't determine the "from" name, so the rename below will proceed unlogged — surface that
      // rather than let it pass silently.
      await recordNameHistoryLogError(
        supabaseAdmin,
        targetId,
        `Could not read prior name before rename: ${existingError.message}`,
      );
    }
    const existingName = (existing as { name?: string } | null)?.name;
    if (existingName && existingName !== trimmed) {
      renamedFrom = existingName;
      // renameFields() also resets the self-service cooldown's clock — an admin rename counts as
      // "this player's name changed" the same as a self-service one, for the once-a-week gate on
      // their next one.
      Object.assign(update, renameFields(trimmed));
    } else {
      update.name = trimmed;
    }
  }

  // An account id is only set on a player with no different one linked: unlinking first is what
  // cleans up after the old account (the Discord name role, the cached Steam profile).
  const linking = (['steam_id', 'discord_id'] as const).filter((f) => typeof body[f] === 'string');
  if (linking.length > 0) {
    const { data: current, error: currentError } = await supabaseAdmin
      .from('players')
      .select('steam_id, discord_id')
      .eq('id', targetId)
      .maybeSingle();
    if (currentError) return internalError(currentError, 'Could not read the current account links');
    const linked = current as { steam_id: string | null; discord_id: string | null } | null;
    for (const field of linking) {
      if (linked?.[field] && linked[field] !== body[field]) {
        const account = field === 'steam_id' ? 'Steam' : 'Discord';
        return NextResponse.json({ error: `Unlink the current ${account} account before linking another.` }, { status: 409 });
      }
    }
  }

  // Admin flag — you can't demote yourself (prevents locking every admin out).
  if ('is_admin' in body) {
    if (typeof body.is_admin !== 'boolean') {
      return NextResponse.json({ error: 'is_admin must be a boolean' }, { status: 400 });
    }
    if (body.is_admin === false && targetId === callerId) {
      return NextResponse.json({ error: "You can't remove your own admin access." }, { status: 400 });
    }
    update.is_admin = body.is_admin;
  }

  // You can't unlink your own Steam account: Steam sign-in resolves to a player through it.
  if (body.steam_id === null && targetId === callerId) {
    return NextResponse.json({ error: "You can't unlink your own Steam account." }, { status: 400 });
  }

  // Steam link. `null` unlinks; a SteamID64 links by hand. Either way clear the cached
  // nickname/avatar/refresh timestamp so the refresh-steam cron repopulates them from the new id.
  if ('steam_id' in body) {
    if (body.steam_id === null) {
      Object.assign(update, {
        steam_id: null,
        steam_nickname: null,
        steam_avatar_url: null,
        steam_refreshed_at: null,
      });
    } else if (typeof body.steam_id === 'string' && STEAM_ID_RE.test(body.steam_id)) {
      // Steam ids must be unique — a duplicate would break login resolution.
      const { data: clash } = await supabaseAdmin
        .from('players')
        .select('id')
        .eq('steam_id', body.steam_id)
        .neq('id', targetId)
        .maybeSingle();
      if (clash) {
        return NextResponse.json({ error: 'That Steam ID is already linked to another player.' }, { status: 409 });
      }
      Object.assign(update, {
        steam_id: body.steam_id,
        steam_nickname: null,
        steam_avatar_url: null,
        steam_refreshed_at: null,
      });
    } else {
      return NextResponse.json({ error: 'steam_id must be null or a 17-digit SteamID64' }, { status: 400 });
    }
  }

  // Discord link. `null` unlinks; a snowflake id links by hand — the same admin-override
  // path steam_id above has, for a player who can't complete the self-service OAuth flow
  // themselves. No cached nickname/avatar to clear here (unlike Steam), since none is stored.
  // Unlinking never touches @Participants -- see players/me/discord/route.ts's comment -- but it
  // does delete the player's name-color role, since that role only makes sense while linked.
  if ('discord_id' in body) {
    if (body.discord_id === null) {
      try {
        unlinkingNameRoleId = await getStoredNameRoleId(supabaseAdmin, targetId);
      } catch (e) {
        return internalError(e, 'Could not read the stored name role');
      }
      Object.assign(update, DISCORD_UNLINK_FIELDS);
    } else if (typeof body.discord_id === 'string' && DISCORD_ID_RE.test(body.discord_id)) {
      let taken: boolean;
      try {
        taken = await isDiscordIdTaken(supabaseAdmin, body.discord_id, targetId);
      } catch (e) {
        return internalError(e, 'Could not verify Discord ID');
      }
      if (taken) {
        return NextResponse.json({ error: 'That Discord account is already linked to another player.' }, { status: 409 });
      }
      update.discord_id = body.discord_id;
    } else {
      return NextResponse.json({ error: 'discord_id must be null or a 17-20 digit Discord user id' }, { status: 400 });
    }
  }

  // Seed EHOG — the starting rating a known new player is seeded at, in place of the global
  // default, until their first rated match. `null` clears it back to the default. The (10, 100)
  // bound is exclusive: those are the display transform's unreachable asymptotes.
  if ('seed_ehog' in body) {
    if (body.seed_ehog === null) {
      update.seed_ehog = null;
    } else if (typeof body.seed_ehog === 'number' && body.seed_ehog > 10 && body.seed_ehog < 100) {
      update.seed_ehog = body.seed_ehog;
    } else {
      return NextResponse.json({ error: 'seed_ehog must be null or a number strictly between 10 and 100' }, { status: 400 });
    }
  }

  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });
  }

  // The DB's own unique constraints (name, players_steam_id_key, players_discord_id_key) are the
  // backstop for this route's own pre-checks above racing a concurrent write — updatePlayer() reports
  // one the same way a check that caught it up front would, not as a generic 500.
  let data: Awaited<ReturnType<typeof updatePlayer>>;
  try {
    data = await updatePlayer(supabaseAdmin, targetId, update);
  } catch (err) {
    if (err instanceof PlayerIdentityTakenError) return NextResponse.json({ error: err.message }, { status: 409 });
    return internalError(err, 'Updating the player failed');
  }
  if (!data) return NextResponse.json({ error: 'Player not found' }, { status: 404 });

  if (renamedFrom) {
    await recordNameChange(supabaseAdmin, targetId, renamedFrom, data.name);
    const currentNameRoleId = data.discord_name_role_id;
    if (currentNameRoleId) {
      afterBestEffort(`discord-roles: rename name role for admin-renamed player ${targetId}`, () =>
        renameNameRole(supabaseAdmin, targetId, currentNameRoleId, data.name),
      );
    }
  }

  // @Participants sync + name-role creation for a newly-linked discord_id -- grants/creates right
  // away if this player is already on the active roster / linked for the first time, same reasoning
  // as the OAuth callback's own calls. Unlinking is deliberately not handled here for @Participants;
  // see players/me/discord/route.ts's comment. The name role, however, is deleted on unlink above.
  if ('discord_id' in body && body.discord_id !== null) {
    const linkedDiscordId = data.discord_id;
    afterBestEffort(`discord-roles: sync @Participants for admin-linked player ${targetId}`, () =>
      syncParticipantRoleForPlayer(supabaseAdmin, targetId, linkedDiscordId),
    );
    afterBestEffort(`discord-roles: create name role for admin-linked player ${targetId}`, () =>
      createNameRole(supabaseAdmin, targetId, linkedDiscordId, data.name),
    );
  }
  if (unlinkingNameRoleId) {
    afterBestEffort(`discord-roles: delete name role for admin-unlinked player ${targetId}`, () =>
      deleteNameRole(supabaseAdmin, targetId, unlinkingNameRoleId),
    );
  }

  return NextResponse.json({ ok: true, player: data });
}
