import { redirect } from 'next/navigation';

// Redirects to the unified admin console's Activity tab, which lists ops errors alongside failed
// background jobs.
export default function OpsErrorsRedirect() {
  redirect('/admin?section=activity');
}
