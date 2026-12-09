import { HttpError, getServerTimestamp } from './firebaseServer.js';
import { normalizePhoneToE164 } from './sarvamClient.js';
import { computeResumeJdMatchScore } from './questionGenerator.js';

function numEnv(name, fallback) {
  const val = Number(process.env[name]);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

function numEnvNonNeg(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const val = Number(raw);
  return Number.isFinite(val) && val >= 0 ? val : fallback;
}

export function getScreeningPolicyConfig() {
  const maxDurationSeconds = Math.min(900, Math.max(120, numEnv('SARVAM_MAX_CALL_DURATION_SEC', 420)));
  const defaultMaxDurationSeconds = Math.min(
    maxDurationSeconds,
    Math.max(120, numEnv('SARVAM_DEFAULT_CALL_DURATION_SEC', 180))
  );
  const minMatchRaw = Number(process.env.SARVAM_MIN_MATCH_SCORE);
  const defaultMinMatchScore =
    process.env.SARVAM_MIN_MATCH_SCORE !== undefined &&
    process.env.SARVAM_MIN_MATCH_SCORE !== '' &&
    Number.isFinite(minMatchRaw) &&
    minMatchRaw >= 0
      ? Math.min(100, Math.round(minMatchRaw))
      : 60;
  const dailyCallLimit = Math.floor(numEnv('SARVAM_DAILY_CALL_LIMIT', 100));
  const monthlyCallLimit = Math.floor(numEnv('SARVAM_MONTHLY_CALL_LIMIT', 2000));
  const duplicateWindowMinutes = Math.floor(numEnv('SARVAM_DUPLICATE_WINDOW_MINUTES', 15));
  const retentionDays = Math.floor(numEnv('SARVAM_RETENTION_DAYS', 90));
  const maxRecordingRetries = Math.floor(numEnv('SARVAM_MAX_RECORDING_RETRIES', 5));
  const sarvamCostPerMinInr = numEnvNonNeg('SARVAM_COST_PER_MIN_INR', 3.5);
  const telephonyCostPerMinInr = numEnvNonNeg('SARVAM_TELEPHONY_COST_PER_MIN_INR', 0.4);
  const platformMarginPerMinInr = numEnvNonNeg('SARVAM_PLATFORM_MARGIN_PER_MIN_INR', 2.0);
  const billedRatePerMinInr = Number(
    (sarvamCostPerMinInr + telephonyCostPerMinInr + platformMarginPerMinInr).toFixed(2)
  );

  return {
    maxDurationSeconds,
    defaultMaxDurationSeconds,
    defaultMinMatchScore,
    dailyCallLimit,
    monthlyCallLimit,
    duplicateWindowMinutes,
    retentionDays,
    maxRecordingRetries,
    sarvamCostPerMinInr,
    telephonyCostPerMinInr,
    platformMarginPerMinInr,
    billedRatePerMinInr,
  };
}

export function parseSalaryBudgetInrLpa(rawValue) {
  if (rawValue === null || rawValue === undefined) return null;
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue) || rawValue <= 0) return null;
    if (rawValue >= 50000) return Number((rawValue / 100000).toFixed(2));
    return Number(rawValue.toFixed(2));
  }

  const text = String(rawValue).trim().toLowerCase();
  if (!text || /unpaid|volunteer|negotiable|not\s*disclosed|tbd|competitive/i.test(text)) {
    return null;
  }

  const matches = Array.from(text.matchAll(/(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|lakh|lakhs|lac|lpa|l|cr|crore)?/gi));
  const vals = [];
  for (const m of matches) {
    const num = Number(String(m[1]).replace(/,/g, ''));
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'cr' || unit === 'crore') vals.push(num * 100);
    else if (unit === 'k') vals.push(num * 1000);
    else vals.push(num);
  }

  if (vals.length === 0) return null;
  const maxNum = Math.max(...vals);
  const isMonthly = /\/\s*m(?:o|onth)?\b|per\s*month|monthly|\bpm\b/i.test(text);

  if (isMonthly) {
    const monthlyRupees = maxNum < 500 ? maxNum * 1000 : maxNum;
    return Number(((monthlyRupees * 12) / 100000).toFixed(2));
  }

  if (maxNum >= 50000) {
    return Number((maxNum / 100000).toFixed(2));
  }
  return Number(maxNum.toFixed(2));
}

