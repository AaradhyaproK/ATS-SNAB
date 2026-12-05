import { auth } from './firebase';
import {
  fetchWhatsAppStatus,
  sendWhatsAppMessage,
  validatePhoneForWhatsApp,
} from './waSenderService';
import {
  AiPreScreenSummary,
  AiScreeningLanguage,
  AiScreeningQuestionItem,
  AiScreeningRecord,
  AiScreeningRecruiterDecision,
  AiScreeningTeamSettings,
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
  matchScore?: number;
  matchDetails?: {
    overallScore: number;
    matchedSkills: string[];
    missingSkills: string[];
    resumeAnalysisStatus: string;
  };
  preScreen?: AiPreScreenSummary | null;
  teamSettings?: AiScreeningTeamSettings;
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
  settings?: AiScreeningTeamSettings;
  limits: {
    dailyCallLimit: number;
    monthlyCallLimit: number;
    maxDurationSeconds: number;
    defaultMaxDurationSeconds?: number;
    defaultMinMatchScore?: number;
    duplicateWindowMinutes: number;
    retentionDays: number;
    maxRecordingRetries: number;
    sarvamCostPerMinInr: number;
    telephonyCostPerMinInr: number;
    platformMarginPerMinInr?: number;
    billedRatePerMinInr?: number;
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
  bypassMatchGate?: boolean;
  bypassPreScreenGate?: boolean;
}): Promise<ScreeningPreviewResponse> {
  return apiRequest<ScreeningPreviewResponse>('/api/ai-screening/start', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      dryRun: true,
    }),
  });
}

export interface StartScreeningCallResult {
  success: boolean;
  mode?: 'call_now' | 'schedule';
  screening: AiScreeningRecord;
  whatsappMessage?: string;
  candidatePhone?: string;
  deliveryMode?: 'whatsapp_api' | 'link_ready' | 'none';
  whatsappError?: string | null;
  whatsappWebUrl?: string | null;
}

