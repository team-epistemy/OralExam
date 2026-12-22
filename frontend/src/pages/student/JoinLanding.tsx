import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Loader2, AlertTriangle, GraduationCap } from 'lucide-react';
import { resolveJoin } from '../../api/join';
import { appPath } from '../../config';

// Credential-free student join (S-E-1.1): resolve the link, store the minted session
// as the bearer token, and drop the student straight into their first check — no
// sign-in, no re-registration.
export default function JoinLanding() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current || !token) return;
    ran.current = true;   // StrictMode double-invoke guard; the link is single-resolve here
    (async () => {
      try {
        const res = await resolveJoin(token);
        if (res.status !== 'ok' || !res.session_token) {
          setError(res.message || 'This link is no longer valid.');
          return;
        }
        // Replace any prior session so an admin/professor tab can't bleed through.
        localStorage.removeItem('refresh_token');
        localStorage.setItem('token', res.session_token);
        localStorage.setItem('user', JSON.stringify({
          email: res.student_email, role: 'student', name: res.student_email,
        }));
        const first = res.checks && res.checks[0];
        navigate(first ? `/student/exam/${first.assignment_id}` : '/student/dashboard',
                 { replace: true });
      } catch {
        setError('We could not open this link. Please check with your instructor.');
      }
    })();
  }, [token, navigate]);

  if (error) {
    return (
      <div className="min-h-screen bg-parchment flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-xl border border-gray-200 p-8 text-center">
          <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto mb-4" />
          <h1 className="text-lg font-semibold text-gray-900 mb-2">Link unavailable</h1>
          <p className="text-sm text-gray-600">{error}</p>
          <a href={appPath('/login')} className="inline-block mt-5 text-sm text-navy hover:text-gold underline">
            Sign in instead
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-parchment flex items-center justify-center p-6">
      <div className="text-center">
        <div className="w-10 h-10 bg-gold/20 rounded-lg flex items-center justify-center mx-auto mb-4">
          <GraduationCap className="w-6 h-6 text-gold" />
        </div>
        <p className="inline-flex items-center gap-2 text-sm text-gray-600">
          <Loader2 className="w-4 h-4 animate-spin" /> Opening your check…
        </p>
      </div>
    </div>
  );
}
