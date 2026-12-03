import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { BackgroundSendProvider } from './context/BackgroundSendContext';
import { MessageBoxProvider } from './components/MessageBox';
import Layout from './components/Layout';
import ErrorBoundary from './components/ErrorBoundary';
import AuthPage from './pages/Auth';
import RecruiterDashboard, { RecruiterDashboardSkeleton } from './pages/RecruiterDashboard';
import EditJob from './pages/EditJob';
import Profile from './pages/Profile';
import AdminDashboard from './pages/AdminDashboard';
import AdminProfile from './pages/AdminProfile';
import Blogs from './pages/Blogs';
import AdminBlogs from './pages/AdminBlogs';
import AdminStats from './pages/AdminStats';
import AdminRateLimiting from './pages/AdminRateLimiting';
import AdminStorage from './pages/AdminStorage';
import AdminApiTester from './pages/AdminApiTester';
import BlogDetail from './pages/BlogDetail';
import RecruiterTests from './pages/RecruiterTests';
import CreateTest from './pages/CreateTest';
import TakeTest from './pages/TakeTest';
import TestResults from './pages/TestResults';
import ContactUs from './pages/ContactUs';
import ReportBug from './pages/ReportBug';
import Report from './pages/Report';
import CreateInterview, { CreateInterviewSkeleton } from './pages/CreateInterview';
import RecruiterInterviews, { RecruiterInterviewsSkeleton } from './pages/RecruiterInterviews';
import TestAccess from './pages/TestAccess';
import InterviewResponses from './pages/InterviewResponses';
import InterviewOverview from './pages/InterviewOverview';
import InterviewCandidates from './pages/InterviewCandidates';
import ResumeDump, { ResumeDumpSkeleton } from './pages/ResumeDump';
import AddCandidate from './pages/AddCandidate';
import {
  InterviewCandidatesSkeleton,
  InterviewOverviewSkeleton,
  InterviewResponsesSkeleton,
} from './components/ui/interview-loading-skeleton';
import PrivacyPolicy from './pages/PrivacyPolicy';
import TermsOfService from './pages/TermsOfService';
import CandidateDataCharter from './pages/CandidateDataCharter';
import SecurityWhitepaper from './pages/SecurityWhitepaper';
import ProductGuide from './pages/ProductGuide';
import SubmitReview from './pages/SubmitReview';
import ReviewsPage from './pages/Reviews';
import Pricing from './pages/Pricing';
import BookDemo from './pages/BookDemo';
import OurJourney from './pages/OurJourney';
import InvitedCandidates from './pages/InvitedCandidates';
import CareerHub from './pages/CareerHub';
import StatusPage from './pages/Status';
import ClientView from './pages/ClientView';
import ActiveJobsPage from './pages/ActiveJobs';
import RecruiterAllJobs from './pages/RecruiterAllJobs';
import PublicJobSeekerUpload from './pages/PublicJobSeekerUpload';
import RecruiterTemplatesPage from './pages/RecruiterTemplates';
import HotLeads from './pages/HotLeads';
import KanbanPipeline from './pages/KanbanPipeline';
import CandidatePortal from './pages/CandidatePortal';
import LandingPage from './pages/LandingPage';
import ClientReviewPortal from './pages/ClientReviewPortal';

import CandidateInterviewFlow from './pages/Interview';
import { CandidateVoiceInterview } from './pages/CandidateVoiceInterview';
import { VoiceInterviewReport } from './pages/VoiceInterviewReport';
import LiveVoiceInterview from './pages/LiveVoiceInterview';
import RecruiterAiScreeningUsage from './pages/RecruiterAiScreeningUsage';
import AiScreeningReportPage from './pages/AiScreeningReportPage';
import CandidatePreScreenPage from './pages/CandidatePreScreenPage';
import AssessmentResultReport from './pages/AssessmentResultReport';
import { resolveJobOrInterviewDocument } from './services/jobResolutionService';
import { doc, getDoc } from 'firebase/firestore';
import { db } from './services/firebase';
import InterviewVoiceInterview from './pages/InterviewVoiceInterview';

const DefaultRouteLoader = () => (
  <div className="flex items-center justify-center min-h-screen bg-background text-foreground">
    <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
  </div>
);

