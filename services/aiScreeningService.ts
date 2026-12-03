import { auth } from './firebase';
import {
  AiScreeningLanguage,
  AiScreeningQuestionItem,
  AiScreeningRecord,
  AiScreeningRecruiterDecision,
} from '../types';

function getApiBase() {
  return (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('You must be signed in as a recruiter to access AI Voice Screening.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = await getAuthHeaders();
  const base = getApiBase();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...headers,
      ...(init.headers || {}),
    },
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err: any = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    err.missingKeys = data?.missingKeys;
    throw err;
  }
  return data as T;
}

export interface ScreeningPreviewResponse {
  success: boolean;
  dryRun: boolean;
  eligible: boolean;
  blockingReasons: Array<{ code: string; message: string }>;
  sarvamConfigured: boolean;
  missingSarvamKeys: string[];
  consent: {
    status: 'granted' | 'pending' | 'declined' | 'revoked';
    consentRecordId: string | null;
    method: string | null;
  };
  candidateSummary: {
    id: string;
    name: string;
    phone: string;
    experienceYears: number | null;
    currentRole: string;
    currentCompany: string;
    resumeAnalysisStatus: 'analyzed' | 'partial' | 'missing';
  };
  jobSummary: {
    id: string;
    title: string;
    companyName: string;
    requiredExperience: string;
    requiredSkills: string[];
  };
  language: AiScreeningLanguage;
  maxDurationSeconds: number;
  questions: AiScreeningQuestionItem[];
  questionGenerator: string;
}

export interface AiScreeningUsageResponse {
  success: boolean;
  sarvamConfigured: boolean;
  missingSarvamKeys: string[];
  dayKey: string;
  monthKey: string;
  limits: {
    dailyCallLimit: number;
    monthlyCallLimit: number;
    maxDurationSeconds: number;
    duplicateWindowMinutes: number;
    retentionDays: number;
    maxRecordingRetries: number;
    sarvamCostPerMinInr: number;
    telephonyCostPerMinInr: number;
  };
  daily: {
    calls_initiated: number;
    calls_connected: number;
    calls_failed: number;
    total_duration_seconds: number;
    estimated_cost_inr: number;
  };
  monthly: {
    calls_initiated: number;
    calls_connected: number;
    calls_failed: number;
    total_duration_seconds: number;
    estimated_cost_inr: number;
    avg_cost_per_candidate_inr: number;
  };
  recentCalls: AiScreeningRecord[];
}

export async function previewAiVoiceScreening(params: {
  candidateId: string;
  jobId: string;
  candidateEmail?: string;
  language: AiScreeningLanguage;
  maxDurationSeconds?: number;
}): Promise<ScreeningPreviewResponse> {
  return apiRequest<ScreeningPreviewResponse>('/api/ai-screening/start', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      dryRun: true,
    }),
  });
}

export async function startAiVoiceScreeningCall(params: {
  candidateId: string;
  jobId: string;
  candidateEmail?: string;
  language: AiScreeningLanguage;
  maxDurationSeconds?: number;
  questions: AiScreeningQuestionItem[];
}): Promise<{ success: boolean; screening: AiScreeningRecord }> {
  return apiRequest('/api/ai-screening/start', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      confirmed: true,
    }),
  });
}

export async function getAiScreening(screeningId: string, sync = false) {
  return apiRequest<{ success: boolean; screening: AiScreeningRecord }>(
    `/api/ai-screening/${encodeURIComponent(screeningId)}${sync ? '?sync=1' : ''}`
  );
}

export async function syncAiScreening(screeningId: string) {
  return apiRequest<{ success: boolean; screening: AiScreeningRecord }>(
    `/api/ai-screening/${encodeURIComponent(screeningId)}/sync`,
    { method: 'POST' }
  );
}

export async function getAiScreeningTranscript(screeningId: string) {
  return apiRequest<{
    success: boolean;
    id: string;
    call_status: string;
    language: string;
    transcript: AiScreeningRecord['transcript_json'];
    extracted_answers: AiScreeningRecord['extracted_answers_json'];
  }>(`/api/ai-screening/${encodeURIComponent(screeningId)}/transcript`);
}