export async function startAiVoiceScreeningCall(params: {
  candidateId: string;
  jobId: string;
  candidateEmail?: string;
  language: AiScreeningLanguage;
  maxDurationSeconds?: number;
  questions: AiScreeningQuestionItem[];
  bypassMatchGate?: boolean;
  bypassPreScreenGate?: boolean;
  mode?: 'call_now' | 'schedule';
  scheduledAtIso?: string;
  note?: string;
  notifyWhatsApp?: boolean;
  phone?: string;
  whatsappSessionId?: string;
  whatsappSessionPasscode?: string;
}): Promise<StartScreeningCallResult> {
  const res = await apiRequest<StartScreeningCallResult>('/api/ai-screening/start', {
    method: 'POST',
    body: JSON.stringify({
      candidateId: params.candidateId,
      jobId: params.jobId,
      candidateEmail: params.candidateEmail,
      language: params.language,
      maxDurationSeconds: params.maxDurationSeconds,
      questions: params.questions,
      bypassMatchGate: params.bypassMatchGate,
      bypassPreScreenGate: params.bypassPreScreenGate,
      mode: params.mode || 'call_now',
      scheduledAtIso: params.scheduledAtIso,
      note: params.note,
      confirmed: true,
    }),
  });

  if (params.mode === 'schedule' && res.whatsappMessage) {
    const waResult = await trySendWhatsAppWithFallback({
      phone: params.phone || res.candidatePhone || res.screening?.candidate_phone || '',
      message: res.whatsappMessage,
      whatsappSessionId: params.whatsappSessionId,
      whatsappSessionPasscode: params.whatsappSessionPasscode,
      attemptGateway: Boolean(params.notifyWhatsApp),
    });
    return {
      ...res,
      deliveryMode: waResult.deliveryMode,
      whatsappError: waResult.whatsappError,
      whatsappWebUrl: waResult.whatsappWebUrl,
    };
  }

  return {
    ...res,
    deliveryMode: 'none',
    whatsappError: null,
    whatsappWebUrl: null,
  };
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

export async function updateAiScreeningSettings(payload: Partial<AiScreeningTeamSettings>) {
  return apiRequest<{ success: boolean; settings: AiScreeningTeamSettings }>('/api/ai-screening/settings', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function createAiPreScreenLink(params: {
  candidateId: string;
  jobId: string;
  candidateEmail?: string;
  maxBudgetLpa?: number;
  maxNoticeDays?: number;
  forceNew?: boolean;
}) {
  return apiRequest<{
    success: boolean;
    token: string;
    shareUrl: string;
    whatsappMessageText: string;
    matchScore: number;
    budgetMaxLpa: number | null;
    maxNoticeDays: number | null;
    preScreen: AiPreScreenSummary;
  }>('/api/ai-screening/prescreen/create', {
    method: 'POST',
    body: JSON.stringify(params),
  });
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

async function trySendWhatsAppWithFallback(params: {
  phone?: string;
  message: string;
  whatsappSessionId?: string;
  whatsappSessionPasscode?: string;
  attemptGateway?: boolean;
}): Promise<{
  deliveryMode: 'whatsapp_api' | 'link_ready' | 'none';
  whatsappError: string | null;
  whatsappWebUrl: string;
}> {
  const phoneCheck = params.phone ? validatePhoneForWhatsApp(params.phone) : { isValid: false, formatted: '' };
  const whatsappWebUrl = phoneCheck.isValid
    ? `https://wa.me/${phoneCheck.formatted}?text=${encodeURIComponent(params.message)}`
    : `https://wa.me/?text=${encodeURIComponent(params.message)}`;

  if (params.attemptGateway === false) {
    return { deliveryMode: 'none', whatsappError: null, whatsappWebUrl };
  }

  let deliveryMode: 'whatsapp_api' | 'link_ready' = 'link_ready';
  let whatsappError: string | null = null;

  if (phoneCheck.isValid) {
    try {
      const waStatus = await fetchWhatsAppStatus(
        params.whatsappSessionId,
        params.whatsappSessionPasscode
      );
      if (
        waStatus.status === 'connected' ||
        waStatus.status === 'CONNECTED' ||
        waStatus.status === 'READY'
      ) {
        const sent = await sendWhatsAppMessage(phoneCheck.formatted, params.message, {
          sessionId: params.whatsappSessionId,
          passcode: params.whatsappSessionPasscode,
        });
        if (sent.success) {
          deliveryMode = 'whatsapp_api';
        } else {
          whatsappError = sent.error || 'WhatsApp gateway failed to send.';
        }
      }
    } catch {
      // Gateway unavailable — fall back cleanly to wa.me action
    }
  }

  return { deliveryMode, whatsappError, whatsappWebUrl };
}

export async function dispatchWhatsAppPreScreen(params: {
  candidateId: string;
  jobId: string;
  candidateEmail?: string;
  phone?: string;
  maxBudgetLpa?: number;
  maxNoticeDays?: number;
  forceNew?: boolean;
  whatsappSessionId?: string;
  whatsappSessionPasscode?: string;
}) {
  const linkRes = await createAiPreScreenLink({
    candidateId: params.candidateId,
    jobId: params.jobId,
    candidateEmail: params.candidateEmail,
    maxBudgetLpa: params.maxBudgetLpa,
    maxNoticeDays: params.maxNoticeDays,
    forceNew: params.forceNew,
  });

  const waResult = await trySendWhatsAppWithFallback({
    phone: params.phone,
    message: linkRes.whatsappMessageText,
    whatsappSessionId: params.whatsappSessionId,
    whatsappSessionPasscode: params.whatsappSessionPasscode,
  });

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(linkRes.shareUrl);
    }
  } catch {
    // Non-blocking if browser rejects clipboard without focus
  }

  return {
    ...linkRes,
    deliveryMode: waResult.deliveryMode === 'none' ? 'link_ready' : waResult.deliveryMode,
    whatsappError: waResult.whatsappError,
    whatsappWebUrl: waResult.whatsappWebUrl,
  };
}

export interface RescheduleScreeningParams {
  mode: 'call_now' | 'schedule' | 'cancel';
  scheduledAtIso?: string;
  language?: AiScreeningLanguage;
  maxDurationSeconds?: number;
  note?: string;
  notifyWhatsApp?: boolean;
  phone?: string;
  whatsappSessionId?: string;
  whatsappSessionPasscode?: string;
}

export interface RescheduleScreeningResponse {
  success: boolean;
  mode: 'call_now' | 'schedule' | 'cancel';
  screening: AiScreeningRecord;
  whatsappMessage?: string;
  candidatePhone?: string;
  deliveryMode?: 'whatsapp_api' | 'link_ready' | 'none';
  whatsappError?: string | null;
  whatsappWebUrl?: string | null;
}

export async function rescheduleAiScreeningCall(
  screeningId: string,
  params: RescheduleScreeningParams
): Promise<RescheduleScreeningResponse> {
  const res = await apiRequest<RescheduleScreeningResponse>(
    `/api/ai-screening/${encodeURIComponent(screeningId)}/reschedule`,
    {
      method: params.mode === 'cancel' ? 'DELETE' : 'POST',
      body: JSON.stringify({
        mode: params.mode,
        scheduledAtIso: params.scheduledAtIso,
        language: params.language,
        maxDurationSeconds: params.maxDurationSeconds,
        note: params.note,
      }),
    }
  );

  if (params.mode === 'schedule' && res.whatsappMessage) {
    const waResult = await trySendWhatsAppWithFallback({
      phone: params.phone || res.candidatePhone || res.screening?.candidate_phone || '',
      message: res.whatsappMessage,
      whatsappSessionId: params.whatsappSessionId,
      whatsappSessionPasscode: params.whatsappSessionPasscode,
      attemptGateway: Boolean(params.notifyWhatsApp),
    });
    return {
      ...res,
      deliveryMode: waResult.deliveryMode,
      whatsappError: waResult.whatsappError,
      whatsappWebUrl: waResult.whatsappWebUrl,
    };
  }

  return {
    ...res,
    deliveryMode: 'none',
    whatsappError: null,
    whatsappWebUrl: null,
  };
}

export const AUTO_DIAL_SCHEDULED_STORAGE_KEY = 'ix_auto_dial_scheduled_calls';

export function getAutoDialScheduledEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(AUTO_DIAL_SCHEDULED_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setAutoDialScheduledEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_DIAL_SCHEDULED_STORAGE_KEY, enabled ? 'true' : 'false');
    window.dispatchEvent(new CustomEvent('ix_auto_dial_changed', { detail: { enabled } }));
  } catch {
    // ignore storage errors
  }
}

