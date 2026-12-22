import { redirect } from 'next/navigation';

// Redirects to the unified admin console's Manage -> Season tab. The manual pod editor
// (`/admin/seasons/gauntlet/manual/[id]`) is its own route.
export default function GauntletSeasonRedirect() {
  redirect('/admin?section=manage&type=season');
}
