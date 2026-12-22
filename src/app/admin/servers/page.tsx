import { redirect } from 'next/navigation';

// Redirects to the unified admin console, whose Server panel is visible above Activity/Manage
// regardless of section.
export default function AdminServersRedirect() {
  redirect('/admin');
}