export async function processDueScheduledScreenings(
  params: { screeningId?: string; forceDialNow?: boolean } = {}
) {
  return apiRequest<{
    success: boolean;
    totalDueFound: number;
    executedCount: number;
    failedCount: number;
    executed: AiScreeningRecord[];
    failed: Array<{ id: string; code: string; error: string }>;
  }>('/api/ai-screening/process-scheduled', {
    method: 'POST',
    body: JSON.stringify(params),
  });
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

export interface PublicPreScreenView {
  token: string;
  candidate_first_name: string;
  job_title: string;
  company_name: string;
  job_location: string;
  work_mode: string;
  status: string;
  already_submitted: boolean;
  answers?: {
    current_ctc_lpa?: string;
    expected_ctc_lpa?: string;
    notice_period_days?: number | null;
    notice_period_label?: string;
    current_location?: string;
    open_to_relocate?: string;
    preferred_language?: string;
    willing_ai_call?: boolean;
  } | null;
}

export async function getPublicAiPreScreen(token: string) {
  return publicApiRequest<{ success: boolean; prescreen: PublicPreScreenView }>(
    `/api/ai-screening/public/prescreen/${encodeURIComponent(token)}`
  );
}

export async function submitPublicAiPreScreen(
  token: string,
  payload: {
    current_ctc_lpa: string;
    expected_ctc_lpa: string;
    notice_period_days: number;
    notice_period_label: string;
    current_location: string;
    open_to_relocate: 'yes' | 'no';
    preferred_language: 'English' | 'Hindi' | 'Marathi';
    willing_ai_call: boolean;
  }
) {
  const base = getApiBase();
  const res = await fetch(`${base}/api/ai-screening/public/prescreen/${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err: any = new Error(data?.error || `Failed to submit details (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data as { success: boolean; status: string; submitted: boolean; message: string };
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