const ProtectedRoute: React.FC<{
  children: React.ReactNode;
  role?: 'recruiter' | 'admin';
  loadingFallback?: React.ReactNode;
}> = ({ children, role, loadingFallback }) => {
  const { user, userProfile, loading } = useAuth();

  if (loading) return <>{loadingFallback || <DefaultRouteLoader />}</>;

  if (!user) return <Navigate to="/auth" replace />;

  const isAdmin = user.email === 'admin@snab.co.in' || user.email?.includes('admin') || userProfile?.role === 'admin';
  const isApprovedRecruiter = userProfile?.role === 'recruiter' && userProfile?.adminVerified !== false && userProfile?.accountStatus !== 'disabled';

  if (!isAdmin && !isApprovedRecruiter) {
    return <Navigate to="/auth" replace />;
  }

  const userRole: string = isAdmin ? 'admin' : 'recruiter';
  if (role && userRole !== role) {
    if (role === 'admin' && !isAdmin) return <Navigate to="/recruiter/jobs" replace />;
    if (role === 'recruiter' && isAdmin) return <Navigate to="/admin" replace />;
    return <Navigate to="/recruiter/jobs" replace />;
  }

  return <>{children}</>;
};

const JobToCandidatePortalRedirect: React.FC = () => {
  const { interviewId } = useParams<{ interviewId: string }>();
  const location = useLocation();
  const search = location.search || '';
  const isVideo = search.includes('mode=video') || search.includes('video=true') || search.includes('video=1') || search.includes('type=video');
  if (isVideo && interviewId) {
    return <Navigate to={`/interview/video/${interviewId}${search}`} replace />;
  }
  return <Navigate to={interviewId ? `/candidate?job=${interviewId}${search ? `&${search.replace(/^\?/, '')}` : ''}` : '/candidate'} replace />;
};

/** Voice-only jobs never run the video interview: every link that lands on the video room goes to the voice page instead. */
const VoiceJobGuard: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { interviewId } = useParams<{ interviewId: string }>();
  const location = useLocation();
  const [mode, setMode] = React.useState<string | null>(null);
  useEffect(() => {
    resolveJobOrInterviewDocument(interviewId || '')
      .then((r) => setMode(r?.data?.interviewMode || 'video'))
      .catch(() => setMode('video'));
  }, [interviewId]);
  if (!mode) return <DefaultRouteLoader />;
  if (mode === 'voice') return <Navigate to={`/voice/${interviewId}${location.search}`} replace />;
  return children;
};

/** Voice attempts live next to video attempts, so every /report/{job}/{attempt} link sends them to the voice report. */
const VoiceReportGuard: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { interviewId, submissionId } = useParams<{ interviewId: string; submissionId: string }>();
  const [type, setType] = React.useState<string | null>(null);
  useEffect(() => {
    getDoc(doc(db, 'interviews', interviewId || '_', 'attempts', submissionId || '_'))
      .then((s) => setType(s.data()?.interviewType || 'video'))
      .catch(() => setType('video'));
  }, [interviewId, submissionId]);
  if (!type) return <DefaultRouteLoader />;
  if (type === 'voice') return <Navigate to={`/voice-report/${submissionId}`} replace />;
  return children;
};

const DashboardRedirect: React.FC = () => {
  const { user, userProfile, loading } = useAuth();
  if (loading) return <DefaultRouteLoader />;
  if (!user) return <Navigate to="/auth" replace />;
  const role = userProfile?.role || (user.email === 'admin@snab.co.in' || user.email?.includes('admin') ? 'admin' : 'recruiter');
  if (role === 'admin' || role === 'superadmin') return <Navigate to="/admin" replace />;
  if (role === 'recruiter') return <Navigate to="/recruiter/jobs" replace />;
  return <Navigate to="/candidate" replace />;
};

