import { redirect } from 'next/navigation';

// Redirects to the unified admin console's Manage -> Match tab.
export default function ManageMatchesRedirect() {
  redirect('/admin?section=manage&type=match');
}
