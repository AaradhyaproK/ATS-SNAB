import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Award,
  Briefcase,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  Copy,
  DollarSign,
  ExternalLink,
  Filter,
  Loader2,
  MessageSquare,
  Pause,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  Play,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  User,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import { db } from '../services/firebase';
import { useAuth } from '../context/AuthContext';
import {
  AiScreeningUsageResponse,
  createOrGetAiScreeningShareToken,
  dispatchWhatsAppPreScreen,
  fetchAiScreeningRecordingBlobUrl,
  getAiScreeningRecordingSignedUrl,
  getAiScreeningUsage,
  previewAiVoiceScreening,
  processDueScheduledScreenings,
  recordDocumentedAiConsent,
  rescheduleAiScreeningCall,
  ScreeningPreviewResponse,
  startAiVoiceScreeningCall,
  StartScreeningCallResult,
  submitAiScreeningReview,
  syncAiScreening,
  updateAiScreeningSettings,
} from '../services/aiScreeningService';
import type {
  AiScreeningLanguage,
  AiScreeningRecord,
  AiScreeningRecruiterDecision,
} from '../types';
import { useMessageBox } from '../components/MessageBox';
import RescheduleScreeningDialog, {
  CallTimingSelector,
  canRescheduleScreeningCall,
  cleanFailureReasonLabel,
  formatScheduledCallDateTime,
  formatShortCallAge,
  getCallStatusBadgeInfo,
  isPendingScreeningCall,
  toLocalDateTimeInputValue,
} from '../components/aiscreening/RescheduleScreeningDialog';

function formatMinutes(seconds = 0) {
  const mins = (Number(seconds) || 0) / 60;
  return `${mins.toFixed(1)} min`;
}

function formatCallDuration(seconds = 0) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

function displayCallLanguage(call: AiScreeningRecord) {
  const isUseful = (val?: string | null) => {
    const s = String(val || '').trim();
    return Boolean(s && s.toLowerCase() !== 'unknown' && s.toLowerCase() !== 'auto');
  };
  if (isUseful(call.detected_language)) return String(call.detected_language).trim();
  if (isUseful(call.extracted_answers_json?.preferred_language)) {
    return String(call.extracted_answers_json?.preferred_language).trim();
  }
  if (isUseful(call.language)) return String(call.language).trim();
  return 'Multilingual (Auto)';
}

type SortOption =
  | 'newest'
  | 'oldest'
  | 'score_desc'
  | 'score_asc'
  | 'duration_desc'
  | 'name_asc';

type ScoreFilterOption = 'all' | 'strong' | 'promising' | 'low' | 'not_evaluated';

interface PickerJobOption {
  id: string;
  code: string;
  title: string;
  company: string;
  source: 'job' | 'interview';
}

interface PickerCandidateOption {
  id: string;
  name: string;
  email: string;
  phone: string;
  experienceYears: string;
  appliedJobIds: string[];
}