export function parseNoticeDays(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue >= 0 ? Math.round(rawValue) : null;
  }

  const text = String(rawValue).trim().toLowerCase();
  if (!text) return null;
  if (/immediate|imm\b|available now|right away|0\s*days?/i.test(text)) return 0;
  if (/serving/i.test(text) && !/\d/.test(text)) return 15;

  const match = text.match(/(\d+(?:\.\d+)?)\s*(month|months|mo|week|weeks|wk|day|days|d\b)?/i);
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = (match[2] || 'day').toLowerCase();
  if (unit.startsWith('mo')) return Math.round(val * 30);
  if (unit.startsWith('w')) return Math.round(val * 7);
  return Math.round(val);
}

export async function getTeamScreeningSettings(db, teamId) {
  const policy = getScreeningPolicyConfig();
  const defaults = {
    min_match_score: policy.defaultMinMatchScore,
    require_prescreen_before_call: false,
    auto_schedule_callbacks: true,
    default_max_duration_seconds: policy.defaultMaxDurationSeconds,
  };

  if (!db || !teamId) return defaults;
  try {
    const snap = await db.collection('ai_screening_settings').doc(String(teamId)).get();
    if (!snap.exists) return defaults;
    const data = snap.data() || {};
    const minScoreNum = Number(data.min_match_score);
    const durNum = Number(data.default_max_duration_seconds);
    return {
      min_match_score:
        data.min_match_score !== undefined &&
        data.min_match_score !== null &&
        Number.isFinite(minScoreNum) &&
        minScoreNum >= 0
          ? Math.min(100, Math.round(minScoreNum))
          : defaults.min_match_score,
      require_prescreen_before_call: Boolean(data.require_prescreen_before_call),
      auto_schedule_callbacks:
        data.auto_schedule_callbacks !== undefined
          ? Boolean(data.auto_schedule_callbacks)
          : defaults.auto_schedule_callbacks,
      default_max_duration_seconds:
        Number.isFinite(durNum) && durNum >= 120
          ? Math.min(policy.maxDurationSeconds, Math.round(durNum))
          : defaults.default_max_duration_seconds,
      updated_at_ms: data.updated_at_ms || null,
    };
  } catch {
    return defaults;
  }
}

export function evaluatePreScreenDisqualifiers({
  answers = {},
  job = {},
  customBudgetMaxLpa = null,
  customMaxNoticeDays = null,
}) {
  const reasons = [];
  const budgetMaxLpa =
    Number(customBudgetMaxLpa) > 0
      ? Number(customBudgetMaxLpa)
      : parseSalaryBudgetInrLpa(
          job?.maxSalary ?? job?.budgetMaxLpa ?? job?.salaryRange ?? job?.salary
        );
  const expectedCtcLpa = parseSalaryBudgetInrLpa(answers?.expected_ctc_lpa);

  if (budgetMaxLpa && expectedCtcLpa && expectedCtcLpa > Number((budgetMaxLpa * 1.1).toFixed(2))) {
    reasons.push(
      `Expected CTC (₹${expectedCtcLpa} LPA) exceeds job budget (₹${budgetMaxLpa} LPA).`
    );
  }

  const maxNoticeDays =
    Number(customMaxNoticeDays) > 0
      ? Number(customMaxNoticeDays)
      : parseNoticeDays(job?.maxNoticeDays ?? job?.maxNoticePeriod ?? job?.noticePeriod);
  const candNoticeDays = parseNoticeDays(
    answers?.notice_period_days ?? answers?.notice_period_label ?? answers?.noticePeriod
  );

  if (maxNoticeDays !== null && candNoticeDays !== null && candNoticeDays > maxNoticeDays) {
    reasons.push(`Notice period (${candNoticeDays} days) exceeds limit (${maxNoticeDays} days).`);
  }

  const workMode = String(job?.workMode || job?.workType || job?.locationType || '').toLowerCase();
  const jobLoc = String(job?.location || job?.city || '').trim();
  const isRemoteRole =
    workMode.includes('remote') ||
    /remote|anywhere|pan\s*india|all\s*india|work\s*from\s*home|wfh/i.test(jobLoc);
  const openToRelocate = String(answers?.open_to_relocate || '').toLowerCase();
  const candCity = String(answers?.current_location || '').trim().toLowerCase();

  if (
    !isRemoteRole &&
    jobLoc &&
    openToRelocate === 'no' &&
    candCity &&
    !jobLoc.toLowerCase().includes(candCity) &&
    !candCity.includes(jobLoc.toLowerCase())
  ) {
    reasons.push(`Candidate declined onsite/relocation for ${jobLoc} (${answers.current_location}).`);
  }

  if (answers?.willing_ai_call === false) {
    reasons.push('Candidate indicated they are not available for the AI screening call.');
  }

  return {
    passed: reasons.length === 0,
    disqualified: reasons.length > 0,
    reasons,
    budgetMaxLpa,
    expectedCtcLpa,
    maxNoticeDays,
    candNoticeDays,
  };
}

