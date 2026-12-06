import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  Briefcase,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HelpCircle,
  Languages,
  Layers,
  Loader2,
  Mail,
  MapPin,
  MessageSquare,
  Mic,
  Pause,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  Play,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
  User,
  UserPlus,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import {
  createOrGetAiScreeningShareToken,
  fetchAiScreeningRecordingBlobUrl,
  fetchPublicAiScreeningRecordingBlobUrl,
  getAiScreening,
  getAiScreeningRecordingSignedUrl,
  getPublicAiScreeningRecordingSignedUrl,
  getPublicAiScreeningReport,
  syncAiScreening,
} from '../services/aiScreeningService';
import type {
  AiScreeningRecord,
  AiScreeningScorecard,
  AiScreeningScoreDimension,
} from '../types';
import DayNightToggle from '../components/DayNightToggle';
import HireXLogo from '../components/HireXLogo';
import RescheduleScreeningDialog, {
  canRescheduleScreeningCall,
  cleanFailureReasonLabel,
  formatScheduledCallDateTime,
} from '../components/aiscreening/RescheduleScreeningDialog';
import { rescheduleAiScreeningCall } from '../services/aiScreeningService';
import { useTheme } from '../context/ThemeContext';
import { useMessageBox } from '../components/MessageBox';

function formatDuration(seconds?: number | null): string {
  const safe = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function formatDateTime(val?: any): string {
  if (!val) return '—';
  const d =
    typeof val === 'number'
      ? new Date(val)
      : typeof val?.toDate === 'function'
        ? val.toDate()
        : new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes?: number | null): string {
  const n = Number(bytes) || 0;
  if (!n) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function isDocxFile(url?: string | null, fileName?: string | null): boolean {
  const lowerUrl = String(url || '').toLowerCase();
  const lowerName = String(fileName || '').toLowerCase();
  return (
    lowerUrl.includes('.docx') ||
    lowerUrl.includes('.doc') ||
    lowerUrl.includes('/docx') ||
    lowerUrl.includes('/doc') ||
    lowerName.endsWith('.docx') ||
    lowerName.endsWith('.doc')
  );
}

function getResumeViewUrl(url?: string | null, fileName?: string | null): string {
  if (!url) return '';
  if (url.startsWith('data:')) return url;
  if (isDocxFile(url, fileName)) {
    return `https://docs.google.com/gview?url=${encodeURIComponent(url)}&embedded=true`;
  }
  return url;
}

function formatProfileFieldText(val: any): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    return val.map((item) => formatProfileFieldText(item)).filter(Boolean).join('; ');
  }
  if (typeof val === 'object') {
    const primary = val.degree || val.qualification || val.name || val.title || val.label || '';
    const secondary = val.institution || val.college || val.university || val.company || '';
    const tertiary = val.year || val.passingYear || '';
    const structured = [
      String(primary || '').trim(),
      String(secondary || '').trim(),
      tertiary ? `(${String(tertiary).trim()})` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    if (structured) return structured;
    return Object.values(val)
      .filter((v) => typeof v === 'string' || typeof v === 'number')
      .map((v) => String(v).trim())
      .filter(Boolean)
      .join(' · ');
  }
  return '';
}

function getScoreTone(score: number, evaluated: boolean) {
  if (!evaluated) {
    return {
      ringStroke: 'text-slate-400 dark:text-slate-600',
      scoreText: 'text-slate-700 dark:text-slate-300',
      badge: 'bg-slate-100 text-slate-800 border-slate-300 dark:bg-white/10 dark:text-slate-200 dark:border-white/15',
      bar: 'bg-slate-400',
      accentHex: '#64748b',
      icon: <PhoneOff size={13} />,
    };
  }
  if (score >= 7.5) {
    return {
      ringStroke: 'text-emerald-600 dark:text-emerald-400',
      scoreText: 'text-emerald-800 dark:text-emerald-300',
      badge: 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
      bar: 'bg-emerald-600 dark:bg-emerald-400',
      accentHex: '#059669',
      icon: <Award size={13} />,
    };
  }
  if (score >= 5.5) {
    return {
      ringStroke: 'text-lime-700 dark:text-lime-400',
      scoreText: 'text-lime-900 dark:text-lime-300',
      badge: 'bg-[#D4F82C]/55 text-[#111215] border-[#a8ca12] dark:bg-[#D4F82C]/20 dark:text-[#D4F82C] dark:border-[#D4F82C]/40',
      bar: 'bg-lime-600 dark:bg-[#D4F82C]',
      accentHex: '#65a30d',
      icon: <CheckCircle2 size={13} />,
    };
  }
  if (score >= 3.5) {
    return {
      ringStroke: 'text-amber-600 dark:text-amber-400',
      scoreText: 'text-amber-900 dark:text-amber-300',
      badge: 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
      bar: 'bg-amber-600 dark:bg-amber-400',
      accentHex: '#d97706',
      icon: <AlertTriangle size={13} />,
    };
  }
  return {
    ringStroke: 'text-rose-600 dark:text-rose-400',
    scoreText: 'text-rose-900 dark:text-rose-300',
    badge: 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
    bar: 'bg-rose-600 dark:bg-rose-400',
    accentHex: '#e11d48',
    icon: <XCircle size={13} />,
  };
}

function getCallStatusPresentation(status: AiScreeningRecord['call_status']) {
  switch (status) {
    case 'completed':
      return {
        label: 'Completed',
        classes: 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
        icon: <CheckCircle2 size={13} />,
      };
    case 'connected':
      return {
        label: 'Connected',
        classes: 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
        icon: <PhoneCall size={13} />,
      };
    case 'initiated':
    case 'ringing':
    case 'in_progress':
      return {
        label: status.replace('_', ' '),
        classes: 'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
        icon: <RefreshCw size={13} className="animate-spin" />,
      };
    case 'no_answer':
      return {
        label: 'No Answer',
        classes: 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
        icon: <PhoneOff size={13} />,
      };
    case 'busy':
      return {
        label: 'Line Busy',
        classes: 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
        icon: <PhoneOff size={13} />,
      };
    case 'scheduled':
      return {
        label: 'Scheduled Retry',
        classes: 'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
        icon: <CalendarClock size={13} />,
      };
    case 'callback_requested':
      return {
        label: 'Callback Requested',
        classes: 'bg-violet-100 text-violet-900 border-violet-300 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30',
        icon: <Clock size={13} />,
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        classes: 'bg-slate-100 text-slate-800 border-slate-300 dark:bg-white/10 dark:text-gray-300 dark:border-white/20',
        icon: <XCircle size={13} />,
      };
    case 'consent_declined':
      return {
        label: 'Consent Declined',
        classes: 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
        icon: <ShieldAlert size={13} />,
      };
    default:
      return {
        label: status.replace('_', ' '),
        classes: 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
        icon: <XCircle size={13} />,
      };
  }
}

const OverallScoreRing: React.FC<{ scorecard?: AiScreeningScorecard | null; callStatus: string }> = ({
  scorecard,
  callStatus,
}) => {
  const evaluated = Boolean(
    scorecard &&
      scorecard.score_band !== 'Not Evaluated' &&
      scorecard.scorer !== 'not_evaluated' &&
      Array.isArray(scorecard.dimensions) &&
      scorecard.dimensions.length > 0
  );
  const score = evaluated ? Number(scorecard?.overall_score || 0) : 0;
  const band = scorecard?.score_band || 'Not Evaluated';
  const tone = getScoreTone(score, evaluated);

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const pct = evaluated ? Math.min(100, Math.max(0, (score / 10) * 100)) : 0;
  const dashOffset = circumference - (pct / 100) * circumference;

  return (
    <div className="flex flex-col items-center justify-between p-5 sm:p-6 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.04] border border-[#E4E7DC] dark:border-white/10 text-center h-full">
      <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300">
        AI Screening Score
      </div>

      <div className="relative my-3 flex items-center justify-center">
        <svg className="w-32 h-32 -rotate-90" viewBox="0 0 128 128" aria-hidden="true">
          <circle
            cx="64"
            cy="64"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            className="text-[#E4E7DC] dark:text-white/10"
          />
          <circle
            cx="64"
            cy="64"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className={`${tone.ringStroke} transition-all duration-700`}
          />
        </svg>

        <div className="absolute inset-0 flex flex-col items-center justify-center">
          {evaluated ? (
            <>
              <span className={`text-3xl font-black tracking-tight ${tone.scoreText}`}>
                {score.toFixed(1)}
              </span>
              <span className="text-xs font-bold text-[#575A51] dark:text-gray-300">out of 10</span>
            </>
          ) : (
            <>
              <span className="text-2xl font-black text-slate-700 dark:text-slate-200">N/A</span>
              <span className="text-[11px] font-semibold text-[#575A51] dark:text-gray-400">
                Not scored
              </span>
            </>
          )}
        </div>
      </div>

      <div className="space-y-2 w-full">
        <span
          className={`inline-flex items-center justify-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${tone.badge}`}
        >
          {tone.icon}
          <span>{band}</span>
        </span>
        <p className="text-xs leading-relaxed text-[#575A51] dark:text-gray-300 line-clamp-3">
          {scorecard?.verdict_headline ||
            (evaluated
              ? 'Grounded evaluation synthesized from resume profile and screening call Q&A.'
              : `No scorecard generated because call status is "${callStatus.replace('_', ' ')}".`)}
        </p>
        {scorecard?.scorer && (
          <p className="text-[11px] font-mono text-[#575A51] dark:text-gray-400">
            Engine:{' '}
            {scorecard.scorer === 'bedrock_mantle'
              ? 'Bedrock AI + Grounded Rubric'
              : scorecard.scorer === 'deterministic_grounded'
                ? 'Deterministic Grounded Rubric'
                : 'Not Evaluated'}
          </p>
        )}
      </div>
    </div>
  );
};

const DimensionScoreCard: React.FC<{ dimension: AiScreeningScoreDimension }> = ({ dimension }) => {
  const score = Math.max(0, Math.min(10, Number(dimension.score) || 0));
  const tone = getScoreTone(score, true);
  const pct = Math.round((score / 10) * 100);

  return (
    <article className="p-4 sm:p-5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 flex flex-col justify-between gap-3">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-white dark:bg-white/10 border border-[#E4E7DC] dark:border-white/10 text-[#575A51] dark:text-gray-300 mb-1.5">
              Weight {dimension.weight_percent}%
            </span>
            <h3 className="text-sm sm:text-base font-extrabold text-[#111215] dark:text-white leading-snug">
              {dimension.label}
            </h3>
          </div>
          <div
            className={`shrink-0 px-2.5 py-1 rounded-xl border text-right font-mono ${tone.badge}`}
          >
            <span className="text-base font-black">{score.toFixed(1)}</span>
            <span className="text-[11px] font-bold opacity-80">/10</span>
          </div>
        </div>

        <div
          role="progressbar"
          aria-label={`${dimension.label} score`}
          aria-valuenow={score}
          aria-valuemin={0}
          aria-valuemax={10}
          className="h-2.5 w-full rounded-full bg-[#E4E7DC] dark:bg-white/10 overflow-hidden"
        >
          <div
            className={`h-full rounded-full transition-all duration-500 ${tone.bar}`}
            style={{ width: `${pct}%` }}
          />
        </div>

        <p className="text-xs sm:text-sm leading-relaxed text-[#383A33] dark:text-gray-200">
          {dimension.rationale}
        </p>
      </div>

      {dimension.evidence && dimension.evidence.length > 0 && (
        <div className="pt-2.5 border-t border-[#E4E7DC] dark:border-white/10">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400 mb-1.5">
            Grounded Evidence
          </div>
          <ul className="flex flex-wrap gap-1.5">
            {dimension.evidence.map((ev, i) => (
              <li
                key={`${dimension.key}-ev-${i}`}
                className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-white dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#111215] dark:text-gray-200"
              >
                {ev}
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
};

interface AiScreeningReportPageProps {
  sharedMode?: boolean;
}

const AiScreeningReportPage: React.FC<AiScreeningReportPageProps> = ({ sharedMode = false }) => {
  const { screeningId = '', shareToken = '' } = useParams<{ screeningId?: string; shareToken?: string }>();
  const isSharedView = Boolean(sharedMode || shareToken);
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const messageBox = useMessageBox();

  const searchInputId = useId();
  const scrubberId = useId();
  const autoSyncAttemptedRef = useRef<boolean>(false);

  const [screening, setScreening] = useState<AiScreeningRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  // Audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioSrc, setAudioSrc] = useState<string>('');
  const [audioBlobOwned, setAudioBlobOwned] = useState<boolean>(false);
  const [audioLoading, setAudioLoading] = useState<boolean>(false);
  const [audioError, setAudioError] = useState<string>('');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [downloadingWav, setDownloadingWav] = useState<boolean>(false);

  // Transcript filters
  const [transcriptSearch, setTranscriptSearch] = useState<string>('');
  const [speakerFilter, setSpeakerFilter] = useState<'all' | 'candidate' | 'ai'>('all');
  const [rescheduleOpen, setRescheduleOpen] = useState<boolean>(false);

  // Resume viewer & side-by-side compare mode (parity with Video Interview Report)
  const resumeDialogRef = useRef<HTMLDialogElement | null>(null);
  const resumeDialogTitleId = useId();
  const pressedOutsideResumeRef = useRef<boolean>(false);
  const [isResumeModalOpen, setIsResumeModalOpen] = useState<boolean>(false);
  const [isCompareMode, setIsCompareMode] = useState<boolean>(false);
  const [resumeViewTab, setResumeViewTab] = useState<'document' | 'text'>('document');

  useEffect(() => {
    const dialog = resumeDialogRef.current;
    if (!dialog) return;
    if (isResumeModalOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isResumeModalOpen]);

  useEffect(() => {
    const rawUrl = String(screening?.candidate_resume_url || '').trim();
    const hasFile = Boolean(rawUrl && !rawUrl.startsWith('data:text/plain'));
    setResumeViewTab(hasFile ? 'document' : 'text');
  }, [screening?.id, screening?.candidate_resume_url]);

  const loadScreening = useCallback(async () => {
    if (isSharedView) {
      if (!shareToken) {
        setError('Missing shared AI screening report token.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await getPublicAiScreeningReport(shareToken);
        setScreening(res.screening);
      } catch (err: any) {
        setError(err?.message || 'Unable to load shared AI screening report.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!screeningId) {
      setError('Missing AI screening report ID.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await getAiScreening(screeningId, false);
      let loaded = res.screening;

      // Auto-backfill scorecard / final transcript once if call connected but scorecard isn't saved yet
      const hasTranscript = Array.isArray(loaded.transcript_json) && loaded.transcript_json.length > 0;
      const needsScorecard =
        !loaded.scorecard_json &&
        (['connected', 'completed', 'disconnected'].includes(loaded.call_status) || hasTranscript);

      if (needsScorecard && !autoSyncAttemptedRef.current) {
        autoSyncAttemptedRef.current = true;
        try {
          const synced = await syncAiScreening(screeningId);
          if (synced?.screening) loaded = synced.screening;
        } catch {
          // Keep initial record even if sync fails
        }
      }

      setScreening(loaded);
    } catch (err: any) {
      setError(err?.message || 'Unable to load AI screening report.');
    } finally {
      setLoading(false);
    }
  }, [isSharedView, screeningId, shareToken]);

  useEffect(() => {
    autoSyncAttemptedRef.current = false;
    loadScreening();
  }, [loadScreening]);

  useEffect(() => {
    if (!screening?.candidate_name) {
      document.title = 'AI Voice Screening Report | InterviewXpert';
      return;
    }
    document.title = `${screening.candidate_name} — AI Screening Report | InterviewXpert`;
    return () => {
      document.title = 'InterviewXpert';
    };
  }, [screening?.candidate_name]);

  // Poll while call or recording is still processing (recruiter view only)
  useEffect(() => {
    if (isSharedView || !screening) return;
    const isPending =
      ['initiated', 'ringing', 'in_progress', 'queued'].includes(screening.call_status) ||
      screening.recording_status === 'processing' ||
      Boolean(screening.needs_analytics_verify);
    if (!isPending) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await getAiScreening(screening.id, false);
        if (res?.screening) setScreening(res.screening);
      } catch {
        // Ignore transient poll errors
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [
    isSharedView,
    screening?.id,
    screening?.call_status,
    screening?.recording_status,
    screening?.needs_analytics_verify,
  ]);

  // Load private S3 WAV audio when available
  useEffect(() => {
    let cancelled = false;
    let ownedBlobUrl = '';

    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(screening?.recording_duration_seconds || screening?.call_duration || 0);
    setAudioError('');
    setAudioSrc('');
    setAudioBlobOwned(false);

    if (!screening?.id || !screening.has_recording || screening.recording_status !== 'available') {
      return;
    }

    const loadAudio = async () => {
      setAudioLoading(true);
      const tokenOrId = isSharedView ? shareToken : screening.id;
      try {
        let resolvedSigned = false;
        try {
          const signed = isSharedView
            ? await getPublicAiScreeningRecordingSignedUrl(tokenOrId, false)
            : await getAiScreeningRecordingSignedUrl(tokenOrId, false);
          if (!cancelled && signed?.signedUrl) {
            setAudioSrc(signed.signedUrl);
            setAudioBlobOwned(false);
            resolvedSigned = true;
          }
        } catch {
          // Fall through to proxy stream
        }

        if (!resolvedSigned && !cancelled) {
          try {
            const blobUrl = isSharedView
              ? await fetchPublicAiScreeningRecordingBlobUrl(tokenOrId, false)
              : await fetchAiScreeningRecordingBlobUrl(tokenOrId, false);
            if (!cancelled) {
              ownedBlobUrl = blobUrl;
              setAudioSrc(blobUrl);
              setAudioBlobOwned(true);
            } else {
              URL.revokeObjectURL(blobUrl);
            }
          } catch (err: any) {
            if (!cancelled) setAudioError(err?.message || 'Unable to load call recording.');
          }
        }
      } finally {
        if (!cancelled) setAudioLoading(false);
      }
    };

    loadAudio();
    return () => {
      cancelled = true;
      if (ownedBlobUrl) URL.revokeObjectURL(ownedBlobUrl);
    };
  }, [isSharedView, shareToken, screening?.id, screening?.has_recording, screening?.recording_status]);

  const handleAudioElementError = async () => {
    if (!screening || audioBlobOwned || audioLoading) return;
    setAudioLoading(true);
    try {
      const blobUrl = isSharedView
        ? await fetchPublicAiScreeningRecordingBlobUrl(shareToken || screening.id, false)
        : await fetchAiScreeningRecordingBlobUrl(screening.id, false);
      setAudioSrc(blobUrl);
      setAudioBlobOwned(true);
      setAudioError('');
    } catch (err: any) {
      setAudioError(err?.message || 'Failed to decode WAV recording.');
    } finally {
      setAudioLoading(false);
    }
  };

  const handleTogglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !audioSrc) return;
    if (!audio.paused && isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      try {
        setAudioError('');
        if (audio.readyState === 0) {
          audio.load();
        }
        audio.playbackRate = playbackRate;
        await audio.play();
        setIsPlaying(true);
      } catch (err: any) {
        setAudioError(err?.message || 'Audio playback was blocked by the browser.');
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = next;
      setCurrentTime(next);
    }
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const handleManualSync = async () => {
    if (!screening) return;
    setSyncing(true);
    try {
      const res = await syncAiScreening(screening.id);
      setScreening(res.screening);
      messageBox.showSuccess('Synced latest Sarvam transcript, WAV recording, and AI scorecard.');
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to sync screening report.');
    } finally {
      setSyncing(false);
    }
  };

  const handleCopyShareLink = async () => {
    try {
      let targetUrl = window.location.href;
      if (!isSharedView && screening) {
        let token = screening.share_token;
        if (!token) {
          const res = await createOrGetAiScreeningShareToken(screening.id);
          token = res.share_token;
          setScreening((prev) => (prev ? { ...prev, share_token: token, share_enabled: true } : prev));
        }
        if (token) {
          targetUrl = `${window.location.origin}/ai-screening-report/${token}`;
        }
      }
      await navigator.clipboard.writeText(targetUrl);
      setCopiedLink(true);
      messageBox.showSuccess('Public read-only report link copied! Anyone with the link can view it.');
      window.setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      messageBox.showError('Could not copy report link.');
    }
  };

  const handleDownloadWav = async () => {
    if (!screening) return;
    setDownloadingWav(true);
    const tokenOrId = isSharedView ? shareToken : screening.id;
    try {
      const signed = isSharedView
        ? await getPublicAiScreeningRecordingSignedUrl(tokenOrId, true)
        : await getAiScreeningRecordingSignedUrl(tokenOrId, true);
      const a = document.createElement('a');
      a.href = signed.signedUrl;
      a.download = `${screening.candidate_name.replace(/\s+/g, '_')}_screening.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      try {
        const blobUrl = isSharedView
          ? await fetchPublicAiScreeningRecordingBlobUrl(tokenOrId, true)
          : await fetchAiScreeningRecordingBlobUrl(tokenOrId, true);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = `${screening.candidate_name.replace(/\s+/g, '_')}_screening.wav`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
      } catch (err: any) {
        messageBox.showError(err?.message || 'Failed to download WAV file.');
      }
    } finally {
      setDownloadingWav(false);
    }
  };

  const handleDownloadTranscript = () => {
    if (!screening) return;
    const lines = [
      `AI Voice Screening Transcript — ${screening.candidate_name}`,
      `Job: ${screening.job_title}${screening.company_name ? ` (${screening.company_name})` : ''}`,
      `Screening ID: ${screening.id}`,
      `Language: ${screening.detected_language || screening.language}`,
      `Scorecard: ${screening.scorecard_json ? `${screening.scorecard_json.overall_score}/10 (${screening.scorecard_json.score_band})` : 'Not Evaluated'}`,
      '------------------------------------------------------------',
      ...(screening.transcript_json || []).map((t, idx) => {
        const speakerLabel = t.speaker === 'ai' ? 'AI Screener' : screening.candidate_name;
        const ts = t.timestamp ? ` [${t.timestamp}]` : '';
        const trans =
          t.english_translation && t.english_translation !== t.original_text
            ? `\n  [English]: ${t.english_translation}`
            : '';
        return `#${idx + 1} ${speakerLabel}${ts}: ${t.original_text}${trans}`;
      }),
    ];
    const blob = new Blob([lines.join('\n\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${screening.candidate_name.replace(/\s+/g, '_')}_${screening.id}_transcript.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
  };

  const transcriptTurns = useMemo(() => screening?.transcript_json || [], [screening?.transcript_json]);

  const filteredTranscript = useMemo(() => {
    const q = transcriptSearch.trim().toLowerCase();
    return transcriptTurns.filter((turn) => {
      if (speakerFilter !== 'all' && turn.speaker !== speakerFilter) return false;
      if (!q) return true;
      return (
        String(turn.original_text || '').toLowerCase().includes(q) ||
        String(turn.english_translation || '').toLowerCase().includes(q)
      );
    });
  }, [transcriptTurns, transcriptSearch, speakerFilter]);

  const qaPairs = useMemo(
    () => screening?.extracted_answers_json?.qa_pairs || [],
    [screening?.extracted_answers_json?.qa_pairs]
  );

  const answeredCount = useMemo(() => qaPairs.filter((p) => p.answered).length, [qaPairs]);

  // Skill comparison matrix between JD required skills, Resume skills, and Spoken call skills
  const skillComparison = useMemo(() => {
    const required = screening?.context_summary?.required_skills || [];
    const resumeSkills = screening?.context_summary?.candidate_skills || [];
    const spokenSkills = screening?.extracted_answers_json?.technical_skills || [];
    const resumeLower = resumeSkills.map((s) => s.toLowerCase());
    const spokenLower = spokenSkills.map((s) => s.toLowerCase());

    const jdChecks = required.map((skill) => {
      const lower = skill.toLowerCase();
      const inResume = resumeLower.some((r) => r.includes(lower) || lower.includes(r));
      const inCall = spokenLower.some((s) => s.includes(lower) || lower.includes(s));
      return { skill, inResume, inCall };
    });

    return { required, resumeSkills, spokenSkills, jdChecks };
  }, [
    screening?.context_summary?.required_skills,
    screening?.context_summary?.candidate_skills,
    screening?.extracted_answers_json?.technical_skills,
  ]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8F9F5] dark:bg-[#0a0a0c] text-[#111215] dark:text-white flex items-center justify-center p-6">
        <div className="p-8 rounded-3xl bg-white dark:bg-white/[0.04] border border-[#E4E7DC] dark:border-white/10 shadow-xl flex flex-col items-center gap-4 max-w-sm text-center">
          <div className="size-11 border-4 border-[#111215] dark:border-white/20 border-t-[#D4F82C] rounded-full animate-spin" />
          <div>
            <h1 className="text-base font-extrabold text-[#111215] dark:text-white">
              Loading AI Screening Report
            </h1>
            <p className="text-xs text-[#575A51] dark:text-gray-300 mt-1">
              Gathering resume context, call transcript, WAV audio, and 10-point scorecard...
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !screening) {
    return (
      <div className="min-h-screen bg-[#F8F9F5] dark:bg-[#0a0a0c] text-[#111215] dark:text-white flex items-center justify-center p-6">
        <div className="w-full max-w-md p-8 bg-white dark:bg-white/[0.04] border border-[#E4E7DC] dark:border-white/10 rounded-3xl shadow-xl text-center space-y-4">
          <div className="size-14 rounded-2xl bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto border border-rose-200 dark:border-rose-500/25">
            <XCircle size={30} />
          </div>
          <h1 className="text-xl font-black text-[#111215] dark:text-white">
            AI Screening Report Unavailable
          </h1>
          <p className="text-sm text-[#575A51] dark:text-gray-300">
            {error || 'We could not find this AI Voice Screening record.'}
          </p>
          {!isSharedView && (
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => navigate('/recruiter/ai-screening')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#111215] dark:bg-white text-white dark:text-[#111215] font-bold text-sm cursor-pointer"
              >
                <ArrowLeft size={15} />
                <span>AI Screening Dashboard</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const candInitials =
    screening.candidate_name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || 'C';

  const statusMeta = getCallStatusPresentation(screening.call_status);
  const extracted = screening.extracted_answers_json;
  const structured = screening.structured_summary_json;
  const scorecard = screening.scorecard_json;
  const resolvedCallLanguage = (() => {
    const usable = (val?: string | null) => {
      const s = String(val || '').trim();
      return s && !['unknown', 'auto', 'n/a', 'null', 'undefined'].includes(s.toLowerCase()) ? s : '';
    };
    const turnLang = transcriptTurns.find((t) => usable(t.language))?.language;
    return (
      usable(screening.detected_language) ||
      usable(extracted?.preferred_language) ||
      usable(turnLang) ||
      usable(screening.language) ||
      'Multilingual (Auto)'
    );
  })();
  const candidateTurnsCount = transcriptTurns.filter((t) => t.speaker === 'candidate').length;
  const aiTurnsCount = transcriptTurns.filter((t) => t.speaker === 'ai').length;
  const showEnglishTranslations =
    screening.language !== 'English' ||
    transcriptTurns.some((t) => t.english_translation && t.english_translation !== t.original_text);

  const rawResumeUrl = String(screening.candidate_resume_url || '').trim();
  const hasViewableResumeUrl = Boolean(rawResumeUrl && !rawResumeUrl.startsWith('data:text/plain'));
  const hasResumeText = Boolean(screening.candidate_resume_text?.trim());
  const resumeProfile = screening.candidate_profile_snapshot;
  const hasResumeData = Boolean(
    hasViewableResumeUrl ||
      hasResumeText ||
      resumeProfile ||
      screening.context_summary
  );
  const resumeIsDocx = isDocxFile(rawResumeUrl, screening.candidate_resume_file_name);
  const viewableResumeUrl = getResumeViewUrl(rawResumeUrl, screening.candidate_resume_file_name);

  return (
    <div className="min-h-screen bg-[#F8F9F5] dark:bg-[#0a0a0c] text-[#111215] dark:text-white antialiased selection:bg-[#D4F82C] selection:text-[#111215] transition-colors">
      <style>{`
        @media print {
          @page { margin: 12mm 14mm; size: A4 portrait; }
          body, html {
            background: #ffffff !important;
            color: #000000 !important;
            font-size: 10.5pt !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .print\\:hidden { display: none !important; }
          .print\\:flex { display: flex !important; }
          section, article { break-inside: avoid !important; page-break-inside: avoid !important; }
        }
      `}</style>

      {/* Top Sticky Utility Navbar */}
      <header className="sticky top-0 z-30 bg-[#F8F9F5]/92 dark:bg-[#0a0a0c]/92 backdrop-blur-xl border-b border-[#E4E7DC] dark:border-white/10 px-4 sm:px-8 lg:px-10 py-3 print:hidden">
        <div
          className={`mx-auto flex flex-wrap items-center justify-between gap-3 ${
            isCompareMode && hasResumeData ? 'max-w-[1680px]' : 'max-w-7xl'
          }`}
        >
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            {!isSharedView && (
              <Link
                to="/recruiter/ai-screening"
                aria-label="Back to AI Voice Screening dashboard"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-[#383A33] dark:text-gray-200 bg-white dark:bg-white/5 hover:bg-[#F0F2EB] dark:hover:bg-white/10 border border-[#E4E7DC] dark:border-white/10 transition-colors shrink-0"
              >
                <ArrowLeft size={15} />
                <span className="hidden sm:inline">All Screenings</span>
              </Link>
            )}

            <HireXLogo
              size="md"
              variant="full"
              withLink
              to={isSharedView ? '/' : '/recruiter/ai-screening'}
              isDark={isDark}
            />

            <span className="hidden md:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-mono font-black uppercase tracking-wider text-[#111215] bg-[#D4F82C] border border-[#b6d91a]">
              <Sparkles size={11} /> {isSharedView ? 'Shared AI Screening Report' : 'AI Voice Screening Report'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <DayNightToggle />

            {!isSharedView && canRescheduleScreeningCall(screening) && (
              <button
                type="button"
                onClick={() => setRescheduleOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#111215] bg-[#D4F82C] text-[#111215] hover:brightness-95 text-xs font-black cursor-pointer transition-all"
              >
                <CalendarClock size={13} />
                <span>{screening.call_status === 'scheduled' ? 'Reschedule / Dial' : 'Reschedule Call'}</span>
              </button>
            )}

            {!isSharedView && (
              <button
                type="button"
                onClick={handleManualSync}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-xs font-bold disabled:opacity-50 cursor-pointer transition-colors"
              >
                <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} />
                <span className="hidden sm:inline">{syncing ? 'Syncing...' : 'Sync Report'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => window.print()}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E4E7DC] dark:border-white/10 bg-white dark:bg-white/5 text-[#111215] dark:text-white hover:bg-[#F0F2EB] dark:hover:bg-white/10 text-xs font-bold cursor-pointer transition-colors"
            >
              <Printer size={13} />
              <span>Print / PDF</span>
            </button>

            <button
              type="button"
              onClick={handleCopyShareLink}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#111215] dark:bg-white text-[#D4F82C] dark:text-[#111215] font-extrabold text-xs hover:opacity-90 cursor-pointer transition-opacity"
            >
              {copiedLink ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedLink ? 'Share Link Copied' : isSharedView ? 'Copy Link' : 'Copy Share Link'}</span>
            </button>
          </div>
        </div>
      </header>

      <main
        className={`mx-auto px-4 sm:px-8 lg:px-10 py-6 sm:py-8 transition-all duration-300 ${
          isCompareMode && hasResumeData
            ? 'max-w-[1680px] flex flex-col xl:flex-row gap-6 items-start'
            : 'max-w-7xl space-y-6'
        }`}
      >
        <div
          className={`space-y-6 w-full min-w-0 ${
            isCompareMode && hasResumeData ? 'xl:w-1/2 xl:flex-1' : ''
          }`}
        >
        {/* Print Letterhead */}
        <div className="hidden print:flex items-center justify-between border-b-2 border-black pb-3">
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-neutral-600">
              InterviewXpert · AI Phone Screening Assessment
            </p>
            <p className="text-lg font-black text-black">
              {screening.candidate_name} — {screening.job_title}
            </p>
          </div>
          <div className="text-right text-xs font-mono text-neutral-700">
            <p>ID: {screening.id}</p>
            <p>
              Score:{' '}
              {scorecard && scorecard.score_band !== 'Not Evaluated'
                ? `${scorecard.overall_score.toFixed(1)} / 10 (${scorecard.score_band})`
                : 'Not Evaluated'}
            </p>
          </div>
        </div>

        {/* 1. HERO CANDIDATE & OVERALL /10 SCORECARD CARD */}
        <section className="relative overflow-hidden rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-8 shadow-[0_20px_50px_rgba(0,0,0,0.03)] space-y-6">
          <div className="absolute -top-28 -right-28 w-72 h-72 rounded-full bg-[#D4F82C]/25 dark:bg-[#D4F82C]/10 blur-3xl pointer-events-none print:hidden" />

          {/* Classification & Call Status Strip */}
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E4E7DC] dark:border-white/10">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-black uppercase tracking-wider text-[#575A51] dark:text-gray-300">
                AI Phone Screening Dossier
              </span>
              <span className="text-[#9CA095]" aria-hidden="true">•</span>
              <span className="font-mono font-semibold px-2.5 py-0.5 rounded-lg bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#383A33] dark:text-gray-200">
                {screening.id}
              </span>
              {!isSharedView && screening.sarvam_interaction_id && (
                <span className="font-mono text-[11px] px-2.5 py-0.5 rounded-lg bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#575A51] dark:text-gray-300">
                  Sarvam Call: {screening.sarvam_interaction_id}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {screening.call_direction === 'inbound' && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border border-sky-300 dark:border-sky-500/35 bg-sky-50 dark:bg-sky-500/15 text-sky-900 dark:text-sky-200">
                  <PhoneIncoming size={13} />
                  <span>Inbound Call</span>
                </span>
              )}

              {screening.is_new_caller && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border border-amber-300 dark:border-amber-500/35 bg-amber-50 dark:bg-amber-500/15 text-amber-900 dark:text-amber-200">
                  <UserPlus size={13} />
                  <span>New Caller Intake</span>
                </span>
              )}

              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${statusMeta.classes}`}
              >
                {statusMeta.icon}
                <span>{statusMeta.label}</span>
              </span>

              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-[#E4E7DC] dark:border-white/15 bg-[#F8F9F5] dark:bg-white/5 text-[#383A33] dark:text-gray-200">
                <Languages size={13} />
                <span>{resolvedCallLanguage}</span>
              </span>

              {screening.call_status === 'scheduled' && (screening.scheduled_for || screening.scheduled_for_ms) && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border border-sky-300 dark:border-sky-500/30 bg-sky-50 dark:bg-sky-500/15 text-sky-900 dark:text-sky-200">
                  <CalendarClock size={13} />
                  <span>For {formatScheduledCallDateTime(screening.scheduled_for || screening.scheduled_for_ms)}</span>
                </span>
              )}

              {!isSharedView && screening.rescheduled_to_id && (
                <Link
                  to={`/recruiter/ai-screening/${screening.rescheduled_to_id}`}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border border-emerald-300 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-200 hover:underline"
                >
                  <RefreshCw size={12} />
                  <span>View Rescheduled Call →</span>
                </Link>
              )}
            </div>
          </div>

          {!isSharedView && canRescheduleScreeningCall(screening) && (
            <div className="relative z-10 rounded-2xl border border-amber-300 dark:border-amber-500/30 bg-amber-50/90 dark:bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
              <div className="space-y-1 text-xs">
                <div className="font-black text-[#111215] dark:text-amber-200 flex items-center gap-1.5">
                  <CalendarClock size={15} className="text-amber-700 dark:text-amber-300" />
                  <span>
                    {screening.call_status === 'scheduled'
                      ? `Scheduled Retry for ${formatScheduledCallDateTime(
                          screening.scheduled_for || screening.scheduled_for_ms
                        )}`
                      : screening.callback_requested || screening.callback_time_text
                        ? `Candidate Suggested Callback${
                            screening.callback_suggested_ms
                              ? ` for ${formatScheduledCallDateTime(screening.callback_suggested_ms)}`
                              : ''
                          }`
                        : `Call ended as "${statusMeta.label}" — Reschedule for Later or Dial Right Now`}
                  </span>
                </div>
                {screening.callback_time_text && (
                  <p className="text-violet-900 dark:text-violet-200 font-semibold">
                    Candidate said: “{screening.callback_time_text}”
                  </p>
                )}
                <p className="text-[#575A51] dark:text-amber-100/80">
                  {cleanFailureReasonLabel(screening.failure_reason)
                    ? `${cleanFailureReasonLabel(screening.failure_reason)} · `
                    : ''}
                  You can schedule a recall at their preferred time or dial immediately without cooldown.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {screening.callback_suggested_ms &&
                  screening.callback_suggested_ms > Date.now() + 60_000 &&
                  !screening.rescheduled_to_id && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const targetMs = screening.callback_suggested_ms!;
                          const res = await rescheduleAiScreeningCall(screening.id, {
                            mode: 'schedule',
                            scheduledAtIso: new Date(targetMs).toISOString(),
                            note: screening.callback_time_text
                              ? `Candidate suggested: ${screening.callback_time_text}`
                              : '',
                            notifyWhatsApp: true,
                            phone: screening.candidate_phone,
                          });
                          messageBox.showSuccess(
                            `Recall scheduled for ${formatScheduledCallDateTime(targetMs)}.`
                          );
                          setScreening((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  rescheduled_to_id: res.screening.id,
                                  rescheduled_for: res.screening.scheduled_for || null,
                                  rescheduled_for_ms: res.screening.scheduled_for_ms || null,
                                }
                              : prev
                          );
                        } catch (err: any) {
                          messageBox.showError(err?.message || 'Unable to schedule recall.');
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-black cursor-pointer"
                    >
                      <Clock size={13} />
                      <span>Recall @ {formatScheduledCallDateTime(screening.callback_suggested_ms)}</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setRescheduleOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-black hover:brightness-95 cursor-pointer"
                >
                  <CalendarClock size={13} />
                  <span>
                    {screening.call_status === 'scheduled'
                      ? 'Dial Now / Change Time'
                      : screening.callback_requested
                        ? 'Recall / Pick Time'
                        : 'Reschedule Call'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Top Row: Candidate Info & Actions + Overall Score Ring */}
          <div className="relative z-10 grid grid-cols-1 md:grid-cols-12 gap-6 items-stretch">
            <div className="md:col-span-8 flex flex-col justify-between gap-4 min-w-0">
              <div className="flex items-start gap-4">
                <div className="size-16 sm:size-20 rounded-2xl bg-[#D4F82C] text-[#111215] border-2 border-[#111215] flex items-center justify-center font-black text-2xl sm:text-3xl font-mono shrink-0">
                  {candInitials}
                </div>

                <div className="min-w-0 flex-1 space-y-2.5">
                  <div>
                    <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-[#111215] dark:text-white break-words">
                      {screening.candidate_name}
                    </h1>

                    <p className="text-sm sm:text-base font-bold text-[#383A33] dark:text-gray-200 flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
                      <span className="inline-flex items-center gap-1.5">
                        <Briefcase size={15} className="text-emerald-700 dark:text-emerald-400 shrink-0" />
                        <span>{screening.job_title}</span>
                      </span>
                      {screening.company_name && (
                        <span className="inline-flex items-center gap-1.5 text-[#575A51] dark:text-gray-300 font-semibold">
                          <Building2 size={14} className="shrink-0" />
                          <span>{screening.company_name}</span>
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#383A33] dark:text-gray-200">
                    {screening.candidate_email && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 font-medium">
                        <Mail size={12} className="shrink-0" />
                        <span className="truncate max-w-[230px]">{screening.candidate_email}</span>
                      </span>
                    )}
                    {screening.candidate_phone && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 font-mono font-semibold whitespace-nowrap">
                        <Phone size={12} className="shrink-0" /> {screening.candidate_phone}
                      </span>
                    )}
                    {(extracted?.current_location ||
                      formatProfileFieldText(resumeProfile?.current_city) ||
                      screening.context_summary?.job_location) && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 font-semibold">
                        <MapPin size={12} className="shrink-0" />{' '}
                        <span>
                          {formatProfileFieldText(
                            extracted?.current_location ||
                              resumeProfile?.current_city ||
                              screening.context_summary?.job_location
                          )}
                        </span>
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border font-semibold whitespace-nowrap ${
                        screening.consent_status === 'declined' ||
                        screening.consent_status === 'revoked'
                          ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/25 text-rose-900 dark:text-rose-300'
                          : 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/25 text-emerald-900 dark:text-emerald-300'
                      }`}
                    >
                      <ShieldCheck size={12} className="shrink-0" /> Consent:{' '}
                      {screening.consent_status === 'granted'
                        ? 'Granted'
                        : screening.consent_status === 'declined' ||
                            screening.consent_status === 'revoked'
                          ? 'Declined'
                          : 'Verbal (On Call)'}
                    </span>
                  </div>

                  {hasResumeData && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 print:hidden">
                      <button
                        type="button"
                        onClick={() => setIsResumeModalOpen(true)}
                        title="View Resume Document"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-xs font-extrabold cursor-pointer transition-colors whitespace-nowrap"
                      >
                        <FileText size={13} className="shrink-0" />
                        <span>
                          {hasViewableResumeUrl
                            ? `View Resume ${resumeIsDocx ? '(Word)' : '(PDF)'}`
                            : 'View Resume Text'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsCompareMode((v) => !v)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all border cursor-pointer shadow-xs whitespace-nowrap ${
                          isCompareMode
                            ? 'bg-[#111215] text-[#D4F82C] border-[#111215] dark:bg-[#D4F82C] dark:text-[#111215] dark:border-[#D4F82C]'
                            : 'bg-white hover:bg-[#F0F2EB] text-[#111215] border-[#E4E7DC] dark:bg-white/[0.04] dark:hover:bg-white/[0.08] dark:text-white dark:border-white/10'
                        }`}
                      >
                        <FileText size={13} className="shrink-0" />
                        <span>{isCompareMode ? 'Exit Compare' : 'Compare Resume'}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="md:col-span-4">
              <OverallScoreRing scorecard={scorecard} callStatus={screening.call_status} />
            </div>
          </div>

          {/* Bottom Full-Width 4 Telemetry Metrics Strip (2x2 in Compare Mode, 4-col in Full View) */}
          <div
            className={`relative z-10 grid gap-3 pt-4 border-t border-[#E4E7DC] dark:border-white/10 ${
              isCompareMode && hasResumeData ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'
            }`}
          >
            <div className="p-3.5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                Call Duration
              </div>
              <div className="text-lg font-black text-[#111215] dark:text-white mt-0.5 flex items-center gap-1.5">
                <Clock size={15} className="text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span className="tabular-nums">{formatDuration(screening.call_duration)}</span>
              </div>
              <div className="text-[11px] text-[#575A51] dark:text-gray-400 mt-0.5 truncate">
                {formatDateTime(screening.call_started_at || screening.created_at_ms || screening.created_at)}
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                Questions Answered
              </div>
              <div className="text-lg font-black text-[#111215] dark:text-white mt-0.5 flex items-center gap-1.5">
                <Target size={15} className="text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span className="tabular-nums">
                  {answeredCount} / {Math.max(qaPairs.length, screening.questions_json?.length || 0)}
                </span>
              </div>
              <div className="text-[11px] text-[#575A51] dark:text-gray-400 mt-0.5">
                Personalized AI prompts
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                Dialogue Turns
              </div>
              <div className="text-lg font-black text-[#111215] dark:text-white mt-0.5 flex items-center gap-1.5">
                <MessageSquare size={15} className="text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span className="tabular-nums">{transcriptTurns.length}</span>
              </div>
              <div className="text-[11px] text-[#575A51] dark:text-gray-400 mt-0.5">
                {candidateTurnsCount} candidate · {aiTurnsCount} AI
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                Call Language
              </div>
              <div className="text-lg font-black text-[#111215] dark:text-white mt-0.5 flex items-center gap-1.5 min-w-0">
                <Languages size={15} className="text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span className="truncate">{resolvedCallLanguage}</span>
              </div>
              <div className="text-[11px] text-[#575A51] dark:text-gray-400 mt-0.5">
                Verified AI Voice Screen
              </div>
            </div>
          </div>
        </section>

        {(screening.call_direction === 'inbound' ||
          screening.intake_details_json ||
          extracted?.desired_job_role ||
          extracted?.current_salary ||
          extracted?.current_work_summary) && (
          <section
            aria-labelledby="inbound-intake-heading"
            className="rounded-3xl bg-white dark:bg-[#111114] border border-sky-200 dark:border-sky-500/25 p-5 sm:p-7 space-y-5 shadow-[0_12px_30px_rgba(0,0,0,0.02)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2
                  id="inbound-intake-heading"
                  className="text-lg sm:text-xl font-black text-[#111215] dark:text-white flex items-center gap-2"
                >
                  <PhoneIncoming size={20} className="text-sky-600 dark:text-sky-400" />
                  <span>
                    {screening.is_new_caller
                      ? 'New Caller Inbound Intake Profile'
                      : 'Inbound Call Screening Profile'}
                  </span>
                </h2>
                <p className="text-xs sm:text-sm text-[#575A51] dark:text-gray-300 mt-1">
                  Structured caller intake captured automatically during the inbound conversation on the Sarvam Samvaad line.
                </p>
              </div>
              {screening.bot_contact_identifier && (
                <span className="text-[11px] font-mono px-3 py-1 rounded-full bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/25 text-sky-900 dark:text-sky-200">
                  Line: {screening.bot_contact_identifier}
                </span>
              )}
            </div>

            {(() => {
              const intake = screening.intake_details_json;
              const intakeItems: Array<[string, string, boolean?]> = [
                [
                  'Caller Name',
                  formatProfileFieldText(
                    intake?.caller_name || extracted?.candidate_name || screening.candidate_name
                  ),
                ],
                [
                  'Desired Job / Role',
                  formatProfileFieldText(
                    intake?.desired_job_role || extracted?.desired_job_role || screening.job_title
                  ),
                ],
                [
                  'Total Experience',
                  formatProfileFieldText(intake?.total_experience || extracted?.total_experience),
                ],
                [
                  'Current Company',
                  formatProfileFieldText(intake?.current_company || extracted?.current_company),
                ],
                [
                  'Location',
                  formatProfileFieldText(intake?.current_location || extracted?.current_location),
                ],
                [
                  'Current Salary',
                  formatProfileFieldText(intake?.current_salary || extracted?.current_salary),
                ],
                [
                  'Expected Salary',
                  formatProfileFieldText(
                    intake?.expected_salary ||
                      extracted?.expected_salary ||
                      extracted?.salary_expectation
                  ),
                ],
                [
                  'Notice / Availability',
                  formatProfileFieldText(intake?.notice_period || extracted?.notice_period),
                ],
                [
                  'What They Do at Current Company',
                  formatProfileFieldText(
                    intake?.current_work_summary || extracted?.current_work_summary
                  ),
                  true,
                ],
              ];
              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  {intakeItems.map(([label, val, wide]) => (
                    <div
                      key={label}
                      className={`p-3.5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 ${
                        wide ? 'sm:col-span-2 lg:col-span-4' : ''
                      }`}
                    >
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                        {label}
                      </div>
                      <div
                        className={`mt-1 break-words ${
                          val
                            ? 'font-bold text-[#111215] dark:text-white'
                            : 'font-medium text-[#575A51]/70 dark:text-gray-500 italic'
                        }`}
                      >
                        {val || 'Not captured yet'}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>
        )}

        {/* 2. 10-POINT GROUNDED SCORECARD BREAKDOWN */}
        <section
          aria-labelledby="scorecard-heading"
          className="rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-7 space-y-5 shadow-[0_12px_30px_rgba(0,0,0,0.02)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2
                id="scorecard-heading"
                className="text-lg sm:text-xl font-black text-[#111215] dark:text-white flex items-center gap-2"
              >
                <Award size={20} className="text-emerald-700 dark:text-emerald-400" />
                <span>10-Point Grounded Evaluation Scorecard</span>
              </h2>
              <p className="text-xs sm:text-sm text-[#575A51] dark:text-gray-300 mt-1">
                Weighted score combining resume profile, screening Q&A depth, job requirement alignment, clarity, and logistics readiness.
              </p>
            </div>
            {scorecard?.evaluated_at && scorecard.score_band !== 'Not Evaluated' && (
              <span className="text-[11px] font-mono px-3 py-1 rounded-full bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#575A51] dark:text-gray-300">
                Scored {formatDateTime(scorecard.evaluated_at)}
              </span>
            )}
          </div>

          {scorecard && scorecard.dimensions && scorecard.dimensions.length > 0 ? (
            <div
              className={`grid gap-4 ${
                isCompareMode && hasResumeData
                  ? 'grid-cols-1 sm:grid-cols-2'
                  : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
              }`}
            >
              {scorecard.dimensions.map((dimension) => (
                <DimensionScoreCard key={dimension.key} dimension={dimension} />
              ))}
            </div>
          ) : (
            <div className="p-5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-bold text-[#111215] dark:text-white">
                  Scorecard Not Evaluated
                </p>
                <p className="text-xs text-[#575A51] dark:text-gray-300">
                  Scores are never fabricated when a call has not connected or recorded candidate dialogue yet. Click Sync Report once the call concludes.
                </p>
              </div>
              <button
                type="button"
                onClick={handleManualSync}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#111215] dark:bg-white text-white dark:text-[#111215] text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} />
                <span>Re-evaluate & Sync</span>
              </button>
            </div>
          )}
        </section>

        {/* 3. AI SUMMARY & RESUME VS JD ALIGNMENT MATRIX */}
        <div
          className={`grid gap-6 ${
            isCompareMode && hasResumeData ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-12'
          }`}
        >
          {/* AI Executive Summary */}
          <section
            aria-labelledby="ai-brief-heading"
            className={`${
              isCompareMode && hasResumeData ? '' : 'lg:col-span-7'
            } rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-7 space-y-5 shadow-[0_12px_30px_rgba(0,0,0,0.02)]`}
          >
            <h2
              id="ai-brief-heading"
              className="text-lg font-black text-[#111215] dark:text-white flex items-center gap-2"
            >
              <Sparkles size={19} className="text-emerald-700 dark:text-emerald-400" />
              <span>AI Screening Summary & Insights</span>
            </h2>

            <div className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
              <p className="text-sm leading-relaxed text-[#111215] dark:text-gray-100">
                {screening.screening_summary || 'Screening narrative summary will appear once call evaluation completes.'}
              </p>
            </div>

            {structured && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {structured.candidate_experience_summary && (
                  <div className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 space-y-1">
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                      Experience Profile
                    </h3>
                    <p className="text-xs sm:text-sm text-[#111215] dark:text-gray-200 leading-relaxed">
                      {structured.candidate_experience_summary}
                    </p>
                  </div>
                )}

                {structured.jd_relevance && (
                  <div className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 space-y-1">
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                      JD Relevance
                    </h3>
                    <p className="text-xs sm:text-sm text-[#111215] dark:text-gray-200 leading-relaxed">
                      {structured.jd_relevance}
                    </p>
                  </div>
                )}

                {structured.relevant_technical_experience && (
                  <div className="sm:col-span-2 p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 space-y-1">
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                      Verified Technical Experience
                    </h3>
                    <p className="text-xs sm:text-sm text-[#111215] dark:text-gray-200 leading-relaxed">
                      {structured.relevant_technical_experience}
                    </p>
                  </div>
                )}
              </div>
            )}

            {structured &&
              ((structured.missing_information?.length || 0) > 0 ||
                (structured.potential_follow_up_questions?.length || 0) > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {structured.missing_information?.length > 0 && (
                    <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25 space-y-2">
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                        <AlertTriangle size={13} /> Missing / Unverified Info
                      </h3>
                      <ul className="space-y-1 text-xs text-amber-950 dark:text-amber-200 list-disc pl-4">
                        {structured.missing_information.map((gap, idx) => (
                          <li key={`gap-${idx}`}>{gap}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {structured.potential_follow_up_questions?.length > 0 && (
                    <div className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 space-y-2">
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#383A33] dark:text-gray-300 flex items-center gap-1.5">
                        <HelpCircle size={13} /> Suggested Round-2 Questions
                      </h3>
                      <ul className="space-y-1 text-xs text-[#111215] dark:text-gray-200 list-decimal pl-4">
                        {structured.potential_follow_up_questions.map((fq, idx) => (
                          <li key={`fq-${idx}`}>{fq}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
          </section>

          {/* Resume vs. JD Skill Cross-Check */}
          <section
            aria-labelledby="resume-jd-heading"
            className={`${
              isCompareMode && hasResumeData ? '' : 'lg:col-span-5'
            } rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-7 space-y-4 shadow-[0_12px_30px_rgba(0,0,0,0.02)]`}
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                id="resume-jd-heading"
                className="text-lg font-black text-[#111215] dark:text-white flex items-center gap-2"
              >
                <FileText size={19} className="text-emerald-700 dark:text-emerald-400" />
                <span>Resume & JD Context</span>
              </h2>
              {screening.context_summary?.resume_analysis_status && (
                <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/25">
                  Resume: {screening.context_summary.resume_analysis_status}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
                <div className="text-[#575A51] dark:text-gray-400 font-semibold">Current Role</div>
                <div className="font-bold text-[#111215] dark:text-white mt-0.5">
                  {screening.context_summary?.current_role || '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
                <div className="text-[#575A51] dark:text-gray-400 font-semibold">Resume Exp</div>
                <div className="font-bold text-[#111215] dark:text-white mt-0.5">
                  {screening.context_summary?.total_experience_years != null
                    ? `${screening.context_summary.total_experience_years} yrs`
                    : extracted?.total_experience || '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
                <div className="text-[#575A51] dark:text-gray-400 font-semibold">Target Exp</div>
                <div className="font-bold text-[#111215] dark:text-white mt-0.5">
                  {screening.context_summary?.required_experience || 'As per JD'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10">
                <div className="text-[#575A51] dark:text-gray-400 font-semibold">Job Location</div>
                <div className="font-bold text-[#111215] dark:text-white mt-0.5">
                  {screening.context_summary?.job_location || '—'}
                </div>
              </div>
            </div>

            {skillComparison.jdChecks.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                  Required JD Skills vs. Verification
                </h3>
                <div className="space-y-1.5">
                  {skillComparison.jdChecks.map((row) => (
                    <div
                      key={row.skill}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 text-xs"
                    >
                      <span className="font-bold text-[#111215] dark:text-white">{row.skill}</span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-md font-semibold border ${
                            row.inResume
                              ? 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/25'
                              : 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-white/5 dark:text-gray-400 dark:border-white/10'
                          }`}
                        >
                          {row.inResume ? 'In Resume' : 'Not in Resume'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md font-semibold border ${
                            row.inCall
                              ? 'bg-[#D4F82C]/55 text-[#111215] border-[#a8ca12] dark:bg-[#D4F82C]/20 dark:text-[#D4F82C] dark:border-[#D4F82C]/35'
                              : 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-white/5 dark:text-gray-400 dark:border-white/10'
                          }`}
                        >
                          {row.inCall ? 'Discussed' : 'Not Verified'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {skillComparison.resumeSkills.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                  Resume Skills Snapshot
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {skillComparison.resumeSkills.slice(0, 14).map((s) => (
                    <span
                      key={s}
                      className="px-2.5 py-1 rounded-lg bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-xs font-medium text-[#111215] dark:text-gray-200"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {(screening.context_summary?.candidate_projects?.length || 0) > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                  Resume Projects Grounding Call Questions
                </h3>
                <ul className="space-y-1 text-xs text-[#383A33] dark:text-gray-200 list-disc pl-4">
                  {screening.context_summary!.candidate_projects!.slice(0, 4).map((proj, idx) => (
                    <li key={`proj-${idx}`}>{proj}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>

        {/* 4. PRIVATE S3 CALL RECORDING PLAYER */}
        <section
          aria-labelledby="recording-heading"
          className="rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-7 space-y-4 shadow-[0_12px_30px_rgba(0,0,0,0.02)] print:hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2
                id="recording-heading"
                className="text-lg font-black text-[#111215] dark:text-white flex items-center gap-2"
              >
                <Volume2 size={19} className="text-emerald-700 dark:text-emerald-400" />
                <span>Call Audio Recording</span>
              </h2>
              <p className="text-xs text-[#575A51] dark:text-gray-300 mt-0.5">
                Stored encrypted in private S3 storage with short-lived pre-signed streaming.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {screening.recording_channels ? (
                <span className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#383A33] dark:text-gray-200">
                  {screening.recording_channels}-Ch WAV
                </span>
              ) : null}
              {screening.recording_size_bytes ? (
                <span className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#383A33] dark:text-gray-200">
                  {formatBytes(screening.recording_size_bytes)}
                </span>
              ) : null}
              {screening.recording_retention_until && (
                <span className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10 text-[#575A51] dark:text-gray-300">
                  Retain until {formatDateTime(screening.recording_retention_until)}
                </span>
              )}
            </div>
          </div>

          {screening.recording_status === 'available' && screening.has_recording ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 space-y-4">
              {audioSrc && (
                <audio
                  ref={audioRef}
                  src={audioSrc}
                  preload="metadata"
                  onError={handleAudioElementError}
                  onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime || 0)}
                  onLoadedMetadata={() => {
                    if (audioRef.current) {
                      audioRef.current.playbackRate = playbackRate;
                      if (Number.isFinite(audioRef.current.duration)) {
                        setDuration(audioRef.current.duration);
                      }
                    }
                  }}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                />
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  disabled={!audioSrc || (audioLoading && !audioSrc)}
                  aria-label={isPlaying ? 'Pause call recording' : 'Play call recording'}
                  className="size-11 rounded-full bg-[#111215] dark:bg-[#D4F82C] text-white dark:text-[#111215] flex items-center justify-center shadow hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-opacity"
                >
                  {audioLoading && !audioSrc ? (
                    <Loader2 size={18} className="animate-spin" />
                  ) : isPlaying ? (
                    <Pause size={18} />
                  ) : (
                    <Play size={18} className="ml-0.5" />
                  )}
                </button>

                <div className="flex-1 min-w-[200px] space-y-1">
                  <label htmlFor={scrubberId} className="sr-only">
                    Audio playback timeline scrubber
                  </label>
                  <input
                    id={scrubberId}
                    type="range"
                    min={0}
                    max={Math.max(duration || 1, 1)}
                    step={0.1}
                    value={Math.min(currentTime, Math.max(duration || 1, 1))}
                    onChange={handleSeek}
                    disabled={!audioSrc}
                    style={{ accentColor: isDark ? '#D4F82C' : '#059669' }}
                    className="w-full h-2 cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono text-[#575A51] dark:text-gray-300">
                    <span>{formatDuration(currentTime)}</span>
                    <span>{formatDuration(duration)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1 bg-white dark:bg-white/5 p-1 rounded-xl border border-[#E4E7DC] dark:border-white/10">
                  {[1, 1.25, 1.5, 2].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => handleSpeedChange(rate)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        playbackRate === rate
                          ? 'bg-[#111215] dark:bg-[#D4F82C] text-white dark:text-[#111215]'
                          : 'text-[#575A51] dark:text-gray-300 hover:bg-[#F8F9F5] dark:hover:bg-white/10'
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              </div>

              {audioError && (
                <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">{audioError}</p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E4E7DC] dark:border-white/10">
                <span className="text-xs text-[#575A51] dark:text-gray-400">
                  {audioLoading ? 'Preparing encrypted WAV stream...' : 'Dual-channel candidate & AI voice capture ready'}
                </span>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadWav}
                    disabled={downloadingWav}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white dark:bg-white/10 border border-[#E4E7DC] dark:border-white/15 text-xs font-bold text-[#111215] dark:text-white hover:bg-[#F0F2EB] dark:hover:bg-white/15 cursor-pointer disabled:opacity-50"
                  >
                    <Download size={13} />
                    <span>{downloadingWav ? 'Downloading...' : 'Download WAV'}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 flex items-center justify-between gap-3 text-xs text-[#575A51] dark:text-gray-300">
              <span>
                Recording status: <strong className="uppercase">{screening.recording_status}</strong>
                {screening.recording_error ? ` — ${screening.recording_error}` : ''}
              </span>
              {screening.recording_status === 'processing' && (
                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={syncing}
                  className="px-3 py-1.5 rounded-lg bg-[#111215] dark:bg-white text-white dark:text-[#111215] font-bold cursor-pointer"
                >
                  Fetch Recording
                </button>
              )}
            </div>
          )}
        </section>

        {/* 5. QUESTION-BY-QUESTION Q&A + VERIFIED FACTS */}
        <section
          aria-labelledby="qa-heading"
          className="rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-7 space-y-5 shadow-[0_12px_30px_rgba(0,0,0,0.02)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="qa-heading"
              className="text-lg font-black text-[#111215] dark:text-white flex items-center gap-2"
            >
              <Layers size={19} className="text-emerald-700 dark:text-emerald-400" />
              <span>Question-by-Question Q&A & Extracted Facts</span>
            </h2>
            <span className="text-xs font-bold text-[#575A51] dark:text-gray-300">
              {answeredCount} of {Math.max(qaPairs.length, screening.questions_json?.length || 0)} answered
            </span>
          </div>

          {extracted && (
            <div
              className={`grid gap-3 text-xs ${
                isCompareMode && hasResumeData
                  ? 'grid-cols-2 sm:grid-cols-2'
                  : 'grid-cols-2 sm:grid-cols-4'
              }`}
            >
              {[
                ['Caller Name', formatProfileFieldText(extracted.candidate_name)],
                ['Desired Job / Role', formatProfileFieldText(extracted.desired_job_role)],
                ['Total Experience', formatProfileFieldText(extracted.total_experience)],
                ['Current Company', formatProfileFieldText(extracted.current_company)],
                ['Current Work / Role', formatProfileFieldText(extracted.current_work_summary)],
                ['Current Location', formatProfileFieldText(extracted.current_location)],
                ['Current Salary', formatProfileFieldText(extracted.current_salary)],
                [
                  'Expected Salary',
                  formatProfileFieldText(extracted.expected_salary || extracted.salary_expectation),
                ],
                ['Notice Period', formatProfileFieldText(extracted.notice_period)],
                ['Relevant Experience', formatProfileFieldText(extracted.relevant_experience)],
                ['Job Interest', formatProfileFieldText(extracted.job_interest)],
                ['Joining Availability', formatProfileFieldText(extracted.joining_availability)],
              ]
                .filter(([label, val]) => Boolean(val) || ![
                  'Caller Name',
                  'Desired Job / Role',
                  'Current Work / Role',
                  'Current Salary',
                ].includes(label as string) || screening.call_direction === 'inbound')
                .map(([label, val]) => (
                <div
                  key={label}
                  className="p-3 rounded-xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10"
                >
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400">
                    {label}
                  </div>
                  <div className="font-bold text-[#111215] dark:text-white mt-0.5 break-words">
                    {val || 'Not stated'}
                  </div>
                </div>
              ))}
            </div>
          )}

          {qaPairs.length > 0 ? (
            <div
              className={`grid gap-3.5 ${
                isCompareMode && hasResumeData ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'
              }`}
            >
              {qaPairs.map((pair, idx) => {
                const matchedPrompt = screening.questions_json?.[idx];
                return (
                  <article
                    key={`qa-${idx}`}
                    className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[11px] font-mono font-bold text-[#575A51] dark:text-gray-400">
                        Q{idx + 1}
                        {matchedPrompt?.category ? ` · ${matchedPrompt.category.replace(/_/g, ' ')}` : ''}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                          pair.answered
                            ? 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/25'
                            : 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/25'
                        }`}
                      >
                        {pair.answered ? <CheckCircle2 size={11} /> : <HelpCircle size={11} />}
                        <span>{pair.answered ? 'Answered' : 'Not Answered'}</span>
                      </span>
                    </div>

                    <h3 className="text-sm font-extrabold text-[#111215] dark:text-white leading-snug">
                      {pair.question}
                    </h3>

                    <p className="text-xs sm:text-sm text-[#383A33] dark:text-gray-200 bg-white dark:bg-white/5 p-3 rounded-xl border border-[#E4E7DC] dark:border-white/10 leading-relaxed">
                      {pair.candidate_answer || 'No clear candidate answer captured in transcript.'}
                    </p>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 text-xs text-[#575A51] dark:text-gray-300">
              No Q&A pairs extracted yet.
            </div>
          )}
        </section>

        {/* 6. SEARCHABLE CHRONOLOGICAL TRANSCRIPT */}
        <section
          aria-labelledby="transcript-heading"
          className="rounded-3xl bg-white dark:bg-[#111114] border border-[#E4E7DC] dark:border-white/10 p-5 sm:p-7 space-y-4 shadow-[0_12px_30px_rgba(0,0,0,0.02)]"
        >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2
                id="transcript-heading"
                className="text-lg font-black text-[#111215] dark:text-white flex items-center gap-2"
              >
                <Mic size={19} className="text-emerald-700 dark:text-emerald-400" />
                <span>Chronological Call Transcript ({transcriptTurns.length})</span>
              </h2>

              {transcriptTurns.length > 0 && (
                <button
                  type="button"
                  onClick={handleDownloadTranscript}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-[#F8F9F5] dark:bg-white/5 text-xs font-bold text-[#111215] dark:text-white hover:bg-[#F0F2EB] dark:hover:bg-white/10 cursor-pointer print:hidden"
                >
                  <Download size={13} />
                  <span>Export .TXT</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              <div className="relative flex-1 min-w-[200px]">
                <label htmlFor={searchInputId} className="sr-only">
                  Search transcript text
                </label>
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#575A51] dark:text-gray-400 pointer-events-none"
                />
                <input
                  id={searchInputId}
                  type="search"
                  value={transcriptSearch}
                  onChange={(e) => setTranscriptSearch(e.target.value)}
                  placeholder="Search answers, skills, salary, notice period..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-[#F8F9F5] dark:bg-[#09090b] text-xs font-medium text-[#111215] dark:text-white outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-[#F8F9F5] dark:bg-white/5 border border-[#E4E7DC] dark:border-white/10">
                {(
                  [
                    ['all', `All (${transcriptTurns.length})`],
                    ['candidate', `Candidate (${candidateTurnsCount})`],
                    ['ai', `AI Screener (${aiTurnsCount})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={speakerFilter === key}
                    onClick={() => setSpeakerFilter(key)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                      speakerFilter === key
                        ? 'bg-[#111215] dark:bg-[#D4F82C] text-white dark:text-[#111215]'
                        : 'text-[#575A51] dark:text-gray-300 hover:bg-white dark:hover:bg-white/10'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredTranscript.length > 0 ? (
              <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                {filteredTranscript.map((turn, idx) => {
                  const isCandidate = turn.speaker === 'candidate';
                  const hasTranslation =
                    showEnglishTranslations &&
                    turn.english_translation &&
                    turn.english_translation !== turn.original_text;
                  return (
                    <div
                      key={`${turn.turn_id}-${idx}`}
                      className={`p-3.5 rounded-2xl border space-y-1.5 ${
                        isCandidate
                          ? 'bg-emerald-50/55 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/25'
                          : 'bg-[#F8F9F5] dark:bg-white/[0.03] border-[#E4E7DC] dark:border-white/10'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 font-extrabold text-[#111215] dark:text-white">
                          <User size={12} />
                          <span>{isCandidate ? screening.candidate_name : 'AI Voice Screener'}</span>
                        </span>
                        <div className="flex items-center gap-2 font-mono text-[#575A51] dark:text-gray-400">
                          {turn.language && <span>{turn.language}</span>}
                          {turn.timestamp && <span>{turn.timestamp}</span>}
                        </div>
                      </div>

                      <p className="text-xs sm:text-sm text-[#111215] dark:text-gray-100 leading-relaxed">
                        {turn.original_text}
                      </p>

                      {hasTranslation && (
                        <p className="text-xs text-[#383A33] dark:text-gray-300 pt-1.5 border-t border-black/10 dark:border-white/10 italic">
                          English: {turn.english_translation}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-6 rounded-2xl bg-[#F8F9F5] dark:bg-white/[0.03] border border-[#E4E7DC] dark:border-white/10 text-center text-xs text-[#575A51] dark:text-gray-300">
                {transcriptTurns.length === 0
                  ? 'No transcript turns recorded for this call.'
                  : 'No transcript turns match your current search/filter.'}
              </div>
            )}
          </section>
        </div>

        {/* Sticky Side-by-Side Resume Comparison Panel (matches Video Interview Report) */}
        {isCompareMode && hasResumeData && (
          <aside
            aria-label="Candidate Resume Comparison"
            className="w-full xl:w-1/2 xl:sticky xl:top-20 h-[82vh] xl:h-[calc(100vh-6.5rem)] rounded-3xl border border-[#E4E7DC] dark:border-white/10 shadow-[0_12px_40px_rgba(0,0,0,0.08)] dark:shadow-[0_12px_40px_rgba(0,0,0,0.5)] bg-white dark:bg-[#111114] overflow-hidden flex flex-col print:hidden"
          >
            <div className="flex flex-wrap justify-between items-center p-3.5 px-5 border-b border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03] gap-2">
              <div className="min-w-0">
                <h2 className="font-bold text-sm text-[#111215] dark:text-white flex items-center gap-2">
                  <FileText size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="truncate">
                    {hasViewableResumeUrl
                      ? `Original Resume ${resumeIsDocx ? '(Word)' : '(PDF)'}`
                      : 'Parsed Resume'}
                  </span>
                </h2>
                {screening.candidate_resume_file_name && (
                  <p className="text-[11px] font-mono text-[#575A51] dark:text-gray-400 truncate max-w-[280px]">
                    {screening.candidate_resume_file_name}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                {hasViewableResumeUrl && hasResumeText && (
                  <div className="inline-flex rounded-xl border border-[#E4E7DC] dark:border-white/10 bg-white dark:bg-white/5 p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setResumeViewTab('document')}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                        resumeViewTab === 'document'
                          ? 'bg-[#111215] text-[#D4F82C] dark:bg-[#D4F82C] dark:text-[#111215]'
                          : 'text-[#575A51] dark:text-gray-300'
                      }`}
                    >
                      Document
                    </button>
                    <button
                      type="button"
                      onClick={() => setResumeViewTab('text')}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                        resumeViewTab === 'text'
                          ? 'bg-[#111215] text-[#D4F82C] dark:bg-[#D4F82C] dark:text-[#111215]'
                          : 'text-[#575A51] dark:text-gray-300'
                      }`}
                    >
                      Extracted Text
                    </button>
                  </div>
                )}

                {hasViewableResumeUrl && (
                  <a
                    href={rawResumeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 font-bold px-3 py-1.5 bg-emerald-50 dark:bg-emerald-500/10 rounded-xl border border-emerald-200 dark:border-emerald-500/25"
                  >
                    <ExternalLink size={12} />
                    <span>Open Full</span>
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => setIsCompareMode(false)}
                  title="Exit Compare Mode"
                  className="px-3 py-1.5 flex items-center gap-1 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-bold transition-colors border border-rose-200 dark:border-rose-500/25 cursor-pointer"
                >
                  <X size={13} />
                  <span>Exit</span>
                </button>
              </div>
            </div>

            {hasViewableResumeUrl && resumeViewTab === 'document' ? (
              <div className="flex-1 w-full bg-[#0a0a0a] relative">
                <div className="absolute inset-0 flex flex-col items-center justify-center z-0 text-white/50">
                  <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-[#D4F82C] mb-3" />
                  <span className="text-xs font-semibold">Loading document...</span>
                </div>
                <iframe
                  src={viewableResumeUrl}
                  title={`Resume Compare — ${screening.candidate_name}`}
                  className="absolute inset-0 w-full h-full border-none z-10 bg-white"
                />
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
                <div className="rounded-2xl border border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.02] p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-400 mb-2">
                    Extracted Resume Text
                  </div>
                  <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm leading-relaxed text-[#111215] dark:text-gray-200">
                    {screening.candidate_resume_text ||
                      formatProfileFieldText(resumeProfile?.resume_summary) ||
                      'Original resume text is not stored on this candidate profile.'}
                  </pre>
                </div>
              </div>
            )}
          </aside>
        )}
      </main>

      {/* Native <dialog> Modal for Viewing Resume Document (accessible + light-dismiss) */}
      <dialog
        ref={resumeDialogRef}
        aria-labelledby={resumeDialogTitleId}
        {...({ closedby: 'any' } as any)}
        onCancel={(e) => {
          e.preventDefault();
          setIsResumeModalOpen(false);
        }}
        onPointerDown={(e) => {
          const dialog = resumeDialogRef.current;
          if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
          const r = dialog.getBoundingClientRect();
          pressedOutsideResumeRef.current =
            e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        }}
        onPointerUp={(e) => {
          const dialog = resumeDialogRef.current;
          if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
          const r = dialog.getBoundingClientRect();
          const releasedOutside =
            e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          if (pressedOutsideResumeRef.current && releasedOutside) {
            setIsResumeModalOpen(false);
          }
          pressedOutsideResumeRef.current = false;
        }}
        style={{ overscrollBehavior: 'contain' }}
        className="m-auto w-full max-w-4xl max-h-[88vh] rounded-3xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-[#111114] text-[#111215] dark:text-white p-0 shadow-2xl overflow-hidden backdrop:bg-black/65 backdrop:backdrop-blur-xs"
      >
        <div className="flex flex-col max-h-[88vh]">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03]">
            <div className="min-w-0">
              <h1 id={resumeDialogTitleId} className="font-black text-base sm:text-lg flex items-center gap-2">
                <FileText size={18} className="text-emerald-700 dark:text-[#D4F82C] shrink-0" />
                <span>
                  {hasViewableResumeUrl
                    ? `${screening.candidate_name} — Resume ${resumeIsDocx ? '(Word)' : '(PDF)'}`
                    : `${screening.candidate_name} — Resume`}
                </span>
              </h1>
              {screening.candidate_resume_file_name && (
                <p className="text-xs font-mono text-[#575A51] dark:text-gray-400 truncate mt-0.5">
                  {screening.candidate_resume_file_name}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 ml-auto">
              {hasViewableResumeUrl && hasResumeText && (
                <div className="inline-flex rounded-xl border border-[#E4E7DC] dark:border-white/10 bg-white dark:bg-white/5 p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setResumeViewTab('document')}
                    className={`px-3 py-1 rounded-lg cursor-pointer transition-colors ${
                      resumeViewTab === 'document'
                        ? 'bg-[#111215] text-[#D4F82C] dark:bg-[#D4F82C] dark:text-[#111215]'
                        : 'text-[#575A51] dark:text-gray-300'
                    }`}
                  >
                    Document
                  </button>
                  <button
                    type="button"
                    onClick={() => setResumeViewTab('text')}
                    className={`px-3 py-1 rounded-lg cursor-pointer transition-colors ${
                      resumeViewTab === 'text'
                        ? 'bg-[#111215] text-[#D4F82C] dark:bg-[#D4F82C] dark:text-[#111215]'
                        : 'text-[#575A51] dark:text-gray-300'
                    }`}
                  >
                    Extracted Text
                  </button>
                </div>
              )}

              {!isCompareMode && hasResumeData && (
                <button
                  type="button"
                  onClick={() => {
                    setIsResumeModalOpen(false);
                    setIsCompareMode(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#111215] dark:bg-white text-[#D4F82C] dark:text-[#111215] text-xs font-extrabold cursor-pointer"
                >
                  <FileText size={12} />
                  <span>Compare Side-by-Side</span>
                </button>
              )}

              {hasViewableResumeUrl && (
                <a
                  href={rawResumeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 hover:bg-emerald-100"
                >
                  <ExternalLink size={12} />
                  <span>Open Full</span>
                </a>
              )}

              <button
                type="button"
                autoFocus
                onClick={() => setIsResumeModalOpen(false)}
                aria-label="Close resume modal"
                className="size-8 rounded-full bg-black/5 dark:bg-white/10 text-[#575A51] dark:text-gray-300 hover:text-[#111215] dark:hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="p-5 sm:p-6 overflow-y-auto space-y-4">
            {hasViewableResumeUrl && resumeViewTab === 'document' ? (
              <div className="w-full h-[68vh] rounded-2xl overflow-hidden border border-[#E4E7DC] dark:border-white/10 bg-[#0a0a0a] relative">
                <div className="absolute inset-0 flex flex-col items-center justify-center z-0 text-white/50">
                  <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-[#D4F82C] mb-3" />
                  <span className="text-xs font-semibold">Loading document...</span>
                </div>
                <iframe
                  src={viewableResumeUrl}
                  title={`Candidate Resume — ${screening.candidate_name}`}
                  className="w-full h-full border-none absolute inset-0 z-10 bg-white"
                />
              </div>
            ) : (
              <div className="rounded-2xl border border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03] p-4 space-y-2">
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <FileText size={16} className="text-emerald-600 dark:text-emerald-400" />
                  <span>Extracted Resume Content</span>
                </h2>
                <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm leading-relaxed text-[#111215] dark:text-gray-200 max-h-[60vh] overflow-y-auto">
                  {screening.candidate_resume_text ||
                    formatProfileFieldText(resumeProfile?.resume_summary) ||
                    'No resume text is stored on this candidate profile.'}
                </pre>
              </div>
            )}
          </div>
        </div>
      </dialog>

      {!isSharedView && (
        <RescheduleScreeningDialog
          screening={rescheduleOpen ? screening : null}
          onClose={() => setRescheduleOpen(false)}
          onSuccess={async (res) => {
            if (res.mode === 'call_now') {
              messageBox.showSuccess(`Redialing ${res.screening.candidate_name} right now!`);
              if (res.screening.id !== screening.id) {
                navigate(`/recruiter/ai-screening/${res.screening.id}`);
              } else {
                setScreening(res.screening);
              }
            } else if (res.mode === 'cancel') {
              messageBox.showSuccess('Scheduled retry cancelled.');
              setScreening(res.screening);
            } else {
              messageBox.showSuccess(
                `Scheduled retry for ${formatScheduledCallDateTime(
                  res.screening.scheduled_for || res.screening.scheduled_for_ms
                )}.`
              );
              if (res.screening.id !== screening.id) {
                setScreening((prev) =>
                  prev
                    ? {
                        ...prev,
                        rescheduled_to_id: res.screening.id,
                        rescheduled_for: res.screening.scheduled_for || null,
                        rescheduled_for_ms: res.screening.scheduled_for_ms || null,
                      }
                    : prev
                );
              } else {
                setScreening(res.screening);
              }
            }
          }}
        />
      )}
    </div>
  );
};

export default AiScreeningReportPage;
