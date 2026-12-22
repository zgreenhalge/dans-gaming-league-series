import { redirect } from 'next/navigation';

// Redirects to the unified admin console's Manage -> Player tab.
export default function ManagePlayersRedirect() {
  redirect('/admin?section=manage&type=player');
}
