import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Globe,
  Loader2,
  MessageSquare,
  PhoneCall,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { AiScreeningLanguage, AiScreeningRecord } from '../../types';
import {
  rescheduleAiScreeningCall,
  RescheduleScreeningResponse,
} from '../../services/aiScreeningService';

export const RESCHEDULABLE_CALL_STATUSES = new Set([
  'no_answer',
  'busy',
  'failed',
  'disconnected',
  'scheduled',
  'cancelled',
  'callback_requested',
]);

export const ACTIVE_SCREENING_CALL_STATUSES = new Set([
  'initiated',
  'ringing',
  'in_progress',
  'queued',
]);

export function cleanFailureReasonLabel(reason?: string | null): string | null {
  const trimmed = String(reason || '').trim();
  if (!trimmed) return null;
  const normalized = trimmed.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  if (
    normalized === 'NO_FAILURE_REASON' ||
    normalized === 'NONE' ||
    normalized === 'NULL' ||
    normalized === 'N_A' ||
    normalized === 'NA' ||
    normalized === 'UNKNOWN'
  ) {
    return null;
  }
  return trimmed;
}

export function canRescheduleScreeningCall(call?: AiScreeningRecord | null): boolean {
  if (!call?.call_status) return false;
  if (RESCHEDULABLE_CALL_STATUSES.has(call.call_status)) return true;
  if (
    call.callback_requested === true ||
    call.extracted_answers_json?.callback_requested === true
  ) {
    return true;
  }
  if (call.call_status === 'completed' && Number(call.call_duration || 0) <= 45) {
    return true;
  }
  return false;
}

export function isPendingScreeningCall(call?: AiScreeningRecord | null): boolean {
  if (!call) return false;
  return (
    ACTIVE_SCREENING_CALL_STATUSES.has(String(call.call_status || '').toLowerCase()) ||
    call.recording_status === 'processing' ||
    Boolean(call.needs_analytics_verify)
  );
}

export function formatShortCallAge(msOrIso?: number | string | null): string {
  if (!msOrIso) return '';
  const ts = typeof msOrIso === 'number' ? msOrIso : Date.parse(String(msOrIso));
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function getCallStatusBadgeInfo(status?: string): {
  label: string;
  classes: string;
  isLive: boolean;
} {
  const s = String(status || '').toLowerCase();
  switch (s) {
    case 'completed':
      return {
        label: 'Completed',
        classes:
          'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
        isLive: false,
      };
    case 'connected':
      return {
        label: 'Connected',
        classes:
          'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
        isLive: false,
      };
    case 'callback_requested':
      return {
        label: 'Callback Requested',
        classes:
          'bg-violet-50 text-violet-900 border-violet-300 dark:bg-violet-500/15 dark:text-violet-200 dark:border-violet-500/35',
        isLive: false,
      };
    case 'in_progress':
      return {
        label: 'In Progress',
        classes:
          'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
        isLive: true,
      };
    case 'ringing':
      return {
        label: 'Ringing',
        classes:
          'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30',
        isLive: true,
      };
    case 'initiated':
    case 'queued':
      return {
        label: s === 'queued' ? 'Queued' : 'Initiated',
        classes:
          'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30',
        isLive: true,
      };
    case 'busy':
      return {
        label: 'Line Busy',
        classes:
          'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
        isLive: false,
      };
    case 'no_answer':
      return {
        label: 'No Answer',
        classes:
          'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
        isLive: false,
      };
    case 'disconnected':
      return {
        label: 'Disconnected',
        classes:
          'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
        isLive: false,
      };
    case 'scheduled':
      return {
        label: 'Scheduled Retry',
        classes:
          'bg-sky-50 text-sky-900 border-sky-300 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
        isLive: false,
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        classes:
          'bg-slate-100 text-slate-700 border-slate-300 dark:bg-white/10 dark:text-gray-300 dark:border-white/20',
        isLive: false,
      };
    case 'consent_declined':
      return {
        label: 'Consent Declined',
        classes:
          'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
        isLive: false,
      };
    default:
      return {
        label: 'Failed',
        classes:
          'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
        isLive: false,
      };
  }
}

export function formatScheduledCallDateTime(isoOrMs?: string | number | null): string {
  if (!isoOrMs) return '';
  const dt = new Date(isoOrMs);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(dt);
  } catch {
    return dt.toLocaleString();
  }
}

