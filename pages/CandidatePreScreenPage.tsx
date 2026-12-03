import React, { useEffect, useId, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  CheckCircle2,
  MapPin,
  Clock,
  IndianRupee,
  Globe,
  PhoneCall,
  Loader2,
  AlertTriangle,
  Building2,
} from 'lucide-react';
import {
  getPublicAiPreScreen,
  submitPublicAiPreScreen,
  PublicPreScreenView,
} from '../services/aiScreeningService';

const NOTICE_OPTIONS = [
  { label: 'Immediate / Serving Notice', days: 0 },
  { label: '15 Days', days: 15 },
  { label: '30 Days', days: 30 },
  { label: '60 Days', days: 60 },
  { label: '90 Days', days: 90 },
] as const;

export const CandidatePreScreenPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const formHeadingId = useId();
  const cityInputId = useId();
  const cityErrorId = useId();
  const currentCtcId = useId();
  const expectedCtcId = useId();
  const expectedCtcErrorId = useId();
  const consentCheckId = useId();

  const cityInputRef = useRef<HTMLInputElement | null>(null);
  const expectedCtcRef = useRef<HTMLInputElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [info, setInfo] = useState<PublicPreScreenView | null>(null);

  const [noticeDays, setNoticeDays] = useState<number>(30);
  const [noticeLabel, setNoticeLabel] = useState<string>('30 Days');
  const [currentLocation, setCurrentLocation] = useState<string>('');
  const [openToRelocate, setOpenToRelocate] = useState<'yes' | 'no'>('yes');
  const [currentCtcLpa, setCurrentCtcLpa] = useState<string>('');
  const [expectedCtcLpa, setExpectedCtcLpa] = useState<string>('');
  const [preferredLanguage, setPreferredLanguage] = useState<'English' | 'Hindi' | 'Marathi'>('English');
  const [willingAiCall, setWillingAiCall] = useState<boolean>(true);

  const [touched, setTouched] = useState<{ city?: boolean; expectedCtc?: boolean }>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submittedMsg, setSubmittedMsg] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!token) {
        setLoadError('Invalid pre-screening link.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError('');
      try {
        const res = await getPublicAiPreScreen(token);
        if (cancelled) return;
        setInfo(res.prescreen);
        if (res.prescreen.answers) {
          const a = res.prescreen.answers;
          if (a.current_location) setCurrentLocation(a.current_location);
          if (a.current_ctc_lpa) setCurrentCtcLpa(a.current_ctc_lpa);
          if (a.expected_ctc_lpa) setExpectedCtcLpa(a.expected_ctc_lpa);
          if (typeof a.notice_period_days === 'number') setNoticeDays(a.notice_period_days);
          if (a.notice_period_label) setNoticeLabel(a.notice_period_label);
          if (a.open_to_relocate === 'no') setOpenToRelocate('no');
          if (a.preferred_language === 'Hindi' || a.preferred_language === 'Marathi') {
            setPreferredLanguage(a.preferred_language);
          }
          if (a.willing_ai_call === false) setWillingAiCall(false);
        }
        if (res.prescreen.already_submitted) {
          setSubmittedMsg('Your availability and compensation details have already been shared with the hiring team.');
        }
      } catch (err: any) {
        if (!cancelled) {
          setLoadError(err?.message || 'Pre-screening link could not be loaded.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const showCityError = (Boolean(touched.city) || submitAttempted) && !currentLocation.trim();
  const expectedVal = Number(expectedCtcLpa);
  const showExpectedError =
    willingAiCall &&
    (Boolean(touched.expectedCtc) || submitAttempted) &&
    (!expectedCtcLpa.trim() || !Number.isFinite(expectedVal) || expectedVal < 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitAttempted(true);
    setSubmitError('');

    if (!currentLocation.trim()) {
      cityInputRef.current?.focus();
      return;
    }
    if (willingAiCall && (!expectedCtcLpa.trim() || !Number.isFinite(expectedVal) || expectedVal < 0)) {
      expectedCtcRef.current?.focus();
      return;
    }
    if (!token) return;

    setSubmitting(true);
    try {
      const res = await submitPublicAiPreScreen(token, {
        current_ctc_lpa: currentCtcLpa.trim() || '0',
        expected_ctc_lpa: expectedCtcLpa.trim() || '0',
        notice_period_days: noticeDays,
        notice_period_label: noticeLabel,
        current_location: currentLocation.trim(),
        open_to_relocate: openToRelocate,
        preferred_language: preferredLanguage,
        willing_ai_call: willingAiCall,
      });
      setSubmittedMsg(res.message);
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to save details. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8F9F5] text-[#111215] flex items-center justify-center p-6">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-[#575A51]">
          <Loader2 size={18} className="animate-spin text-emerald-600" />
          <span>Loading quick pre-screening check...</span>
        </div>
      </div>
    );
  }

  if (loadError || !info) {
    return (
      <div className="min-h-screen bg-[#F8F9F5] text-[#111215] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-[#E4E7DC] bg-white p-6 text-center space-y-3 shadow-xs">
          <AlertTriangle size={28} className="text-amber-600 mx-auto" />
          <h1 className="text-lg font-black">Pre-Screening Link Unavailable</h1>
          <p className="text-sm text-[#575A51]">
            {loadError || 'This link may have expired or been replaced.'}
          </p>
        </div>
      </div>
    );
  }

  if (submittedMsg) {
    return (
      <div className="min-h-screen bg-[#F8F9F5] text-[#111215] flex items-center justify-center p-4 sm:p-6">
        <div
          role="status"
          aria-live="polite"
          className="max-w-lg w-full rounded-2xl border border-[#E4E7DC] bg-white p-6 sm:p-8 text-center space-y-4 shadow-sm"
        >
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
            <CheckCircle2 size={26} />
          </div>
          <h1 className="text-xl font-black text-[#111215]">Thank you, {info.candidate_first_name}!</h1>
          <p className="text-sm text-[#575A51] leading-relaxed">{submittedMsg}</p>
          <div className="p-4 rounded-xl bg-[#F8F9F5] border border-[#E4E7DC] text-left text-xs space-y-1.5">
            <div className="font-bold text-[#111215]">Role: {info.job_title}</div>
            <div className="text-[#575A51]">Company: {info.company_name}</div>
            {noticeLabel && <div className="text-[#575A51]">Notice Period: {noticeLabel}</div>}
            {currentLocation && <div className="text-[#575A51]">Location: {currentLocation}</div>}
            {expectedCtcLpa && <div className="text-[#575A51]">Expected CTC: ₹{expectedCtcLpa} LPA</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8F9F5] text-[#111215] py-6 px-4 sm:px-6">
      <div className="max-w-xl mx-auto space-y-5">
        <div className="rounded-2xl border border-[#E4E7DC] bg-white p-5 sm:p-6 shadow-2xs space-y-2">
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-[#D4F82C]/40 border border-[#111215]/15 text-[11px] font-extrabold text-[#111215]">
            <Clock size={12} />
            <span>30-Second Pre-Screening Confirmation</span>
          </div>
          <h1 id={formHeadingId} className="text-xl sm:text-2xl font-black tracking-tight text-[#111215]">
            Hi {info.candidate_first_name}, confirm a few quick details
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-[#575A51]">
            <span className="inline-flex items-center gap-1.5 font-bold text-[#111215]">
              <Building2 size={13} className="text-emerald-700" />
              {info.job_title} • {info.company_name}
            </span>
            {info.job_location && (
              <span className="inline-flex items-center gap-1">
                <MapPin size={12} />
                {info.job_location}
              </span>
            )}
          </div>
        </div>

        <form
          method="post"
          noValidate
          aria-labelledby={formHeadingId}
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[#E4E7DC] bg-white p-5 sm:p-6 shadow-2xs space-y-6"
        >
          {/* Current City */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={cityInputId} className="text-sm font-bold text-[#111215]">
              Current City / Location <span aria-hidden="true" className="text-rose-600">*</span>
            </label>
            <input
              ref={cityInputRef}
              id={cityInputId}
              name="current_location"
              type="text"
              required
              autoComplete="address-level2"
              enterKeyHint="next"
              value={currentLocation}
              onChange={(e) => setCurrentLocation(e.target.value)}
              onBlur={() => setTouched((prev) => ({ ...prev, city: true }))}
              aria-invalid={showCityError}
              aria-describedby={showCityError ? cityErrorId : undefined}
              placeholder="e.g., Pune, Bengaluru, Mumbai"
              className={`min-h-[48px] px-3.5 rounded-xl border text-base font-medium bg-[#F8F9F5] outline-none transition-colors ${
                showCityError
                  ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600'
                  : 'border-[#D5D9CC] focus:border-[#111215]'
              }`}
            />
            {showCityError && (
              <p id={cityErrorId} className="text-xs font-semibold text-rose-700">
                Error: Please enter your current city so the team can match job location.
              </p>
            )}
          </div>

          {/* Relocation / Work Location Fit */}
          {info.job_location && (
            <fieldset className="space-y-2.5">
              <legend className="text-sm font-bold text-[#111215]">
                Are you comfortable working from {info.job_location}?
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  { value: 'yes' as const, label: `Yes, comfortable with ${info.job_location}` },
                  { value: 'no' as const, label: 'No, prefer another city / remote' },
                ].map((opt) => (
                  <label
                    key={opt.value}
                    className={`min-h-[48px] flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border cursor-pointer text-sm font-semibold transition-colors ${
                      openToRelocate === opt.value
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                        : 'border-[#E4E7DC] bg-[#F8F9F5] text-[#111215]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="open_to_relocate"
                      value={opt.value}
                      checked={openToRelocate === opt.value}
                      onChange={() => setOpenToRelocate(opt.value)}
                      className="accent-emerald-600 w-4 h-4 shrink-0"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {/* Notice Period */}
          <fieldset className="space-y-2.5">
            <legend className="text-sm font-bold text-[#111215]">
              Current Notice Period <span aria-hidden="true" className="text-rose-600">*</span>
            </legend>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {NOTICE_OPTIONS.map((opt) => {
                const selected = noticeDays === opt.days && noticeLabel === opt.label;
                return (
                  <label
                    key={opt.label}
                    className={`min-h-[48px] flex items-center gap-2 px-3 py-2 rounded-xl border cursor-pointer text-xs sm:text-sm font-semibold transition-colors ${
                      selected
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                        : 'border-[#E4E7DC] bg-[#F8F9F5] text-[#111215]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="notice_period"
                      value={String(opt.days)}
                      checked={selected}
                      onChange={() => {
                        setNoticeDays(opt.days);
                        setNoticeLabel(opt.label);
                      }}
                      className="accent-emerald-600 w-4 h-4 shrink-0"
                    />
                    <span>{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {/* Compensation */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={currentCtcId} className="text-sm font-bold text-[#111215] flex items-center gap-1">
                <IndianRupee size={13} className="text-[#575A51]" />
                <span>Current CTC (LPA)</span>
              </label>
              <input
                id={currentCtcId}
                name="current_ctc_lpa"
                type="text"
                inputMode="decimal"
                enterKeyHint="next"
                value={currentCtcLpa}
                onChange={(e) => setCurrentCtcLpa(e.target.value)}
                placeholder="e.g., 6.5 (0 if fresher)"
                className="min-h-[48px] px-3.5 rounded-xl border border-[#D5D9CC] focus:border-[#111215] text-base font-medium bg-[#F8F9F5] outline-none"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={expectedCtcId} className="text-sm font-bold text-[#111215] flex items-center gap-1">
                <IndianRupee size={13} className="text-[#575A51]" />
                <span>
                  Expected CTC (LPA) <span aria-hidden="true" className="text-rose-600">*</span>
                </span>
              </label>
              <input
                ref={expectedCtcRef}
                id={expectedCtcId}
                name="expected_ctc_lpa"
                type="text"
                inputMode="decimal"
                enterKeyHint="done"
                required={willingAiCall}
                value={expectedCtcLpa}
                onChange={(e) => setExpectedCtcLpa(e.target.value)}
                onBlur={() => setTouched((prev) => ({ ...prev, expectedCtc: true }))}
                aria-invalid={showExpectedError}
                aria-describedby={showExpectedError ? expectedCtcErrorId : undefined}
                placeholder="e.g., 8.5"
                className={`min-h-[48px] px-3.5 rounded-xl border text-base font-medium bg-[#F8F9F5] outline-none ${
                  showExpectedError
                    ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600'
                    : 'border-[#D5D9CC] focus:border-[#111215]'
                }`}
              />
              {showExpectedError && (
                <p id={expectedCtcErrorId} className="text-xs font-semibold text-rose-700">
                  Error: Enter a valid annual expected CTC number in LPA (e.g., 8.5).
                </p>
              )}
            </div>
          </div>

          {/* Preferred Interview Language */}
          <fieldset className="space-y-2.5">
            <legend className="text-sm font-bold text-[#111215] flex items-center gap-1.5">
              <Globe size={14} className="text-emerald-700" />
              <span>Preferred Voice Screening Language</span>
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {(['English', 'Hindi', 'Marathi'] as const).map((lang) => (
                <label
                  key={lang}
                  className={`min-h-[48px] flex items-center justify-center gap-2 px-3 py-2 rounded-xl border cursor-pointer text-sm font-bold transition-colors ${
                    preferredLanguage === lang
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                      : 'border-[#E4E7DC] bg-[#F8F9F5] text-[#111215]'
                  }`}
                >
                  <input
                    type="radio"
                    name="preferred_language"
                    value={lang}
                    checked={preferredLanguage === lang}
                    onChange={() => setPreferredLanguage(lang)}
                    className="accent-emerald-600 w-4 h-4 shrink-0"
                  />
                  <span>{lang}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* AI Voice Call Opt-In */}
          <div className="p-3.5 rounded-xl border border-[#E4E7DC] bg-[#F8F9F5] flex items-start gap-3">
            <input
              id={consentCheckId}
              name="willing_ai_call"
              type="checkbox"
              checked={willingAiCall}
              onChange={(e) => setWillingAiCall(e.target.checked)}
              className="mt-1 w-5 h-5 accent-emerald-600 shrink-0 cursor-pointer"
            />
            <label htmlFor={consentCheckId} className="text-xs sm:text-sm text-[#383A33] leading-relaxed cursor-pointer">
              <span className="font-bold text-[#111215] inline-flex items-center gap-1 mr-1">
                <PhoneCall size={13} className="text-emerald-700" />
                I agree to receive a quick 3-minute AI phone screening call
              </span>
              (with call recording for hiring evaluation). Uncheck if you are not currently looking.
            </label>
          </div>

          {submitError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl border border-rose-300 bg-rose-50 text-rose-800 text-xs font-semibold flex items-center gap-2"
            >
              <AlertTriangle size={15} className="shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-xl bg-[#111215] text-white text-sm font-extrabold hover:opacity-90 disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer transition-opacity"
          >
            {submitting && <Loader2 size={16} className="animate-spin" />}
            <span>{submitting ? 'Submitting Confirmation...' : 'Submit Quick Pre-Screen'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};

export default CandidatePreScreenPage;
