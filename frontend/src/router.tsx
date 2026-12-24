import { createBrowserRouter, Navigate } from 'react-router-dom';
import AuthLayout from './layouts/AuthLayout';
import Walkthrough from './pages/tour/Walkthrough';
import AppLayout from './layouts/AppLayout';
import Login from './pages/Login';
import Callback from './pages/Callback';
import ProfessorDashboard from './pages/professor/Dashboard';
import CourseDetail from './pages/professor/CourseDetail';
import PlusLayout from './pages/epistemyPlus/PlusLayout';
import PlusHome from './pages/epistemyPlus/Home';
import ExamDay from './pages/epistemyPlus/ExamDay';
import PlusReview from './pages/epistemyPlus/Review';
import PlusDemo from './pages/epistemyPlus/Demo';
import PlusDemoAuto from './pages/epistemyPlus/DemoAuto';
import UploadMaterial from './pages/professor/UploadMaterial';
import CreateAssignment from './pages/professor/CreateAssignment';
import ProfessorAssignments from './pages/professor/Assignments';
import GradeView from './pages/professor/GradeView';
import AssignmentPreview from './pages/professor/AssignmentPreview';
import StudentDashboard from './pages/student/Dashboard';
import StudentCourse from './pages/student/StudentCourse';
import TakeExam from './pages/student/TakeExam';
import Results from './pages/student/Results';
import AddProfessor from './pages/admin/AddProfessor';
import AgentSimulations from './pages/admin/AgentSimulations';
import AdminTasks from './pages/admin/AdminTasks';
import AdminTraces from './pages/admin/AdminTraces';
import AdminTesting from './pages/admin/AdminTesting';
import AdminDirectory from './pages/admin/AdminDirectory';
import AdminPerformance from './pages/admin/AdminPerformance';
import AdminToneLab from './pages/admin/AdminToneLab';
import DemoExam from './pages/student/DemoExam';
import JoinLanding from './pages/student/JoinLanding';
import { getActAs } from './lib/actAs';

function getUser() {
  const raw = localStorage.getItem('user');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('token');
  if (!token) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function RequireRole({ role, children }: { role: 'professor' | 'student' | 'platform_admin'; children: React.ReactNode }) {
  const user = getUser();
  if (user && user.role === role) {
    return <>{children}</>;
  }
  // Admin act-as (P-S-5.2): a platform_admin may enter the professor view while an
  // act-as session is active. The backend still enforces view + test (destructive
  // routes 403), and destructive controls are hidden in act-as mode.
  if (role === 'professor' && user?.role === 'platform_admin' && getActAs()) {
    return <>{children}</>;
  }
  return <Navigate to="/login" replace />;
}

function RootRedirect() {
  const user = getUser();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'platform_admin') return <Navigate to="/admin/professors" replace />;
  if (user.role === 'professor') return <Navigate to="/professor/dashboard" replace />;
  return <Navigate to="/student/dashboard" replace />;
}

const basename = import.meta.env.BASE_URL || '/';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <RootRedirect />,
  },
  {
    element: <AuthLayout />,
    children: [
      { path: '/login', element: <Login /> },
      { path: '/callback', element: <Callback /> },
    ],
  },
  // Public, credential-free demo — no RequireAuth.
  { path: '/demo/:token', element: <DemoExam /> },
  { path: '/join/:token', element: <JoinLanding /> },
  // Public product tour — self-contained scripted walkthrough, no backend/auth.
  { path: '/tour', element: <Walkthrough /> },
  // Epistemy+ — a separate product surface with its own shell, reached only at /plus
  // (never linked from the OralExam nav). Shared sign-in; professor-gated.
  {
    element: (
      <RequireAuth>
        <RequireRole role="professor"><PlusLayout /></RequireRole>
      </RequireAuth>
    ),
    children: [
      { path: '/plus', element: <PlusHome /> },
      { path: '/plus/demo', element: <PlusDemo /> },
      { path: '/plus/demo/auto', element: <PlusDemoAuto /> },
      { path: '/plus/exam-day', element: <ExamDay /> },
      { path: '/plus/review', element: <PlusReview /> },
    ],
  },
  {
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    children: [
      // Admin routes
      {
        path: '/admin/professors',
        element: <RequireRole role="platform_admin"><AddProfessor /></RequireRole>,
      },
      {
        path: '/admin/directory',
        element: <RequireRole role="platform_admin"><AdminDirectory /></RequireRole>,
      },
      {
        path: '/admin/performance',
        element: <RequireRole role="platform_admin"><AdminPerformance /></RequireRole>,
      },
      {
        path: '/admin/tone-lab',
        element: <RequireRole role="platform_admin"><AdminToneLab /></RequireRole>,
      },
      {
        path: '/admin/simulations',
        element: <RequireRole role="platform_admin"><AgentSimulations /></RequireRole>,
      },
      {
        path: '/admin/tasks',
        element: <RequireRole role="platform_admin"><AdminTasks /></RequireRole>,
      },
      {
        path: '/admin/traces',
        element: <RequireRole role="platform_admin"><AdminTraces /></RequireRole>,
      },
      {
        path: '/admin/testing',
        element: <RequireRole role="platform_admin"><AdminTesting /></RequireRole>,
      },
      // Professor routes
      {
        path: '/professor/dashboard',
        element: <RequireRole role="professor"><ProfessorDashboard /></RequireRole>,
      },
      {
        path: '/professor/courses/:courseId',
        element: <RequireRole role="professor"><CourseDetail /></RequireRole>,
      },
      {
        path: '/professor/upload',
        element: <RequireRole role="professor"><UploadMaterial /></RequireRole>,
      },
      {
        // Retired: the concept graph now lives only in the course's Graph tab.
        // Redirect old links (no course context) to the dashboard.
        path: '/professor/graph',
        element: <Navigate to="/professor/dashboard" replace />,
      },
      {
        // Retired: the standalone exam builder is folded into Create Assignment.
        // Redirect any old links/bookmarks to the canonical flow.
        path: '/professor/exam-builder',
        element: <Navigate to="/professor/assignments/new" replace />,
      },
      {
        path: '/professor/assignments',
        element: <RequireRole role="professor"><ProfessorAssignments /></RequireRole>,
      },
      {
        path: '/professor/assignments/new',
        element: <RequireRole role="professor"><CreateAssignment /></RequireRole>,
      },
      {
        path: '/professor/assignments/:assignmentId/grades',
        element: <RequireRole role="professor"><GradeView /></RequireRole>,
      },
      {
        path: '/professor/assignments/:assignmentId/preview',
        element: <RequireRole role="professor"><AssignmentPreview /></RequireRole>,
      },
      // Student routes
      {
        path: '/student/dashboard',
        element: <RequireRole role="student"><StudentDashboard /></RequireRole>,
      },
      {
        path: '/student/courses/:courseId',
        element: <RequireRole role="student"><StudentCourse /></RequireRole>,
      },
      {
        path: '/student/exam/:assignmentId',
        element: <RequireRole role="student"><TakeExam /></RequireRole>,
      },
      {
        path: '/student/results/:assignmentId',
        element: <RequireRole role="student"><Results /></RequireRole>,
      },
    ],
  },
], { basename });