const LegacyHashRedirect: React.FC = () => {
  const navigate = useNavigate();
  useEffect(() => {
    const handleHash = () => {
      if (typeof window !== 'undefined' && window.location.hash && window.location.hash.startsWith('#/')) {
        const cleanPath = window.location.hash.slice(1);
        navigate(cleanPath, { replace: true });
      }
    };
    handleHash();
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, [navigate]);
  return null;
};

const App: React.FC = () => {
  return (
    <MessageBoxProvider>
      <ThemeProvider>
        <AuthProvider>
          <BackgroundSendProvider>
            <BrowserRouter>
              <LegacyHashRedirect />
              <ErrorBoundary>
                <Routes>
            {/* Public Routes (No Layout) */}
            <Route path="/" element={<LandingPage />} />
            <Route path="landing" element={<LandingPage />} />
            <Route path="auth" element={<AuthPage />} />
            <Route path="login" element={<AuthPage />} />
            <Route path="dashboard" element={<DashboardRedirect />} />
            <Route path="admin-dashboard" element={<Navigate to="/admin" replace />} />
            <Route path="recruiter-jobs" element={<Navigate to="/recruiter/jobs" replace />} />
            <Route path="blogs" element={<Blogs />} />
            <Route path="contact" element={<ContactUs />} />
            <Route path="report-bug" element={<ReportBug />} />
            <Route path="privacy-policy" element={<PrivacyPolicy />} />
            <Route path="terms-of-service" element={<TermsOfService />} />
            <Route path="candidate-data-charter" element={<CandidateDataCharter />} />
            <Route path="security-whitepaper" element={<SecurityWhitepaper />} />
            <Route path="guide" element={<ProductGuide />} />
            <Route path="product-guide" element={<ProductGuide />} />
            <Route path="user-guide" element={<ProductGuide />} />
            <Route path="status" element={<StatusPage />} />
            <Route path="blog/:id" element={
              <ThemeProvider>
                <BlogDetail />
              </ThemeProvider>
            } />
            <Route path="interview/:interviewId" element={<LiveVoiceInterview />} />
            <Route path="reviews" element={
              <ThemeProvider>
                <ReviewsPage />
              </ThemeProvider>
            } />
            <Route path="pricing" element={
              <ThemeProvider>
                <Pricing />
              </ThemeProvider>
            } />
            <Route path="book-demo" element={
              <ThemeProvider>
                <BookDemo />
              </ThemeProvider>
            } />
            <Route path="demo" element={<Navigate to="/book-demo" replace />} />
            <Route path="submit-review" element={
              <ThemeProvider>
                <SubmitReview />
              </ThemeProvider>
            } />
            <Route path="our-journey" element={
              <ThemeProvider>
                <OurJourney />
              </ThemeProvider>
            } />
            <Route path="career-hub" element={
              <ThemeProvider>
                <CareerHub />
              </ThemeProvider>
            } />
            <Route path="jobs" element={
              <ThemeProvider>
                <ActiveJobsPage />
              </ThemeProvider>
            } />
            <Route path="active-jobs" element={
              <ThemeProvider>
                <ActiveJobsPage />
              </ThemeProvider>
            } />
            <Route path="upload-resume" element={
              <ThemeProvider>
                <PublicJobSeekerUpload />
              </ThemeProvider>
            } />
            <Route path="candidate-onboard" element={
              <ThemeProvider>
                <PublicJobSeekerUpload />
              </ThemeProvider>
            } />
            <Route path="candidate/onboard" element={
              <ThemeProvider>
                <PublicJobSeekerUpload />
              </ThemeProvider>
            } />
            <Route path="candidate-onboarding" element={
              <ThemeProvider>
                <PublicJobSeekerUpload />
              </ThemeProvider>
            } />
            <Route path="job-seeker-upload" element={
              <ThemeProvider>
                <PublicJobSeekerUpload />
              </ThemeProvider>
            } />
            <Route path="careers/upload-resume" element={
              <ThemeProvider>
                <PublicJobSeekerUpload />
              </ThemeProvider>
            } />

            {/* Candidate Portal & Dedicated Candidate Unique Routes */}
            <Route path="candidate" element={
              <ThemeProvider>
                <CandidatePortal />
              </ThemeProvider>
            } />
            <Route path="candidate/login" element={
              <ThemeProvider>
                <CandidatePortal initialTab="login" />
              </ThemeProvider>
            } />
            <Route path="candidate/dashboard" element={
              <ThemeProvider>
                <CandidatePortal initialTab="dashboard" />
              </ThemeProvider>
            } />
            <Route path="candidate/matches" element={
              <ThemeProvider>
                <CandidatePortal initialTab="matches" />
              </ThemeProvider>
            } />
            <Route path="candidate/jobs" element={<Navigate to="/candidate/matches" replace />} />
            <Route path="candidate/applied" element={
              <ThemeProvider>
                <CandidatePortal initialTab="applied" />
              </ThemeProvider>
            } />
            <Route path="candidate/applications" element={<Navigate to="/candidate/applied" replace />} />
            <Route path="candidate/interviews" element={
              <ThemeProvider>
                <CandidatePortal initialTab="applied" initialStageFilter="shortlisted" />
              </ThemeProvider>
            } />
            <Route path="candidate/assessments" element={
              <ThemeProvider>
                <CandidatePortal initialTab="assessments" />
              </ThemeProvider>
            } />
            <Route path="candidate/tests" element={<Navigate to="/candidate/assessments" replace />} />
            <Route path="candidate/assessment-results" element={
              <ThemeProvider>
                <CandidatePortal initialTab="assessment-results" />
              </ThemeProvider>
            } />
            <Route path="candidate/results" element={<Navigate to="/candidate/assessment-results" replace />} />
            <Route path="candidate/resume" element={
              <ThemeProvider>
                <CandidatePortal initialTab="resume" />
              </ThemeProvider>
            } />
            <Route path="candidate/cv" element={<Navigate to="/candidate/resume" replace />} />
            <Route path="candidate/profile" element={
              <ThemeProvider>
                <CandidatePortal initialTab="edit-profile" />
              </ThemeProvider>
            } />
            <Route path="candidate/edit-profile" element={<Navigate to="/candidate/profile" replace />} />
            <Route path="candidate-login" element={<Navigate to="/candidate/login" replace />} />
            <Route path="candidate-portal" element={<Navigate to="/candidate/dashboard" replace />} />

            {/* Admin Routes (No Standard Layout) */}
            <Route path="admin" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminDashboard /></ProtectedRoute>
              </ThemeProvider>
            } />
            <Route path="admin/profile" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminProfile /></ProtectedRoute>
              </ThemeProvider>
            } />
            <Route path="admin/blogs" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminBlogs /></ProtectedRoute>
              </ThemeProvider>
            } />
            <Route path="admin/stats" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminStats /></ProtectedRoute>
              </ThemeProvider>
            } />
            <Route path="admin/rate-limiting" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminRateLimiting /></ProtectedRoute>
              </ThemeProvider>
            } />
            <Route path="admin/storage" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminStorage /></ProtectedRoute>
              </ThemeProvider>
            } />
            <Route path="admin/api-tester" element={
              <ThemeProvider>
                <ProtectedRoute role="admin"><AdminApiTester /></ProtectedRoute>
              </ThemeProvider>
            } />

            {/* Unified AI Interview Room (Single unified experience everywhere) */}
            <Route path="interview/video/:interviewId" element={<LiveVoiceInterview />} />
            <Route path="interview/room/:interviewId" element={<LiveVoiceInterview />} />
            <Route path="interview/start/:interviewId" element={<LiveVoiceInterview />} />
            <Route path="voice-interview/:voiceInterviewId" element={<LiveVoiceInterview />} />
            <Route path="voice-interview" element={<Navigate to="/candidate" replace />} />
            <Route path="voice/:jobId" element={<LiveVoiceInterview />} />
            <Route path="voice-report/:responseId" element={<VoiceInterviewReport />} />
            <Route path="interview-report/:responseId" element={<VoiceInterviewReport />} />
            <Route path="pre-screen/:token" element={<CandidatePreScreenPage />} />
            <Route path="ai-screening-report/:shareToken" element={<AiScreeningReportPage sharedMode />} />
            <Route path="recruiter/ai-screening/:screeningId" element={<ProtectedRoute role="recruiter"><AiScreeningReportPage /></ProtectedRoute>} />
            <Route path="voice-report" element={<Navigate to="/candidate" replace />} />
            
            {/* Candidate & Recruiter Interview Assessment Report */}
            <Route path="report/:interviewId/:submissionId" element={<VoiceInterviewReport />} />
            <Route path="report/:interviewId" element={<VoiceInterviewReport />} />
            
            {/* Public Client Shortlist Review Portal */}
            <Route path="review/:shareId" element={
              <ThemeProvider>
                <ClientReviewPortal />
              </ThemeProvider>
            } />
            <Route path="client-review/:shareId" element={
              <ThemeProvider>
                <ClientReviewPortal />
              </ThemeProvider>
            } />
            <Route path="client-view/:shareId" element={
              <ThemeProvider>
                <ClientReviewPortal />
              </ThemeProvider>
            } />

            {/* Public Test Taking Routes (No Layout) */}
            <Route path="test/:testId" element={
              <ThemeProvider>
                <TestAccess />
              </ThemeProvider>
            } />
            <Route path="test/start/:testId" element={
              <ThemeProvider>
                <TakeTest />
              </ThemeProvider>
            } />

            {/* Public Dedicated Assessment Result Reports (Aptitude & Coding) */}
            <Route path="test-result/:submissionId" element={
              <ThemeProvider>
                <AssessmentResultReport />
              </ThemeProvider>
            } />
            <Route path="test-result" element={
              <ThemeProvider>
                <AssessmentResultReport />
              </ThemeProvider>
            } />
            <Route path="assessment-result/:submissionId" element={
              <ThemeProvider>
                <AssessmentResultReport />
              </ThemeProvider>
            } />
            <Route path="assessment-result" element={
              <ThemeProvider>
                <AssessmentResultReport />
              </ThemeProvider>
            } />
            <Route path="assessment-report/:submissionId" element={
              <ThemeProvider>
                <AssessmentResultReport />
              </ThemeProvider>
            } />
            <Route path="test/result/:submissionId" element={
              <ThemeProvider>
                <AssessmentResultReport />
              </ThemeProvider>
            } />

            {/* Protected Routes (With Layout) */}
            <Route element={<Layout />}>
              {/* Recruiter Routes */}
              <Route path="recruiter/jobs" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterDashboardSkeleton />}><RecruiterDashboard /></ProtectedRoute>} />
              <Route path="recruiter/dashboard" element={<Navigate to="/recruiter/jobs" replace />} />
              <Route path="recruiter/add-candidate" element={<ProtectedRoute><AddCandidate /></ProtectedRoute>} />
              <Route path="admin/add-candidate" element={<ProtectedRoute role="admin"><AddCandidate /></ProtectedRoute>} />
              <Route path="recruiter/all-jobs" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterInterviewsSkeleton />}><RecruiterAllJobs /></ProtectedRoute>} />
              <Route path="recruiter/hot-leads" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterInterviewsSkeleton />}><HotLeads /></ProtectedRoute>} />
              <Route path="recruiter/pipeline" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterInterviewsSkeleton />}><KanbanPipeline /></ProtectedRoute>} />
              <Route path="recruiter/kanban" element={<Navigate to="/recruiter/pipeline" replace />} />
              <Route path="recruiter/interviews" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterInterviewsSkeleton />}><RecruiterAllJobs /></ProtectedRoute>} />
              <Route path="recruiter/job/:jobId/edit" element={<ProtectedRoute role="recruiter"><EditJob /></ProtectedRoute>} />
              <Route path="recruiter/invites" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterInterviewsSkeleton />}><InvitedCandidates /></ProtectedRoute>} />
              <Route path="recruiter/resume-dump" element={<ProtectedRoute role="recruiter" loadingFallback={<ResumeDumpSkeleton />}><ResumeDump /></ProtectedRoute>} />
              <Route path="recruiter/ai-screening" element={<ProtectedRoute role="recruiter"><RecruiterAiScreeningUsage /></ProtectedRoute>} />
              <Route path="recruiter/interview/:interviewId" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewOverviewSkeleton />}><InterviewOverview /></ProtectedRoute>} />
              <Route path="recruiter/interview/:interviewId/overview" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewOverviewSkeleton />}><InterviewOverview /></ProtectedRoute>} />
              <Route path="recruiter/interview/:interviewId/responses" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewResponsesSkeleton />}><InterviewResponses /></ProtectedRoute>} />
              <Route path="recruiter/interview/:interviewId/voice-interview" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewOverviewSkeleton />}><InterviewVoiceInterview /></ProtectedRoute>} />
              <Route path="recruiter/interview/:interviewId/candidates" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewCandidatesSkeleton />}><InterviewCandidates /></ProtectedRoute>} />
              <Route path="recruiter/interview/responses/:interviewId" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewResponsesSkeleton />}><InterviewResponses /></ProtectedRoute>} />
              <Route path="recruiter/interview/create" element={<ProtectedRoute role="recruiter" loadingFallback={<CreateInterviewSkeleton />}><CreateInterview /></ProtectedRoute>} />
              <Route path="recruiter/tests" element={<ProtectedRoute role="recruiter" loadingFallback={<RecruiterInterviewsSkeleton />}><RecruiterTests /></ProtectedRoute>} />
              <Route path="recruiter/tests/create" element={<ProtectedRoute role="recruiter" loadingFallback={<CreateInterviewSkeleton />}><CreateTest /></ProtectedRoute>} />
              <Route path="recruiter/tests/:testId/edit" element={<ProtectedRoute role="recruiter" loadingFallback={<CreateInterviewSkeleton />}><CreateTest /></ProtectedRoute>} />
              <Route path="recruiter/tests/:testId/results" element={<ProtectedRoute role="recruiter" loadingFallback={<InterviewResponsesSkeleton />}><TestResults /></ProtectedRoute>} />
              <Route path="recruiter/templates" element={<ProtectedRoute role="recruiter"><RecruiterTemplatesPage /></ProtectedRoute>} />
              
              {/* Shared Routes */}
              <Route path="profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />

              {/* Fallback for unmatched routes inside layout */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
            </Routes>
            </ErrorBoundary>
          </BrowserRouter>
        </BackgroundSendProvider>
        </AuthProvider>
      </ThemeProvider>
    </MessageBoxProvider>
  );
};

export default App;