export function getDateKeys(now = new Date()) {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  return {
    dayKey: `${yyyy}-${mm}-${dd}`,
    monthKey: `${yyyy}-${mm}`,
  };
}

export function computeEstimatedCostInr(durationSeconds = 0) {
  const cfg = getScreeningPolicyConfig();
  const secs = Math.max(0, Number(durationSeconds) || 0);
  if (secs <= 0) {
    return {
      billableMinutes: 0,
      sarvamCostInr: 0,
      telephonyCostInr: 0,
      baseCostInr: 0,
      marginInr: 0,
      totalCostInr: 0,
    };
  }
  const billableMinutes = Math.ceil(secs / 60);
  const sarvamCostInr = Number((billableMinutes * cfg.sarvamCostPerMinInr).toFixed(2));
  const telephonyCostInr = Number((billableMinutes * cfg.telephonyCostPerMinInr).toFixed(2));
  const baseCostInr = Number((sarvamCostInr + telephonyCostInr).toFixed(2));
  const marginInr = Number((billableMinutes * cfg.platformMarginPerMinInr).toFixed(2));
  return {
    billableMinutes,
    sarvamCostInr,
    telephonyCostInr,
    baseCostInr,
    marginInr,
    totalCostInr: Number((baseCostInr + marginInr).toFixed(2)),
  };
}

export function computeNextRetryDelayMs(retryCount) {
  // Controlled exponential backoff: 15s, 45s, 2m, 5m, 10m
  const scheduleMs = [15_000, 45_000, 120_000, 300_000, 600_000];
  const idx = Math.min(scheduleMs.length - 1, Math.max(0, Number(retryCount) || 0));
  return scheduleMs[idx];
}