export function toLocalDateTimeInputValue(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function buildQuickSchedulePresets(nowMs: number) {
  const in30m = Math.ceil((nowMs + 30 * 60 * 1000) / (5 * 60 * 1000)) * (5 * 60 * 1000);
  const in2h = Math.ceil((nowMs + 2 * 60 * 60 * 1000) / (5 * 60 * 1000)) * (5 * 60 * 1000);

  const tomorrow1030 = new Date(nowMs);
  tomorrow1030.setDate(tomorrow1030.getDate() + 1);
  tomorrow1030.setHours(10, 30, 0, 0);

  const tomorrow1600 = new Date(nowMs);
  tomorrow1600.setDate(tomorrow1600.getDate() + 1);
  tomorrow1600.setHours(16, 0, 0, 0);

  return [
    { label: '+30 mins', ms: in30m },
    { label: '+2 hours', ms: in2h },
    { label: 'Tomorrow 10:30 AM', ms: tomorrow1030.getTime() },
    { label: 'Tomorrow 4:00 PM', ms: tomorrow1600.getTime() },
  ];
}

export interface CallTimingSelectorProps {
  mode: 'call_now' | 'schedule';
  onModeChange: (next: 'call_now' | 'schedule') => void;
  scheduledLocal: string;
  onScheduledLocalChange: (next: string) => void;
  notifyWhatsApp: boolean;
  onNotifyWhatsAppChange: (next: boolean) => void;
  legend?: string;
  callNowTitle?: string;
  callNowSubtitle?: string;
  scheduleTitle?: string;
  scheduleSubtitle?: string;
  whatsappLabel?: string;
  order?: 'call_now_first' | 'schedule_first';
  autoFocusFirst?: boolean;
  suggestedCallbackMs?: number | null;
}

export const CallTimingSelector: React.FC<CallTimingSelectorProps> = ({
  mode,
  onModeChange,
  scheduledLocal,
  onScheduledLocalChange,
  notifyWhatsApp,
  onNotifyWhatsAppChange,
  legend = 'When to Place Call',
  callNowTitle = 'Call Right Now',
  callNowSubtitle = 'Dial candidate immediately via AI',
  scheduleTitle = 'Schedule for Later',
  scheduleSubtitle = 'Pick a date & time slot + optional WhatsApp',
  whatsappLabel = 'Send scheduled call reminder to candidate via WhatsApp (auto-falls back to 1-click WhatsApp link if gateway is offline)',
  order = 'call_now_first',
  autoFocusFirst = false,
  suggestedCallbackMs = null,
}) => {
  const modeCallNowId = useId();
  const modeScheduleId = useId();
  const dateTimeId = useId();
  const whatsappNotifyId = useId();
  const radioName = useId();

  const presets = useMemo(() => buildQuickSchedulePresets(Date.now()), []);

  const callNowCard = (
    <div
      key="call_now"
      className={`rounded-xl border p-3 transition-colors ${
        mode === 'call_now'
          ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-500/10'
          : 'border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03]'
      }`}
    >
      <div className="flex items-start gap-2">
        <input
          id={modeCallNowId}
          type="radio"
          name={radioName}
          checked={mode === 'call_now'}
          onChange={() => onModeChange('call_now')}
          autoFocus={autoFocusFirst && order === 'call_now_first'}
          className="mt-0.5 accent-emerald-600 cursor-pointer"
        />
        <label htmlFor={modeCallNowId} className="cursor-pointer flex-1">
          <span className="block text-xs font-extrabold">{callNowTitle}</span>
          <span className="block text-[11px] text-[#575A51] dark:text-gray-400 mt-0.5">
            {callNowSubtitle}
          </span>
        </label>
      </div>
    </div>
  );

  const scheduleCard = (
    <div
      key="schedule"
      className={`rounded-xl border p-3 transition-colors ${
        mode === 'schedule'
          ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-500/10'
          : 'border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03]'
      }`}
    >
      <div className="flex items-start gap-2">
        <input
          id={modeScheduleId}
          type="radio"
          name={radioName}
          checked={mode === 'schedule'}
          onChange={() => onModeChange('schedule')}
          autoFocus={autoFocusFirst && order === 'schedule_first'}
          className="mt-0.5 accent-emerald-600 cursor-pointer"
        />
        <label htmlFor={modeScheduleId} className="cursor-pointer flex-1">
          <span className="block text-xs font-extrabold">{scheduleTitle}</span>
          <span className="block text-[11px] text-[#575A51] dark:text-gray-400 mt-0.5">
            {scheduleSubtitle}
          </span>
        </label>
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      <fieldset className="space-y-2">
        <legend className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300 mb-1">
          {legend}
        </legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {order === 'schedule_first' ? [scheduleCard, callNowCard] : [callNowCard, scheduleCard]}
        </div>
      </fieldset>

      {mode === 'schedule' && (
        <div className="space-y-3 rounded-xl border border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03] p-3.5">
          <div>
            <span className="block text-[10px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300 mb-1.5">
              Quick Slots
            </span>
            <div className="flex flex-wrap gap-1.5">
              {suggestedCallbackMs && suggestedCallbackMs > Date.now() + 30_000 && (() => {
                const val = toLocalDateTimeInputValue(suggestedCallbackMs);
                const active = scheduledLocal === val;
                const label = `Candidate Suggested · ${formatScheduledCallDateTime(suggestedCallbackMs)}`;
                return (
                  <button
                    key="candidate-suggested"
                    type="button"
                    onClick={() => onScheduledLocalChange(val)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      active
                        ? 'bg-violet-700 text-white border-violet-700 dark:bg-violet-500 dark:border-violet-400'
                        : 'bg-violet-50 dark:bg-violet-500/15 border-violet-300 dark:border-violet-500/35 text-violet-900 dark:text-violet-200 hover:bg-violet-100 dark:hover:bg-violet-500/25'
                    }`}
                  >
                    {label}
                  </button>
                );
              })()}
              {presets.map((p) => {
                const val = toLocalDateTimeInputValue(p.ms);
                const active = scheduledLocal === val;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => onScheduledLocalChange(val)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#111215] text-[#D4F82C] border-[#111215] dark:bg-[#D4F82C] dark:text-[#111215]'
                        : 'bg-white dark:bg-white/5 border-[#E4E7DC] dark:border-white/15 text-[#111215] dark:text-gray-200 hover:bg-emerald-50 dark:hover:bg-white/10'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              htmlFor={dateTimeId}
              className="block text-[11px] font-bold text-[#111215] dark:text-gray-200 mb-1"
            >
              Scheduled Date &amp; Time <span aria-hidden="true">*</span>
            </label>
            <input
              id={dateTimeId}
              name="scheduledAt"
              type="datetime-local"
              required
              min={toLocalDateTimeInputValue(Date.now())}
              value={scheduledLocal}
              onChange={(e) => onScheduledLocalChange(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-[#111] text-sm font-semibold text-[#111215] dark:text-white outline-none focus:border-emerald-600"
            />
          </div>

          <div className="flex items-start gap-2 pt-0.5">
            <input
              id={whatsappNotifyId}
              type="checkbox"
              checked={notifyWhatsApp}
              onChange={(e) => onNotifyWhatsAppChange(e.target.checked)}
              className="mt-0.5 accent-emerald-600 cursor-pointer"
            />
            <label
              htmlFor={whatsappNotifyId}
              className="text-xs font-semibold text-[#383A33] dark:text-gray-200 cursor-pointer"
            >
              {whatsappLabel}
            </label>
          </div>
        </div>
      )}
    </div>
  );
};

interface RescheduleScreeningDialogProps {
  screening: AiScreeningRecord | null;
  onClose: () => void;
  onSuccess?: (result: RescheduleScreeningResponse) => void | Promise<void>;
}

export const RescheduleScreeningDialog: React.FC<RescheduleScreeningDialogProps> = ({
  screening,
  onClose,
  onSuccess,
}) => {
  const titleId = useId();
  const languageId = useId();
  const durationId = useId();
  const noteId = useId();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef<boolean>(false);

  const [mode, setMode] = useState<'schedule' | 'call_now'>('schedule');
  const [scheduledLocal, setScheduledLocal] = useState<string>('');
  const [language, setLanguage] = useState<AiScreeningLanguage>('Auto');
  const [maxDurationSeconds, setMaxDurationSeconds] = useState<number>(180);
  const [note, setNote] = useState<string>('');
  const [notifyWhatsApp, setNotifyWhatsApp] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [cancelling, setCancelling] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [scheduledResult, setScheduledResult] = useState<RescheduleScreeningResponse | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (screening) {
      const hasFutureSuggested =
        Boolean(screening.callback_suggested_ms) &&
        Number(screening.callback_suggested_ms) > Date.now() + 60_000;
      const baseMs = hasFutureSuggested
        ? Number(screening.callback_suggested_ms)
        : screening.call_status === 'scheduled' &&
            screening.scheduled_for_ms &&
            screening.scheduled_for_ms > Date.now() + 60_000
          ? screening.scheduled_for_ms
          : Date.now() + 30 * 60 * 1000;
      setMode('schedule');
      setScheduledLocal(toLocalDateTimeInputValue(baseMs));
      setLanguage((screening.language as AiScreeningLanguage) || 'Auto');
      setMaxDurationSeconds(Number(screening.max_duration_seconds) || 180);
      setNote(
        screening.reschedule_note ||
          (screening.callback_time_text ? `Candidate suggested: ${screening.callback_time_text}` : '')
      );
      setNotifyWhatsApp(true);
      setError('');
      setScheduledResult(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [screening]);

  const handleClose = () => {
    setError('');
    setScheduledResult(null);
    onClose();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const rect = dialog.getBoundingClientRect();
    pressedOutsideRef.current =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const rect = dialog.getBoundingClientRect();
    const releasedOutside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (pressedOutsideRef.current && releasedOutside) {
      handleClose();
    }
    pressedOutsideRef.current = false;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!screening || submitting || cancelling) return;
    setError('');

    let scheduledAtIso: string | undefined;
    if (mode === 'schedule') {
      const parsedMs = new Date(scheduledLocal).getTime();
      if (!scheduledLocal || !Number.isFinite(parsedMs) || parsedMs < Date.now() - 60_000) {
        setError('Please pick a valid future date and time.');
        return;
      }
      scheduledAtIso = new Date(parsedMs).toISOString();
    }

    setSubmitting(true);
    try {
      const res = await rescheduleAiScreeningCall(screening.id, {
        mode,
        scheduledAtIso,
        language,
        maxDurationSeconds,
        note: note.trim(),
        notifyWhatsApp: mode === 'schedule' && notifyWhatsApp,
        phone: screening.candidate_phone,
      });

      if (onSuccess) {
        await onSuccess(res);
      }

      if (mode === 'schedule' && res.whatsappWebUrl && res.deliveryMode !== 'whatsapp_api') {
        setScheduledResult(res);
      } else {
        handleClose();
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to reschedule AI screening call.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelScheduled = async () => {
    if (!screening || screening.call_status !== 'scheduled' || cancelling || submitting) return;
    setError('');
    setCancelling(true);
    try {
      const res = await rescheduleAiScreeningCall(screening.id, {
        mode: 'cancel',
      });
      if (onSuccess) {
        await onSuccess(res);
      }
      handleClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel scheduled call.');
    } finally {
      setCancelling(false);
    }
  };

  const statusText = screening?.call_status?.replace(/_/g, ' ') || '';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as any)}
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      style={{ overscrollBehavior: 'contain' }}
      className="m-auto w-full max-w-xl rounded-2xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-[#141418] text-[#111215] dark:text-white p-0 shadow-2xl overflow-hidden backdrop:bg-black/55 backdrop:backdrop-blur-xs"
    >
      {screening && (
        <div className="flex flex-col max-h-[88vh]">
          <div className="px-5 py-4 border-b border-[#E4E7DC] dark:border-white/10 flex items-center justify-between gap-3 bg-[#F8F9F5] dark:bg-white/[0.03]">
            <div className="min-w-0">
              <h1 id={titleId} className="text-base font-black tracking-tight flex items-center gap-2">
                <CalendarClock size={17} className="text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span>
                  {screening.call_status === 'scheduled'
                    ? 'Update Scheduled AI Call'
                    : screening.callback_requested || screening.call_status === 'callback_requested'
                      ? 'Recall at Candidate’s Preferred Time'
                      : 'Reschedule Missed AI Screening Call'}
                </span>
              </h1>
              <p className="text-xs text-[#575A51] dark:text-gray-300 mt-0.5 truncate">
                {screening.candidate_name} ({screening.candidate_phone}) • {screening.job_title} •{' '}
                <span className="capitalize font-semibold">{statusText}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close reschedule dialog"
              className="size-8 rounded-lg border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-white/5 flex items-center justify-center text-[#575A51] dark:text-gray-300 hover:text-[#111215] dark:hover:text-white cursor-pointer shrink-0"
            >
              <X size={15} />
            </button>
          </div>

          {scheduledResult ? (
            <div className="p-5 space-y-4">
              <div className="rounded-xl border border-emerald-300 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 p-4 flex items-start gap-3">
                <CheckCircle2 size={18} className="text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <div className="font-black text-emerald-900 dark:text-emerald-200 text-sm">
                    Call Rescheduled for{' '}
                    {formatScheduledCallDateTime(
                      scheduledResult.screening.scheduled_for ||
                        scheduledResult.screening.scheduled_for_ms
                    )}
                  </div>
                  <p className="text-emerald-800 dark:text-emerald-300/90 leading-relaxed">
                    This candidate is queued for retry. When the slot becomes due, you can launch due calls from the AI Screening dashboard in one click (or via scheduled cron).
                  </p>
                </div>
              </div>

              {scheduledResult.whatsappMessage && (
                <div className="rounded-xl border border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03] p-3.5 space-y-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300">
                    Optional WhatsApp Reminder for Candidate
                  </div>
                  <p className="text-xs text-[#383A33] dark:text-gray-200 whitespace-pre-wrap leading-relaxed">
                    {scheduledResult.whatsappMessage}
                  </p>
                  {scheduledResult.whatsappWebUrl && (
                    <a
                      href={scheduledResult.whatsappWebUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
                    >
                      <MessageSquare size={13} />
                      <span>Send Reminder on WhatsApp</span>
                    </a>
                  )}
                </div>
              )}

              <div className="flex justify-end pt-2 border-t border-[#E4E7DC] dark:border-white/10">
                <button
                  type="button"
                  autoFocus
                  onClick={handleClose}
                  className="px-4 py-2 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-black hover:brightness-95 cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col overflow-hidden">
              <div className="p-5 overflow-y-auto space-y-4">
                {(screening.callback_requested ||
                  screening.callback_time_text ||
                  screening.callback_suggested_ms) && (
                  <div className="rounded-xl border border-violet-300 dark:border-violet-500/35 bg-violet-50 dark:bg-violet-500/10 p-3 text-xs space-y-1">
                    <div className="font-black text-violet-900 dark:text-violet-200 flex items-center gap-1.5">
                      <Clock size={13} className="shrink-0" />
                      <span>
                        Candidate Suggested Callback
                        {screening.callback_suggested_ms
                          ? `: ${formatScheduledCallDateTime(screening.callback_suggested_ms)}`
                          : ''}
                      </span>
                    </div>
                    {screening.callback_time_text && (
                      <p className="text-violet-800 dark:text-violet-300 leading-relaxed">
                        From call transcript: “{screening.callback_time_text}”
                      </p>
                    )}
                  </div>
                )}

                <CallTimingSelector
                  mode={mode}
                  onModeChange={setMode}
                  scheduledLocal={scheduledLocal}
                  onScheduledLocalChange={setScheduledLocal}
                  notifyWhatsApp={notifyWhatsApp}
                  onNotifyWhatsAppChange={setNotifyWhatsApp}
                  legend="Retry Timing"
                  callNowSubtitle="Redial immediately (bypasses 15m cooldown)"
                  scheduleSubtitle="Pick a better time slot & notify candidate"
                  order="schedule_first"
                  autoFocusFirst
                  suggestedCallbackMs={screening.callback_suggested_ms}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={languageId}
                      className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300 mb-1"
                    >
                      <Globe size={11} className="text-emerald-600" />
                      <span>Call Language</span>
                    </label>
                    <select
                      id={languageId}
                      value={language}
                      onChange={(e) => setLanguage(e.target.value as AiScreeningLanguage)}
                      className="w-full h-10 px-3 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-[#111] text-xs font-bold text-[#111215] dark:text-white outline-none focus:border-emerald-600 cursor-pointer"
                    >
                      <option value="Auto">Auto (Candidate Chooses on Call)</option>
                      <option value="English">English</option>
                      <option value="Hindi">Hindi</option>
                      <option value="Marathi">Marathi</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={durationId}
                      className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300 mb-1"
                    >
                      <Clock size={11} className="text-emerald-600" />
                      <span>Max Duration</span>
                    </label>
                    <select
                      id={durationId}
                      value={maxDurationSeconds}
                      onChange={(e) => setMaxDurationSeconds(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-[#111] text-xs font-bold text-[#111215] dark:text-white outline-none focus:border-emerald-600 cursor-pointer"
                    >
                      <option value={180}>3 minutes (Recommended)</option>
                      <option value={300}>5 minutes (Strict Cap)</option>
                      <option value={420}>7 minutes</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={noteId}
                    className="block text-[11px] font-bold uppercase tracking-wider text-[#575A51] dark:text-gray-300 mb-1"
                  >
                    Reschedule Note (Optional)
                  </label>
                  <input
                    id={noteId}
                    type="text"
                    maxLength={250}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="e.g. Candidate didn't pick up first ring; asked for afternoon slot"
                    className="w-full h-10 px-3 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-[#111] text-xs text-[#111215] dark:text-white outline-none focus:border-emerald-600"
                  />
                </div>

                {error && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="p-3 rounded-xl border border-rose-300 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-start gap-2"
                  >
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}
              </div>

              <div className="px-5 py-3.5 border-t border-[#E4E7DC] dark:border-white/10 bg-[#F8F9F5] dark:bg-white/[0.03] flex flex-wrap items-center justify-between gap-2">
                <div>
                  {screening.call_status === 'scheduled' && (
                    <button
                      type="button"
                      onClick={handleCancelScheduled}
                      disabled={cancelling || submitting}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-rose-800 dark:text-rose-300 text-xs font-bold hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                    >
                      {cancelling ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                      <span>{cancelling ? 'Cancelling...' : 'Cancel Slot'}</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleClose}
                    className="px-4 py-2 rounded-xl border border-[#E4E7DC] dark:border-white/15 bg-white dark:bg-white/5 text-xs font-bold text-[#111215] dark:text-gray-200 cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || cancelling}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D4F82C] border border-[#111215] text-[#111215] text-xs font-black hover:brightness-95 disabled:opacity-50 cursor-pointer"
                  >
                    {submitting ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : mode === 'call_now' ? (
                      <PhoneCall size={13} />
                    ) : (
                      <RefreshCw size={13} />
                    )}
                    <span>
                      {submitting
                        ? mode === 'call_now'
                          ? 'Dialing Candidate...'
                          : 'Saving Schedule...'
                        : mode === 'call_now'
                          ? 'Dial Candidate Now'
                          : screening.call_status === 'scheduled'
                            ? 'Save Updated Time'
                            : 'Confirm Reschedule'}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}
    </dialog>
  );
};

export default RescheduleScreeningDialog;
