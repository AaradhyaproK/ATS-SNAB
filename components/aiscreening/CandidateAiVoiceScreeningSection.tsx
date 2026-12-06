import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  MessageSquare,
  Phone,
  PhoneCall,
  PhoneOff,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AiScreeningLanguage,
  AiScreeningQuestionItem,
  AiScreeningRecord,
} from '../../types';
import {
  dispatchWhatsAppPreScreen,
  listCandidateAiScreenings,
  previewAiVoiceScreening,
  recordDocumentedAiConsent,
  rescheduleAiScreeningCall,
  ScreeningPreviewResponse,
  startAiVoiceScreeningCall,
  syncAiScreening,
} from '../../services/aiScreeningService';
import { useMessageBox } from '../MessageBox';
import RescheduleScreeningDialog, {
  CallTimingSelector,
  canRescheduleScreeningCall,
  cleanFailureReasonLabel,
  formatScheduledCallDateTime,
  formatShortCallAge,
  getCallStatusBadgeInfo,
  isPendingScreeningCall,
  toLocalDateTimeInputValue,
} from './RescheduleScreeningDialog';

export interface AiScreeningCandidateSummary {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  experienceYears?: number | string | null;
  currentRole?: string;
  currentCompany?: string;
  skills?: string[];
  resumeText?: string;
  summary?: string;
  aiCallConsentStatus?: string;
  preferredScreeningLanguage?: AiScreeningLanguage;
}

export interface AiScreeningJobOption {
  id: string;
  title: string;
  companyName?: string;
  location?: string;
}

interface CandidateAiVoiceScreeningSectionProps {
  candidate: AiScreeningCandidateSummary;
  job?: AiScreeningJobOption | null;
  availableJobs?: AiScreeningJobOption[];
  onScreeningsUpdated?: (screenings: AiScreeningRecord[]) => void;
  onOpenResultsTab?: (screeningId?: string) => void;
}