export async function resolveCandidateRecord(db, candidateId, emailHint = '') {
  const id = String(candidateId || '').trim();
  const cleanEmail = String(emailHint || '').trim().toLowerCase();

  if (id) {
    const [dumpSnap, legacyDumpSnap, candAppSnap, jobAppSnap] = await Promise.all([
      db.collection('resumeDumpCandidates').doc(id).get(),
      db.collection('resumeDump').doc(id).get(),
      db.collection('candidateApplications').doc(id).get(),
      db.collection('jobApplications').doc(id).get(),
    ]);

    if (dumpSnap.exists) {
      const data = dumpSnap.data();
      return { id: dumpSnap.id, collection: 'resumeDumpCandidates', ...data, ...(data.profile || {}) };
    }
    if (legacyDumpSnap.exists) {
      const data = legacyDumpSnap.data();
      return { id: legacyDumpSnap.id, collection: 'resumeDump', ...data, ...(data.profile || {}) };
    }
    if (candAppSnap.exists) {
      const data = candAppSnap.data();
      const email = String(data.candidateEmail || cleanEmail || '').trim().toLowerCase();
      let enriched = {};
      if (email) {
        const byEmail = await db
          .collection('resumeDumpCandidates')
          .where('email', '==', email)
          .limit(1)
          .get();
        if (!byEmail.empty) {
          const d = byEmail.docs[0].data();
          enriched = { ...d, ...(d.profile || {}) };
        }
      }
      return {
        ...enriched,
        id: candAppSnap.id,
        collection: 'candidateApplications',
        name: enriched.name || data.candidateName || '',
        email: enriched.email || email,
        phone: enriched.phone || data.candidatePhone || '',
        ...(data.candidateDetails || {}),
        aiCallConsentStatus: data.aiCallConsentStatus || enriched.aiCallConsentStatus,
        aiCallConsentAt: data.aiCallConsentAt || enriched.aiCallConsentAt,
        aiCallConsentId: data.aiCallConsentId || enriched.aiCallConsentId,
        preferredScreeningLanguage:
          data.preferredScreeningLanguage || enriched.preferredScreeningLanguage,
        recruiterUID: data.recruiterUID || enriched.recruiterUID,
        teamId: data.teamId || enriched.teamId,
      };
    }
    if (jobAppSnap.exists) {
      const data = jobAppSnap.data();
      return {
        id: jobAppSnap.id,
        collection: 'jobApplications',
        name: data.candidateName || data.name || '',
        email: data.candidateEmail || data.email || '',
        phone: data.candidatePhone || data.phone || '',
        ...(data.candidateDetails || {}),
        ...data,
      };
    }
  }

  if (cleanEmail) {
    const snap = await db
      .collection('resumeDumpCandidates')
      .where('email', '==', cleanEmail)
      .limit(1)
      .get();
    if (!snap.empty) {
      const d = snap.docs[0].data();
      return { id: snap.docs[0].id, collection: 'resumeDumpCandidates', ...d, ...(d.profile || {}) };
    }
  }

  return null;
}

export async function resolveJobRecord(db, jobId) {
  const id = String(jobId || '').trim();
  if (!id) return null;

  const [intSnap, jobSnap] = await Promise.all([
    db.collection('interviews').doc(id).get(),
    db.collection('jobs').doc(id).get(),
  ]);

  if (intSnap.exists) {
    return { id: intSnap.id, collection: 'interviews', ...intSnap.data() };
  }
  if (jobSnap.exists) {
    return { id: jobSnap.id, collection: 'jobs', ...jobSnap.data() };
  }
  return null;
}

export async function resolveConsentStatus(db, candidate, candidateId) {
  const directStatus = String(candidate?.aiCallConsentStatus || '').toLowerCase();
  if (directStatus === 'granted') {
    return {
      status: 'granted',
      consentRecordId: candidate.aiCallConsentId || null,
      method: candidate.aiCallConsentMethod || 'profile_record',
    };
  }
  if (directStatus === 'declined' || directStatus === 'revoked') {
    return {
      status: directStatus,
      consentRecordId: candidate.aiCallConsentId || null,
      method: candidate.aiCallConsentMethod || 'profile_record',
    };
  }

  // Fallback: check candidateConsents collection by candidateId or email
  const cleanEmail = String(candidate?.email || '').trim().toLowerCase();
  const cleanPhone = normalizePhoneToE164(candidate?.phone || candidate?.phoneNumber || '');

  const checks = [];
  if (candidateId) {
    checks.push(
      db
        .collection('candidateConsents')
        .where('candidateId', '==', String(candidateId))
        .limit(5)
        .get()
    );
  }
  if (cleanEmail) {
    checks.push(
      db
        .collection('candidateConsents')
        .where('candidateEmail', '==', cleanEmail)
        .limit(5)
        .get()
    );
  }

  const snaps = await Promise.all(checks);
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      const data = doc.data();
      const hasAiVoiceConsent =
        data.aiVoiceCallConsent === true ||
        data.consentType === 'ai_voice_screening' ||
        (Array.isArray(data.acceptedItemIds) &&
          data.acceptedItemIds.includes('ai_voice_call') &&
          data.acceptedItemIds.includes('call_recording'));

      if (hasAiVoiceConsent && data.status === 'accepted') {
        return {
          status: 'granted',
          consentRecordId: doc.id,
          method: data.consentMethod || 'candidateConsents',
        };
      }
      if (hasAiVoiceConsent && (data.status === 'declined' || data.status === 'revoked')) {
        return {
          status: data.status,
          consentRecordId: doc.id,
          method: data.consentMethod || 'candidateConsents',
        };
      }
    }
  }

  if (cleanPhone && candidate?.aiVoiceConsentAccepted === true) {
    return {
      status: 'granted',
      consentRecordId: null,
      method: 'candidate_checkbox',
    };
  }

  return {
    status: 'pending',
    consentRecordId: null,
    method: null,
  };
}

