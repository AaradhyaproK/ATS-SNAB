import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Award,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileAudio,
  Globe,
  Loader2,
  MessageSquare,
  Pause,
  Phone,
  Play,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  User,
  Volume2,
} from 'lucide-react';
import {
  AiScreeningRecord,
  AiScreeningRecruiterDecision,
} from '../../types';
import {
  deleteAiScreeningRecording,
  fetchAiScreeningRecordingBlobUrl,
  getAiScreening,
  getAiScreeningRecordingSignedUrl,
  listCandidateAiScreenings,
  submitAiScreeningReview,
  syncAiScreening,
} from '../../services/aiScreeningService';
import { useMessageBox } from '../MessageBox';

interface AiScreeningTabProps {
  candidateId: string;
  candidateEmail?: string;
  jobId?: string;
  initialScreeningId?: string;
  initialScreenings?: AiScreeningRecord[];
}

function formatClock(sec?: number | null) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatDateTime(val?: string | null) {
  if (!val) return 'N/A';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
}

function displayOrNotProvided(val?: string | null) {
  return val && String(val).trim() ? String(val) : 'Not provided by candidate';
}

const DECISIONS: Array<{ value: AiScreeningRecruiterDecision; label: string; style: string }> = [
  {
    value: 'Shortlist',
    label: 'Shortlist',
    style: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  {
    value: 'Needs review',
    label: 'Needs review',
    style: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  {
    value: 'Not proceeding',
    label: 'Not proceeding',
    style: 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  },
  {
    value: 'Schedule interview',
    label: 'Schedule interview',
    style: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  },
];

export const AiScreeningTab: React.FC<AiScreeningTabProps> = ({
  candidateId,
  candidateEmail,
  jobId,
  initialScreeningId,
  initialScreenings,
}) => {
  const messageBox = useMessageBox();
  const deleteDialogTitleId = useId();
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null);

  const [screenings, setScreenings] = useState<AiScreeningRecord[]>(initialScreenings || []);
  const [selectedId, setSelectedId] = useState<string>(
    initialScreeningId || initialScreenings?.[0]?.id || ''
  );
  const [loading, setLoading] = useState<boolean>(!initialScreenings?.length);
  const [syncing, setSyncing] = useState<boolean>(false);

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
  const [deletingRecording, setDeletingRecording] = useState<boolean>(false);

  // Transcript filtering
  const [transcriptSearch, setTranscriptSearch] = useState<string>('');
  const [speakerFilter, setSpeakerFilter] = useState<'all' | 'ai' | 'candidate'>('all');

  // Recruiter review
  const [decisionDraft, setDecisionDraft] = useState<AiScreeningRecruiterDecision | null>(null);
  const [notesDraft, setNotesDraft] = useState<string>('');
  const [savingReview, setSavingReview] = useState<boolean>(false);

  const loadList = useCallback(async () => {
    if (!candidateId) return;
    setLoading(true);
    try {
      const res = await listCandidateAiScreenings(candidateId, {
        email: candidateEmail,
        jobId,
      });
      const list = res.screenings || [];
      setScreenings(list);
      setSelectedId((prev) => {
        if (initialScreeningId && list.some((s) => s.id === initialScreeningId)) {
          return initialScreeningId;
        }
        if (prev && list.some((s) => s.id === prev)) return prev;
        return list[0]?.id || '';
      });
    } catch (err: any) {
      console.warn('[AiScreeningTab] Load error:', err?.message);
    } finally {
      setLoading(false);
    }
  }, [candidateId, candidateEmail, jobId, initialScreeningId]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (initialScreeningId) {
      setSelectedId(initialScreeningId);
    }
  }, [initialScreeningId]);

  const activeScreening = useMemo(
    () => screenings.find((s) => s.id === selectedId) || screenings[0] || null,
    [screenings, selectedId]
  );

  useEffect(() => {
    if (!activeScreening) return;
    setDecisionDraft(activeScreening.recruiter_decision || null);
    setNotesDraft(activeScreening.recruiter_notes || '');
  }, [activeScreening?.id, activeScreening?.recruiter_decision, activeScreening?.recruiter_notes]);

  // Poll active or processing screening automatically
  useEffect(() => {
    if (!activeScreening) return;
    const isPending =
      ['initiated', 'ringing', 'in_progress'].includes(activeScreening.call_status) ||
      activeScreening.recording_status === 'processing';
    if (!isPending) return;

    const timer = window.setInterval(async () => {
      try {
        const res = await getAiScreening(activeScreening.id, false);
        setScreenings((prev) =>
          prev.map((s) => (s.id === res.screening.id ? res.screening : s))
        );
      } catch {
        // Ignore transient poll errors
      }
    }, 5000);

    return () => window.clearInterval(timer);
  }, [activeScreening?.id, activeScreening?.call_status, activeScreening?.recording_status]);

  // Load authenticated short-lived recording URL when available
  useEffect(() => {
    let cancelled = false;
    let objectUrlToRevoke = '';

    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(activeScreening?.recording_duration_seconds || activeScreening?.call_duration || 0);
    setAudioError('');
    setAudioSrc('');
    setAudioBlobOwned(false);

    if (!activeScreening?.has_recording || activeScreening.recording_status !== 'available') {
      return;
    }

    const loadAudio = async () => {
      setAudioLoading(true);
      try {
        const signed = await getAiScreeningRecordingSignedUrl(activeScreening.id, false);
        if (!cancelled && signed?.signedUrl) {
          setAudioSrc(signed.signedUrl);
          setAudioBlobOwned(false);
        }
      } catch {
        try {
          const blobUrl = await fetchAiScreeningRecordingBlobUrl(activeScreening.id, false);
          if (!cancelled) {
            objectUrlToRevoke = blobUrl;
            setAudioSrc(blobUrl);
            setAudioBlobOwned(true);
          } else {
            URL.revokeObjectURL(blobUrl);
          }
        } catch (err: any) {
          if (!cancelled) {
            setAudioError(err?.message || 'Unable to load call recording.');
          }
        }
      } finally {
        if (!cancelled) setAudioLoading(false);
      }
    };

    loadAudio();

    return () => {
      cancelled = true;
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [activeScreening?.id, activeScreening?.has_recording, activeScreening?.recording_status]);

  // Fallback to authenticated stream blob if signed URL triggers media error (e.g. S3 CORS)
  const handleAudioElementError = async () => {
    if (!activeScreening || audioBlobOwned || audioLoading) return;
    setAudioLoading(true);
    try {
      const blobUrl = await fetchAiScreeningRecordingBlobUrl(activeScreening.id, false);
      setAudioSrc(blobUrl);
      setAudioBlobOwned(true);
      setAudioError('');
    } catch (err: any) {
      setAudioError(err?.message || 'Failed to decode WAV audio recording.');
    } finally {
      setAudioLoading(false);
    }
  };

  const handleTogglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !audioSrc) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch (err: any) {
        setAudioError(err?.message || 'Playback blocked by browser.');
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextTime = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = nextTime;
      setCurrentTime(nextTime);
    }
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const handleDownloadWav = async () => {
    if (!activeScreening) return;
    setDownloadingWav(true);
    try {
      const signed = await getAiScreeningRecordingSignedUrl(activeScreening.id, true);
      const a = document.createElement('a');
      a.href = signed.signedUrl;
      a.download = `${activeScreening.candidate_name.replace(/\s+/g, '_')}_${activeScreening.id}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      try {
        const blobUrl = await fetchAiScreeningRecordingBlobUrl(activeScreening.id, true);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = `${activeScreening.candidate_name.replace(/\s+/g, '_')}_${activeScreening.id}.wav`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
      } catch (err: any) {
        messageBox.showError(err?.message || 'Failed to download WAV recording.');
      }
    } finally {
      setDownloadingWav(false);
    }
  };

  const handleDeleteRecording = async () => {
    if (!activeScreening) return;
    setDeletingRecording(true);
    try {
      await deleteAiScreeningRecording(activeScreening.id);
      deleteDialogRef.current?.close();
      setAudioSrc('');
      setScreenings((prev) =>
        prev.map((s) =>
          s.id === activeScreening.id
            ? { ...s, has_recording: false, recording_status: 'deleted' }
            : s
        )
      );
      messageBox.showSuccess('Recording deleted from private storage.');
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to delete recording.');
    } finally {
      setDeletingRecording(false);
    }
  };

  const handleManualSync = async () => {
    if (!activeScreening) return;
    setSyncing(true);
    try {
      const res = await syncAiScreening(activeScreening.id);
      setScreenings((prev) =>
        prev.map((s) => (s.id === res.screening.id ? res.screening : s))
      );
      messageBox.showSuccess('Screening status synced with Sarvam Analytics.');
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to sync screening.');
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveReview = async () => {
    if (!activeScreening) return;
    setSavingReview(true);
    try {
      const res = await submitAiScreeningReview(activeScreening.id, {
        decision: decisionDraft,
        notes: notesDraft,
      });
      setScreenings((prev) =>
        prev.map((s) => (s.id === res.screening.id ? res.screening : s))
      );
      messageBox.showSuccess('Recruiter screening decision and notes saved.');
    } catch (err: any) {
      messageBox.showError(err?.message || 'Failed to save screening decision.');
    } finally {
      setSavingReview(false);
    }
  };

  const filteredTranscript = useMemo(() => {
    const turns = activeScreening?.transcript_json || [];
    const term = transcriptSearch.trim().toLowerCase();
    return turns.filter((turn) => {
      if (speakerFilter !== 'all' && turn.speaker !== speakerFilter) return false;
      if (!term) return true;
      return (
        turn.original_text.toLowerCase().includes(term) ||
        (turn.english_translation || '').toLowerCase().includes(term)
      );
    });
  }, [activeScreening?.transcript_json, transcriptSearch, speakerFilter]);

  if (loading) {
    return (
      <div className="py-12 flex flex-col items-center justify-center gap-2 text-gray-500">
        <Loader2 className="size-6 animate-spin text-emerald-500" />
        <span className="text-xs font-medium">Loading AI Voice Screening history...</span>
      </div>
    );
  }

  if (!activeScreening) {
    return (
      <div className="p-8 rounded-xl border border-dashed border-gray-200 dark:border-white/10 text-center space-y-2">
        <Phone className="size-8 mx-auto text-gray-400" />
        <h4 className="text-sm font-bold text-slate-800 dark:text-white">
          No AI Voice Screening Calls Yet
        </h4>
        <p className="text-xs text-gray-500 dark:text-gray-400 max-w-md mx-auto">
          Use the Call Candidate action in the AI Voice Screening panel on the candidate profile to place a personalized Sarvam AI screening call.
        </p>
      </div>
    );
  }

  const extracted = activeScreening.extracted_answers_json;
  const summaryStruct = activeScreening.structured_summary_json;

  return (
    <div className="space-y-5">
      {/* Attempt Selector & Sync Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111114]">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
            Screening Attempt:
          </span>
          <select
            aria-label="Select AI screening attempt"
            value={activeScreening.id}
            onChange={(e) => setSelectedId(e.target.value)}
            className="text-xs font-bold px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-white/15 bg-gray-50 dark:bg-[#09090b] text-slate-900 dark:text-white outline-none cursor-pointer"
          >
            {screenings.map((s, idx) => (
              <option key={s.id} value={s.id}>
                #{screenings.length - idx} • {s.job_title} ({s.call_status}) — {formatDateTime(s.created_at)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Link
            to={`/recruiter/ai-screening/${activeScreening.id}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111215] dark:bg-white text-[#D4F82C] dark:text-[#111215] text-xs font-bold hover:opacity-90"
          >
            <ExternalLink size={12} />
            <span>Open Dedicated Report</span>
          </Link>

          <button
            type="button"
            onClick={handleManualSync}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={12} className={syncing ? 'animate-spin' : ''} />
            <span>{syncing ? 'Syncing...' : 'Sync Status & Recording'}</span>
          </button>
        </div>
      </div>

      {activeScreening.scorecard_json &&
        activeScreening.scorecard_json.score_band !== 'Not Evaluated' && (
          <div className="p-4 rounded-xl border border-[#E4E7DC] dark:border-white/10 bg-white dark:bg-[#111114] flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="px-3 py-2 rounded-xl bg-[#D4F82C] text-[#111215] font-mono text-center shrink-0">
                <div className="text-lg font-black leading-none">
                  {activeScreening.scorecard_json.overall_score.toFixed(1)}
                  <span className="text-xs font-bold">/10</span>
                </div>
                <div className="text-[10px] font-extrabold uppercase mt-0.5">
                  {activeScreening.scorecard_json.score_band}
                </div>
              </div>
              <div className="min-w-0 space-y-1">
                <div className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Award size={13} className="text-emerald-600 dark:text-emerald-400" />
                  <span>Grounded AI Scorecard</span>
                </div>
                <p className="text-xs text-gray-600 dark:text-gray-300 line-clamp-2">
                  {activeScreening.scorecard_json.verdict_headline}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {activeScreening.scorecard_json.dimensions.map((d) => (
                <span
                  key={d.key}
                  className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-gray-100 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-slate-800 dark:text-gray-200"
                >
                  {d.label.split(' ')[0]}: <strong>{d.score.toFixed(1)}</strong>
                </span>
              ))}
              <Link
                to={`/recruiter/ai-screening/${activeScreening.id}`}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline"
              >
                <span>Full Scorecard Breakdown →</span>
              </Link>
            </div>
          </div>
        )}

      {/* A. CALL DETAILS */}
      <section className="p-4 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111114] space-y-3">
        <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
          A. Call Details
        </h4>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-white/[0.03] border border-gray-100 dark:border-white/[0.06]">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Call Status</span>
            <span className="font-bold text-slate-900 dark:text-white capitalize mt-0.5 block">
              {activeScreening.call_status.replace(/_/g, ' ')}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-white/[0.03] border border-gray-100 dark:border-white/[0.06]">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Date &amp; Time</span>
            <span className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 block text-[11px]">
              {formatDateTime(activeScreening.call_started_at || activeScreening.created_at)}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-white/[0.03] border border-gray-100 dark:border-white/[0.06]">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Call Duration</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white mt-0.5 block">
              {formatClock(activeScreening.call_duration)}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-white/[0.03] border border-gray-100 dark:border-white/[0.06]">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Language</span>
            <span className="font-bold text-slate-900 dark:text-white mt-0.5 block">
              {activeScreening.detected_language || activeScreening.language}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-white/[0.03] border border-gray-100 dark:border-white/[0.06]">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Phone Number</span>
            <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 mt-0.5 block">
              {activeScreening.candidate_phone}
            </span>
          </div>
          <div className="p-2.5 rounded-lg bg-gray-50 dark:bg-white/[0.03] border border-gray-100 dark:border-white/[0.06]">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Sarvam Interaction ID</span>
            <span className="font-mono text-[10px] text-slate-700 dark:text-slate-300 mt-0.5 block truncate" title={activeScreening.sarvam_interaction_id || ''}>
              {activeScreening.sarvam_interaction_id || 'Pending / Not Connected'}
            </span>
          </div>
        </div>
      </section>

      {/* B. CALL RECORDING */}
      <section className="p-4 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111114] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileAudio size={15} className="text-emerald-600" />
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
              B. Call Recording (WAV)
            </h4>
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                activeScreening.recording_status === 'available'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : activeScreening.recording_status === 'processing'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                    : 'bg-gray-500/10 text-gray-600 dark:text-gray-400 border-gray-500/20'
              }`}
            >
              {activeScreening.recording_status === 'available'
                ? `Available (${activeScreening.recording_channels || 2}-ch Dual Audio)`
                : activeScreening.recording_status === 'processing'
                  ? 'Processing / Retrying Retrieval'
                  : activeScreening.recording_status === 'deleted'
                    ? 'Deleted (Retention Policy)'
                    : activeScreening.recording_status === 'not_applicable'
                      ? 'Not Applicable (Call Not Connected)'
                      : activeScreening.recording_status}
            </span>
          </div>

          {activeScreening.recording_status === 'available' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadWav}
                disabled={downloadingWav}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-300 dark:border-white/15 bg-gray-50 dark:bg-white/[0.04] hover:bg-gray-100 dark:hover:bg-white/10 text-xs font-bold cursor-pointer"
              >
                {downloadingWav ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                <span>Download WAV</span>
              </button>
              <button
                type="button"
                onClick={() => deleteDialogRef.current?.showModal()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-semibold cursor-pointer"
                title="Delete recording per retention policy"
              >
                <Trash2 size={12} />
                <span>Delete</span>
              </button>
            </div>
          )}
        </div>

        {activeScreening.recording_status === 'available' ? (
          <div className="p-3.5 rounded-xl border border-emerald-500/20 bg-emerald-50/40 dark:bg-emerald-950/15 space-y-2.5">
            {audioSrc && (
              <audio
                ref={audioRef}
                src={audioSrc}
                preload="metadata"
                onError={handleAudioElementError}
                onLoadedMetadata={(e) => {
                  e.currentTarget.playbackRate = playbackRate;
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setDuration(d);
                }}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
              />
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={audioLoading || !audioSrc}
                aria-label={isPlaying ? 'Pause call recording' : 'Play call recording'}
                className="size-10 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-md disabled:opacity-50 cursor-pointer shrink-0"
              >
                {audioLoading ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : isPlaying ? (
                  <Pause size={16} />
                ) : (
                  <Play size={16} className="ml-0.5" />
                )}
              </button>

              <div className="flex-1 min-w-[180px] space-y-1">
                <input
                  type="range"
                  aria-label="Seek call recording"
                  min={0}
                  max={Math.max(1, duration || activeScreening.call_duration || 1)}
                  step={0.1}
                  value={currentTime}
                  onChange={handleSeek}
                  className="w-full accent-emerald-600 cursor-pointer"
                />
                <div className="flex items-center justify-between text-[11px] font-mono text-gray-500 dark:text-gray-400">
                  <span>{formatClock(currentTime)}</span>
                  <span className="flex items-center gap-1">
                    <Volume2 size={11} />
                    Left: Candidate • Right: AI
                  </span>
                  <span>{formatClock(duration || activeScreening.recording_duration_seconds || activeScreening.call_duration)}</span>
                </div>
              </div>

              <div className="flex items-center gap-1">
                {[1, 1.25, 1.5].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => handleSpeedChange(r)}
                    className={`px-2 py-1 rounded text-[11px] font-mono font-bold border cursor-pointer ${
                      playbackRate === r
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    {r}x
                  </button>
                ))}
              </div>
            </div>

            {audioError && (
              <p className="text-xs text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                <AlertCircle size={13} />
                <span>{audioError}</span>
              </p>
            )}
          </div>
        ) : activeScreening.recording_status === 'processing' ? (
          <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/20 border border-amber-500/20 text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
            <span>Sarvam is still stitching the dual-channel WAV recording. Automatic retry is scheduled.</span>
            <button
              type="button"
              onClick={handleManualSync}
              className="font-bold underline shrink-0 cursor-pointer"
            >
              Retry Now
            </button>
          </div>
        ) : (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {activeScreening.recording_error || 'No WAV recording stored for this call attempt.'}
          </p>
        )}
      </section>

      {/* C. TRANSCRIPT */}
      <section className="p-4 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111114] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
            <MessageSquare size={14} className="text-indigo-500" />
            <span>C. Conversation Transcript ({(activeScreening.transcript_json || []).length} Turns)</span>
          </h4>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-2 text-gray-400" />
              <input
                type="search"
                value={transcriptSearch}
                onChange={(e) => setTranscriptSearch(e.target.value)}
                placeholder="Search transcript..."
                className="h-7 pl-7 pr-2.5 rounded-lg border border-gray-200 dark:border-white/15 bg-gray-50 dark:bg-[#09090b] text-xs outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex items-center rounded-lg border border-gray-200 dark:border-white/10 p-0.5 text-[11px]">
              {(['all', 'ai', 'candidate'] as const).map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => setSpeakerFilter(sp)}
                  className={`px-2 py-0.5 rounded-md font-semibold capitalize cursor-pointer ${
                    speakerFilter === sp
                      ? 'bg-slate-900 dark:bg-white text-white dark:text-black'
                      : 'text-gray-500'
                  }`}
                >
                  {sp}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredTranscript.length === 0 ? (
          <p className="text-xs text-gray-500 dark:text-gray-400 py-3">
            {(activeScreening.transcript_json || []).length === 0
              ? 'No transcript turns recorded for this call yet.'
              : 'No transcript lines matched your search filter.'}
          </p>
        ) : (
          <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
            {filteredTranscript.map((turn, idx) => {
              const isAi = turn.speaker === 'ai';
              return (
                <div
                  key={`${turn.turn_id}-${idx}`}
                  className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                    isAi
                      ? 'border-indigo-500/20 bg-indigo-50/50 dark:bg-indigo-950/15 mr-6'
                      : 'border-emerald-500/25 bg-emerald-50/50 dark:bg-emerald-950/15 ml-6'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider">
                    <span className={isAi ? 'text-indigo-700 dark:text-indigo-300' : 'text-emerald-700 dark:text-emerald-300'}>
                      {isAi ? 'AI Recruiter Assistant' : activeScreening.candidate_name || 'Candidate'}
                    </span>
                    <div className="flex items-center gap-2 text-gray-400">
                      {turn.language && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/80 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-[9px] text-gray-600 dark:text-gray-300">
                          <Globe size={9} />
                          {turn.language}
                        </span>
                      )}
                      <span>Turn {turn.turn_id}</span>
                    </div>
                  </div>
                  <p className="text-slate-900 dark:text-white leading-relaxed">{turn.original_text}</p>
                  {turn.english_translation && turn.english_translation !== turn.original_text && (
                    <div className="pt-1.5 border-t border-black/5 dark:border-white/10 text-[11px] text-slate-600 dark:text-slate-300">
                      <span className="font-bold uppercase text-[9px] text-gray-400 mr-1.5">English Translation:</span>
                      {turn.english_translation}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* D. EXTRACTED ANSWERS */}
      <section className="p-4 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111114] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
            D. Candidate-Stated Extracted Answers
          </h4>
          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 dark:bg-white/10 text-gray-600 dark:text-gray-300">
            Verbatim Candidate Inputs (Unanswered = Not Provided)
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {[
            { label: 'Notice Period', value: extracted?.notice_period },
            { label: 'Current Location', value: extracted?.current_location },
            { label: 'Total Experience', value: extracted?.total_experience },
            { label: 'Relevant Experience', value: extracted?.relevant_experience },
            { label: 'Current Company', value: extracted?.current_company },
            { label: 'Salary Expectation', value: extracted?.salary_expectation },
            { label: 'Job Interest', value: extracted?.job_interest },
            { label: 'Joining Availability', value: extracted?.joining_availability },
            { label: 'Preferred Language', value: extracted?.preferred_language },
          ].map((item) => (
            <div
              key={item.label}
              className="p-2.5 rounded-lg border border-gray-100 dark:border-white/[0.06] bg-gray-50/70 dark:bg-white/[0.02]"
            >
              <span className="text-[10px] uppercase font-bold text-gray-400 block">{item.label}</span>
              <span
                className={`mt-0.5 block font-semibold ${
                  item.value ? 'text-slate-900 dark:text-white' : 'text-gray-400 italic'
                }`}
              >
                {displayOrNotProvided(item.value)}
              </span>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg border border-gray-100 dark:border-white/[0.06] bg-gray-50/50 dark:bg-white/[0.02] space-y-1.5">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">
              Candidate-Stated Technical Skills
            </span>
            {extracted?.technical_skills?.length ? (
              <div className="flex flex-wrap gap-1.5">
                {extracted.technical_skills.map((sk, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 font-semibold text-[11px]"
                  >
                    {sk}
                  </span>
                ))}
              </div>
            ) : (
              <span className="text-gray-400 italic">Not provided by candidate</span>
            )}
          </div>

          <div className="p-3 rounded-lg border border-gray-100 dark:border-white/[0.06] bg-gray-50/50 dark:bg-white/[0.02] space-y-1.5">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">
              Relevant Projects Discussed
            </span>
            {extracted?.project_experience?.length ? (
              <ul className="list-disc pl-4 space-y-0.5 text-slate-800 dark:text-slate-200">
                {extracted.project_experience.map((proj, idx) => (
                  <li key={idx}>{proj}</li>
                ))}
              </ul>
            ) : (
              <span className="text-gray-400 italic">Not provided by candidate</span>
            )}
          </div>
        </div>

        {extracted?.candidate_questions && extracted.candidate_questions.length > 0 && (
          <div className="p-3 rounded-lg border border-blue-500/20 bg-blue-50/40 dark:bg-blue-950/15 text-xs space-y-1">
            <span className="text-[10px] uppercase font-bold text-blue-600 dark:text-blue-400 block">
              Questions Asked by Candidate
            </span>
            <ul className="list-disc pl-4 space-y-0.5">
              {extracted.candidate_questions.map((cq, idx) => (
                <li key={idx}>{cq}</li>
              ))}
            </ul>
          </div>
        )}

        {extracted?.qa_pairs && extracted.qa_pairs.length > 0 && (
          <div className="space-y-2 pt-1">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">
              Question-by-Question Candidate Responses
            </span>
            <div className="space-y-2">
              {extracted.qa_pairs.map((qa, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-lg border border-gray-100 dark:border-white/[0.06] bg-gray-50/50 dark:bg-white/[0.02] text-xs space-y-1"
                >
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    Q{idx + 1}. {qa.question}
                  </p>
                  <p className={qa.candidate_answer ? 'text-emerald-800 dark:text-emerald-300' : 'text-gray-400 italic'}>
                    Candidate: {displayOrNotProvided(qa.candidate_answer)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* E. AI SCREENING SUMMARY */}
      <section className="p-4 rounded-xl border border-indigo-500/25 bg-indigo-50/40 dark:bg-indigo-950/15 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-black uppercase tracking-wider text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
            <Sparkles size={14} className="text-indigo-600 dark:text-indigo-400" />
            <span>E. AI Screening Summary (Advisory — Recruiter Decides)</span>
          </h4>
          {extracted?.follow_up_required && (
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
              Follow-up Recommended
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-white/80 dark:bg-black/25 border border-indigo-200/50 dark:border-white/10 space-y-1">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">
              Candidate Experience Summary
            </span>
            <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
              {summaryStruct?.candidate_experience_summary ||
                activeScreening.screening_summary ||
                'No summary available yet.'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-white/80 dark:bg-black/25 border border-indigo-200/50 dark:border-white/10 space-y-1">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">
              JD Relevance &amp; Technical Alignment
            </span>
            <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
              {summaryStruct?.jd_relevance ||
                summaryStruct?.relevant_technical_experience ||
                'Review candidate-stated technical experience above.'}
            </p>
          </div>

          {summaryStruct?.missing_information && summaryStruct.missing_information.length > 0 && (
            <div className="p-3 rounded-lg bg-white/80 dark:bg-black/25 border border-indigo-200/50 dark:border-white/10 space-y-1">
              <span className="text-[10px] uppercase font-bold text-amber-600 dark:text-amber-400 block">
                Missing / Unconfirmed Information
              </span>
              <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-300">
                {summaryStruct.missing_information.map((m, idx) => (
                  <li key={idx}>{m}</li>
                ))}
              </ul>
            </div>
          )}

          {summaryStruct?.potential_follow_up_questions &&
            summaryStruct.potential_follow_up_questions.length > 0 && (
              <div className="p-3 rounded-lg bg-white/80 dark:bg-black/25 border border-indigo-200/50 dark:border-white/10 space-y-1">
                <span className="text-[10px] uppercase font-bold text-indigo-600 dark:text-indigo-400 block">
                  Potential Follow-up Questions
                </span>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-300">
                  {summaryStruct.potential_follow_up_questions.map((fq, idx) => (
                    <li key={idx}>{fq}</li>
                  ))}
                </ul>
              </div>
            )}
        </div>
      </section>

      {/* F. RECRUITER DECISION */}
      <section className="p-4 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#111114] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
            <User size={14} className="text-emerald-600" />
            <span>F. Recruiter Decision</span>
          </h4>
          {activeScreening.reviewed_at && (
            <span className="text-[11px] text-gray-500">
              Last reviewed by {activeScreening.reviewed_by_name || 'Recruiter'} on{' '}
              {formatDateTime(activeScreening.reviewed_at)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {DECISIONS.map((d) => {
            const selected = decisionDraft === d.value;
            return (
              <button
                key={d.value}
                type="button"
                onClick={() => setDecisionDraft(d.value)}
                className={`px-3.5 py-2 rounded-lg border text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                  selected
                    ? `${d.style} ring-2 ring-offset-1 ring-slate-900/20 dark:ring-white/20`
                    : 'border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/[0.04]'
                }`}
              >
                {selected && <CheckCircle2 size={13} />}
                {d.value === 'Schedule interview' && !selected && <Calendar size={13} />}
                <span>{d.label}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          <label className="text-[10px] uppercase font-bold text-gray-400 block">
            Recruiter Screening Notes
          </label>
          <textarea
            rows={3}
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            placeholder="Add recruiter observations, salary alignment notes, or next-round scheduling details..."
            className="w-full rounded-xl border border-gray-200 dark:border-white/15 bg-gray-50 dark:bg-[#09090b] p-3 text-xs outline-none focus:border-emerald-500"
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSaveReview}
              disabled={savingReview}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-black text-xs font-extrabold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {savingReview ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              <span>Save Decision &amp; Notes</span>
            </button>
          </div>
        </div>
      </section>

      {/* Native <dialog> Confirmation for Recording Deletion */}
      <dialog
        ref={deleteDialogRef}
        aria-labelledby={deleteDialogTitleId}
        className="m-auto w-full max-w-md rounded-2xl border border-gray-200 dark:border-white/15 bg-white dark:bg-[#0c0c0e] text-slate-900 dark:text-white p-5 shadow-2xl space-y-4"
      >
        <h1 id={deleteDialogTitleId} className="text-sm font-black">
          Delete Call Recording?
        </h1>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          This permanently deletes the original WAV recording from private storage for screening{' '}
          <span className="font-mono font-bold">{activeScreening.id}</span>. The transcript and extracted answers will remain unless purged separately.
        </p>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => deleteDialogRef.current?.close()}
            className="px-3.5 py-2 rounded-lg border border-gray-300 dark:border-white/15 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={deletingRecording}
            onClick={handleDeleteRecording}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
          >
            {deletingRecording ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            <span>Delete WAV</span>
          </button>
        </div>
      </dialog>
    </div>
  );
};