function formatDuration(seconds?: number | null) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export const CandidateAiVoiceScreeningSection: React.FC<CandidateAiVoiceScreeningSectionProps> = ({
  candidate,
  job,
  availableJobs = [],
  onScreeningsUpdated,
  onOpenResultsTab,
}) => {
  const messageBox = useMessageBox();
  const dialogTitleId = useId();
  const consentDialogTitleId = useId();
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);
  const consentDialogRef = useRef<HTMLDialogElement | null>(null);

  const [selectedJobId, setSelectedJobId] = useState<string>(
    job?.id || (availableJobs.length === 1 ? availableJobs[0].id : '')
  );
  const [language, setLanguage] = useState<AiScreeningLanguage>(
    candidate.preferredScreeningLanguage || 'Auto'
  );
  const [maxDurationSeconds, setMaxDurationSeconds] = useState<number>(180);

  const [screenings, setScreenings] = useState<AiScreeningRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  const [preparingCall, setPreparingCall] = useState<boolean>(false);
  const [placingCall, setPlacingCall] = useState<boolean>(false);
  const [callError, setCallError] = useState<string>('');
  const [previewData, setPreviewData] = useState<ScreeningPreviewResponse | null>(null);
  const [editableQuestions, setEditableQuestions] = useState<AiScreeningQuestionItem[]>([]);
  const [bypassGate, setBypassGate] = useState<boolean>(false);
  const [sendingPreScreen, setSendingPreScreen] = useState<boolean>(false);
  const [preScreenInfo, setPreScreenInfo] = useState<{
    shareUrl: string;
    whatsappWebUrl: string;
    deliveryMode: string;
    copied?: boolean;
  } | null>(null);

  // Documented consent capture state
  const [consentMethod, setConsentMethod] = useState<string>('candidate_written_email');
  const [consentNote, setConsentNote] = useState<string>('');
  const [savingConsent, setSavingConsent] = useState<boolean>(false);
  const [rescheduleTarget, setRescheduleTarget] = useState<AiScreeningRecord | null>(null);
  const [syncingAttemptId, setSyncingAttemptId] = useState<string>('');
  const [recallingAttemptId, setRecallingAttemptId] = useState<string>('');
  const [startCallMode, setStartCallMode] = useState<'call_now' | 'schedule'>('call_now');
  const [startScheduledLocal, setStartScheduledLocal] = useState<string>(() =>
    toLocalDateTimeInputValue(Date.now() + 30 * 60 * 1000)
  );
  const [startNotifyWhatsApp, setStartNotifyWhatsApp] = useState<boolean>(true);
  const [localConsentGranted, setLocalConsentGranted] = useState<boolean>(
    candidate.aiCallConsentStatus === 'granted'
  );
  const reopenConfirmAfterConsentRef = useRef<boolean>(false);

  useEffect(() => {
    setLocalConsentGranted(candidate.aiCallConsentStatus === 'granted');
  }, [candidate.id, candidate.aiCallConsentStatus]);

  useEffect(() => {
    if (job?.id) {
      setSelectedJobId(job.id);
    } else if (!selectedJobId && availableJobs.length === 1) {
      setSelectedJobId(availableJobs[0].id);
    }
  }, [job?.id, availableJobs, selectedJobId]);

  const activeJob = useMemo(() => {
    if (job) return job;
    return availableJobs.find((j) => j.id === selectedJobId) || null;
  }, [job, availableJobs, selectedJobId]);

  const loadScreenings = useCallback(async (silent = false) => {
    if (!candidate.id) return;
    if (!silent) setLoadingHistory(true);
    try {
      const res = await listCandidateAiScreenings(candidate.id, {
        email: candidate.email,
        jobId: activeJob?.id,
      });
      setScreenings(res.screenings || []);
      onScreeningsUpdated?.(res.screenings || []);
    } catch (err) {
      console.warn('[AI Voice Screening] Failed to load history:', err);
    } finally {
      if (!silent) setLoadingHistory(false);
    }
  }, [candidate.id, candidate.email, activeJob?.id, onScreeningsUpdated]);

  useEffect(() => {
    loadScreenings();
  }, [loadScreenings]);

  // Live poll every 3s whenever a call is active or recording is still processing
  useEffect(() => {
    const hasPending = screenings.some((s) => isPendingScreeningCall(s));
    if (!hasPending) return;

    const timer = window.setInterval(() => {
      loadScreenings(true);
    }, 3000);

    return () => window.clearInterval(timer);
  }, [screenings, loadScreenings]);

  const resumeStatusLabel = useMemo(() => {
    const hasSkills = Array.isArray(candidate.skills) && candidate.skills.length >= 3;
    const hasText = Boolean(candidate.resumeText && candidate.resumeText.trim().length > 80);
    if (hasSkills && hasText) return 'Analyzed';
    if (hasText || (candidate.skills && candidate.skills.length > 0) || candidate.summary) {
      return 'Partial Profile';
    }
    return 'Missing Resume Info';
  }, [candidate]);

  const hasValidPhone = useMemo(() => {
    const digits = String(candidate.phone || '').replace(/\D/g, '');
    return digits.length >= 10;
  }, [candidate.phone]);

  const hasActiveCall = useMemo(
    () =>
      screenings.some((s) =>
        ['initiated', 'ringing', 'in_progress'].includes(s.call_status)
      ),
    [screenings]
  );

  const normalizedConsentStatus = localConsentGranted
    ? 'granted'
    : String(candidate.aiCallConsentStatus || 'pending').toLowerCase();
  const consentDeclined =
    normalizedConsentStatus === 'declined' || normalizedConsentStatus === 'revoked';
  const consentGranted = normalizedConsentStatus === 'granted';

  const eligibilityLabel = useMemo(() => {
    if (!activeJob?.id) return { ok: false, text: 'Select Job First' };
    if (!hasValidPhone) return { ok: false, text: 'Missing / Invalid Phone' };
    if (consentDeclined) return { ok: false, text: 'Consent Declined' };
    if (hasActiveCall) return { ok: false, text: 'Call In Progress' };
    return { ok: true, text: 'Eligible for AI Call' };
  }, [activeJob?.id, hasValidPhone, consentDeclined, hasActiveCall]);

  const handleOpenCallConfirmation = async (overrideMatch = false) => {
    if (!activeJob?.id) {
      messageBox.showWarning('Please select an applied job description before initiating AI Voice Screening.');
      return;
    }

    setPreparingCall(true);
    setCallError('');
    setBypassGate(overrideMatch);
    try {
      const preview = await previewAiVoiceScreening({
        candidateId: candidate.id,
        jobId: activeJob.id,
        candidateEmail: candidate.email,
        language,
        maxDurationSeconds,
        bypassMatchGate: overrideMatch,
        bypassPreScreenGate: overrideMatch,
      });
      setPreviewData(preview);
      setEditableQuestions(preview.questions || []);
      if (preview.consent?.status === 'granted') {
        setLocalConsentGranted(true);
      }
      if (!confirmDialogRef.current?.open) {
        confirmDialogRef.current?.showModal();
      }
    } catch (err: any) {
      messageBox.showError(err?.message || 'Unable to prepare AI Voice Screening call.');
    } finally {
      setPreparingCall(false);
    }
  };

  const handleSendWhatsAppPreScreen = async () => {
    if (!activeJob?.id) {
      messageBox.showWarning('Please select an applied job description first.');
      return;
    }
    setSendingPreScreen(true);
    try {
      const res = await dispatchWhatsAppPreScreen({
        candidateId: candidate.id,
        jobId: activeJob.id,
        candidateEmail: candidate.email,
        phone: candidate.phone,
      });
      setPreScreenInfo({
        shareUrl: res.shareUrl,
        whatsappWebUrl: res.whatsappWebUrl,
        deliveryMode: res.deliveryMode,
        copied: true,
      });
      if (res.deliveryMode === 'whatsapp_api') {
        messageBox.showSuccess('Quick pre-screen check sent to candidate on WhatsApp.');
      } else {
        messageBox.showSuccess('Pre-screen link copied. Click Open WhatsApp to send without calling.');
      }
    } catch (err: any) {
      messageBox.showError(err?.message || 'Unable to generate WhatsApp pre-screen link.');
    } finally {
      setSendingPreScreen(false);
    }
  };

  const handleConfirmPlaceCall = async () => {
    if (!activeJob?.id || !previewData) return;
    if (!previewData.eligible) {
      messageBox.showError(
        previewData.blockingReasons?.[0]?.message || 'Candidate is not eligible for outbound calling.'
      );
      return;
    }

    let scheduledAtIso: string | undefined;
    if (startCallMode === 'schedule') {
      const parsedMs = new Date(startScheduledLocal).getTime();
      if (!startScheduledLocal || !Number.isFinite(parsedMs) || parsedMs < Date.now() - 60_000) {
        const msg = 'Please choose a valid future date & time to schedule the call.';
        setCallError(msg);
        messageBox.showError(msg);
        return;
      }
      scheduledAtIso = new Date(parsedMs).toISOString();
    }

    setPlacingCall(true);
    setCallError('');
    try {
      const res = await startAiVoiceScreeningCall({
        candidateId: candidate.id,
        jobId: activeJob.id,
        candidateEmail: candidate.email,
        language,
        maxDurationSeconds,
        questions: editableQuestions,
        bypassMatchGate: bypassGate,
        bypassPreScreenGate: bypassGate,
        mode: startCallMode,
        scheduledAtIso,
        notifyWhatsApp: startCallMode === 'schedule' && startNotifyWhatsApp,
        phone: candidate.phone,
      });

      confirmDialogRef.current?.close();
      if (startCallMode === 'schedule') {
        const slotText = formatScheduledCallDateTime(
          res.screening?.scheduled_for || res.screening?.scheduled_for_ms || scheduledAtIso
        );
        messageBox.showSuccess(`AI Voice Screening call scheduled for ${slotText}.`);
        if (res.whatsappWebUrl && res.deliveryMode !== 'whatsapp_api') {
          window.open(res.whatsappWebUrl, '_blank', 'noopener,noreferrer');
        }
      } else {
        messageBox.showSuccess(
          `AI Voice Screening call initiated via Sarvam (Attempt ID: ${res.screening.sarvam_attempt_id}).`
        );
      }
      await loadScreenings();
    } catch (err: any) {
      const msg = err?.message || 'Failed to initiate outbound AI call.';
      setCallError(msg);
      messageBox.showError(msg);
    } finally {
      setPlacingCall(false);
    }
  };

  const handleSaveDocumentedConsent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConsent(true);
    try {
      await recordDocumentedAiConsent({
        candidateId: candidate.id,
        jobId: activeJob?.id,
        candidateEmail: candidate.email,
        method: consentMethod,
        note: consentNote.trim() || 'Verified by recruiter',
      });
      setLocalConsentGranted(true);
      consentDialogRef.current?.close();
      setConsentNote('');
      messageBox.showSuccess('Documented AI Voice Call & Recording consent saved.');

      if (reopenConfirmAfterConsentRef.current) {
        reopenConfirmAfterConsentRef.current = false;
        await handleOpenCallConfirmation();
      }
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to record consent.');
    } finally {
      setSavingConsent(false);
    }
  };

  const updateQuestionText = (idx: number, nextText: string) => {
    setEditableQuestions((prev) =>
      prev.map((q, i) => (i === idx ? { ...q, question: nextText } : q))
    );
  };

  return (
    <section
      aria-label="AI Voice Screening"
      className="rounded-xl border border-emerald-500/25 bg-gradient-to-br from-emerald-50/70 via-white to-teal-50/50 dark:from-emerald-950/20 dark:via-[#111114] dark:to-teal-950/15 p-4 space-y-4 shadow-xs"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="size-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <PhoneCall size={17} />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-900 dark:text-white">
                AI VOICE SCREENING
              </h4>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  eligibilityLabel.ok
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                }`}
              >
                {eligibilityLabel.text}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Outbound AI phone screening powered by Sarvam Voice Agents with WAV recording &amp; transcript extraction.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleSendWhatsAppPreScreen}
            disabled={sendingPreScreen || !activeJob?.id}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-600/30 bg-white dark:bg-white/[0.04] hover:bg-emerald-50 dark:hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
          >
            {sendingPreScreen ? <Loader2 size={13} className="animate-spin" /> : <MessageSquare size={13} />}
            <span>{sendingPreScreen ? 'Preparing Link...' : 'WhatsApp Pre-Screen'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleOpenCallConfirmation(false)}
            disabled={preparingCall || !activeJob?.id}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-md shadow-emerald-600/20 transition-all disabled:opacity-50 cursor-pointer"
          >
            {preparingCall ? <Loader2 size={14} className="animate-spin" /> : <Phone size={14} />}
            <span>{preparingCall ? 'Preparing Questions...' : 'Call Candidate'}</span>
          </button>
        </div>
      </div>

      {preScreenInfo && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border border-emerald-500/30 bg-emerald-50/80 dark:bg-emerald-950/30 text-xs">
          <span className="font-semibold text-emerald-800 dark:text-emerald-300 truncate">
            {preScreenInfo.deliveryMode === 'whatsapp_api'
              ? 'WhatsApp Pre-Screen sent (Notice, CTC & Location):'
              : 'Pre-Screen Link copied (saves AI call cost before dialing):'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={preScreenInfo.whatsappWebUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 text-white font-bold text-[11px] hover:bg-emerald-500"
            >
              <MessageSquare size={11} />
              <span>Open WhatsApp</span>
            </a>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(preScreenInfo.shareUrl);
                messageBox.showSuccess('Pre-screen link copied.');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-600/30 bg-white dark:bg-black/30 text-emerald-800 dark:text-emerald-300 font-semibold text-[11px] cursor-pointer"
            >
              <Copy size={11} />
              <span>Copy Link</span>
            </button>
          </div>
        </div>
      )}

      {/* Candidate & Screening Context Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Candidate Name</span>
          <span className="font-bold text-slate-900 dark:text-white truncate block mt-0.5">
            {candidate.name || 'Unknown'}
          </span>
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Applied Job</span>
          {!job && availableJobs.length > 0 ? (
            <select
              aria-label="Select job for AI voice screening"
              value={selectedJobId}
              onChange={(e) => setSelectedJobId(e.target.value)}
              className="mt-0.5 w-full text-xs font-bold bg-transparent text-slate-900 dark:text-white outline-none cursor-pointer truncate"
            >
              {availableJobs.length > 1 && (
                <option value="" className="bg-white dark:bg-[#111] text-slate-900 dark:text-white">
                  Select a job...
                </option>
              )}
              {availableJobs.map((j) => (
                <option key={j.id} value={j.id} className="bg-white dark:bg-[#111] text-slate-900 dark:text-white">
                  {j.title}
                </option>
              ))}
            </select>
          ) : (
            <span className="font-bold text-slate-900 dark:text-white truncate block mt-0.5">
              {activeJob?.title || 'No job selected'}
            </span>
          )}
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Experience</span>
          <span className="font-bold text-slate-900 dark:text-white block mt-0.5">
            {candidate.experienceYears !== undefined && candidate.experienceYears !== null && candidate.experienceYears !== ''
              ? `${candidate.experienceYears} Years`
              : 'Not Specified'}
          </span>
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Phone Number</span>
          <span className={`font-mono font-bold block mt-0.5 ${hasValidPhone ? 'text-slate-900 dark:text-white' : 'text-rose-600 dark:text-rose-400'}`}>
            {candidate.phone || 'Missing Phone'}
          </span>
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Preferred Language</span>
          <div className="flex items-center gap-1.5 mt-0.5">
            <Globe size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
            <select
              aria-label="Preferred screening call language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as AiScreeningLanguage)}
              className="w-full text-xs font-bold bg-transparent text-slate-900 dark:text-white outline-none cursor-pointer"
            >
              <option value="Auto" className="bg-white dark:bg-[#111]">Ask on Call (Eng / Hin / Mar)</option>
              <option value="English" className="bg-white dark:bg-[#111]">English</option>
              <option value="Hindi" className="bg-white dark:bg-[#111]">Hindi</option>
              <option value="Marathi" className="bg-white dark:bg-[#111]">Marathi</option>
            </select>
          </div>
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Resume Analysis</span>
          <span className="font-bold text-slate-900 dark:text-white block mt-0.5">
            {resumeStatusLabel}
          </span>
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Call &amp; Recording Consent</span>
          <span
            className={`font-bold flex items-center gap-1 mt-0.5 ${
              consentDeclined
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {consentDeclined ? <AlertTriangle size={12} /> : <CheckCircle2 size={12} />}
            <span>
              {consentDeclined
                ? 'Declined / Revoked'
                : consentGranted
                  ? 'Granted & Logged'
                  : 'Verbal Consent on Call'}
            </span>
          </span>
        </div>

        <div className="p-2.5 rounded-lg bg-white/90 dark:bg-white/[0.03] border border-gray-200 dark:border-white/[0.08]">
          <span className="text-[10px] uppercase font-bold text-gray-400 block">Max Call Duration</span>
          <div className="flex items-center gap-1.5 mt-0.5">
            <Clock size={12} className="text-gray-400 shrink-0" />
            <select
              aria-label="Maximum call duration"
              value={maxDurationSeconds}
              onChange={(e) => setMaxDurationSeconds(Number(e.target.value))}
              className="w-full text-xs font-bold bg-transparent text-slate-900 dark:text-white outline-none cursor-pointer"
            >
              <option value={180} className="bg-white dark:bg-[#111]">3 minutes (Strict / Default)</option>
              <option value={300} className="bg-white dark:bg-[#111]">5 minutes (Strict Cap)</option>
              <option value={420} className="bg-white dark:bg-[#111]">7 minutes</option>
            </select>
          </div>
        </div>
      </div>

      {/* Previous AI Screening Attempts */}
      <div className="rounded-lg border border-gray-200 dark:border-white/[0.08] bg-white/90 dark:bg-black/30 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Previous AI Screening Attempts ({screenings.length})
          </span>
          <button
            type="button"
            onClick={() => loadScreenings()}
            disabled={loadingHistory}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
          >
            <RefreshCw size={11} className={loadingHistory ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>

        {screenings.length === 0 ? (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            No outbound AI screening calls placed yet for this candidate.
          </p>
        ) : (
          <div className="space-y-1.5">
            {screenings.slice(0, 4).map((item) => {
              const st = getCallStatusBadgeInfo(item.call_status);
              const ageLabel = formatShortCallAge(item.updated_at_ms || item.created_at_ms);
              const cleanReason = cleanFailureReasonLabel(item.failure_reason);
              const hasFutureSuggested =
                Boolean(item.callback_suggested_ms) &&
                Number(item.callback_suggested_ms) > Date.now() + 60_000;
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg border border-gray-100 dark:border-white/[0.06] bg-gray-50/70 dark:bg-white/[0.02] text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${st.classes}`}>
                      {st.isLive && <span className="size-1.5 rounded-full bg-current animate-pulse" />}
                      <span>{st.label}</span>
                    </span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                      {item.job_title}
                    </span>
                    <span className="text-[11px] text-gray-500 font-mono">
                      • {item.detected_language || item.language} • {formatDuration(item.call_duration)}
                      {ageLabel ? ` • ${ageLabel}` : ''}
                      {item.call_status === 'scheduled' && (item.scheduled_for || item.scheduled_for_ms)
                        ? ` • Scheduled: ${formatScheduledCallDateTime(item.scheduled_for || item.scheduled_for_ms)}`
                        : ''}
                    </span>
                    {(item.callback_requested || item.callback_time_text || item.callback_suggested_ms) &&
                      item.call_status !== 'scheduled' && (
                        <span
                          title={item.callback_time_text ? `Candidate said: "${item.callback_time_text}"` : undefined}
                          className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-800 dark:text-violet-200 border border-violet-500/25 truncate max-w-[260px]"
                        >
                          <Clock size={10} className="shrink-0" />
                          <span>
                            Suggested:{' '}
                            {item.callback_suggested_ms
                              ? formatScheduledCallDateTime(item.callback_suggested_ms)
                              : item.callback_time_text || 'Callback requested'}
                          </span>
                        </span>
                      )}
                    {cleanReason && (
                      <span
                        title={cleanReason}
                        className="text-[10px] text-amber-700 dark:text-amber-300 truncate max-w-[200px]"
                      >
                        ({cleanReason})
                      </span>
                    )}
                    {item.call_status !== 'scheduled' && item.rescheduled_to_id && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                        Rescheduled
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {isPendingScreeningCall(item) && (
                      <button
                        type="button"
                        disabled={syncingAttemptId === item.id}
                        onClick={async () => {
                          setSyncingAttemptId(item.id);
                          try {
                            await syncAiScreening(item.id);
                            await loadScreenings(true);
                          } finally {
                            setSyncingAttemptId('');
                          }
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md border border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw size={10} className={syncingAttemptId === item.id ? 'animate-spin' : ''} />
                        <span>{syncingAttemptId === item.id ? 'Syncing' : 'Sync'}</span>
                      </button>
                    )}
                    {hasFutureSuggested &&
                      item.call_status !== 'scheduled' &&
                      !item.rescheduled_to_id && (
                        <button
                          type="button"
                          disabled={recallingAttemptId === item.id}
                          onClick={async () => {
                            const targetMs = Number(item.callback_suggested_ms);
                            if (!targetMs || recallingAttemptId) return;
                            setRecallingAttemptId(item.id);
                            try {
                              const res = await rescheduleAiScreeningCall(item.id, {
                                mode: 'schedule',
                                scheduledAtIso: new Date(targetMs).toISOString(),
                                note: item.callback_time_text
                                  ? `Candidate suggested: ${item.callback_time_text}`
                                  : '',
                                notifyWhatsApp: true,
                                phone: candidate.phone,
                              });
                              messageBox.showSuccess(
                                `Scheduled recall for ${candidate.name} at ${formatScheduledCallDateTime(targetMs)}.`
                              );
                              if (res.whatsappWebUrl && res.deliveryMode !== 'whatsapp_api') {
                                window.open(res.whatsappWebUrl, '_blank', 'noopener,noreferrer');
                              }
                              await loadScreenings(true);
                            } catch (err: any) {
                              messageBox.showError(err?.message || 'Unable to schedule callback recall.');
                            } finally {
                              setRecallingAttemptId('');
                            }
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md border border-violet-500/40 bg-violet-500/15 text-violet-900 dark:text-violet-200 hover:bg-violet-500/25 cursor-pointer disabled:opacity-50"
                        >
                          {recallingAttemptId === item.id ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <PhoneCall size={11} />
                          )}
                          <span>Recall @ {formatScheduledCallDateTime(item.callback_suggested_ms)}</span>
                        </button>
                      )}
                    {canRescheduleScreeningCall(item) && (
                      <button
                        type="button"
                        onClick={() => setRescheduleTarget(item)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                      >
                        <CalendarClock size={11} />
                        <span>
                          {item.call_status === 'scheduled'
                            ? 'Reschedule / Dial'
                            : item.callback_requested || item.callback_suggested_ms
                              ? 'Recall / Edit'
                              : 'Reschedule'}
                        </span>
                      </button>
                    )}
                    {item.scorecard_json &&
                      item.scorecard_json.score_band !== 'Not Evaluated' && (
                        <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-[#D4F82C]/60 text-[#111215] border border-[#a8ca12]">
                          {item.scorecard_json.overall_score.toFixed(1)}/10 · {item.scorecard_json.score_band}
                        </span>
                      )}
                    {item.recruiter_decision && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                        {item.recruiter_decision}
                      </span>
                    )}
                    <Link
                      to={`/recruiter/ai-screening/${item.id}`}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#111215] dark:text-[#D4F82C] hover:underline"
                    >
                      <span>Full Report</span>
                      <ExternalLink size={11} />
                    </Link>
                    {onOpenResultsTab && (
                      <button
                        type="button"
                        onClick={() => onOpenResultsTab(item.id)}
                        className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        Quick Tab →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Native <dialog> Confirmation Modal before placing call */}
      <dialog
        ref={confirmDialogRef}
        aria-labelledby={dialogTitleId}
        className="m-auto w-full max-w-2xl rounded-2xl border border-gray-200 dark:border-white/15 bg-white dark:bg-[#0c0c0e] text-slate-900 dark:text-white p-0 shadow-2xl overflow-hidden"
        onClose={() => {
          setCallError('');
          if (confirmDialogRef.current) confirmDialogRef.current.returnValue = '';
        }}
      >
        {previewData && (
          <div className="flex flex-col max-h-[88vh]">
            <div className="px-5 py-4 border-b border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#131317] flex items-center justify-between gap-3">
              <div>
                <h1 id={dialogTitleId} className="text-base font-black flex items-center gap-2">
                  <Sparkles size={16} className="text-emerald-600" />
                  <span>Confirm AI Voice Screening Call</span>
                </h1>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  Review candidate details, consent status, and personalized questions before dialing.
                </p>
              </div>
              <button
                type="button"
                onClick={() => confirmDialogRef.current?.close()}
                aria-label="Close confirmation dialog"
                className="size-8 rounded-lg border border-gray-200 dark:border-white/10 flex items-center justify-center text-gray-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {!previewData.eligible && (
                <div className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <PhoneOff size={15} />
                      <span>Call Blocked — Eligibility Check Failed</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {previewData.blockingReasons.some(
                        (r) => r.code === 'LOW_MATCH_SCORE' || r.code === 'PRESCREEN_REQUIRED'
                      ) && (
                        <>
                          <button
                            type="button"
                            onClick={handleSendWhatsAppPreScreen}
                            disabled={sendingPreScreen}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {sendingPreScreen ? <Loader2 size={13} className="animate-spin" /> : <MessageSquare size={13} />}
                            <span>Send WhatsApp Pre-Screen (₹0)</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenCallConfirmation(true)}
                            disabled={preparingCall}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/40 bg-white dark:bg-black/30 text-rose-800 dark:text-rose-200 text-xs font-bold hover:bg-rose-100/70 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Check size={13} />
                            <span>Override &amp; Call Anyway</span>
                          </button>
                        </>
                      )}
                      {previewData.blockingReasons.some((r) => r.code === 'CONSENT_REQUIRED') && (
                        <button
                          type="button"
                          onClick={() => {
                            reopenConfirmAfterConsentRef.current = true;
                            confirmDialogRef.current?.close();
                            consentDialogRef.current?.showModal();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
                        >
                          <ShieldCheck size={13} />
                          <span>Log Candidate Consent Now</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <ul className="list-disc pl-5 text-xs space-y-0.5">
                    {previewData.blockingReasons.map((r, i) => (
                      <li key={i}>{r.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {callError && (
                <div
                  role="alert"
                  className="p-3.5 rounded-xl border border-rose-500/40 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2"
                >
                  <AlertTriangle size={15} className="shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                  <div className="space-y-0.5 min-w-0">
                    <span className="font-bold block">Unable to Place Outbound Call</span>
                    <p className="break-words">{callError}</p>
                  </div>
                </div>
              )}

              {/* Summary Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">Candidate</span>
                  <span className="font-bold mt-0.5 block">{previewData.candidateSummary.name}</span>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">Phone Number</span>
                  <span className="font-mono font-bold mt-0.5 block">{previewData.candidateSummary.phone || 'Missing'}</span>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">Job Title</span>
                  <span className="font-bold mt-0.5 block truncate">{previewData.jobSummary.title}</span>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">Language</span>
                  <span className="font-bold mt-0.5 block">
                    {previewData.language === 'Auto'
                      ? 'Ask candidate first (English / Hindi / Marathi)'
                      : `${previewData.language} (auto-switch enabled)`}
                  </span>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">Consent Status</span>
                  <span
                    className={`font-bold mt-0.5 block ${
                      previewData.consent.status === 'declined' ||
                      previewData.consent.status === 'revoked'
                        ? 'text-rose-600'
                        : 'text-emerald-600'
                    }`}
                  >
                    {previewData.consent.status === 'granted'
                      ? 'Granted (AI Call & Recording)'
                      : previewData.consent.status === 'declined' ||
                          previewData.consent.status === 'revoked'
                        ? `Declined (${previewData.consent.status})`
                        : 'Verbal Consent on Call'}
                  </span>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">JD Match &amp; Pre-Screen</span>
                  <span
                    className={`font-bold mt-0.5 block ${
                      typeof previewData.matchScore === 'number' &&
                      previewData.matchScore >= (previewData.teamSettings?.min_match_score ?? 60)
                        ? 'text-emerald-600'
                        : 'text-amber-600'
                    }`}
                  >
                    {typeof previewData.matchScore === 'number' ? `${previewData.matchScore}% JD Match` : 'N/A'}
                    {previewData.preScreen?.status ? ` • ${previewData.preScreen.status}` : ''}
                  </span>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/70 dark:bg-white/[0.02]">
                  <span className="text-[10px] uppercase font-bold text-gray-400 block">Strict Call Cap</span>
                  <span className="font-bold mt-0.5 block">
                    {Math.round(previewData.maxDurationSeconds / 60)} min strictly ({editableQuestions.length} Qs)
                  </span>
                </div>
              </div>

              {/* Personalized Questions Preview & Optional Edit */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    Personalized Screening Questions ({editableQuestions.length})
                  </h2>
                  <span className="text-[10px] text-gray-500">
                    Grounded in resume &amp; JD • You can refine wording before dialing
                  </span>
                </div>

                <div className="space-y-2">
                  {editableQuestions.map((q, idx) => (
                    <div
                      key={q.id || idx}
                      className="p-2.5 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50/50 dark:bg-white/[0.02] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase text-gray-500">
                        <span>
                          Q{idx + 1} • {q.category.replace(/_/g, ' ')}
                        </span>
                        {q.grounded_in && <span className="font-mono text-emerald-600 dark:text-emerald-400">{q.grounded_in}</span>}
                      </div>
                      <input
                        type="text"
                        value={q.question}
                        onChange={(e) => updateQuestionText(idx, e.target.value)}
                        className="w-full text-xs font-medium px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-[#09090b] text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <CallTimingSelector
                mode={startCallMode}
                onModeChange={setStartCallMode}
                scheduledLocal={startScheduledLocal}
                onScheduledLocalChange={setStartScheduledLocal}
                notifyWhatsApp={startNotifyWhatsApp}
                onNotifyWhatsAppChange={setStartNotifyWhatsApp}
                legend="When to Place Call"
                order="call_now_first"
              />
            </div>

            <div className="px-5 py-3.5 border-t border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-[#131317] flex items-center justify-end gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => confirmDialogRef.current?.close()}
                className="px-4 py-2 rounded-lg border border-gray-300 dark:border-white/15 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-white/10 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!previewData.eligible || placingCall}
                onClick={handleConfirmPlaceCall}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-md disabled:opacity-50 cursor-pointer"
              >
                {placingCall ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : startCallMode === 'schedule' ? (
                  <CalendarClock size={14} />
                ) : (
                  <PhoneCall size={14} />
                )}
                <span>
                  {placingCall
                    ? startCallMode === 'schedule'
                      ? 'Scheduling Call...'
                      : 'Placing Outbound Call...'
                    : startCallMode === 'schedule'
                      ? 'Confirm & Schedule Call'
                      : 'Confirm & Call Candidate Now'}
                </span>
              </button>
            </div>
          </div>
        )}
      </dialog>

      {/* Native <dialog> Documented Consent Capture Modal */}
      <dialog
        ref={consentDialogRef}
        aria-labelledby={consentDialogTitleId}
        className="m-auto w-full max-w-md rounded-2xl border border-gray-200 dark:border-white/15 bg-white dark:bg-[#0c0c0e] text-slate-900 dark:text-white p-0 shadow-2xl overflow-hidden"
      >
        <form onSubmit={handleSaveDocumentedConsent} className="p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-gray-200 dark:border-white/10 pb-3">
            <h1 id={consentDialogTitleId} className="text-sm font-black flex items-center gap-2">
              <ShieldCheck size={16} className="text-emerald-600" />
              <span>Record Documented Candidate Consent</span>
            </h1>
            <button
              type="button"
              onClick={() => {
                reopenConfirmAfterConsentRef.current = false;
                consentDialogRef.current?.close();
              }}
              className="text-gray-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              aria-label="Close consent dialog"
            >
              <X size={16} />
            </button>
          </div>

          <p className="text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
            InterviewXpert requires documented consent before placing an automated AI screening call and recording the conversation. Record the verified consent channel below:
          </p>

          <div className="space-y-3">
            <div>
              <label className="text-[10px] uppercase font-bold text-gray-500 block mb-1">
                Consent Channel / Proof
              </label>
              <select
                value={consentMethod}
                onChange={(e) => setConsentMethod(e.target.value)}
                className="w-full h-9 rounded-lg border border-gray-300 dark:border-white/15 bg-white dark:bg-[#111] px-3 text-xs font-semibold outline-none"
              >
                <option value="candidate_written_email">Candidate Email Opt-In</option>
                <option value="candidate_whatsapp_optin">Candidate WhatsApp Opt-In</option>
                <option value="candidate_portal_application">Candidate Job Application Opt-In</option>
                <option value="documented_verbal_consent">Documented Prior Verbal Consent</option>
              </select>
            </div>

            <div>
              <label className="text-[10px] uppercase font-bold text-gray-500 block mb-1">
                Verification Reference / Note (Optional)
              </label>
              <textarea
                rows={3}
                value={consentNote}
                onChange={(e) => setConsentNote(e.target.value)}
                placeholder="e.g. Candidate confirmed via WhatsApp/email on 03 Dec to receive AI screening call & recording."
                className="w-full rounded-lg border border-gray-300 dark:border-white/15 bg-white dark:bg-[#111] p-2.5 text-xs outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-200 dark:border-white/10">
            <button
              type="button"
              autoFocus
              onClick={() => {
                reopenConfirmAfterConsentRef.current = false;
                consentDialogRef.current?.close();
              }}
              className="px-3.5 py-2 rounded-lg border border-gray-300 dark:border-white/15 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingConsent}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              {savingConsent && <Loader2 size={13} className="animate-spin" />}
              <span>Save Consent Receipt</span>
            </button>
          </div>
        </form>
      </dialog>

      <RescheduleScreeningDialog
        screening={rescheduleTarget}
        onClose={() => setRescheduleTarget(null)}
        onSuccess={async (res) => {
          if (res.mode === 'call_now') {
            messageBox.showSuccess(`Dialing ${candidate.name} now!`);
          } else if (res.mode === 'cancel') {
            messageBox.showSuccess('Scheduled AI screening retry cancelled.');
          } else {
            messageBox.showSuccess(
              `AI screening call rescheduled for ${formatScheduledCallDateTime(
                res.screening.scheduled_for || res.screening.scheduled_for_ms
              )}.`
            );
          }
          await loadScreenings();
        }}
      />
    </section>
  );
};