export async function resolveCandidatePreScreen(db, candidate, candidateId, jobId) {
  const cid = String(candidateId || candidate?.id || '').trim();
  const jid = String(jobId || '').trim();

  if (db && cid) {
    try {
      const snap = await db
        .collection('ai_prescreens')
        .where('candidate_id', '==', cid)
        .limit(10)
        .get();

      if (!snap.empty) {
        const docs = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() || {}) }))
          .filter((d) => !jid || !d.job_id || d.job_id === jid)
          .sort((a, b) => (b.submitted_at_ms || b.created_at_ms || 0) - (a.submitted_at_ms || a.created_at_ms || 0));

        if (docs[0]) {
          return {
            token: docs[0].token || docs[0].id,
            status: docs[0].status || 'sent',
            answers: docs[0].answers || null,
            disqualification_reasons: docs[0].disqualification_reasons || [],
            submitted_at: docs[0].submitted_at || null,
          };
        }
      }
    } catch {
      // Fallback gracefully to candidate profile metadata
    }
  }

  const profileStatus = String(candidate?.preScreenStatus || '').toLowerCase();
  const profileJobId = String(candidate?.preScreenJobId || '').trim();
  if (profileStatus && (!jid || !profileJobId || profileJobId === jid)) {
    return {
      token: candidate?.preScreenToken || null,
      status: profileStatus,
      answers: candidate?.preScreenAnswers || null,
      disqualification_reasons: candidate?.preScreenDisqualificationReasons || [],
      submitted_at: candidate?.preScreenAt || null,
    };
  }

  return null;
}