export async function getAiScreeningRecordingSignedUrl(screeningId: string, download = false) {
  const qs = new URLSearchParams({ mode: 'signed-url' });
  if (download) qs.set('download', '1');
  return apiRequest<{
    success: boolean;
    signedUrl: string;
    expiresInSeconds: number;
    contentType: string;
    channels: number;
    durationSeconds: number | null;
  }>(`/api/ai-screening/${encodeURIComponent(screeningId)}/recording?${qs.toString()}`);
}

export async function fetchAiScreeningRecordingBlobUrl(screeningId: string, download = false) {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required');
  const token = await user.getIdToken();
  const base = getApiBase();
  const qs = download ? '?download=1' : '';
  const res = await fetch(`${base}/api/ai-screening/${encodeURIComponent(screeningId)}/recording${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error(errJson?.error || `Failed to load recording (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function deleteAiScreeningRecording(screeningId: string) {
  return apiRequest<{ success: boolean; deleted: boolean }>(
    `/api/ai-screening/${encodeURIComponent(screeningId)}/recording`,
    { method: 'DELETE' }
  );
}

export async function submitAiScreeningReview(
  screeningId: string,
  payload: { decision?: AiScreeningRecruiterDecision | null; notes?: string }
) {
  return apiRequest<{ success: boolean; screening: AiScreeningRecord }>(
    `/api/ai-screening/${encodeURIComponent(screeningId)}/review`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function listCandidateAiScreenings(
  candidateId: string,
  options: { email?: string; jobId?: string } = {}
) {
  const qs = new URLSearchParams();
  if (options.email) qs.set('email', options.email);
  if (options.jobId) qs.set('jobId', options.jobId);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest<{ success: boolean; screenings: AiScreeningRecord[] }>(
    `/api/candidates/${encodeURIComponent(candidateId)}/ai-screenings${suffix}`
  );
}

export async function recordDocumentedAiConsent(params: {
  candidateId: string;
  jobId?: string;
  candidateEmail?: string;
  method: string;
  note?: string;
}) {
  return apiRequest<{
    success: boolean;
    consent: { status: 'granted'; consentRecordId: string; method: string; acceptedAt: string };
  }>('/api/ai-screening/consent', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      granted: true,
    }),
  });
}

export async function getAiScreeningUsage() {
  return apiRequest<AiScreeningUsageResponse>('/api/ai-screening/usage');
}

export async function createOrGetAiScreeningShareToken(screeningId: string) {
  return apiRequest<{ success: boolean; share_token: string; share_enabled: boolean }>(
    `/api/ai-screening/${encodeURIComponent(screeningId)}/share`,
    { method: 'POST' }
  );
}

async function publicApiRequest<T>(path: string): Promise<T> {
  const base = getApiBase();
  const res = await fetch(`${base}${path}`);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err: any = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data as T;
}

export async function getPublicAiScreeningReport(shareToken: string) {
  return publicApiRequest<{ success: boolean; screening: AiScreeningRecord }>(
    `/api/ai-screening/public/${encodeURIComponent(shareToken)}`
  );
}

export async function getPublicAiScreeningRecordingSignedUrl(shareToken: string, download = false) {
  const qs = new URLSearchParams({ mode: 'signed-url' });
  if (download) qs.set('download', '1');
  return publicApiRequest<{
    success: boolean;
    signedUrl: string;
    expiresInSeconds: number;
    contentType: string;
    channels: number;
    durationSeconds: number | null;
  }>(`/api/ai-screening/public/${encodeURIComponent(shareToken)}/recording?${qs.toString()}`);
}

export async function fetchPublicAiScreeningRecordingBlobUrl(shareToken: string, download = false) {
  const base = getApiBase();
  const qs = download ? '?download=1' : '';
  const res = await fetch(
    `${base}/api/ai-screening/public/${encodeURIComponent(shareToken)}/recording${qs}`
  );
  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error(errJson?.error || `Failed to load recording (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