export const RecruiterAiScreeningUsage: React.FC = () => {
  const navigate = useNavigate();
  const { user, userProfile } = useAuth();
  const messageBox = useMessageBox();
  const searchInputId = useId();
  const recentCallsHeadingId = useId();
  const statusFilterId = useId();
  const scoreFilterId = useId();
  const decisionFilterId = useId();
  const sortSelectId = useId();
  const miniScrubberId = useId();
  const callDialogTitleId = useId();
  const callJobSelectId = useId();
  const callJobListboxId = useId();
  const callCandSelectId = useId();
  const callCandListboxId = useId();
  const callLangSelectId = useId();
  const callDurSelectId = useId();
  const callDialogRef = useRef<HTMLDialogElement | null>(null);
  const jobPickerWrapRef = useRef<HTMLDivElement | null>(null);
  const candPickerWrapRef = useRef<HTMLDivElement | null>(null);

  const [usage, setUsage] = useState<AiScreeningUsageResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [copiedCallId, setCopiedCallId] = useState<string>('');
  const [savingDecisionId, setSavingDecisionId] = useState<string>('');

  // Inline table audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const cachedAudioUrlsRef = useRef<Record<string, { url: string; isBlob: boolean }>>({});
  const [playingCall, setPlayingCall] = useState<AiScreeningRecord | null>(null);
  const [audioLoadingId, setAudioLoadingId] = useState<string>('');
  const [audioSrc, setAudioSrc] = useState<string>('');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [audioError, setAudioError] = useState<string>('');

  // Quick Initiate Call modal state
  const [directoryLoading, setDirectoryLoading] = useState<boolean>(false);
  const [directoryLoaded, setDirectoryLoaded] = useState<boolean>(false);
  const [pickerJobs, setPickerJobs] = useState<PickerJobOption[]>([]);
  const [pickerCandidates, setPickerCandidates] = useState<PickerCandidateOption[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [jobSearchTerm, setJobSearchTerm] = useState<string>('');
  const [jobDropdownOpen, setJobDropdownOpen] = useState<boolean>(false);
  const [jobActiveIdx, setJobActiveIdx] = useState<number>(0);
  const [candidateSearchTerm, setCandidateSearchTerm] = useState<string>('');
  const [candDropdownOpen, setCandDropdownOpen] = useState<boolean>(false);
  const [candActiveIdx, setCandActiveIdx] = useState<number>(0);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>('');
  const [callLanguage, setCallLanguage] = useState<AiScreeningLanguage>('Auto');
  const [callMaxDuration, setCallMaxDuration] = useState<number>(180);
  const [previewData, setPreviewData] = useState<ScreeningPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [callModalError, setCallModalError] = useState<string>('');
  const [placingCall, setPlacingCall] = useState<boolean>(false);
  const [grantingConsent, setGrantingConsent] = useState<boolean>(false);
  const [bypassGateModal, setBypassGateModal] = useState<boolean>(false);
  const [sendingPreScreenModal, setSendingPreScreenModal] = useState<boolean>(false);
  const [preScreenModalInfo, setPreScreenModalInfo] = useState<{
    shareUrl: string;
    whatsappWebUrl: string;
    deliveryMode: string;
  } | null>(null);
  const [startCallMode, setStartCallMode] = useState<'call_now' | 'schedule'>('call_now');
  const [startScheduledLocal, setStartScheduledLocal] = useState<string>(() =>
    toLocalDateTimeInputValue(Date.now() + 30 * 60 * 1000)
  );
  const [startNotifyWhatsApp, setStartNotifyWhatsApp] = useState<boolean>(true);
  const [startScheduledResult, setStartScheduledResult] = useState<StartScreeningCallResult | null>(null);
  const [savingSettings, setSavingSettings] = useState<boolean>(false);

  // Search, Filter & Sort state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [directionFilter, setDirectionFilter] = useState<'all' | 'outbound' | 'inbound'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [scoreFilter, setScoreFilter] = useState<ScoreFilterOption>('all');
  const [decisionFilter, setDecisionFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [rescheduleTarget, setRescheduleTarget] = useState<AiScreeningRecord | null>(null);
  const [dialingDue, setDialingDue] = useState<boolean>(false);
  const [dialingRowId, setDialingRowId] = useState<string>('');
  const [syncingRowId, setSyncingRowId] = useState<string>('');
  const [backgroundSyncing, setBackgroundSyncing] = useState<boolean>(false);

  const usageCacheKey = `ai_screening_usage_v1_${user?.uid || 'anon'}`;

  const persistUsageCache = (data: AiScreeningUsageResponse) => {
    try {
      sessionStorage.setItem(
        usageCacheKey,
        JSON.stringify({ savedAt: Date.now(), data })
      );
    } catch {
      // Ignore storage quota errors
    }
  };

  const { inboundCallsCount, outboundCallsCount } = useMemo(() => {
    const list = usage?.recentCalls || [];
    let inbound = 0;
    let outbound = 0;
    for (const c of list) {
      if (c.call_direction === 'inbound') inbound += 1;
      else outbound += 1;
    }
    return { inboundCallsCount: inbound, outboundCallsCount: outbound };
  }, [usage?.recentCalls]);

  const scheduledCalls = useMemo(
    () => (usage?.recentCalls || []).filter((c) => c.call_status === 'scheduled'),
    [usage?.recentCalls]
  );

  const dueScheduledCalls = useMemo(
    () => scheduledCalls.filter((c) => Number(c.scheduled_for_ms || 0) <= Date.now()),
    [scheduledCalls]
  );

  const pendingCallsCount = useMemo(
    () => (usage?.recentCalls || []).filter((c) => isPendingScreeningCall(c)).length,
    [usage?.recentCalls]
  );

  const loadUsage = async (
    options: { silent?: boolean; forceRefresh?: boolean; fast?: boolean } = {}
  ) => {
    const silent = Boolean(options?.silent);
    const forceRefresh = Boolean(options?.forceRefresh);
    const fast = Boolean(options?.fast) && !forceRefresh;
    if (!silent) {
      setLoading(true);
      setError('');
    } else {
      setBackgroundSyncing(true);
    }
    try {
      const data = await getAiScreeningUsage({ forceRefresh, fast });
      setUsage(data);
      persistUsageCache(data);
      if (data.settings?.default_max_duration_seconds) {
        setCallMaxDuration(data.settings.default_max_duration_seconds);
      }
      return data;
    } catch (err: any) {
      if (!silent) {
        setError(err?.message || 'Unable to load AI Voice Screening usage metrics.');
      }
      return null;
    } finally {
      if (!silent) {
        setLoading(false);
      } else {
        setBackgroundSyncing(false);
      }
    }
  };

  const handleSaveScreeningSettings = async (patch: {
    min_match_score?: number;
    require_prescreen_before_call?: boolean;
    auto_schedule_callbacks?: boolean;
    default_max_duration_seconds?: number;
  }) => {
    setSavingSettings(true);
    try {
      const res = await updateAiScreeningSettings(patch);
      setUsage((prev) => (prev ? { ...prev, settings: res.settings } : prev));
      if (res.settings?.default_max_duration_seconds) {
        setCallMaxDuration(res.settings.default_max_duration_seconds);
      }
      messageBox.showSuccess('Cost-saving screening rule updated.');
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to save screening settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    let hydratedFromCache = false;
    try {
      const raw = sessionStorage.getItem(usageCacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.data && Date.now() - Number(parsed.savedAt || 0) < 10 * 60_000) {
          setUsage(parsed.data);
          setLoading(false);
          hydratedFromCache = true;
        }
      }
    } catch {
      // Ignore cache read error
    }

    (async () => {
      if (!hydratedFromCache) {
        await loadUsage({ fast: true });
      }
      if (!cancelled) {
        await loadUsage({ silent: true });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [usageCacheKey]);

  // Auto-poll every 3 seconds whenever any recent call is in-flight or awaiting analytics/recording sync
  useEffect(() => {
    if (pendingCallsCount === 0) return;
    const timer = window.setInterval(() => {
      loadUsage({ silent: true });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [pendingCallsCount]);

  // Automatic client-side scheduler trigger: fires right when a queued scheduled call reaches its timestamp
  useEffect(() => {
    if (scheduledCalls.length === 0) return;
    let cancelled = false;

    const runDueCheck = async () => {
      if (cancelled) return;
      try {
        const res = await processDueScheduledScreenings();
        if (!cancelled && res.executedCount > 0) {
          await loadUsage({ silent: true });
        }
      } catch {
        // Silent background retry
      }
    };

    const now = Date.now();
    const dueNow = scheduledCalls.some((c) => Number(c.scheduled_for_ms || 0) <= now);
    if (dueNow) {
      runDueCheck();
    }

    const futureTimestamps = scheduledCalls
      .map((c) => Number(c.scheduled_for_ms || 0))
      .filter((ms) => Number.isFinite(ms) && ms > now);
    const delayMs =
      futureTimestamps.length > 0
        ? Math.max(2000, Math.min(60_000, Math.min(...futureTimestamps) - now + 1500))
        : 30_000;

    const timer = window.setTimeout(runDueCheck, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scheduledCalls]);

  useEffect(() => {
    return () => {
      Object.values(cachedAudioUrlsRef.current).forEach((entry) => {
        if (entry?.isBlob && entry.url) {
          URL.revokeObjectURL(entry.url);
        }
      });
      cachedAudioUrlsRef.current = {};
    };
  }, []);

  const filteredAndSortedCalls = useMemo(() => {
    const list = usage?.recentCalls || [];
    const q = searchQuery.trim().toLowerCase();

    const filtered = list.filter((call) => {
      const dir = call.call_direction === 'inbound' ? 'inbound' : 'outbound';
      if (directionFilter !== 'all' && dir !== directionFilter) {
        return false;
      }

      if (q) {
        const intake = call.intake_details_json;
        const ext = call.extracted_answers_json;
        const hay = [
          call.candidate_name,
          call.candidate_phone,
          call.candidate_email,
          call.job_title,
          call.company_name,
          call.id,
          dir,
          call.is_new_caller ? 'new caller' : '',
          intake?.desired_job_role,
          intake?.current_company || ext?.current_company,
          intake?.current_location || ext?.current_location,
          intake?.current_work_summary || ext?.current_work_summary,
          intake?.current_salary || ext?.current_salary,
          intake?.expected_salary || ext?.expected_salary || ext?.salary_expectation,
          displayCallLanguage(call),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (statusFilter !== 'all') {
        if (statusFilter === 'in_progress') {
          if (!['initiated', 'ringing', 'in_progress'].includes(call.call_status)) return false;
        } else if (call.call_status !== statusFilter) {
          return false;
        }
      }

      if (decisionFilter !== 'all') {
        if (decisionFilter === 'pending') {
          if (call.recruiter_decision) return false;
        } else if (call.recruiter_decision !== decisionFilter) {
          return false;
        }
      }

      if (scoreFilter !== 'all') {
        const sc = call.scorecard_json;
        const evaluated = Boolean(
          sc && sc.score_band !== 'Not Evaluated' && sc.scorer !== 'not_evaluated'
        );
        const val = evaluated ? Number(sc?.overall_score || 0) : -1;
        if (scoreFilter === 'not_evaluated' && evaluated) return false;
        if (scoreFilter === 'strong' && (!evaluated || val < 7.5)) return false;
        if (scoreFilter === 'promising' && (!evaluated || val < 5.5 || val >= 7.5)) return false;
        if (scoreFilter === 'low' && (!evaluated || val >= 5.5)) return false;
      }

      return true;
    });

    const getScore = (call: AiScreeningRecord) => {
      const sc = call.scorecard_json;
      if (!sc || sc.score_band === 'Not Evaluated' || sc.scorer === 'not_evaluated') return null;
      return Number(sc.overall_score || 0);
    };

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case 'oldest':
          return (a.created_at_ms || 0) - (b.created_at_ms || 0);
        case 'score_desc': {
          const sa = getScore(a) ?? -1;
          const sb = getScore(b) ?? -1;
          return sb - sa || (b.created_at_ms || 0) - (a.created_at_ms || 0);
        }
        case 'score_asc': {
          const sa = getScore(a) ?? 999;
          const sb = getScore(b) ?? 999;
          return sa - sb || (b.created_at_ms || 0) - (a.created_at_ms || 0);
        }
        case 'duration_desc':
          return (Number(b.call_duration) || 0) - (Number(a.call_duration) || 0);
        case 'name_asc':
          return String(a.candidate_name || '').localeCompare(String(b.candidate_name || ''));
        case 'newest':
        default:
          return (b.created_at_ms || 0) - (a.created_at_ms || 0);
      }
    });

    return sorted;
  }, [usage?.recentCalls, searchQuery, directionFilter, statusFilter, scoreFilter, decisionFilter, sortBy]);

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    directionFilter !== 'all' ||
    statusFilter !== 'all' ||
    scoreFilter !== 'all' ||
    decisionFilter !== 'all' ||
    sortBy !== 'newest';

  const handleResetFilters = () => {
    setSearchQuery('');
    setDirectionFilter('all');
    setStatusFilter('all');
    setScoreFilter('all');
    setDecisionFilter('all');
    setSortBy('newest');
  };

  const handleCopyCallShareLink = async (
    e: React.MouseEvent,
    call: AiScreeningRecord
  ) => {
    e.stopPropagation();
    try {
      let token = call.share_token;
      if (!token) {
        const res = await createOrGetAiScreeningShareToken(call.id);
        token = res.share_token;
        setUsage((prev) =>
          prev
            ? {
                ...prev,
                recentCalls: prev.recentCalls.map((item) =>
                  item.id === call.id
                    ? { ...item, share_token: token, share_enabled: true }
                    : item
                ),
              }
            : prev
        );
      }
      const shareUrl = `${window.location.origin}/ai-screening-report/${token}`;
      await navigator.clipboard.writeText(shareUrl);
      setCopiedCallId(call.id);
      messageBox.showSuccess(
        `Public read-only report link copied for ${call.candidate_name}. Anyone with the link can view it.`
      );
      window.setTimeout(() => {
        setCopiedCallId((prev) => (prev === call.id ? '' : prev));
      }, 2200);
    } catch (err: any) {
      messageBox.showError(err?.message || 'Unable to generate share link.');
    }
  };

  const handleDecisionChange = async (
    call: AiScreeningRecord,
    nextVal: string
  ) => {
    const decision = (nextVal || null) as AiScreeningRecruiterDecision | null;
    setSavingDecisionId(call.id);
    try {
      const res = await submitAiScreeningReview(call.id, { decision });
      setUsage((prev) =>
        prev
          ? {
              ...prev,
              recentCalls: prev.recentCalls.map((item) =>
                item.id === call.id ? res.screening : item
              ),
            }
          : prev
      );
      messageBox.showSuccess(
        decision
          ? `Decision updated to "${decision}" for ${call.candidate_name}.`
          : `Decision cleared for ${call.candidate_name}.`
      );
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to update recruiter decision.');
    } finally {
      setSavingDecisionId('');
    }
  };

  const handleDialDueScheduled = async () => {
    if (dialingDue) return;
    setDialingDue(true);
    try {
      const res = await processDueScheduledScreenings();
      await loadUsage();
      if (res.executedCount > 0) {
        messageBox.showSuccess(
          `Dialed ${res.executedCount} scheduled AI screening call${res.executedCount === 1 ? '' : 's'}${res.failedCount > 0 ? ` (${res.failedCount} failed)` : ''}.`
        );
      } else if (res.failedCount > 0) {
        messageBox.showError(
          res.failed[0]?.error || `Failed to launch ${res.failedCount} scheduled call(s).`
        );
      } else {
        messageBox.showSuccess('No due scheduled calls to launch right now.');
      }
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to launch due scheduled calls.');
    } finally {
      setDialingDue(false);
    }
  };

  const handleDialScheduledRowNow = async (
    e: React.MouseEvent,
    call: AiScreeningRecord
  ) => {
    e.stopPropagation();
    if (dialingRowId) return;
    setDialingRowId(call.id);
    try {
      await rescheduleAiScreeningCall(call.id, { mode: 'call_now' });
      messageBox.showSuccess(`Dialing ${call.candidate_name} right now!`);
      await loadUsage();
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to dial scheduled call.');
    } finally {
      setDialingRowId('');
    }
  };

  const handleSyncRow = async (
    e: React.MouseEvent,
    call: AiScreeningRecord
  ) => {
    e.stopPropagation();
    if (syncingRowId) return;
    setSyncingRowId(call.id);
    try {
      const res = await syncAiScreening(call.id);
      if (res?.screening) {
        setUsage((prev) =>
          prev
            ? {
                ...prev,
                recentCalls: prev.recentCalls.map((item) =>
                  item.id === call.id ? res.screening : item
                ),
              }
            : prev
        );
        messageBox.showSuccess(
          `${call.candidate_name}: status is "${res.screening.call_status.replace(/_/g, ' ')}".`
        );
      }
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to sync call status.');
    } finally {
      setSyncingRowId('');
    }
  };

  const handleQuickRecallAtSuggested = async (
    e: React.MouseEvent,
    call: AiScreeningRecord
  ) => {
    e.stopPropagation();
    const targetMs = call.callback_suggested_ms;
    if (!targetMs || targetMs <= Date.now() + 60_000 || dialingRowId) {
      setRescheduleTarget(call);
      return;
    }
    setDialingRowId(call.id);
    try {
      const res = await rescheduleAiScreeningCall(call.id, {
        mode: 'schedule',
        scheduledAtIso: new Date(targetMs).toISOString(),
        note: call.callback_time_text ? `Candidate suggested: ${call.callback_time_text}` : '',
        notifyWhatsApp: true,
        phone: call.candidate_phone,
      });
      messageBox.showSuccess(
        `Scheduled recall for ${call.candidate_name} at ${formatScheduledCallDateTime(targetMs)}.`
      );
      if (res.whatsappWebUrl && res.deliveryMode !== 'whatsapp_api') {
        window.open(res.whatsappWebUrl, '_blank', 'noopener,noreferrer');
      }
      await loadUsage();
    } catch (err: any) {
      messageBox.showError(err?.message || 'Unable to schedule callback recall.');
    } finally {
      setDialingRowId('');
    }
  };

  const handleToggleInlineAudio = async (
    e: React.MouseEvent,
    call: AiScreeningRecord
  ) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;

    // Toggle play/pause if same call is already loaded
    if (playingCall?.id === call.id && audioSrc) {
      setAudioError('');
      if (!audio.paused) {
        audio.pause();
        setIsPlaying(false);
      } else {
        try {
          audio.playbackRate = playbackRate;
          await audio.play();
          setIsPlaying(true);
        } catch (err: any) {
          setAudioError(err?.message || 'Unable to resume recording playback.');
        }
      }
      return;
    }

    setAudioError('');
    setAudioLoadingId(call.id);
    setPlayingCall(call);
    setCurrentTime(0);
    setDuration(call.recording_duration_seconds || call.call_duration || 0);

    try {
      let cached = cachedAudioUrlsRef.current[call.id];
      if (!cached?.url) {
        try {
          const signed = await getAiScreeningRecordingSignedUrl(call.id, false);
          if (signed?.signedUrl) {
            cached = { url: signed.signedUrl, isBlob: false };
          }
        } catch {
          // Fall back to authenticated proxy stream
        }

        if (!cached?.url) {
          const blobUrl = await fetchAiScreeningRecordingBlobUrl(call.id, false);
          cached = { url: blobUrl, isBlob: true };
        }
        cachedAudioUrlsRef.current[call.id] = cached;
      }

      setAudioSrc(cached.url);
      audio.src = cached.url;
      audio.playbackRate = playbackRate;
      audio.load();
      await audio.play();
      setIsPlaying(true);
    } catch (err: any) {
      setIsPlaying(false);
      setAudioError(err?.message || 'Unable to play call recording.');
    } finally {
      setAudioLoadingId('');
    }
  };

  const handleInlineAudioError = async () => {
    if (!playingCall) return;
    const existing = cachedAudioUrlsRef.current[playingCall.id];
    if (existing?.isBlob) {
      setAudioError('Failed to decode WAV recording.');
      setIsPlaying(false);
      return;
    }

    setAudioLoadingId(playingCall.id);
    try {
      const blobUrl = await fetchAiScreeningRecordingBlobUrl(playingCall.id, false);
      cachedAudioUrlsRef.current[playingCall.id] = { url: blobUrl, isBlob: true };
      setAudioSrc(blobUrl);
      if (audioRef.current) {
        audioRef.current.src = blobUrl;
        audioRef.current.playbackRate = playbackRate;
        audioRef.current.load();
        await audioRef.current.play();
        setIsPlaying(true);
      }
      setAudioError('');
    } catch (err: any) {
      setAudioError(err?.message || 'Unable to load WAV recording.');
      setIsPlaying(false);
    } finally {
      setAudioLoadingId('');
    }
  };

  const handleInlineSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = next;
      setCurrentTime(next);
    }
  };

  const handleInlineSpeed = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const handleCloseInlinePlayer = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    setIsPlaying(false);
    setPlayingCall(null);
    setAudioSrc('');
    setCurrentTime(0);
    setAudioError('');
  };

  const loadJobsAndCandidates = async () => {
    if (!user?.uid) return;
    setDirectoryLoading(true);
    setCallModalError('');
    try {
      const isAdmin = userProfile?.role === 'admin';
      const primaryUid =
        (userProfile as any)?.parentRecruiterId ||
        (userProfile as any)?.teamId ||
        user.uid;

      const jobMap = new Map<string, PickerJobOption>();
      const candMap = new Map<string, PickerCandidateOption>();

      const addJobSnap = (snap: any, source: 'job' | 'interview') => {
        (snap?.docs || []).forEach((d: any) => {
          const data = d.data() || {};
          const title = String(data.title || data.jobTitle || data.role || '').trim();
          if (!title) return;
          if (!jobMap.has(d.id)) {
            jobMap.set(d.id, {
              id: d.id,
              code: String(data.jobNo || data.accessCode || data.jobCode || '').trim(),
              title,
              company: String(data.company || data.companyName || '').trim(),
              source,
            });
          }
        });
      };

      const addDumpSnap = (snap: any) => {
        (snap?.docs || []).forEach((d: any) => {
          const data = d.data() || {};
          const profile = data.profile || {};
          const name = String(data.name || profile.name || '').trim();
          const email = String(data.email || profile.email || '').trim().toLowerCase();
          const phone = String(data.phone || profile.phone || data.phoneNumber || '').trim();
          if (!name && !phone) return;
          const expRaw = data.experienceYears ?? profile.experienceYears ?? '';
          candMap.set(d.id, {
            id: d.id,
            name: name || 'Candidate',
            email,
            phone,
            experienceYears: expRaw !== '' && expRaw !== null && expRaw !== undefined ? `${expRaw}y` : '',
            appliedJobIds: Array.isArray(data.appliedJobs) ? data.appliedJobs : [],
          });
        });
      };

      const addAppSnap = (snap: any) => {
        (snap?.docs || []).forEach((d: any) => {
          const data = d.data() || {};
          const det = data.candidateDetails || {};
          const name = String(data.candidateName || det.name || '').trim();
          const email = String(data.candidateEmail || det.email || '').trim().toLowerCase();
          const phone = String(data.candidatePhone || det.phone || '').trim();
          const jId = String(data.jobId || data.interviewId || '').trim();
          if (!name && !phone) return;
          const existingByEmail = email
            ? Array.from(candMap.values()).find((c) => c.email && c.email === email)
            : null;
          if (existingByEmail) {
            if (jId && !existingByEmail.appliedJobIds.includes(jId)) {
              existingByEmail.appliedJobIds.push(jId);
            }
            if (!existingByEmail.phone && phone) existingByEmail.phone = phone;
            return;
          }
          candMap.set(d.id, {
            id: d.id,
            name: name || 'Applicant',
            email,
            phone,
            experienceYears: det.experienceYears ? `${det.experienceYears}y` : '',
            appliedJobIds: jId ? [jId] : [],
          });
        });
      };

      const safeGet = (q: any) => getDocs(q).catch(() => ({ docs: [] }));

      if (isAdmin) {
        const [jobsS, intS, dumpS, appS] = await Promise.all([
          safeGet(query(collection(db, 'jobs'), limit(100))),
          safeGet(query(collection(db, 'interviews'), limit(100))),
          safeGet(query(collection(db, 'resumeDumpCandidates'), limit(150))),
          safeGet(query(collection(db, 'candidateApplications'), limit(150))),
        ]);
        addJobSnap(jobsS, 'job');
        addJobSnap(intS, 'interview');
        addDumpSnap(dumpS);
        addAppSnap(appS);
      } else {
        const queries: Promise<void>[] = [
          safeGet(query(collection(db, 'jobs'), where('teamId', '==', primaryUid), limit(80))).then((s) =>
            addJobSnap(s, 'job')
          ),
          safeGet(query(collection(db, 'jobs'), where('recruiterUID', '==', primaryUid), limit(80))).then((s) =>
            addJobSnap(s, 'job')
          ),
          safeGet(query(collection(db, 'interviews'), where('teamId', '==', primaryUid), limit(80))).then((s) =>
            addJobSnap(s, 'interview')
          ),
          safeGet(query(collection(db, 'interviews'), where('recruiterUID', '==', primaryUid), limit(80))).then((s) =>
            addJobSnap(s, 'interview')
          ),
          safeGet(query(collection(db, 'resumeDumpCandidates'), where('teamId', '==', primaryUid), limit(120))).then(
            addDumpSnap
          ),
          safeGet(query(collection(db, 'resumeDumpCandidates'), where('recruiterUID', '==', primaryUid), limit(120))).then(
            addDumpSnap
          ),
          safeGet(query(collection(db, 'candidateApplications'), where('teamId', '==', primaryUid), limit(120))).then(
            addAppSnap
          ),
          safeGet(query(collection(db, 'candidateApplications'), where('recruiterUID', '==', primaryUid), limit(120))).then(
            addAppSnap
          ),
        ];

        if (user.uid !== primaryUid) {
          queries.push(
            safeGet(query(collection(db, 'jobs'), where('recruiterUID', '==', user.uid), limit(80))).then((s) =>
              addJobSnap(s, 'job')
            ),
            safeGet(
              query(collection(db, 'resumeDumpCandidates'), where('recruiterUID', '==', user.uid), limit(120))
            ).then(addDumpSnap)
          );
        }

        await Promise.all(queries);
      }

      const jobsList = Array.from(jobMap.values()).sort((a, b) => a.title.localeCompare(b.title));
      const candsList = Array.from(candMap.values()).sort((a, b) => a.name.localeCompare(b.name));

      setPickerJobs(jobsList);
      setPickerCandidates(candsList);
      setDirectoryLoaded(true);
    } catch (err: any) {
      setCallModalError(err?.message || 'Unable to load jobs and candidates.');
    } finally {
      setDirectoryLoading(false);
    }
  };

  const selectedJobObj = useMemo(
    () => pickerJobs.find((j) => j.id === selectedJobId) || null,
    [pickerJobs, selectedJobId]
  );

  const filteredPickerJobs = useMemo(() => {
    const rawQ = jobSearchTerm.trim().toLowerCase();
    // Show full list when input equals the currently selected job title
    const effectiveQ =
      selectedJobObj && rawQ === selectedJobObj.title.toLowerCase() ? '' : rawQ;
    if (!effectiveQ) return pickerJobs;
    return pickerJobs
      .filter((j) => {
        const hay = `${j.id} ${j.code} ${j.title} ${j.company} ${j.source}`.toLowerCase();
        return hay.includes(effectiveQ);
      })
      .sort((a, b) => {
        const aIdMatch =
          a.id.toLowerCase().startsWith(effectiveQ) || a.code.toLowerCase().startsWith(effectiveQ)
            ? 0
            : 1;
        const bIdMatch =
          b.id.toLowerCase().startsWith(effectiveQ) || b.code.toLowerCase().startsWith(effectiveQ)
            ? 0
            : 1;
        return aIdMatch - bIdMatch || a.title.localeCompare(b.title);
      });
  }, [pickerJobs, jobSearchTerm, selectedJobObj]);

  const selectedCandidateObj = useMemo(
    () => pickerCandidates.find((c) => c.id === selectedCandidateId) || null,
    [pickerCandidates, selectedCandidateId]
  );

  const filteredPickerCandidates = useMemo(() => {
    const rawQ = candidateSearchTerm.trim().toLowerCase();
    const effectiveQ =
      selectedCandidateObj && rawQ === selectedCandidateObj.name.toLowerCase() ? '' : rawQ;
    const list = pickerCandidates.filter((c) => {
      if (!effectiveQ) return true;
      return (
        c.id.toLowerCase().includes(effectiveQ) ||
        c.name.toLowerCase().includes(effectiveQ) ||
        c.phone.toLowerCase().includes(effectiveQ) ||
        c.email.toLowerCase().includes(effectiveQ)
      );
    });
    return [...list].sort((a, b) => {
      if (effectiveQ) {
        const aId = a.id.toLowerCase().startsWith(effectiveQ) ? 0 : 1;
        const bId = b.id.toLowerCase().startsWith(effectiveQ) ? 0 : 1;
        if (aId !== bId) return aId - bId;
      }
      if (selectedJobId) {
        const aMatch = a.appliedJobIds.includes(selectedJobId) ? 0 : 1;
        const bMatch = b.appliedJobIds.includes(selectedJobId) ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
      }
      return a.name.localeCompare(b.name);
    });
  }, [pickerCandidates, candidateSearchTerm, selectedJobId, selectedCandidateObj]);

  const handleSelectJobOption = (job: PickerJobOption) => {
    setSelectedJobId(job.id);
    setJobSearchTerm(job.title);
    setJobDropdownOpen(false);
    setPreviewData(null);
  };

  const handleSelectCandidateOption = (cand: PickerCandidateOption) => {
    setSelectedCandidateId(cand.id);
    setCandidateSearchTerm(cand.name);
    setCandDropdownOpen(false);
    setPreviewData(null);
  };

  const handleOpenCallModal = () => {
    setSelectedJobId('');
    setJobSearchTerm('');
    setSelectedCandidateId('');
    setCandidateSearchTerm('');
    setPreviewData(null);
    setCallModalError('');
    setBypassGateModal(false);
    setPreScreenModalInfo(null);
    setStartCallMode('call_now');
    setStartScheduledLocal(toLocalDateTimeInputValue(Date.now() + 30 * 60 * 1000));
    setStartNotifyWhatsApp(true);
    setStartScheduledResult(null);
    setJobDropdownOpen(false);
    setCandDropdownOpen(false);
    callDialogRef.current?.showModal();
    if (!directoryLoaded) {
      loadJobsAndCandidates();
    }
  };

  const handlePreviewCallFromModal = async (overrideMatch = false) => {
    if (!selectedJobId || !selectedCandidateId) {
      setCallModalError('Please select both a job and a candidate.');
      return;
    }
    setPreviewLoading(true);
    setCallModalError('');
    setBypassGateModal(overrideMatch);
    try {
      const res = await previewAiVoiceScreening({
        candidateId: selectedCandidateId,
        jobId: selectedJobId,
        candidateEmail: selectedCandidateObj?.email || undefined,
        language: callLanguage,
        maxDurationSeconds: callMaxDuration,
        bypassMatchGate: overrideMatch,
        bypassPreScreenGate: overrideMatch,
      });
      setPreviewData(res);
    } catch (err: any) {
      setCallModalError(err?.message || 'Failed to prepare screening preview.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSendPreScreenFromModal = async () => {
    if (!selectedJobId || !selectedCandidateId) {
      setCallModalError('Please select both a job and a candidate first.');
      return;
    }
    setSendingPreScreenModal(true);
    setCallModalError('');
    try {
      const res = await dispatchWhatsAppPreScreen({
        candidateId: selectedCandidateId,
        jobId: selectedJobId,
        candidateEmail: selectedCandidateObj?.email || undefined,
        phone: selectedCandidateObj?.phone || undefined,
      });
      setPreScreenModalInfo({
        shareUrl: res.shareUrl,
        whatsappWebUrl: res.whatsappWebUrl,
        deliveryMode: res.deliveryMode,
      });
      if (res.deliveryMode === 'whatsapp_api') {
        messageBox.showSuccess('WhatsApp pre-screen sent to candidate.');
      } else {
        messageBox.showSuccess('Pre-screen link copied! Click Open WhatsApp below.');
      }
    } catch (err: any) {
      setCallModalError(err?.message || 'Unable to generate WhatsApp pre-screen link.');
    } finally {
      setSendingPreScreenModal(false);
    }
  };

  const handleGrantConsentFromModal = async () => {
    if (!selectedCandidateId) return;
    setGrantingConsent(true);
    setCallModalError('');
    try {
      await recordDocumentedAiConsent({
        candidateId: selectedCandidateId,
        jobId: selectedJobId || undefined,
        candidateEmail: selectedCandidateObj?.email || undefined,
        method: 'recruiter_documented_consent',
        note: 'Documented by recruiter from AI Voice Screening console before placing call.',
      });
      messageBox.showSuccess('Candidate call & recording consent logged.');
      await handlePreviewCallFromModal(bypassGateModal);
    } catch (err: any) {
      setCallModalError(err?.message || 'Failed to record consent.');
    } finally {
      setGrantingConsent(false);
    }
  };

  const handleConfirmPlaceCall = async () => {
    if (!selectedJobId || !selectedCandidateId) {
      setCallModalError('Please select both a job and a candidate.');
      return;
    }
    if (startCallMode === 'call_now' && !previewData) {
      setCallModalError('Please preview questions and check eligibility before placing an immediate call.');
      return;
    }
    if (previewData && !previewData.eligible) {
      setCallModalError(
        previewData.blockingReasons?.[0]?.message || 'Candidate is not eligible for this AI screening call.'
      );
      return;
    }

    let scheduledAtIso: string | undefined;
    if (startCallMode === 'schedule') {
      const parsedMs = new Date(startScheduledLocal).getTime();
      if (!startScheduledLocal || !Number.isFinite(parsedMs) || parsedMs < Date.now() - 60_000) {
        setCallModalError('Please choose a valid future date & time slot to schedule the call.');
        return;
      }
      scheduledAtIso = new Date(parsedMs).toISOString();
    }

    setPlacingCall(true);
    setCallModalError('');
    try {
      const res = await startAiVoiceScreeningCall({
        candidateId: selectedCandidateId,
        jobId: selectedJobId,
        candidateEmail: selectedCandidateObj?.email || undefined,
        language: callLanguage,
        maxDurationSeconds: callMaxDuration,
        questions: previewData?.questions || [],
        bypassMatchGate: bypassGateModal,
        bypassPreScreenGate: bypassGateModal,
        mode: startCallMode,
        scheduledAtIso,
        notifyWhatsApp: startCallMode === 'schedule' && startNotifyWhatsApp,
        phone: selectedCandidateObj?.phone || undefined,
      });

      await loadUsage();

      if (startCallMode === 'schedule') {
        const slotText = formatScheduledCallDateTime(
          res.screening?.scheduled_for || res.screening?.scheduled_for_ms || scheduledAtIso
        );
        messageBox.showSuccess(
          `AI screening call scheduled for ${selectedCandidateObj?.name || 'candidate'} (${slotText}).`
        );
        if (res.whatsappWebUrl && res.deliveryMode !== 'whatsapp_api') {
          setStartScheduledResult(res);
          return;
        }
        callDialogRef.current?.close();
        setPreviewData(null);
        return;
      }

      callDialogRef.current?.close();
      setPreviewData(null);
      messageBox.showSuccess(
        `AI Voice Screening call placed to ${selectedCandidateObj?.name || 'candidate'}.`
      );
      if (res?.screening?.id) {
        navigate(`/recruiter/ai-screening/${res.screening.id}`);
      }
    } catch (err: any) {
      setCallModalError(err?.message || 'Unable to place outbound AI screening call.');
    } finally {
      setPlacingCall(false);
    }
  };

  const dailyPct = usage
    ? Math.min(
        100,
        Math.round(((usage.daily?.calls_initiated || 0) / Math.max(1, usage.limits.dailyCallLimit)) * 100)
      )
    : 0;

  const monthlyPct = usage
    ? Math.min(
        100,
        Math.round(((usage.monthly?.calls_initiated || 0) / Math.max(1, usage.limits.monthlyCallLimit)) * 100)
      )
    : 0;

  return (
    <div className="min-h-[calc(100vh-3.5rem)] bg-[#F8F9F5] text-[#111215] p-4 sm:p-6 lg:p-8 space-y-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            {usage?.monthKey && (
              <div className="mb-1">
                <span className="text-[11px] font-mono text-[#575A51]">
                  Billing Cycle: {usage.monthKey}
                </span>
              </div>
            )}
            <h1 className="text-2xl font-black tracking-tight text-[#111215]">
              AI Voice Screening Usage &amp; Cost Controls
            </h1>
            <p className="text-xs text-[#575A51] mt-1">
              Track daily and monthly outbound call quotas, connected minutes, and estimated AI voice + telephony spend.
            </p>
          </div>

          <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleOpenCallModal}
                disabled={usage ? !usage.sarvamConfigured : false}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-extrabold hover:brightness-95 disabled:opacity-50 cursor-pointer"
              >
                <Plus size={14} />
                <span>Start Screening Call</span>
              </button>

              <button
                type="button"
                onClick={() => loadUsage({ forceRefresh: true })}
                disabled={loading}
                className="inline-flex items-center gap-2 h-9 px-4 rounded-xl bg-[#111215] text-white text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
                <span>Refresh Usage</span>
              </button>
            </div>

            {usage?.sarvamConfigured && (
              usage.sarvamAgentInfo?.isOutdatedPin ? (
                <span
                  title={`Server has SARVAM_APP_VERSION=${usage.sarvamAgentInfo.configuredVersion}, while Sarvam deployment is v${usage.sarvamAgentInfo.deployedVersion}. Set SARVAM_APP_VERSION=auto in server env.`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-300 font-bold text-[11px]"
                >
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  <span>
                    Agent v{usage.sarvamAgentInfo.activeVersion} Pinned (v{usage.sarvamAgentInfo.deployedVersion} live — set auto)
                  </span>
                </span>
              ) : (
                <span
                  title={
                    usage.sarvamAgentInfo?.deploymentName
                      ? `${usage.sarvamAgentInfo.deploymentName} (${usage.sarvamAgentInfo.deploymentId || ''})`
                      : undefined
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[11px]"
                >
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span>
                    Connected
                    {usage.sarvamAgentInfo?.activeVersion
                      ? ` · Agent v${usage.sarvamAgentInfo.activeVersion}${
                          usage.sarvamAgentInfo.versionMode === 'auto' ? ' (Auto)' : ' (Pinned)'
                        }`
                      : ''}
                  </span>
                </span>
              )
            )}
          </div>
        </div>

        {/* Missing configuration warning */}
        {usage && !usage.sarvamConfigured && (
          <div className="p-4 rounded-2xl border border-amber-300 bg-amber-50 text-amber-900 flex items-start gap-3 text-xs">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-1">
              <p className="font-bold">AI Voice Server Configuration Incomplete</p>
              <p>
                Add these environment variables on the server to enable live outbound calls:{' '}
                <span className="font-mono font-semibold">{usage.missingSarvamKeys.join(', ')}</span>
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 text-xs font-semibold">
            {error}
          </div>
        )}

        {loading && !usage ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-[#575A51]">
            <Loader2 size={18} className="animate-spin text-emerald-600" />
            <span>Loading screening usage and cost telemetry...</span>
          </div>
        ) : usage ? (
          <>
            {/* Top Metric Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Daily Calls ({usage.dayKey})</span>
                  <PhoneCall size={15} className="text-emerald-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  {usage.daily.calls_initiated}{' '}
                  <span className="text-xs font-semibold text-[#73766C]">/ {usage.limits.dailyCallLimit}</span>
                </div>
                <div className="h-2 rounded-full bg-[#F1F3EB] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${dailyPct >= 90 ? 'bg-rose-500' : 'bg-emerald-500'}`}
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Monthly Calls ({usage.monthKey})</span>
                  <Activity size={15} className="text-blue-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  {usage.monthly.calls_initiated}{' '}
                  <span className="text-xs font-semibold text-[#73766C]">/ {usage.limits.monthlyCallLimit}</span>
                </div>
                <div className="h-2 rounded-full bg-[#F1F3EB] overflow-hidden">
                  <div className="h-full rounded-full bg-blue-500" style={{ width: `${monthlyPct}%` }} />
                </div>
                <p className="text-[11px] text-[#73766C]">
                  {usage.monthly.calls_connected} connected • {usage.monthly.calls_failed} unconnected
                </p>
              </div>

              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Estimated Cost / Candidate</span>
                  <DollarSign size={15} className="text-amber-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  ₹{Number(usage.monthly.avg_cost_per_candidate_inr || 0).toFixed(2)}
                </div>
                <p className="text-[11px] text-[#73766C]">
                  {(() => {
                    const billedPerMin =
                      usage.limits.billedRatePerMinInr ??
                      Number(
                        (
                          (usage.limits.sarvamCostPerMinInr || 3.5) +
                          (usage.limits.telephonyCostPerMinInr || 0.4) +
                          (usage.limits.platformMarginPerMinInr ?? 2)
                        ).toFixed(2)
                      );
                    const isAdmin = userProfile?.role === 'admin';
                    return isAdmin
                      ? `Rate: ₹${billedPerMin.toFixed(2)}/min (₹${usage.limits.sarvamCostPerMinInr} AI + ₹${usage.limits.telephonyCostPerMinInr} tel + ₹${(usage.limits.platformMarginPerMinInr ?? 2).toFixed(2)} profit)`
                      : `Rate: ₹${billedPerMin.toFixed(2)}/min connected (3m ≈ ₹${(billedPerMin * 3).toFixed(2)} · Missed ₹0)`;
                  })()}
                </p>
              </div>

              <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs font-bold text-[#73766C] uppercase">
                  <span>Estimated Monthly Expense</span>
                  <Clock size={15} className="text-indigo-600" />
                </div>
                <div className="text-2xl font-black font-mono">
                  ₹{Number(usage.monthly.estimated_cost_inr || 0).toFixed(2)}
                </div>
                <p className="text-[11px] text-[#73766C]">
                  Total connected time: {formatMinutes(usage.monthly.total_duration_seconds)}
                </p>
              </div>
            </div>

            {/* Auto-Screen & Cost Control Guard */}
            <div className="rounded-2xl border border-[#E4E7DC] bg-white px-5 py-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 min-w-[220px]">
                <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
                  <SlidersHorizontal size={15} />
                </div>
                <div>
                  <h2 className="text-xs font-extrabold text-[#111215]">
                    Auto-Screen &amp; Call Budget Controls
                  </h2>
                  <p className="text-[11px] text-[#575A51]">
                    Skip low-match candidates or verify CTC &amp; notice via ₹0 WhatsApp pre-screen first.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 font-semibold text-[#111215]">
                  <span className="text-[11px] text-[#575A51]">Min JD Match:</span>
                  <select
                    aria-label="Minimum JD Match threshold for outbound AI calls"
                    disabled={savingSettings}
                    value={usage.settings?.min_match_score ?? 60}
                    onChange={(e) =>
                      handleSaveScreeningSettings({ min_match_score: Number(e.target.value) })
                    }
                    className="h-8 px-2 rounded-lg border border-[#E4E7DC] bg-[#F8F9F5] text-xs font-bold text-[#111215] outline-none cursor-pointer"
                  >
                    <option value={60}>60% (Recommended)</option>
                    <option value={70}>70% (Strict)</option>
                    <option value={75}>75% (Top Fits)</option>
                    <option value={50}>50% (Broad)</option>
                    <option value={0}>0% (Off / Call Anyone)</option>
                  </select>
                </label>

                <label className="flex items-center gap-1.5 font-semibold text-[#111215]">
                  <span className="text-[11px] text-[#575A51]">Default Cap:</span>
                  <select
                    aria-label="Default AI call duration cap"
                    disabled={savingSettings}
                    value={usage.settings?.default_max_duration_seconds ?? 180}
                    onChange={(e) =>
                      handleSaveScreeningSettings({
                        default_max_duration_seconds: Number(e.target.value),
                      })
                    }
                    className="h-8 px-2 rounded-lg border border-[#E4E7DC] bg-[#F8F9F5] text-xs font-bold text-[#111215] outline-none cursor-pointer"
                  >
                    <option value={180}>3 min (Strict)</option>
                    <option value={300}>5 min (Strict)</option>
                    <option value={420}>7 min</option>
                  </select>
                </label>

                <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#E4E7DC] bg-[#F8F9F5] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={savingSettings}
                    checked={Boolean(usage.settings?.require_prescreen_before_call)}
                    onChange={(e) =>
                      handleSaveScreeningSettings({
                        require_prescreen_before_call: e.target.checked,
                      })
                    }
                    className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer"
                  />
                  <span className="text-[11px] font-bold text-[#111215]">
                    Require WhatsApp Pre-Screen First
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#E4E7DC] bg-[#F8F9F5] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={savingSettings}
                    checked={usage.settings?.auto_schedule_callbacks !== false}
                    onChange={(e) =>
                      handleSaveScreeningSettings({
                        auto_schedule_callbacks: e.target.checked,
                      })
                    }
                    className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer"
                  />
                  <span className="text-[11px] font-bold text-[#111215]">
                    Auto-Schedule Callbacks
                  </span>
                </label>
              </div>
            </div>

            {/* Scheduled Retries Banner */}
            {scheduledCalls.length > 0 && (
              <div className="rounded-2xl border border-amber-300 bg-amber-50/90 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="size-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
                    <CalendarClock size={17} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-black text-[#111215]">
                      {scheduledCalls.length} Rescheduled AI Call{scheduledCalls.length === 1 ? '' : 's'} Queued
                      {dueScheduledCalls.length > 0 && (
                        <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold">
                          {dueScheduledCalls.length} Due Now
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#575A51] mt-0.5">
                      Scheduled calls auto-dial at their exact slot (or automatically route to their assigned screening if the candidate calls our agent directly).
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStatusFilter('scheduled')}
                    className="px-3 py-1.5 rounded-xl border border-amber-400/60 bg-white text-[#111215] text-xs font-bold hover:bg-amber-100/60 cursor-pointer"
                  >
                    Filter Scheduled ({scheduledCalls.length})
                  </button>
                  {dueScheduledCalls.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDialDueScheduled}
                      disabled={dialingDue}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-black hover:brightness-95 disabled:opacity-50 cursor-pointer"
                    >
                      {dialingDue ? <Loader2 size={13} className="animate-spin" /> : <PhoneCall size={13} />}
                      <span>{dialingDue ? 'Dialing...' : `Dial ${dueScheduledCalls.length} Due Now`}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Recent Calls Table */}
            <div className="rounded-2xl border border-[#E4E7DC] bg-white overflow-hidden shadow-2xs">
              <div className="px-5 py-4 border-b border-[#E4E7DC] flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 id={recentCallsHeadingId} className="text-sm font-bold text-[#111215]">
                    Recent AI Screening Calls
                  </h2>
                  <div
                    role="group"
                    aria-label="Filter calls by direction"
                    className="inline-flex items-center p-0.5 rounded-xl bg-[#F2F4EC] border border-[#E4E7DC] text-[11px] font-bold"
                  >
                    <button
                      type="button"
                      aria-pressed={directionFilter === 'all'}
                      onClick={() => setDirectionFilter('all')}
                      className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                        directionFilter === 'all'
                          ? 'bg-white text-[#111215] shadow-2xs'
                          : 'text-[#575A51] hover:text-[#111215]'
                      }`}
                    >
                      All ({usage.recentCalls.length})
                    </button>
                    <button
                      type="button"
                      aria-pressed={directionFilter === 'outbound'}
                      onClick={() => setDirectionFilter('outbound')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                        directionFilter === 'outbound'
                          ? 'bg-white text-[#111215] shadow-2xs'
                          : 'text-[#575A51] hover:text-[#111215]'
                      }`}
                    >
                      <PhoneOutgoing size={11} />
                      <span>Outbound ({outboundCallsCount})</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={directionFilter === 'inbound'}
                      onClick={() => setDirectionFilter('inbound')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                        directionFilter === 'inbound'
                          ? 'bg-sky-600 text-white shadow-2xs'
                          : 'text-[#575A51] hover:text-[#111215]'
                      }`}
                    >
                      <PhoneIncoming size={11} />
                      <span>Inbound ({inboundCallsCount})</span>
                    </button>
                  </div>
                  {pendingCallsCount > 0 ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-900 text-[10px] font-extrabold">
                      <span className="size-1.5 rounded-full bg-sky-600 animate-ping" />
                      <span>Live Syncing {pendingCallsCount} active</span>
                    </span>
                  ) : backgroundSyncing ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F8F9F5] border border-[#E4E7DC] text-[#575A51] text-[10px] font-bold">
                      <Loader2 size={10} className="animate-spin text-emerald-600" />
                      <span>Checking latest calls…</span>
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2.5">
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="h-7 px-2.5 rounded-lg border border-[#E4E7DC] bg-[#F8F9F5] hover:bg-[#F0F2EB] text-[11px] font-bold text-[#111215] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <X size={12} />
                      <span>Clear Filters</span>
                    </button>
                  )}
                  <span className="text-xs text-[#575A51] font-medium whitespace-nowrap">
                    Showing {filteredAndSortedCalls.length} of {usage.recentCalls.length} records
                  </span>
                </div>
              </div>

              {/* Search, Filter & Sort Toolbar */}
              <div className="px-5 py-3.5 bg-[#F8F9F5] border-b border-[#E4E7DC] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-2 lg:col-span-4">
                  <label
                    htmlFor={searchInputId}
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                  >
                    Search Calls
                  </label>
                  <div className="relative">
                    <Search
                      size={13}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[#575A51] pointer-events-none"
                    />
                    <input
                      id={searchInputId}
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Candidate, phone, job, language, ID..."
                      className="w-full h-9 pl-8 pr-3 rounded-xl border border-[#E4E7DC] bg-white text-xs font-medium text-[#111215] outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>

                <div className="lg:col-span-2">
                  <label
                    htmlFor={statusFilterId}
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                  >
                    Call Status
                  </label>
                  <select
                    id={statusFilterId}
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-xl border border-[#E4E7DC] bg-white text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer"
                  >
                    <option value="all">All Statuses</option>
                    <option value="completed">Completed</option>
                    <option value="connected">Connected</option>
                    <option value="in_progress">In Progress</option>
                    <option value="no_answer">No Answer</option>
                    <option value="busy">Busy</option>
                    <option value="callback_requested">Callback Requested</option>
                    <option value="scheduled">Scheduled Retry</option>
                    <option value="cancelled">Cancelled</option>
                    <option value="failed">Failed</option>
                    <option value="consent_declined">Consent Declined</option>
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <label
                    htmlFor={scoreFilterId}
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                  >
                    Score Band
                  </label>
                  <select
                    id={scoreFilterId}
                    value={scoreFilter}
                    onChange={(e) => setScoreFilter(e.target.value as ScoreFilterOption)}
                    className="w-full h-9 px-2.5 rounded-xl border border-[#E4E7DC] bg-white text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer"
                  >
                    <option value="all">All Scores</option>
                    <option value="strong">Strong Match (7.5+)</option>
                    <option value="promising">Promising (5.5–7.4)</option>
                    <option value="low">Needs Review (&lt;5.5)</option>
                    <option value="not_evaluated">Not Evaluated</option>
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <label
                    htmlFor={decisionFilterId}
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                  >
                    Decision
                  </label>
                  <select
                    id={decisionFilterId}
                    value={decisionFilter}
                    onChange={(e) => setDecisionFilter(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-xl border border-[#E4E7DC] bg-white text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer"
                  >
                    <option value="all">All Decisions</option>
                    <option value="pending">Pending</option>
                    <option value="Shortlist">Shortlist</option>
                    <option value="Schedule interview">Schedule interview</option>
                    <option value="Needs review">Needs review</option>
                    <option value="Not proceeding">Not proceeding</option>
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <label
                    htmlFor={sortSelectId}
                    className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                  >
                    <span className="inline-flex items-center gap-1">
                      <ArrowUpDown size={10} /> Sort By
                    </span>
                  </label>
                  <select
                    id={sortSelectId}
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortOption)}
                    className="w-full h-9 px-2.5 rounded-xl border border-[#E4E7DC] bg-white text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer"
                  >
                    <option value="newest">Newest First</option>
                    <option value="oldest">Oldest First</option>
                    <option value="score_desc">Highest Score (/10)</option>
                    <option value="score_asc">Lowest Score (/10)</option>
                    <option value="duration_desc">Longest Duration</option>
                    <option value="name_asc">Candidate Name (A–Z)</option>
                  </select>
                </div>
              </div>

              <audio
                ref={audioRef}
                preload="metadata"
                onError={handleInlineAudioError}
                onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime || 0)}
                onLoadedMetadata={() => {
                  if (audioRef.current) {
                    audioRef.current.playbackRate = playbackRate;
                    if (Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
                      setDuration(audioRef.current.duration);
                    }
                  }
                }}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
              />

              {playingCall && (
                <div className="px-5 py-3 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={(e) => handleToggleInlineAudio(e, playingCall)}
                    disabled={audioLoadingId === playingCall.id}
                    aria-label={isPlaying ? 'Pause call audio' : 'Play call audio'}
                    className="size-8 rounded-full bg-[#111215] text-white flex items-center justify-center cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {audioLoadingId === playingCall.id ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : isPlaying ? (
                      <Pause size={14} />
                    ) : (
                      <Play size={14} className="ml-0.5" />
                    )}
                  </button>

                  <div className="min-w-[140px] max-w-[220px] truncate">
                    <div className="font-extrabold text-[#111215] flex items-center gap-1.5 truncate">
                      <Volume2 size={13} className="text-emerald-700 shrink-0" />
                      <span className="truncate">{playingCall.candidate_name}</span>
                    </div>
                    <div className="text-[11px] text-emerald-800 truncate">{playingCall.job_title}</div>
                  </div>

                  <div className="flex-1 min-w-[160px] flex items-center gap-2">
                    <label htmlFor={miniScrubberId} className="sr-only">
                      Call audio progress scrubber
                    </label>
                    <input
                      id={miniScrubberId}
                      type="range"
                      min={0}
                      max={Math.max(duration || 1, 1)}
                      step={0.1}
                      value={Math.min(currentTime, Math.max(duration || 1, 1))}
                      onChange={handleInlineSeek}
                      style={{ accentColor: '#059669' }}
                      className="flex-1 h-1.5 cursor-pointer"
                    />
                    <span className="font-mono text-[11px] text-emerald-900 shrink-0">
                      {formatCallDuration(currentTime)} / {formatCallDuration(duration)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    {[1, 1.25, 1.5, 2].map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => handleInlineSpeed(rate)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold cursor-pointer ${
                          playbackRate === rate
                            ? 'bg-[#111215] text-white'
                            : 'bg-white text-[#383A33] border border-[#E4E7DC]'
                        }`}
                      >
                        {rate}x
                      </button>
                    ))}
                  </div>

                  {audioError && (
                    <span className="text-[11px] font-semibold text-rose-700">{audioError}</span>
                  )}

                  <button
                    type="button"
                    onClick={handleCloseInlinePlayer}
                    aria-label="Close inline audio player"
                    className="size-7 rounded-lg border border-emerald-300 bg-white text-[#575A51] hover:text-[#111215] flex items-center justify-center cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {(() => {
                const renderStatusBlock = (call: AiScreeningRecord) => {
                  const badge = getCallStatusBadgeInfo(call.call_status);
                  const ageLabel = formatShortCallAge(
                    call.updated_at_ms || call.call_ended_at || call.created_at_ms
                  );
                  const cleanReason = cleanFailureReasonLabel(call.failure_reason);
                  const hasCallback =
                    (call.callback_requested || Boolean(call.callback_time_text)) &&
                    call.call_status !== 'scheduled';

                  return (
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border whitespace-nowrap ${badge.classes}`}
                        >
                          {badge.isLive && (
                            <span className="size-1.5 rounded-full bg-current animate-pulse" />
                          )}
                          <span>{badge.label}</span>
                        </span>
                        {call.call_status !== 'scheduled' && call.rescheduled_to_id && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap">
                            Rescheduled
                          </span>
                        )}
                      </div>

                      {hasCallback && (
                        <div
                          title={call.callback_time_text || undefined}
                          className="inline-flex items-center gap-1 text-[10px] font-bold text-violet-900 bg-violet-50 border border-violet-200 rounded-md px-2 py-0.5 max-w-[210px] truncate"
                        >
                          <Clock size={10} className="shrink-0" />
                          <span className="truncate">
                            {call.callback_suggested_ms
                              ? `Suggested: ${formatScheduledCallDateTime(call.callback_suggested_ms)}`
                              : call.callback_time_text}
                          </span>
                        </div>
                      )}

                      {call.call_status === 'scheduled' && (call.scheduled_for || call.scheduled_for_ms) ? (
                        <div className="text-[10px] font-mono text-amber-800 whitespace-nowrap">
                          {formatScheduledCallDateTime(call.scheduled_for || call.scheduled_for_ms)}
                          {Number(call.scheduled_for_ms || 0) <= Date.now() && (
                            <span className="ml-1.5 font-extrabold text-rose-700">(Due)</span>
                          )}
                        </div>
                      ) : cleanReason ? (
                        <div
                          title={cleanReason}
                          className="text-[11px] text-[#575A51] max-w-[205px] truncate"
                        >
                          {cleanReason}
                        </div>
                      ) : null}

                      {ageLabel && (
                        <div className="text-[10px] font-mono text-[#73766C]">{ageLabel}</div>
                      )}
                    </div>
                  );
                };

                const renderScoreBadge = (call: AiScreeningRecord) => {
                  const sc = call.scorecard_json;
                  const evaluated = Boolean(
                    sc && sc.score_band !== 'Not Evaluated' && sc.scorer !== 'not_evaluated'
                  );
                  if (evaluated && sc) {
                    return (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold border whitespace-nowrap ${
                          sc.overall_score >= 7.5
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : sc.overall_score >= 5.5
                              ? 'bg-[#D4F82C]/45 text-[#111215] border-[#a8ca12]'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        <Award size={11} className="shrink-0" />
                        <span className="tabular-nums">{sc.overall_score.toFixed(1)}/10</span>
                      </span>
                    );
                  }
                  if (call.call_status === 'callback_requested') {
                    return (
                      <span className="text-[10px] font-semibold text-[#73766C] whitespace-nowrap">
                        Not Evaluated
                      </span>
                    );
                  }
                  return <span className="text-[11px] text-[#73766C]">—</span>;
                };

                const renderAudioControl = (call: AiScreeningRecord) => {
                  if (call.recording_status === 'available') {
                    return (
                      <button
                        type="button"
                        onClick={(e) => handleToggleInlineAudio(e, call)}
                        disabled={audioLoadingId === call.id}
                        aria-label={
                          playingCall?.id === call.id && isPlaying
                            ? `Pause recording for ${call.candidate_name}`
                            : `Play recording for ${call.candidate_name}`
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[10px] font-bold leading-tight cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap ${
                          playingCall?.id === call.id && isPlaying
                            ? 'bg-[#111215] text-[#D4F82C] border-[#111215]'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                        }`}
                      >
                        {audioLoadingId === call.id ? (
                          <Loader2 size={10} className="animate-spin shrink-0" />
                        ) : playingCall?.id === call.id && isPlaying ? (
                          <Pause size={10} className="shrink-0" />
                        ) : (
                          <Play size={10} className="ml-0.5 shrink-0" />
                        )}
                        <span>
                          {audioLoadingId === call.id
                            ? 'Loading'
                            : playingCall?.id === call.id && isPlaying
                              ? `Pause (${formatCallDuration(currentTime)})`
                              : 'Play Audio'}
                        </span>
                      </button>
                    );
                  }
                  if (call.recording_status === 'processing') {
                    return (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-sky-800 bg-sky-50 border border-sky-200 rounded-full px-2 py-0.5 whitespace-nowrap">
                        <Loader2 size={9} className="animate-spin shrink-0" />
                        <span>Audio syncing…</span>
                      </span>
                    );
                  }
                  if (call.recording_status === 'deleted') {
                    return (
                      <span className="text-[10px] text-[#73766C] whitespace-nowrap">
                        Audio deleted
                      </span>
                    );
                  }
                  if (call.recording_status === 'pending' && isPendingScreeningCall(call)) {
                    return (
                      <span className="text-[10px] text-[#73766C] whitespace-nowrap">
                        Pending audio
                      </span>
                    );
                  }
                  return (
                    <span className="text-[10px] text-[#73766C] whitespace-nowrap">
                      No audio
                    </span>
                  );
                };

                const renderDecisionSelect = (call: AiScreeningRecord, fullWidth = false) => (
                  <select
                    aria-label={`Recruiter decision for ${call.candidate_name}`}
                    value={call.recruiter_decision || ''}
                    disabled={savingDecisionId === call.id}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => handleDecisionChange(call, e.target.value)}
                    className={`${
                      fullWidth ? 'w-full' : 'w-[132px]'
                    } h-8 px-2 rounded-lg border border-[#E4E7DC] bg-[#F8F9F5] text-[11px] font-bold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer disabled:opacity-50`}
                  >
                    <option value="">Pending</option>
                    <option value="Shortlist">Shortlist</option>
                    <option value="Schedule interview">Schedule interview</option>
                    <option value="Needs review">Needs review</option>
                    <option value="Not proceeding">Not proceeding</option>
                  </select>
                );

                const renderActionButtons = (call: AiScreeningRecord, align: 'end' | 'start' = 'end') => {
                  const isCopied = copiedCallId === call.id;
                  const hasFutureSuggested =
                    Boolean(call.callback_suggested_ms) &&
                    Number(call.callback_suggested_ms) > Date.now() + 60_000 &&
                    !call.rescheduled_to_id;
                  const hasPrimaryActions =
                    isPendingScreeningCall(call) ||
                    call.call_status === 'scheduled' ||
                    canRescheduleScreeningCall(call);

                  return (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`flex flex-col ${
                        align === 'end' ? 'items-end' : 'items-start'
                      } gap-1.5`}
                    >
                      {hasPrimaryActions && (
                        <div
                          className={`flex flex-wrap ${
                            align === 'end' ? 'justify-end' : 'justify-start'
                          } items-center gap-1.5`}
                        >
                          {isPendingScreeningCall(call) && (
                            <button
                              type="button"
                              onClick={(e) => handleSyncRow(e, call)}
                              disabled={syncingRowId === call.id}
                              title="Sync latest call status immediately"
                              aria-label={`Sync call status for ${call.candidate_name}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-900 text-[10px] font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                            >
                              <RefreshCw
                                size={10}
                                className={syncingRowId === call.id ? 'animate-spin shrink-0' : 'shrink-0'}
                              />
                              <span>{syncingRowId === call.id ? 'Syncing' : 'Sync'}</span>
                            </button>
                          )}

                          {call.call_status === 'scheduled' ? (
                            <>
                              <button
                                type="button"
                                onClick={(e) => handleDialScheduledRowNow(e, call)}
                                disabled={dialingRowId === call.id}
                                title="Dial candidate right now"
                                aria-label={`Dial ${call.candidate_name} now`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#111215] bg-[#D4F82C] hover:brightness-95 text-[#111215] text-[10px] font-black cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                {dialingRowId === call.id ? (
                                  <Loader2 size={10} className="animate-spin shrink-0" />
                                ) : (
                                  <PhoneCall size={10} className="shrink-0" />
                                )}
                                <span>{dialingRowId === call.id ? 'Dialing' : 'Dial Now'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRescheduleTarget(call);
                                }}
                                title="Edit scheduled time or cancel"
                                aria-label={`Edit schedule for ${call.candidate_name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <CalendarClock size={10} className="shrink-0" />
                                <span>Edit</span>
                              </button>
                            </>
                          ) : (
                            canRescheduleScreeningCall(call) && (
                              <>
                                {hasFutureSuggested && (
                                  <button
                                    type="button"
                                    onClick={(e) => handleQuickRecallAtSuggested(e, call)}
                                    disabled={dialingRowId === call.id}
                                    title={`Recall at candidate suggested time: ${call.callback_time_text || ''}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-violet-300 bg-violet-100 hover:bg-violet-200 text-violet-950 text-[10px] font-black cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                                  >
                                    {dialingRowId === call.id ? (
                                      <Loader2 size={10} className="animate-spin shrink-0" />
                                    ) : (
                                      <Clock size={10} className="shrink-0" />
                                    )}
                                    <span>
                                      Recall · {formatScheduledCallDateTime(call.callback_suggested_ms)}
                                    </span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setRescheduleTarget(call);
                                  }}
                                  title="Reschedule or pick custom recall time"
                                  aria-label={`Reschedule AI call for ${call.candidate_name}`}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  <CalendarClock size={10} className="shrink-0" />
                                  <span>{hasFutureSuggested ? 'Edit' : call.callback_requested ? 'Recall / Edit' : 'Reschedule'}</span>
                                </button>
                              </>
                            )
                          )}
                        </div>
                      )}

                      <div
                        className={`flex items-center ${
                          align === 'end' ? 'justify-end' : 'justify-start'
                        } gap-1.5`}
                      >
                        <button
                          type="button"
                          onClick={(e) => handleCopyCallShareLink(e, call)}
                          title="Copy public read-only report link"
                          aria-label={`Copy shareable report link for ${call.candidate_name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4E7DC] bg-white hover:bg-[#F0F2EB] text-[#111215] text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {isCopied ? (
                            <Check size={10} className="text-emerald-700 shrink-0" />
                          ) : (
                            <Share2 size={10} className="shrink-0" />
                          )}
                          <span>{isCopied ? 'Copied' : 'Share'}</span>
                        </button>
                        <Link
                          to={`/recruiter/ai-screening/${call.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-600/30 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-[10px] font-bold whitespace-nowrap shrink-0"
                        >
                          <span>Report</span>
                          <ExternalLink size={10} className="shrink-0" />
                        </Link>
                      </div>
                    </div>
                  );
                };

                if (filteredAndSortedCalls.length === 0) {
                  return (
                    <div className="px-4 py-10 text-center text-xs text-[#575A51]">
                      {usage.recentCalls.length === 0 ? (
                        'No outbound or inbound AI screening calls recorded yet.'
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <Filter size={13} />
                          <span>No calls match your current search or filter criteria.</span>
                        </span>
                      )}
                    </div>
                  );
                }

                return (
                  <>
                    {/* Mobile & Compact Card View (< md) */}
                    <div className="md:hidden divide-y divide-[#E4E7DC]">
                      {filteredAndSortedCalls.map((call) => (
                        <div
                          key={call.id}
                          onClick={() => navigate(`/recruiter/ai-screening/${call.id}`)}
                          className="p-4 space-y-3 hover:bg-[#F8F9F5] cursor-pointer transition-colors"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-sm text-[#111215] truncate">
                                  {call.candidate_name}
                                </span>
                                {call.call_direction === 'inbound' && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-900 border border-sky-300 text-[10px] font-extrabold">
                                    <PhoneIncoming size={10} />
                                    <span>Inbound</span>
                                  </span>
                                )}
                                {call.is_new_caller && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">
                                    <UserPlus size={10} />
                                    <span>New Caller</span>
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] font-mono text-[#575A51] tabular-nums">
                                {call.candidate_phone}
                              </div>
                              <div className="text-xs font-semibold text-[#383A33] mt-1 truncate">
                                {call.job_title} · <span className="text-[#575A51] font-medium">{displayCallLanguage(call)}</span>
                              </div>
                              {call.call_direction === 'inbound' && (call.intake_details_json?.current_location || call.intake_details_json?.expected_salary || call.intake_details_json?.total_experience) && (
                                <div className="text-[11px] text-[#575A51] mt-0.5 truncate">
                                  {[
                                    call.intake_details_json?.total_experience,
                                    call.intake_details_json?.current_location,
                                    call.intake_details_json?.expected_salary
                                      ? `Exp: ${call.intake_details_json.expected_salary}`
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </div>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <div className="font-mono font-bold text-xs text-[#111215] tabular-nums">
                                {formatCallDuration(call.call_duration)}
                              </div>
                              <div className="font-mono font-semibold text-[11px] text-[#575A51] tabular-nums">
                                ₹{Number(call.estimated_cost_inr || 0).toFixed(2)}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            {renderStatusBlock(call)}
                            <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                              {renderScoreBadge(call)}
                              {renderAudioControl(call)}
                            </div>
                          </div>

                          <div className="pt-2 border-t border-[#E4E7DC]/70 flex flex-wrap items-center justify-between gap-2.5">
                            <div className="w-[155px]">{renderDecisionSelect(call, true)}</div>
                            {renderActionButtons(call, 'end')}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop & Tablet Semantic Sticky Table (>= md) */}
                    <div
                      tabIndex={0}
                      role="region"
                      aria-labelledby={recentCallsHeadingId}
                      className="hidden md:block overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/40"
                    >
                      <table className="w-full text-left border-separate border-spacing-0 text-xs">
                        <thead className="sticky top-0 z-10">
                          <tr className="bg-[#F8F9F5] text-[10px] font-bold uppercase tracking-wider text-[#575A51]">
                            <th
                              scope="col"
                              className="sticky left-0 z-20 bg-[#F8F9F5] px-4 py-3 border-b border-[#E4E7DC] whitespace-nowrap"
                            >
                              Candidate
                            </th>
                            <th scope="col" className="px-4 py-3 border-b border-[#E4E7DC] whitespace-nowrap">
                              Role &amp; Language
                            </th>
                            <th scope="col" className="px-4 py-3 border-b border-[#E4E7DC] whitespace-nowrap">
                              Status &amp; Timing
                            </th>
                            <th scope="col" className="px-4 py-3 border-b border-[#E4E7DC] whitespace-nowrap">
                              Score &amp; Audio
                            </th>
                            <th
                              scope="col"
                              className="px-4 py-3 border-b border-[#E4E7DC] text-right whitespace-nowrap"
                            >
                              Duration &amp; Cost
                            </th>
                            <th scope="col" className="px-4 py-3 border-b border-[#E4E7DC] whitespace-nowrap">
                              Decision
                            </th>
                            <th
                              scope="col"
                              className="px-4 py-3 border-b border-[#E4E7DC] text-right whitespace-nowrap"
                            >
                              Actions
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredAndSortedCalls.map((call) => (
                            <tr
                              key={call.id}
                              onClick={() => navigate(`/recruiter/ai-screening/${call.id}`)}
                              className="group bg-white hover:bg-[#F8F9F5] cursor-pointer transition-colors align-middle"
                            >
                              <th
                                scope="row"
                                className="sticky left-0 z-10 bg-white group-hover:bg-[#F8F9F5] transition-colors px-4 py-3.5 border-b border-[#E4E7DC] font-normal text-left min-w-[165px]"
                              >
                                <div
                                  title={call.candidate_name}
                                  className="font-bold text-[#111215] max-w-[175px] truncate"
                                >
                                  {call.candidate_name}
                                </div>
                                <div className="text-[11px] font-mono text-[#575A51] tabular-nums whitespace-nowrap mt-0.5">
                                  {call.candidate_phone}
                                </div>
                                {call.call_direction === 'inbound' && (
                                  <div className="flex flex-wrap items-center gap-1 mt-1">
                                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-900 border border-sky-300 text-[9px] font-extrabold uppercase tracking-wide">
                                      <PhoneIncoming size={9} />
                                      <span>Inbound</span>
                                    </span>
                                    {call.is_new_caller && (
                                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-extrabold uppercase tracking-wide">
                                        <UserPlus size={9} />
                                        <span>New</span>
                                      </span>
                                    )}
                                  </div>
                                )}
                              </th>
                              <td className="px-4 py-3.5 border-b border-[#E4E7DC] min-w-[155px]">
                                <div
                                  title={call.job_title}
                                  className="font-semibold text-[#111215] max-w-[190px] truncate"
                                >
                                  {call.job_title}
                                </div>
                                <div className="text-[11px] text-[#575A51] whitespace-nowrap mt-0.5">
                                  {displayCallLanguage(call)}
                                </div>
                                {call.call_direction === 'inbound' &&
                                  (call.intake_details_json?.total_experience ||
                                    call.intake_details_json?.current_location ||
                                    call.intake_details_json?.expected_salary) && (
                                    <div
                                      title={[
                                        call.intake_details_json?.total_experience,
                                        call.intake_details_json?.current_company,
                                        call.intake_details_json?.current_location,
                                        call.intake_details_json?.current_salary
                                          ? `Curr: ${call.intake_details_json.current_salary}`
                                          : null,
                                        call.intake_details_json?.expected_salary
                                          ? `Exp: ${call.intake_details_json.expected_salary}`
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                      className="text-[10px] text-[#575A51] max-w-[190px] truncate mt-0.5"
                                    >
                                      {[
                                        call.intake_details_json?.total_experience,
                                        call.intake_details_json?.current_location,
                                        call.intake_details_json?.expected_salary
                                          ? `Exp: ${call.intake_details_json.expected_salary}`
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </div>
                                  )}
                              </td>
                              <td className="px-4 py-3.5 border-b border-[#E4E7DC] min-w-[185px]">
                                {renderStatusBlock(call)}
                              </td>
                              <td
                                className="px-4 py-3.5 border-b border-[#E4E7DC] whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="flex flex-col items-start gap-1.5">
                                  <div>{renderScoreBadge(call)}</div>
                                  <div>{renderAudioControl(call)}</div>
                                </div>
                              </td>
                              <td className="px-4 py-3.5 border-b border-[#E4E7DC] text-right whitespace-nowrap">
                                <div className="font-mono font-bold text-[#111215] tabular-nums">
                                  {formatCallDuration(call.call_duration)}
                                </div>
                                <div className="text-[11px] font-mono font-semibold text-[#575A51] tabular-nums mt-0.5">
                                  ₹{Number(call.estimated_cost_inr || 0).toFixed(2)}
                                </div>
                              </td>
                              <td
                                className="px-4 py-3.5 border-b border-[#E4E7DC] whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {renderDecisionSelect(call)}
                              </td>
                              <td className="px-4 py-3.5 border-b border-[#E4E7DC] text-right whitespace-nowrap">
                                {renderActionButtons(call, 'end')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                );
              })()}
            </div>
          </>
        ) : null}
      </div>

      {/* Native <dialog> for Selecting Job & Candidate and Placing Call */}
      <dialog
        ref={callDialogRef}
        aria-labelledby={callDialogTitleId}
        onClose={() => {
          setCallModalError('');
        }}
        className="m-auto w-full max-w-2xl rounded-2xl border border-[#E4E7DC] bg-white text-[#111215] p-0 shadow-2xl overflow-hidden"
      >
        <div className="flex flex-col max-h-[88vh]">
          <div className="px-5 py-4 border-b border-[#E4E7DC] bg-[#F8F9F5] flex items-center justify-between gap-3">
            <div>
              <h1 id={callDialogTitleId} className="text-base font-black flex items-center gap-2">
                <PhoneCall size={16} className="text-emerald-700" />
                <span>Start AI Screening Call</span>
              </h1>
              <p className="text-xs text-[#575A51] mt-0.5">
                Select a job and candidate, preview AI screening questions, and place an outbound voice call.
              </p>
            </div>
            <button
              type="button"
              onClick={() => callDialogRef.current?.close()}
              aria-label="Close start screening call modal"
              className="size-8 rounded-lg border border-[#E4E7DC] bg-white flex items-center justify-center text-[#575A51] hover:text-[#111215] cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 min-h-[340px] overflow-y-auto p-5 space-y-4 text-xs">
            {directoryLoading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-[#575A51]">
                <Loader2 size={16} className="animate-spin text-emerald-600" />
                <span>Loading your jobs and candidates...</span>
              </div>
            ) : (
              <>
                {/* Searchable Combobox Selectors (Search by Title/Name or ID) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Job / Interview Role Autocomplete Combobox */}
                  <div
                    ref={jobPickerWrapRef}
                    className="relative"
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        setJobDropdownOpen(false);
                      }
                    }}
                  >
                    <label
                      htmlFor={callJobSelectId}
                      className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                    >
                      Select Job / Interview Role ({pickerJobs.length})
                    </label>
                    <div className="relative flex items-center">
                      <Briefcase
                        size={13}
                        className="absolute left-3 text-emerald-700 pointer-events-none"
                      />
                      <input
                        id={callJobSelectId}
                        type="text"
                        role="combobox"
                        aria-autocomplete="list"
                        aria-expanded={jobDropdownOpen}
                        aria-controls={callJobListboxId}
                        aria-activedescendant={
                          jobDropdownOpen && filteredPickerJobs[jobActiveIdx]
                            ? `${callJobListboxId}-${filteredPickerJobs[jobActiveIdx].id}`
                            : undefined
                        }
                        value={jobSearchTerm}
                        onFocus={() => {
                          setJobDropdownOpen(true);
                          setCandDropdownOpen(false);
                          setJobActiveIdx(0);
                        }}
                        onChange={(e) => {
                          setJobSearchTerm(e.target.value);
                          setJobDropdownOpen(true);
                          setJobActiveIdx(0);
                          if (!e.target.value.trim()) {
                            setSelectedJobId('');
                            setPreviewData(null);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (!jobDropdownOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
                            setJobDropdownOpen(true);
                            return;
                          }
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setJobActiveIdx((idx) =>
                              Math.min(Math.max(0, filteredPickerJobs.length - 1), idx + 1)
                            );
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setJobActiveIdx((idx) => Math.max(0, idx - 1));
                          } else if (e.key === 'Enter' && jobDropdownOpen && filteredPickerJobs[jobActiveIdx]) {
                            e.preventDefault();
                            handleSelectJobOption(filteredPickerJobs[jobActiveIdx]);
                          } else if (e.key === 'Escape') {
                            setJobDropdownOpen(false);
                          }
                        }}
                        placeholder="Type job title, company, or Job ID..."
                        className="w-full h-10 pl-8 pr-14 rounded-xl border border-[#E4E7DC] bg-[#F8F9F5] text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 focus:bg-white"
                      />
                      <div className="absolute right-2 flex items-center gap-1">
                        {jobSearchTerm && (
                          <button
                            type="button"
                            aria-label="Clear selected job"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setSelectedJobId('');
                              setJobSearchTerm('');
                              setPreviewData(null);
                              setJobDropdownOpen(true);
                            }}
                            className="p-1 rounded-md text-[#575A51] hover:text-[#111215] hover:bg-[#E4E7DC]/50 cursor-pointer"
                          >
                            <X size={12} />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Toggle job suggestions"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setJobDropdownOpen((o) => !o)}
                          className="p-1 rounded-md text-[#575A51] hover:text-[#111215] cursor-pointer"
                        >
                          <ChevronDown size={13} className={jobDropdownOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
                        </button>
                      </div>
                    </div>

                    {selectedJobObj && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900">
                        <span className="font-bold truncate">
                          {selectedJobObj.title}
                          {selectedJobObj.company ? ` · ${selectedJobObj.company}` : ''}
                        </span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 shrink-0">
                          ID: {selectedJobObj.code || selectedJobObj.id}
                        </span>
                      </div>
                    )}

                    {jobDropdownOpen && (
                      <ul
                        id={callJobListboxId}
                        role="listbox"
                        aria-label="Job and interview role suggestions"
                        className="absolute left-0 right-0 z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-[#E4E7DC] bg-white shadow-xl divide-y divide-[#F0F2EB]"
                      >
                        {filteredPickerJobs.length === 0 ? (
                          <li className="px-3 py-3 text-center text-[11px] text-[#575A51]">
                            No matching jobs or job IDs found.
                          </li>
                        ) : (
                          filteredPickerJobs.map((j, idx) => {
                            const isSelected = j.id === selectedJobId;
                            const isActive = idx === jobActiveIdx;
                            return (
                              <li
                                key={j.id}
                                id={`${callJobListboxId}-${j.id}`}
                                role="option"
                                aria-selected={isSelected}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  handleSelectJobOption(j);
                                }}
                                onMouseEnter={() => setJobActiveIdx(idx)}
                                className={`px-3 py-2 cursor-pointer transition-colors ${
                                  isSelected
                                    ? 'bg-emerald-50 text-emerald-950'
                                    : isActive
                                      ? 'bg-[#F8F9F5]'
                                      : 'hover:bg-[#F8F9F5]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-xs text-[#111215] truncate">
                                    {j.title}
                                  </span>
                                  <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#F1F3EB] text-[#575A51] shrink-0">
                                    {j.source}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2 mt-0.5 text-[10px] text-[#575A51]">
                                  <span className="truncate">{j.company || 'Company N/A'}</span>
                                  <span className="font-mono shrink-0">
                                    ID: {j.code ? `${j.code} / ` : ''}{j.id}
                                  </span>
                                </div>
                              </li>
                            );
                          })
                        )}
                      </ul>
                    )}
                  </div>

                  {/* Candidate Autocomplete Combobox */}
                  <div
                    ref={candPickerWrapRef}
                    className="relative"
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        setCandDropdownOpen(false);
                      }
                    }}
                  >
                    <label
                      htmlFor={callCandSelectId}
                      className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                    >
                      Select Candidate ({pickerCandidates.length})
                    </label>
                    <div className="relative flex items-center">
                      <User
                        size={13}
                        className="absolute left-3 text-emerald-700 pointer-events-none"
                      />
                      <input
                        id={callCandSelectId}
                        type="text"
                        role="combobox"
                        aria-autocomplete="list"
                        aria-expanded={candDropdownOpen}
                        aria-controls={callCandListboxId}
                        aria-activedescendant={
                          candDropdownOpen && filteredPickerCandidates[candActiveIdx]
                            ? `${callCandListboxId}-${filteredPickerCandidates[candActiveIdx].id}`
                            : undefined
                        }
                        value={candidateSearchTerm}
                        onFocus={() => {
                          setCandDropdownOpen(true);
                          setJobDropdownOpen(false);
                          setCandActiveIdx(0);
                        }}
                        onChange={(e) => {
                          setCandidateSearchTerm(e.target.value);
                          setCandDropdownOpen(true);
                          setCandActiveIdx(0);
                          if (!e.target.value.trim()) {
                            setSelectedCandidateId('');
                            setPreviewData(null);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (!candDropdownOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
                            setCandDropdownOpen(true);
                            return;
                          }
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setCandActiveIdx((idx) =>
                              Math.min(Math.max(0, filteredPickerCandidates.length - 1), idx + 1)
                            );
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setCandActiveIdx((idx) => Math.max(0, idx - 1));
                          } else if (
                            e.key === 'Enter' &&
                            candDropdownOpen &&
                            filteredPickerCandidates[candActiveIdx]
                          ) {
                            e.preventDefault();
                            handleSelectCandidateOption(filteredPickerCandidates[candActiveIdx]);
                          } else if (e.key === 'Escape') {
                            setCandDropdownOpen(false);
                          }
                        }}
                        placeholder="Type name, phone, email, or Candidate ID..."
                        className="w-full h-10 pl-8 pr-14 rounded-xl border border-[#E4E7DC] bg-[#F8F9F5] text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 focus:bg-white"
                      />
                      <div className="absolute right-2 flex items-center gap-1">
                        {candidateSearchTerm && (
                          <button
                            type="button"
                            aria-label="Clear selected candidate"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setSelectedCandidateId('');
                              setCandidateSearchTerm('');
                              setPreviewData(null);
                              setCandDropdownOpen(true);
                            }}
                            className="p-1 rounded-md text-[#575A51] hover:text-[#111215] hover:bg-[#E4E7DC]/50 cursor-pointer"
                          >
                            <X size={12} />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Toggle candidate suggestions"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setCandDropdownOpen((o) => !o)}
                          className="p-1 rounded-md text-[#575A51] hover:text-[#111215] cursor-pointer"
                        >
                          <ChevronDown size={13} className={candDropdownOpen ? 'rotate-180 transition-transform' : 'transition-transform'} />
                        </button>
                      </div>
                    </div>

                    {selectedCandidateObj && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900">
                        <span className="font-bold truncate">
                          {selectedCandidateObj.name}
                          {selectedCandidateObj.phone ? ` · ${selectedCandidateObj.phone}` : ' · No phone'}
                        </span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 shrink-0 max-w-[140px] truncate">
                          ID: {selectedCandidateObj.id}
                        </span>
                      </div>
                    )}

                    {candDropdownOpen && (
                      <ul
                        id={callCandListboxId}
                        role="listbox"
                        aria-label="Candidate suggestions"
                        className="absolute left-0 right-0 z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-[#E4E7DC] bg-white shadow-xl divide-y divide-[#F0F2EB]"
                      >
                        {filteredPickerCandidates.length === 0 ? (
                          <li className="px-3 py-3 text-center text-[11px] text-[#575A51]">
                            No matching candidates or IDs found.
                          </li>
                        ) : (
                          filteredPickerCandidates.map((c, idx) => {
                            const applied = Boolean(selectedJobId && c.appliedJobIds.includes(selectedJobId));
                            const isSelected = c.id === selectedCandidateId;
                            const isActive = idx === candActiveIdx;
                            return (
                              <li
                                key={c.id}
                                id={`${callCandListboxId}-${c.id}`}
                                role="option"
                                aria-selected={isSelected}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  handleSelectCandidateOption(c);
                                }}
                                onMouseEnter={() => setCandActiveIdx(idx)}
                                className={`px-3 py-2 cursor-pointer transition-colors ${
                                  isSelected
                                    ? 'bg-emerald-50 text-emerald-950'
                                    : isActive
                                      ? 'bg-[#F8F9F5]'
                                      : 'hover:bg-[#F8F9F5]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-xs text-[#111215] truncate">
                                    {c.name}
                                  </span>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {applied && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#D4F82C] text-[#111215]">
                                        Applied
                                      </span>
                                    )}
                                    {c.experienceYears && (
                                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F1F3EB] text-[#575A51]">
                                        {c.experienceYears}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center justify-between gap-2 mt-0.5 text-[10px] text-[#575A51]">
                                  <span className="truncate font-mono">
                                    {c.phone || 'No phone'}{c.email ? ` • ${c.email}` : ''}
                                  </span>
                                  <span className="font-mono shrink-0 max-w-[120px] truncate">
                                    ID: {c.id}
                                  </span>
                                </div>
                              </li>
                            );
                          })
                        )}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={callLangSelectId}
                      className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                    >
                      Call Language
                    </label>
                    <select
                      id={callLangSelectId}
                      value={callLanguage}
                      onChange={(e) => {
                        setCallLanguage(e.target.value as AiScreeningLanguage);
                        setPreviewData(null);
                      }}
                      className="w-full h-9 px-2.5 rounded-xl border border-[#E4E7DC] bg-[#F8F9F5] text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer"
                    >
                      <option value="Auto">Ask Candidate First (English / Hindi / Marathi)</option>
                      <option value="English">English</option>
                      <option value="Hindi">Hindi</option>
                      <option value="Marathi">Marathi</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={callDurSelectId}
                      className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] mb-1"
                    >
                      Max Call Duration
                    </label>
                    <select
                      id={callDurSelectId}
                      value={callMaxDuration}
                      onChange={(e) => {
                        setCallMaxDuration(Number(e.target.value));
                        setPreviewData(null);
                      }}
                      className="w-full h-9 px-2.5 rounded-xl border border-[#E4E7DC] bg-[#F8F9F5] text-xs font-semibold text-[#111215] outline-none focus:border-emerald-600 cursor-pointer"
                    >
                      <option value={180}>3 minutes (Strict — Lowest Cost)</option>
                      <option value={300}>5 minutes (Strict Cap)</option>
                      <option value={420}>7 minutes</option>
                    </select>
                  </div>
                </div>

                {startScheduledResult ? (
                  <div className="space-y-3 rounded-xl border border-emerald-300 bg-emerald-50 p-4">
                    <div className="flex items-start gap-2.5">
                      <Check size={17} className="text-emerald-700 shrink-0 mt-0.5" />
                      <div className="space-y-1 text-xs">
                        <div className="font-black text-emerald-900">
                          AI Call Scheduled for{' '}
                          {formatScheduledCallDateTime(
                            startScheduledResult.screening.scheduled_for ||
                              startScheduledResult.screening.scheduled_for_ms
                          )}
                        </div>
                        <p className="text-emerald-800">
                          Added to your Scheduled Retries queue on the dashboard. Notify the candidate on WhatsApp below if you want to give them a heads-up.
                        </p>
                      </div>
                    </div>
                    {startScheduledResult.whatsappWebUrl && (
                      <a
                        href={startScheduledResult.whatsappWebUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
                      >
                        <MessageSquare size={13} />
                        <span>Send Reminder on WhatsApp</span>
                      </a>
                    )}
                  </div>
                ) : (
                  <CallTimingSelector
                    mode={startCallMode}
                    onModeChange={(next) => {
                      setStartCallMode(next);
                      setCallModalError('');
                    }}
                    scheduledLocal={startScheduledLocal}
                    onScheduledLocalChange={setStartScheduledLocal}
                    notifyWhatsApp={startNotifyWhatsApp}
                    onNotifyWhatsAppChange={setStartNotifyWhatsApp}
                    legend="When to Place Call"
                    order="call_now_first"
                  />
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleSendPreScreenFromModal}
                    disabled={sendingPreScreenModal || !selectedJobId || !selectedCandidateId}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-600/40 bg-emerald-50 text-emerald-900 font-bold text-xs hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                  >
                    {sendingPreScreenModal ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <MessageSquare size={13} />
                    )}
                    <span>{sendingPreScreenModal ? 'Preparing...' : 'Send WhatsApp Pre-Screen (₹0)'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handlePreviewCallFromModal(false)}
                    disabled={previewLoading || !selectedJobId || !selectedCandidateId}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#111215] text-white font-bold text-xs hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    {previewLoading ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Sparkles size={13} />
                    )}
                    <span>{previewLoading ? 'Preparing Questions...' : 'Preview Questions & Check'}</span>
                  </button>
                </div>

                {preScreenModalInfo && (
                  <div className="p-2.5 rounded-xl border border-emerald-300 bg-emerald-50 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-emerald-900">
                      {preScreenModalInfo.deliveryMode === 'whatsapp_api'
                        ? 'Pre-screen WhatsApp sent! Candidate notice/CTC/location updates auto-sync.'
                        : 'Pre-screen link copied! Send on WhatsApp before spending AI call credits:'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={preScreenModalInfo.whatsappWebUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700"
                      >
                        <MessageSquare size={11} />
                        <span>Open WhatsApp</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(preScreenModalInfo.shareUrl);
                          messageBox.showSuccess('Pre-screen link copied.');
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-600/30 bg-white text-emerald-900 font-bold cursor-pointer"
                      >
                        <Copy size={11} />
                        <span>Copy Link</span>
                      </button>
                    </div>
                  </div>
                )}

                {previewData && (
                  <div className="space-y-3 pt-2 border-t border-[#E4E7DC]">
                    {!previewData.eligible && (
                      <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 text-rose-800 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold flex items-center gap-1.5">
                            <PhoneOff size={14} /> Call Blocked — Cost Guard
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {previewData.blockingReasons.some(
                              (r) => r.code === 'LOW_MATCH_SCORE' || r.code === 'PRESCREEN_REQUIRED'
                            ) && (
                              <>
                                <button
                                  type="button"
                                  onClick={handleSendPreScreenFromModal}
                                  disabled={sendingPreScreenModal}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50"
                                >
                                  <MessageSquare size={11} />
                                  <span>WhatsApp Pre-Screen (₹0)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePreviewCallFromModal(true)}
                                  disabled={previewLoading}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-400 bg-white hover:bg-rose-100 text-rose-900 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                                >
                                  <Check size={11} />
                                  <span>Override &amp; Allow Call</span>
                                </button>
                              </>
                            )}
                            {previewData.blockingReasons.some(
                              (r) =>
                                r.code === 'CONSENT_REQUIRED' ||
                                r.code === 'NO_CONSENT' ||
                                r.code === 'NOT_GRANTED'
                            ) && (
                              <button
                                type="button"
                                onClick={handleGrantConsentFromModal}
                                disabled={grantingConsent}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50"
                              >
                                {grantingConsent ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <ShieldCheck size={11} />
                                )}
                                <span>Log Candidate Consent Now</span>
                              </button>
                            )}
                          </div>
                        </div>
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                          {previewData.blockingReasons.map((r, i) => (
                            <li key={i}>{r.message}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="p-3 rounded-xl bg-[#F8F9F5] border border-[#E4E7DC] space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-[#111215]">
                        <span>
                          {previewData.questions.length} Questions • Strict{' '}
                          {Math.round(previewData.maxDurationSeconds / 60)}-Min Cap
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {typeof previewData.matchScore === 'number' && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                previewData.matchScore >= (previewData.teamSettings?.min_match_score ?? 60)
                                  ? 'bg-[#D4F82C] text-[#111215]'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {previewData.matchScore}% JD Match
                            </span>
                          )}
                          {previewData.preScreen?.status && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                previewData.preScreen.status === 'passed'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : previewData.preScreen.status === 'disqualified'
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              Pre-Screen: {previewData.preScreen.status}
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              previewData.consent?.status === 'declined' ||
                              previewData.consent?.status === 'revoked'
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {previewData.consent?.status === 'granted'
                              ? 'Consent Granted'
                              : previewData.consent?.status === 'declined' ||
                                  previewData.consent?.status === 'revoked'
                                ? 'Consent Declined'
                                : 'Verbal Consent on Call'}
                          </span>
                          <span className="font-mono text-[11px] text-[#575A51]">
                            {previewData.candidateSummary.phone}
                          </span>
                        </div>
                      </div>
                      <ol className="list-decimal pl-4 space-y-1 text-[11px] text-[#383A33]">
                        {previewData.questions.map((q) => (
                          <li key={q.id}>{q.question}</li>
                        ))}
                      </ol>
                    </div>
                  </div>
                )}

                {callModalError && (
                  <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 text-rose-800 text-xs font-semibold flex items-start gap-2">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <span>{callModalError}</span>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="px-5 py-3.5 border-t border-[#E4E7DC] bg-[#F8F9F5] flex items-center justify-end gap-2">
            {startScheduledResult ? (
              <button
                type="button"
                onClick={() => {
                  setStartScheduledResult(null);
                  setPreviewData(null);
                  callDialogRef.current?.close();
                }}
                className="px-4 py-2 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-black hover:brightness-95 cursor-pointer"
              >
                Done
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => callDialogRef.current?.close()}
                  className="px-4 py-2 rounded-xl border border-[#E4E7DC] bg-white text-xs font-bold text-[#111215] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPlaceCall}
                  disabled={
                    !selectedJobId ||
                    !selectedCandidateId ||
                    placingCall ||
                    (previewData ? !previewData.eligible : startCallMode !== 'schedule')
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-black hover:brightness-95 disabled:opacity-45 cursor-pointer"
                >
                  {placingCall ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : startCallMode === 'schedule' ? (
                    <CalendarClock size={13} />
                  ) : (
                    <PhoneCall size={13} />
                  )}
                  <span>
                    {placingCall
                      ? startCallMode === 'schedule'
                        ? 'Scheduling Call...'
                        : 'Dialing Candidate...'
                      : startCallMode === 'schedule'
                        ? 'Confirm & Schedule Call'
                        : 'Confirm & Place Call'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </dialog>

      <RescheduleScreeningDialog
        screening={rescheduleTarget}
        onClose={() => setRescheduleTarget(null)}
        onSuccess={async (res) => {
          if (res.mode === 'call_now') {
            messageBox.showSuccess(`Redialing ${res.screening.candidate_name} now.`);
          } else if (res.mode === 'cancel') {
            messageBox.showSuccess(`Cancelled scheduled retry for ${res.screening.candidate_name}.`);
          } else {
            messageBox.showSuccess(
              `Rescheduled ${res.screening.candidate_name} for ${formatScheduledCallDateTime(
                res.screening.scheduled_for || res.screening.scheduled_for_ms
              )}.`
            );
          }
          await loadUsage();
        }}
      />
    </div>
  );
};

export default RecruiterAiScreeningUsage;