export async function validateCallEligibility({
  db,
  actor,
  candidate,
  candidateId,
  job,
  jobId,
  requestedMaxDuration,
  ignoreDuplicateCheck = false,
  bypassMatchGate = false,
  bypassPreScreenGate = false,
}) {
  const policy = getScreeningPolicyConfig();

  if (!candidate) {
    throw new HttpError(404, 'Candidate profile not found.', 'CANDIDATE_NOT_FOUND');
  }
  if (!job) {
    throw new HttpError(404, 'Job description not found.', 'JOB_NOT_FOUND');
  }

  const rawPhone =
    candidate.phone || candidate.phoneNumber || candidate.candidatePhone || candidate.contactNumber || '';
  const e164Phone = normalizePhoneToE164(rawPhone);
  if (!e164Phone) {
    throw new HttpError(
      400,
      'Valid candidate phone number is required before initiating an outbound AI screening call.',
      'INVALID_PHONE'
    );
  }

  const consent = await resolveConsentStatus(db, candidate, candidateId);
  if (consent.status === 'declined' || consent.status === 'revoked') {
    throw new HttpError(
      403,
      'Candidate declined or revoked AI voice screening and call recording consent.',
      'CONSENT_DECLINED'
    );
  }

  const requirePreCallConsent =
    String(process.env.SARVAM_REQUIRE_PRECALL_CONSENT || '').toLowerCase() === 'true';
  if (requirePreCallConsent && consent.status !== 'granted') {
    throw new HttpError(
      403,
      'Documented candidate consent for AI phone screening and call recording is required before placing a call.',
      'CONSENT_REQUIRED'
    );
  }

  if (candidate.isBlocked || candidate.isBanned) {
    throw new HttpError(403, 'Blocked or banned candidates cannot be called.', 'CANDIDATE_BLOCKED');
  }

  const [teamSettings, preScreen] = await Promise.all([
    getTeamScreeningSettings(db, actor?.teamId),
    resolveCandidatePreScreen(db, candidate, candidateId, jobId),
  ]);

  const enrichedCandidate =
    preScreen?.answers && !candidate?.preScreenAnswers
      ? {
          ...candidate,
          preScreenStatus: preScreen.status,
          preScreenAnswers: preScreen.answers,
          currentCTC: candidate.currentCTC || preScreen.answers.current_ctc_lpa,
          expectedCTC: candidate.expectedCTC || preScreen.answers.expected_ctc_lpa,
          noticePeriod: candidate.noticePeriod || preScreen.answers.notice_period_label,
          currentCity: candidate.currentCity || preScreen.answers.current_location,
        }
      : candidate;

  const matchEval = computeResumeJdMatchScore(enrichedCandidate, job);
  const preScreenStatus = String(preScreen?.status || '').toLowerCase();

  // Block candidates explicitly disqualified by Notice Period, CTC Budget, or Location
  if (preScreenStatus === 'disqualified') {
    const reasonText =
      (preScreen.disqualification_reasons || [])[0] ||
      'Candidate failed pre-screening disqualifiers (CTC / Notice / Location).';
    throw new HttpError(
      403,
      `Blocked to save cost — Pre-Screen Disqualified: ${reasonText}`,
      'PRESCREEN_DISQUALIFIED'
    );
  }

  // Optional strict workspace rule: require WhatsApp/Link Pre-Screen before dialing anyone
  if (teamSettings.require_prescreen_before_call && preScreenStatus !== 'passed' && !bypassPreScreenGate) {
    throw new HttpError(
      403,
      'Pre-Screen Required: Send the 30-sec WhatsApp / Link Pre-Screen to confirm Notice Period, CTC, and Location before calling.',
      'PRESCREEN_REQUIRED'
    );
  }

  // Auto-screen Resume Match threshold gate (skipped if pre-screen already passed or explicitly overridden)
  const minMatch = Number(teamSettings.min_match_score || 0);
  if (minMatch > 0 && matchEval.overallScore < minMatch && preScreenStatus !== 'passed' && !bypassMatchGate) {
    throw new HttpError(
      403,
      `Auto-Screen Cost Guard: Resume JD match is ${matchEval.overallScore}% (below ${minMatch}% threshold). Send WhatsApp Pre-Screen link first or override threshold.`,
      'LOW_MATCH_SCORE'
    );
  }

  // Check duplicate / active calls
  if (!ignoreDuplicateCheck) {
    const existingSnap = await db
      .collection('ai_screenings')
      .where('candidate_id', '==', String(candidateId))
      .limit(20)
      .get();

    const nowMs = Date.now();
    const cooldownMs = policy.duplicateWindowMinutes * 60 * 1000;

    for (const d of existingSnap.docs) {
      const s = d.data();
      if (s.job_id !== String(jobId)) continue;

      if (['initiated', 'ringing', 'in_progress', 'queued'].includes(s.call_status)) {
        throw new HttpError(
          409,
          'An AI screening call is already active for this candidate and job.',
          'DUPLICATE_ACTIVE_CALL'
        );
      }

      const createdAtMs =
        typeof s.created_at?.toMillis === 'function'
          ? s.created_at.toMillis()
          : s.created_at_ms || 0;

      const retryableStatuses = new Set([
        'failed',
        'no_answer',
        'busy',
        'disconnected',
        'callback_requested',
        'scheduled',
        'cancelled',
      ]);

      if (createdAtMs && nowMs - createdAtMs < cooldownMs && !retryableStatuses.has(s.call_status)) {
        const waitMins = Math.max(1, Math.ceil((cooldownMs - (nowMs - createdAtMs)) / 60000));
        throw new HttpError(
          409,
          `A screening call for this candidate and job was already placed recently. Please wait ${waitMins} minute(s) to prevent duplicate billing.`,
          'DUPLICATE_COOLDOWN'
        );
      }
    }
  }

  // Check daily & monthly team call limits
  const { dayKey, monthKey } = getDateKeys();
  const [dailySnap, monthlySnap] = await Promise.all([
    db.collection('ai_screening_usage_daily').doc(`${actor.teamId}_${dayKey}`).get(),
    db.collection('ai_screening_usage').doc(`${actor.teamId}_${monthKey}`).get(),
  ]);

  const dailyCount = dailySnap.exists ? Number(dailySnap.data()?.calls_initiated || 0) : 0;
  const monthlyCount = monthlySnap.exists ? Number(monthlySnap.data()?.calls_initiated || 0) : 0;

  if (dailyCount >= policy.dailyCallLimit) {
    throw new HttpError(
      429,
      `Daily AI voice screening call limit (${policy.dailyCallLimit}/day) reached for your team.`,
      'DAILY_LIMIT_REACHED'
    );
  }

  if (monthlyCount >= policy.monthlyCallLimit) {
    throw new HttpError(
      429,
      `Monthly AI voice screening call limit (${policy.monthlyCallLimit}/month) reached for your team.`,
      'MONTHLY_LIMIT_REACHED'
    );
  }

  const maxDurationSeconds = Math.min(
    policy.maxDurationSeconds,
    Math.max(
      120,
      Number(requestedMaxDuration) || teamSettings.default_max_duration_seconds || policy.defaultMaxDurationSeconds
    )
  );

  return {
    e164Phone,
    consent,
    maxDurationSeconds,
    policy,
    dailyCount,
    monthlyCount,
    matchEval,
    preScreen,
    teamSettings,
    enrichedCandidate,
  };
}

