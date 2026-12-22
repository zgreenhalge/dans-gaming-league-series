import { redirect } from 'next/navigation';

// Redirects to the unified admin console's Activity tab.
export default function BackgroundJobsRedirect() {
  redirect('/admin?section=activity');
}
