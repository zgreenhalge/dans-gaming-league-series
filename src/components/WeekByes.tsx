import { PlayerName } from './PlayerName';

/** The players sitting out a week, after a "Bye"/"Byes" label. Renders nothing when there are none,
 * so callers can place it unconditionally. */
export function WeekByes({
  byes,
  currentPlayerId,
  className,
}: {
  byes: { player_id: number; player_name: string }[];
  currentPlayerId: number | null;
  className?: string;
}) {
  if (byes.length === 0) return null;
  return (
    <span className={`inline-flex items-center gap-1 flex-wrap ${className ?? ''}`}>
      <span className="tracked mr-0.5">{byes.length === 1 ? 'Bye' : 'Byes'}</span>
      {byes.map((b, i) => (
        <span key={b.player_id}>
          <PlayerName name={b.player_name} isMe={currentPlayerId !== null && b.player_id === currentPlayerId} />
          {i < byes.length - 1 && ','}
        </span>
      ))}
    </span>
  );
}