export async function incrementUsageCounters(db, teamId, updates) {
  const { dayKey, monthKey } = getDateKeys();
  const dailyRef = db.collection('ai_screening_usage_daily').doc(`${teamId}_${dayKey}`);
  const monthlyRef = db.collection('ai_screening_usage').doc(`${teamId}_${monthKey}`);

  await db.runTransaction(async (tx) => {
    const [dSnap, mSnap] = await Promise.all([tx.get(dailyRef), tx.get(monthlyRef)]);
    const dPrev = dSnap.exists ? dSnap.data() : {};
    const mPrev = mSnap.exists ? mSnap.data() : {};

    const addInitiated = Number(updates.callsInitiated || 0);
    const addConnected = Number(updates.callsConnected || 0);
    const addFailed = Number(updates.callsFailed || 0);
    const addDuration = Number(updates.durationSeconds || 0);
    const addCost = Number(updates.estimatedCostInr || 0);

    tx.set(
      dailyRef,
      {
        team_id: teamId,
        day: dayKey,
        calls_initiated: (Number(dPrev.calls_initiated) || 0) + addInitiated,
        calls_connected: (Number(dPrev.calls_connected) || 0) + addConnected,
        calls_failed: (Number(dPrev.calls_failed) || 0) + addFailed,
        total_duration_seconds: (Number(dPrev.total_duration_seconds) || 0) + addDuration,
        estimated_cost_inr: Number(((Number(dPrev.estimated_cost_inr) || 0) + addCost).toFixed(2)),
        updated_at: getServerTimestamp(),
      },
      { merge: true }
    );

    tx.set(
      monthlyRef,
      {
        team_id: teamId,
        month: monthKey,
        calls_initiated: (Number(mPrev.calls_initiated) || 0) + addInitiated,
        calls_connected: (Number(mPrev.calls_connected) || 0) + addConnected,
        calls_failed: (Number(mPrev.calls_failed) || 0) + addFailed,
        total_duration_seconds: (Number(mPrev.total_duration_seconds) || 0) + addDuration,
        estimated_cost_inr: Number(((Number(mPrev.estimated_cost_inr) || 0) + addCost).toFixed(2)),
        updated_at: getServerTimestamp(),
      },
      { merge: true }
    );
  });
}
