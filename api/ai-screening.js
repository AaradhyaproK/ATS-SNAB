import crypto from 'node:crypto';
import {
  HttpError,
  authenticateRecruiterRequest,
  canAccessRecord,
  getAdminDb,
  getServerTimestamp,
} from './_lib/firebaseServer.js';
import {
  getSarvamConfig,
  getSarvamAgentRuntimeInfo,
  normalizePhoneToE164,
  normalizeSarvamAttemptId,
  normalizeSarvamLanguage,
  createSarvamOutboundCall,
  verifySarvamWebhookSignature,
  fetchSarvamAttempts,
} from './_lib/sarvamClient.js';
import {
  getShortLivedRecordingUrl,
  streamPrivateRecordingFromS3,
  deletePrivateRecording,
  resolveViewableDocumentUrl,
} from './_lib/s3PrivateStorage.js';
import {
  buildSanitizedScreeningContext,
  computeResumeJdMatchScore,
  generatePersonalizedScreeningQuestions,
  buildSarvamAgentVariables,
  createEmptyExtractedAnswers,
} from './_lib/questionGenerator.js';
import {
  getScreeningPolicyConfig,
  getTeamScreeningSettings,
  resolveCandidatePreScreen,
  evaluatePreScreenDisqualifiers,
  parseSalaryBudgetInrLpa,
  parseNoticeDays,
  getDateKeys,
  resolveCandidateRecord,
  resolveJobRecord,
  resolveConsentStatus,
  validateCallEligibility,
  incrementUsageCounters,
} from './_lib/screeningPolicy.js';
import {
  ACTIVE_CALL_STATUSES,
  cleanFailureReason,
  isActiveCallStatus,
  mapSarvamStatus,
  processCompletedOrUpdatedAttempt,
  syncScreeningWithSarvamIfNeeded,
} from './_lib/screeningSync.js';
import {
  handleInboundOnStartFallback,
  ingestRecentInboundSarvamAttempts,
  isInboundSarvamPayload,
  upsertInboundScreeningFromSarvamPayload,
} from './_lib/inboundScreening.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRequestBody(req) {
  if (Buffer.isBuffer(req.rawBody)) {
    const rawStr = req.rawBody.toString('utf8');
    let parsed = req.body;
    if (!parsed || (typeof parsed === 'object' && Object.keys(parsed).length === 0)) {
      try {
        parsed = rawStr ? JSON.parse(rawStr) : {};
      } catch {
        parsed = {};
      }
    }
    return { rawBuffer: req.rawBody, body: parsed || {} };
  }

  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && Object.keys(req.body).length > 0) {
    const rawBuffer = Buffer.from(JSON.stringify(req.body), 'utf8');
    return { rawBuffer, body: req.body };
  }

  if (typeof req.body === 'string' && req.body.length > 0) {
    const rawBuffer = Buffer.from(req.body, 'utf8');
    let parsed = {};
    try {
      parsed = JSON.parse(req.body);
    } catch {
      parsed = {};
    }
    return { rawBuffer, body: parsed };
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const rawBuffer = Buffer.concat(chunks);
  const rawStr = rawBuffer.toString('utf8');
  let parsed = {};
  if (rawStr) {
    try {
      parsed = JSON.parse(rawStr);
    } catch {
      parsed = {};
    }
  }
  return { rawBuffer, body: parsed };
}

function parseRoute(req) {
  const query = req.query || {};
  const explicitRoute = String(query.route || '').trim();
  const explicitId = String(query.id || '').trim();
  if (explicitRoute) {
    return { route: explicitRoute, id: explicitId };
  }

  const rawUrl = String(req.url || '');
  const pathname = rawUrl.split('?')[0];

  if (pathname === '/api/ai-screening/start') return { route: 'start', id: '' };
  if (pathname === '/api/ai-screening/on-start') return { route: 'on-start', id: '' };
  if (pathname === '/api/ai-screening/webhook') return { route: 'webhook', id: '' };
  if (pathname === '/api/ai-screening/usage') return { route: 'usage', id: '' };
  if (pathname === '/api/ai-screening/consent') return { route: 'consent', id: '' };
  if (pathname === '/api/ai-screening/settings') return { route: 'settings', id: '' };
  if (pathname === '/api/ai-screening/process-scheduled') return { route: 'process-scheduled', id: '' };
  if (pathname === '/api/ai-screening/prescreen/create') return { route: 'prescreen-create', id: '' };

  let m = pathname.match(/^\/api\/ai-screening\/public\/prescreen\/([^/]+)$/);
  if (m) return { route: 'public-prescreen', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/public\/([^/]+)\/recording$/);
  if (m) return { route: 'public-recording', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/public\/([^/]+)$/);
  if (m) return { route: 'public-detail', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)\/share$/);
  if (m) return { route: 'share', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)\/transcript$/);
  if (m) return { route: 'transcript', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)\/recording$/);
  if (m) return { route: 'recording', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)\/review$/);
  if (m) return { route: 'review', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)\/sync$/);
  if (m) return { route: 'sync', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)\/reschedule$/);
  if (m) return { route: 'reschedule', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/ai-screening\/([^/]+)$/);
  if (m) return { route: 'detail', id: decodeURIComponent(m[1]) };

  m = pathname.match(/^\/api\/candidates\/([^/]+)\/ai-screenings$/);
  if (m) return { route: 'candidate-list', id: decodeURIComponent(m[1]) };

  return { route: '', id: '' };
}

function serializeScreeningForClient(docData) {
  if (!docData) return null;
  const {
    recording_storage_key,
    recording_sha256,
    final_agent_variables,
    sanitized_context_json,
    ...safeFields
  } = docData;

  const normalizeTs = (val) => {
    if (!val) return null;
    if (typeof val?.toDate === 'function') return val.toDate().toISOString();
    if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000).toISOString();
    return val;
  };

  return {
    ...safeFields,
    call_direction: safeFields.call_direction === 'inbound' ? 'inbound' : 'outbound',
    is_new_caller: Boolean(safeFields.is_new_caller),
    failure_reason: cleanFailureReason(safeFields.failure_reason),
    callback_suggested_iso: normalizeTs(safeFields.callback_suggested_iso),
    scheduled_for: normalizeTs(safeFields.scheduled_for),
    rescheduled_for: normalizeTs(safeFields.rescheduled_for),
    rescheduled_at: normalizeTs(safeFields.rescheduled_at),
    cancelled_at: normalizeTs(safeFields.cancelled_at),
    created_at: normalizeTs(safeFields.created_at) || (safeFields.created_at_ms ? new Date(safeFields.created_at_ms).toISOString() : null),
    updated_at: normalizeTs(safeFields.updated_at) || (safeFields.updated_at_ms ? new Date(safeFields.updated_at_ms).toISOString() : null),
    has_recording: Boolean(recording_storage_key && safeFields.recording_status === 'available'),
    context_summary: sanitized_context_json
      ? {
          resume_analysis_status: sanitized_context_json.resume_analysis_status,
          total_experience_years: sanitized_context_json.total_experience_years,
          current_role: sanitized_context_json.current_role,
          current_company: sanitized_context_json.current_company,
          candidate_skills: sanitized_context_json.technical_skills || [],
          candidate_projects: (sanitized_context_json.projects || []).map((p) =>
            typeof p === 'string' ? p : p?.name || ''
          ).filter(Boolean),
          required_skills: sanitized_context_json.required_skills || [],
          required_experience: sanitized_context_json.required_experience || '',
          job_location: sanitized_context_json.job_location || '',
          salary_range: sanitized_context_json.salary_range || '',
          company_details: sanitized_context_json.company_details || '',
          employment_type: sanitized_context_json.employment_type || '',
          work_mode: sanitized_context_json.work_mode || '',
          department: sanitized_context_json.department || '',
          qualifications: sanitized_context_json.qualifications || '',
          custom_fields: sanitized_context_json.custom_fields || [],
        }
      : null,
    final_agent_variables_keys: final_agent_variables ? Object.keys(final_agent_variables) : [],
  };
}

export function serializeScreeningForList(docData) {
  const full = serializeScreeningForClient(docData);
  if (!full) return null;
  const {
    candidate_resume_text,
    transcript_json,
    questions_json,
    structured_summary_json,
    candidate_profile_snapshot,
    screening_summary,
    context_summary,
    ...rest
  } = full;

  const compactScorecard = rest.scorecard_json
    ? {
        overall_score: rest.scorecard_json.overall_score,
        max_score: rest.scorecard_json.max_score,
        score_band: rest.scorecard_json.score_band,
        verdict_headline: rest.scorecard_json.verdict_headline,
        evaluated_at: rest.scorecard_json.evaluated_at,
        scorer: rest.scorecard_json.scorer,
      }
    : null;

  const compactExtracted = rest.extracted_answers_json
    ? {
        candidate_name: rest.extracted_answers_json.candidate_name ?? null,
        desired_job_role: rest.extracted_answers_json.desired_job_role ?? null,
        preferred_language: rest.extracted_answers_json.preferred_language ?? null,
        current_company: rest.extracted_answers_json.current_company ?? null,
        current_location: rest.extracted_answers_json.current_location ?? null,
        current_work_summary: rest.extracted_answers_json.current_work_summary ?? null,
        total_experience: rest.extracted_answers_json.total_experience ?? null,
        current_salary: rest.extracted_answers_json.current_salary ?? null,
        expected_salary: rest.extracted_answers_json.expected_salary ?? null,
        salary_expectation: rest.extracted_answers_json.salary_expectation ?? null,
        callback_requested: Boolean(rest.extracted_answers_json.callback_requested),
        callback_time_text: rest.extracted_answers_json.callback_time_text ?? null,
        callback_suggested_ms: rest.extracted_answers_json.callback_suggested_ms ?? null,
      }
    : null;

  return {
    ...rest,
    scorecard_json: compactScorecard,
    extracted_answers_json: compactExtracted,
  };
}

function createShareToken() {
  return crypto.randomBytes(16).toString('hex');
}

export function serializePublicSharedScreening(docData) {
  const safe = serializeScreeningForClient(docData);
  if (!safe) return null;
  const {
    recruiter_id,
    recruiter_name,
    team_id,
    sarvam_attempt_id,
    sarvam_agent_id,
    sarvam_app_version,
    recruiter_decision,
    recruiter_notes,
    reviewed_by,
    reviewed_by_name,
    reviewed_at,
    estimated_cost_inr,
    estimated_cost_breakdown,
    consent_record_id,
    final_agent_variables_keys,
    ...publicSafe
  } = safe;

  return {
    ...publicSafe,
    recruiter_decision: null,
    recruiter_notes: '',
    is_public_shared: true,
  };
}

function formatProfileFieldText(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return val.trim() || null;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    const parts = val.map((item) => formatProfileFieldText(item)).filter(Boolean);
    return parts.length > 0 ? parts.join('; ') : null;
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
    const flat = Object.values(val)
      .filter((v) => typeof v === 'string' || typeof v === 'number')
      .map((v) => String(v).trim())
      .filter(Boolean)
      .join(' · ');
    return flat || null;
  }
  return null;
}

export async function enrichScreeningWithResumeData(db, screeningData) {
  if (!screeningData) return screeningData;
  let candidate = null;
  try {
    candidate = await resolveCandidateRecord(
      db,
      screeningData.candidate_id,
      screeningData.candidate_email || ''
    );
  } catch {
    candidate = null;
  }

  const rawResumeUrl = String(
    screeningData.candidate_resume_url ||
      candidate?.resumeUrl ||
      candidate?.resumeURL ||
      candidate?.candidateResumeURL ||
      candidate?.resume_url ||
      ''
  ).trim();

  const viewableResumeUrl = rawResumeUrl
    ? await resolveViewableDocumentUrl(rawResumeUrl, { expiresInSeconds: 900 }).catch(() => rawResumeUrl)
    : null;

  const resumeFileName =
    String(
      screeningData.candidate_resume_file_name ||
        candidate?.resumeFileName ||
        candidate?.fileName ||
        ''
    ).trim() || null;

  const rawResumeText = String(
    screeningData.candidate_resume_text ||
      candidate?.resumeText ||
      candidate?.additionalText ||
      candidate?.profile?.resumeText ||
      ''
  ).trim();

  const ctx = screeningData.sanitized_context_json || screeningData.context_summary || {};
  const snapshotSkills =
    Array.isArray(candidate?.skills) && candidate.skills.length > 0
      ? candidate.skills
      : Array.isArray(ctx?.technical_skills)
        ? ctx.technical_skills
        : Array.isArray(ctx?.candidate_skills)
          ? ctx.candidate_skills
          : [];

  const candidateProfileSnapshot = {
    current_role: formatProfileFieldText(
      candidate?.currentRole ||
        candidate?.designation ||
        candidate?.profile?.designation ||
        ctx?.current_role
    ),
    current_company: formatProfileFieldText(
      candidate?.currentCompanyName ||
        candidate?.currentCompany ||
        candidate?.company ||
        ctx?.current_company
    ),
    current_city: formatProfileFieldText(
      candidate?.currentCity ||
        candidate?.location ||
        candidate?.city ||
        ctx?.current_location
    ),
    qualification: formatProfileFieldText(
      candidate?.qualificationBasic ||
        candidate?.education ||
        candidate?.degree
    ),
    total_experience_years:
      candidate?.totalExperienceYears ??
      candidate?.experienceYears ??
      ctx?.total_experience_years ??
      null,
    total_experience_months: candidate?.totalExperienceMonths ?? null,
    is_fresher: Boolean(candidate?.isFresher || ctx?.is_fresher),
    skills: snapshotSkills.map((s) => formatProfileFieldText(s)).filter(Boolean).slice(0, 20),
    resume_summary: formatProfileFieldText(
      candidate?.summary ||
        candidate?.professionalSummary ||
        ctx?.resume_summary
    ),
    projects: Array.isArray(ctx?.projects)
      ? ctx.projects
          .map((p) => (typeof p === 'string' ? p : p?.name || ''))
          .filter(Boolean)
          .slice(0, 5)
      : Array.isArray(ctx?.candidate_projects)
        ? ctx.candidate_projects.slice(0, 5)
        : [],
  };

  return {
    ...screeningData,
    candidate_resume_url: viewableResumeUrl || null,
    candidate_resume_file_name: resumeFileName,
    candidate_resume_text: rawResumeText ? rawResumeText.slice(0, 18000) : null,
    candidate_profile_snapshot: candidateProfileSnapshot,
  };
}

async function ensureShareTokenForScreening(db, docSnap, recordData) {
  if (!recordData) return recordData;
  if (recordData.share_token && recordData.share_enabled !== false) {
    return recordData;
  }
  const shareToken = recordData.share_token || createShareToken();
  await docSnap.ref.set(
    {
      share_token: shareToken,
      share_enabled: true,
      updated_at: getServerTimestamp(),
    },
    { merge: true }
  );
  return {
    ...recordData,
    share_token: shareToken,
    share_enabled: true,
  };
}

export async function locatePublicScreeningByToken(db, token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length < 12) {
    return null;
  }
  const snap = await db
    .collection('ai_screenings')
    .where('share_token', '==', cleanToken)
    .limit(1)
    .get();
  if (snap.empty) return null;
  const docSnap = snap.docs[0];
  const data = docSnap.data();
  if (!data || data.share_enabled === false) {
    return null;
  }
  return { docSnap, data: { id: docSnap.id, ...data } };
}

function canRecruiterAccessCandidateAndJob(actor, candidate, job) {
  if (actor.isAdmin) return true;

  const isPublicPool =
    candidate?.recruiterUID === 'PUBLIC_JOB_SEEKER_POOL' ||
    candidate?.recruiterUID === 'DSOURCE_PUBLIC_JOB_SEEKER_POOL' ||
    candidate?.isPublicCandidate === true ||
    candidate?.isGlobalPublicCandidate === true;

  const jobAllowed = canAccessRecord(actor, job);
  const candAllowed = isPublicPool ? jobAllowed : canAccessRecord(actor, candidate);

  // Recruiter must own/belong to team of the job (or candidate if private pool)
  return Boolean(jobAllowed || (!job?.recruiterUID && candAllowed));
}

function resolveWebhookPublicUrl(req) {
  const explicit = (process.env.SARVAM_WEBHOOK_PUBLIC_URL || '').trim();
  if (explicit && /^https:\/\//i.test(explicit)) return explicit;

  const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host || '';
  const proto = req?.headers?.['x-forwarded-proto'] || 'https';
  if (host && !/localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(host) && proto === 'https') {
    return `${proto}://${host}/api/ai-screening/webhook`;
  }

  const vercelHost = String(
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || ''
  ).trim();
  if (vercelHost && !/localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(vercelHost)) {
    const cleanHost = vercelHost.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    return `https://${cleanHost}/api/ai-screening/webhook`;
  }
  return '';
}

function verifyOnStartSecret(req) {
  const cfg = getSarvamConfig();
  if (!cfg.onStartSecret) {
    throw new HttpError(500, 'SARVAM_ON_START_SECRET is not configured on the server.', 'ON_START_UNCONFIGURED');
  }
  const authHeader = String(req.headers?.authorization || req.headers?.Authorization || '');
  const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || '';
  const hookHeader = String(req.headers?.['x-sarvam-hook-secret'] || req.headers?.['x-hook-secret'] || '').trim();
  const provided = hookHeader || bearer;

  if (!provided) {
    throw new HttpError(401, 'Missing hook secret.', 'UNAUTHORIZED');
  }

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(cfg.onStartSecret, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpError(401, 'Invalid hook secret.', 'UNAUTHORIZED');
  }
}

async function handleStart(req, res) {
  if (req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed. Use POST.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const { body } = await readRequestBody(req);

  const candidateId = String(body.candidateId || '').trim();
  const jobId = String(body.jobId || '').trim();
  const candidateEmailHint = String(body.candidateEmail || '').trim().toLowerCase();
  const dryRun = Boolean(body.dryRun || body.preview);
  const confirmed = Boolean(body.confirmed);
  const bypassMatchGate = Boolean(body.bypassMatchGate);
  const bypassPreScreenGate = Boolean(body.bypassPreScreenGate);
  const { label: normalizedLanguage } = normalizeSarvamLanguage(body.language || body.preferredLanguage);

  if (!candidateId || !jobId) {
    throw new HttpError(400, 'candidateId and jobId are required.', 'MISSING_PARAMS');
  }

  const [candidate, job] = await Promise.all([
    resolveCandidateRecord(db, candidateId, candidateEmailHint),
    resolveJobRecord(db, jobId),
  ]);

  if (!candidate) {
    throw new HttpError(404, 'Candidate record could not be found.', 'CANDIDATE_NOT_FOUND');
  }
  if (!job) {
    throw new HttpError(404, 'Job description record could not be found.', 'JOB_NOT_FOUND');
  }

  if (!canRecruiterAccessCandidateAndJob(actor, candidate, job)) {
    throw new HttpError(403, 'You do not have permission to screen this candidate for this job.', 'FORBIDDEN');
  }

  // Dry run / Confirmation preview
  if (dryRun) {
    const policy = getScreeningPolicyConfig();
    const [consent, teamSettings, preScreen] = await Promise.all([
      resolveConsentStatus(db, candidate, candidateId),
      getTeamScreeningSettings(db, actor.teamId),
      resolveCandidatePreScreen(db, candidate, candidateId, jobId),
    ]);
    const sarvamCfg = getSarvamConfig();
    const resolvedMaxDuration = Math.min(
      policy.maxDurationSeconds,
      Math.max(
        120,
        Number(body.maxDurationSeconds) || teamSettings.default_max_duration_seconds || policy.defaultMaxDurationSeconds
      )
    );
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
    const generated = await generatePersonalizedScreeningQuestions(enrichedCandidate, job, normalizedLanguage, {
      maxDurationSeconds: resolvedMaxDuration,
      preScreenPassed: preScreen?.status === 'passed',
    });

    let eligible = true;
    const blockingReasons = [];
    try {
      await validateCallEligibility({
        db,
        actor,
        candidate: enrichedCandidate,
        candidateId,
        job,
        jobId,
        requestedMaxDuration: resolvedMaxDuration,
        bypassMatchGate,
        bypassPreScreenGate,
      });
    } catch (eligErr) {
      eligible = false;
      blockingReasons.push({ code: eligErr.code || 'INELIGIBLE', message: eligErr.message });
    }

    if (!sarvamCfg.configured) {
      eligible = false;
      blockingReasons.push({
        code: 'SARVAM_NOT_CONFIGURED',
        message: `Missing Sarvam configuration: ${sarvamCfg.missingKeys.join(', ')}`,
      });
    }

    return res.status(200).json({
      success: true,
      dryRun: true,
      eligible,
      blockingReasons,
      sarvamConfigured: sarvamCfg.configured,
      missingSarvamKeys: sarvamCfg.missingKeys,
      consent,
      matchScore: matchEval.overallScore,
      matchDetails: matchEval,
      preScreen,
      teamSettings,
      candidateSummary: {
        id: candidate.id,
        name: generated.context.candidate_name,
        phone: candidate.phone || candidate.phoneNumber || candidate.candidatePhone || '',
        experienceYears: generated.context.total_experience_years,
        currentRole: generated.context.current_role,
        currentCompany: generated.context.current_company,
        resumeAnalysisStatus: generated.context.resume_analysis_status,
      },
      jobSummary: {
        id: job.id,
        title: generated.context.job_title,
        companyName: generated.context.company_name,
        companyDetails: generated.context.company_details,
        salaryRange: generated.context.salary_range,
        location: generated.context.job_location,
        workMode: generated.context.work_mode,
        employmentType: generated.context.employment_type,
        qualifications: generated.context.qualifications,
        customFields: generated.context.custom_fields,
        requiredExperience: generated.context.required_experience,
        requiredSkills: generated.context.required_skills,
      },
      language: normalizedLanguage,
      maxDurationSeconds: resolvedMaxDuration,
      questions: generated.questions,
      questionGenerator: generated.generator,
    });
  }

  if (!confirmed) {
    throw new HttpError(400, 'Explicit recruiter confirmation is required before placing the outbound AI call.', 'CONFIRMATION_REQUIRED');
  }

  const startMode = String(
    body.mode || (body.scheduledAtIso || body.scheduledFor ? 'schedule' : 'call_now')
  )
    .trim()
    .toLowerCase();

  if (!['call_now', 'schedule'].includes(startMode)) {
    throw new HttpError(400, 'mode must be call_now or schedule.', 'INVALID_MODE');
  }

  if (startMode === 'schedule') {
    const payload = await saveScheduledScreeningRecord({
      db,
      actor,
      candidate,
      candidateId,
      candidateEmailHint,
      job,
      jobId,
      normalizedLanguage,
      requestedMaxDuration: body.maxDurationSeconds,
      preferredQuestions: normalizeConfirmedQuestionsInput(body.questions),
      bypassMatchGate,
      bypassPreScreenGate,
      scheduledAtRaw: body.scheduledAtIso || body.scheduledFor || body.scheduled_for,
      rescheduleNote: String(body.note || body.rescheduleNote || '').trim().slice(0, 300),
    });
    return res.status(200).json(payload);
  }

  const { serialized } = await dispatchOutboundSarvamCall({
    db,
    actor,
    candidate,
    candidateId,
    candidateEmailHint,
    job,
    jobId,
    normalizedLanguage,
    requestedMaxDuration: body.maxDurationSeconds,
    preferredQuestions: body.questions,
    bypassMatchGate,
    bypassPreScreenGate,
    req,
    attemptNumber: 1,
  });

  return res.status(200).json({
    success: true,
    mode: 'call_now',
    screening: serialized,
  });
}

function normalizeConfirmedQuestionsInput(rawQuestions) {
  if (!Array.isArray(rawQuestions)) return [];
  return rawQuestions
    .map((q, idx) => {
      const qText = typeof q === 'string' ? q.trim() : String(q?.question || '').trim();
      if (!qText) return null;
      return {
        id: String(q?.id || `q_${idx + 1}`),
        category: String(q?.category || 'job_specific'),
        question: qText.slice(0, 350),
        grounded_in: String(q?.grounded_in || 'recruiter_confirmed'),
      };
    })
    .filter(Boolean)
    .slice(0, 12);
}

export async function saveScheduledScreeningRecord({
  db,
  actor,
  candidate,
  candidateId,
  candidateEmailHint = '',
  job,
  jobId,
  normalizedLanguage,
  requestedMaxDuration,
  preferredQuestions = null,
  bypassMatchGate = false,
  bypassPreScreenGate = false,
  scheduledAtRaw,
  sourceRef = null,
  sourceData = null,
  sourceScreeningId = '',
  rescheduleNote = '',
}) {
  const scheduledForMs = Date.parse(String(scheduledAtRaw || ''));
  const nowMs = Date.now();
  const maxFutureMs = nowMs + 30 * 24 * 60 * 60 * 1000;

  if (!Number.isFinite(scheduledForMs) || scheduledForMs < nowMs - 60_000 || scheduledForMs > maxFutureMs) {
    throw new HttpError(
      400,
      'Please choose a valid future schedule date & time within the next 30 days.',
      'INVALID_SCHEDULE_TIME'
    );
  }

  const eligibility = await validateCallEligibility({
    db,
    actor,
    candidate,
    candidateId,
    job,
    jobId,
    requestedMaxDuration,
    bypassMatchGate,
    bypassPreScreenGate,
  });

  const activeCandidate = eligibility.enrichedCandidate || candidate;
  const ctx = buildSanitizedScreeningContext(activeCandidate, job);
  let questions = Array.isArray(preferredQuestions) ? preferredQuestions.filter(Boolean) : [];
  if (questions.length === 0) {
    const generated = await generatePersonalizedScreeningQuestions(activeCandidate, job, normalizedLanguage, {
      maxDurationSeconds: eligibility.maxDurationSeconds,
      preScreenPassed: eligibility.preScreen?.status === 'passed',
    });
    questions = generated.questions;
  }

  const isUpdatingScheduledDoc = Boolean(sourceData && sourceData.call_status === 'scheduled' && sourceRef);
  const targetId = isUpdatingScheduledDoc
    ? sourceScreeningId
    : `scr_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
  const targetRef = isUpdatingScheduledDoc ? sourceRef : db.collection('ai_screenings').doc(targetId);
  const scheduledForIso = new Date(scheduledForMs).toISOString();
  const attemptNumber = isUpdatingScheduledDoc
    ? Number(sourceData?.attempt_number || 1)
    : sourceData
      ? Number(sourceData.attempt_number || 1) + 1
      : 1;

  await supersedeScheduledSlots(db, candidateId, jobId, targetId);

  const scheduledRecord = {
    id: targetId,
    candidate_id: String(candidateId),
    candidate_email: String(candidate.email || candidateEmailHint || sourceData?.candidate_email || '').toLowerCase(),
    candidate_name: ctx.candidate_name,
    candidate_phone: eligibility.e164Phone,
    candidate_resume_url: String(
      candidate.resumeUrl || candidate.resumeURL || sourceData?.candidate_resume_url || ''
    ).trim() || null,
    candidate_resume_file_name: String(
      candidate.resumeFileName || candidate.fileName || sourceData?.candidate_resume_file_name || ''
    ).trim() || null,
    candidate_resume_text:
      String(
        candidate.resumeText || candidate.additionalText || sourceData?.candidate_resume_text || ''
      )
        .trim()
        .slice(0, 18000) || null,
    job_id: String(jobId),
    job_title: ctx.job_title,
    company_name: ctx.company_name,
    recruiter_id: actor.uid,
    recruiter_name: actor.name,
    team_id: actor.teamId,
    share_token: isUpdatingScheduledDoc && sourceData?.share_token ? sourceData.share_token : createShareToken(),
    share_enabled: true,
    sarvam_attempt_id: null,
    sarvam_interaction_id: null,
    sarvam_agent_id: null,
    sarvam_app_version: null,
    language: normalizedLanguage,
    detected_language: normalizedLanguage,
    max_duration_seconds: eligibility.maxDurationSeconds,
    questions_json: questions,
    sanitized_context_json: ctx,
    call_status: 'scheduled',
    call_duration: 0,
    call_started_at: null,
    call_ended_at: null,
    scheduled_for: scheduledForIso,
    scheduled_for_ms: scheduledForMs,
    rescheduled_from_id: isUpdatingScheduledDoc
      ? sourceData?.rescheduled_from_id || null
      : sourceScreeningId || null,
    rescheduled_by: actor.uid,
    rescheduled_by_name: actor.name,
    reschedule_note: rescheduleNote,
    attempt_number: attemptNumber,
    transcript_json: [],
    extracted_answers_json: createEmptyExtractedAnswers(normalizedLanguage),
    screening_summary: '',
    structured_summary_json: null,
    recording_storage_key: null,
    recording_status: 'pending',
    consent_status: eligibility.consent.status,
    consent_record_id: eligibility.consent.consentRecordId,
    match_score: eligibility.matchEval?.overallScore ?? null,
    prescreen_status: eligibility.preScreen?.status || null,
    bypass_match_gate: Boolean(bypassMatchGate),
    bypass_prescreen_gate: Boolean(bypassPreScreenGate),
    recruiter_decision: null,
    recruiter_notes: '',
    estimated_cost_inr: 0,
    usage_finalized: false,
    created_at: isUpdatingScheduledDoc && sourceData?.created_at ? sourceData.created_at : getServerTimestamp(),
    updated_at: getServerTimestamp(),
    created_at_ms: nowMs,
    updated_at_ms: nowMs,
  };

  await targetRef.set(scheduledRecord, { merge: true });

  if (sourceRef && sourceData && !isUpdatingScheduledDoc) {
    await sourceRef.set(
      {
        rescheduled_to_id: targetId,
        rescheduled_for: scheduledForIso,
        rescheduled_for_ms: scheduledForMs,
        rescheduled_at: new Date(nowMs).toISOString(),
        reschedule_count: Number(sourceData.reschedule_count || 0) + 1,
        updated_at: getServerTimestamp(),
        updated_at_ms: nowMs,
      },
      { merge: true }
    );
  }

  await db.collection('auditLogs').add({
    teamId: actor.teamId,
    action: 'ai_voice_screening_scheduled',
    details: `Scheduled AI Voice Screening (#${attemptNumber}) for ${ctx.candidate_name} (${ctx.job_title}, ${normalizedLanguage}) at ${scheduledForIso}.`,
    performedBy: {
      uid: actor.uid,
      name: actor.name,
      email: actor.email,
      role: actor.role,
    },
    createdAt: getServerTimestamp(),
    isoTimestamp: new Date(nowMs).toISOString(),
  }).catch(() => {});

  const formattedTime = formatScheduledTimeForWhatsApp(scheduledForMs);
  const whatsappMessage = sourceData
    ? `Hi ${ctx.candidate_name}, InterviewXpert AI tried calling you regarding the ${ctx.job_title} role at ${ctx.company_name} but missed you. We have rescheduled your short AI phone screening call for ${formattedTime}. Please keep your phone reachable — you can speak comfortably in English, Hindi, or Marathi.`
    : `Hi ${ctx.candidate_name}, InterviewXpert AI has scheduled your short AI phone screening call for the ${ctx.job_title} role at ${ctx.company_name} on ${formattedTime}. Please keep your phone reachable — you can speak comfortably in English, Hindi, or Marathi.`;

  return {
    success: true,
    mode: 'schedule',
    screening: serializeScreeningForClient({
      ...scheduledRecord,
      created_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    }),
    whatsappMessage,
    candidatePhone: eligibility.e164Phone,
  };
}

function formatScheduledTimeForWhatsApp(ms) {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms)) + ' IST';
  } catch {
    return new Date(ms).toISOString();
  }
}

async function supersedeScheduledSlots(db, candidateId, jobId, excludeScreeningId = '') {
  const snap = await db
    .collection('ai_screenings')
    .where('candidate_id', '==', String(candidateId))
    .limit(20)
    .get();

  const nowMs = Date.now();
  const updates = [];
  for (const d of snap.docs) {
    if (d.id === excludeScreeningId) continue;
    const row = d.data();
    if (row.job_id !== String(jobId)) continue;
    if (row.call_status !== 'scheduled') continue;
    updates.push(
      d.ref.set(
        {
          call_status: 'cancelled',
          cancelled_at: new Date(nowMs).toISOString(),
          cancelled_reason: 'superseded_by_new_schedule',
          updated_at: getServerTimestamp(),
          updated_at_ms: nowMs,
        },
        { merge: true }
      )
    );
  }
  if (updates.length > 0) {
    await Promise.all(updates);
  }
}

async function dispatchOutboundSarvamCall({
  db,
  actor,
  candidate,
  candidateId,
  candidateEmailHint = '',
  job,
  jobId,
  normalizedLanguage,
  requestedMaxDuration,
  preferredQuestions = null,
  bypassMatchGate = false,
  bypassPreScreenGate = false,
  req = null,
  existingScheduledDocRef = null,
  existingScheduledData = null,
  rescheduledFromId = null,
  rescheduleNote = '',
  attemptNumber = 1,
}) {
  const eligibility = await validateCallEligibility({
    db,
    actor,
    candidate,
    candidateId,
    job,
    jobId,
    requestedMaxDuration,
    bypassMatchGate,
    bypassPreScreenGate,
  });

  // Acquire short-lived atomic lock to stop rapid double-clicks / duplicate billing
  const lockId = crypto
    .createHash('sha256')
    .update(`${candidateId}::${jobId}`)
    .digest('hex')
    .slice(0, 32);
  const lockRef = db.collection('ai_screening_locks').doc(lockId);

  await db.runTransaction(async (tx) => {
    const lockSnap = await tx.get(lockRef);
    if (lockSnap.exists) {
      const lockData = lockSnap.data();
      if (lockData.expires_at_ms && lockData.expires_at_ms > Date.now()) {
        throw new HttpError(409, 'A call initiation request for this candidate is already in progress.', 'DUPLICATE_IN_FLIGHT');
      }
    }
    tx.set(lockRef, {
      candidate_id: candidateId,
      job_id: jobId,
      recruiter_id: actor.uid,
      expires_at_ms: Date.now() + 90_000,
      created_at: getServerTimestamp(),
    });
  });

  const screeningId = existingScheduledDocRef?.id || `scr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const screeningRef = db.collection('ai_screenings').doc(screeningId);

  try {
    if (existingScheduledDocRef) {
      const latestSnap = await screeningRef.get();
      if (!latestSnap.exists || latestSnap.data()?.call_status !== 'scheduled') {
        throw new HttpError(409, 'This scheduled screening call has already been processed or cancelled.', 'SCHEDULE_ALREADY_PROCESSED');
      }
    }

    const activeCandidate = eligibility.enrichedCandidate || candidate;
    const ctx = buildSanitizedScreeningContext(activeCandidate, job);
    let questions = normalizeConfirmedQuestionsInput(preferredQuestions);

    if (questions.length === 0) {
      const generated = await generatePersonalizedScreeningQuestions(activeCandidate, job, normalizedLanguage, {
        maxDurationSeconds: eligibility.maxDurationSeconds,
        preScreenPassed: eligibility.preScreen?.status === 'passed',
      });
      questions = generated.questions;
    }

    const agentVariables = buildSarvamAgentVariables({
      screeningId,
      ctx,
      questions,
      preferredLanguage: normalizedLanguage,
      maxDurationSeconds: eligibility.maxDurationSeconds,
    });

    const sarvamCall = await createSarvamOutboundCall({
      candidatePhone: eligibility.e164Phone,
      agentVariables,
      webhookUrl: req ? resolveWebhookPublicUrl(req) : '',
      maxDurationSeconds: eligibility.maxDurationSeconds,
      metadata: {
        screening_id: screeningId,
        candidate_id: candidateId,
        job_id: jobId,
        team_id: actor.teamId,
      },
    });

    const nowMs = Date.now();
    const record = {
      id: screeningId,
      candidate_id: candidateId,
      candidate_email: String(candidate.email || candidateEmailHint || existingScheduledData?.candidate_email || '').toLowerCase(),
      candidate_name: ctx.candidate_name,
      candidate_phone: eligibility.e164Phone,
      candidate_resume_url: String(
        activeCandidate.resumeUrl ||
          activeCandidate.resumeURL ||
          existingScheduledData?.candidate_resume_url ||
          ''
      ).trim() || null,
      candidate_resume_file_name: String(
        activeCandidate.resumeFileName ||
          activeCandidate.fileName ||
          existingScheduledData?.candidate_resume_file_name ||
          ''
      ).trim() || null,
      candidate_resume_text:
        String(
          activeCandidate.resumeText ||
            activeCandidate.additionalText ||
            existingScheduledData?.candidate_resume_text ||
            ''
        )
          .trim()
          .slice(0, 18000) || null,
      job_id: jobId,
      job_title: ctx.job_title,
      company_name: ctx.company_name,
      recruiter_id: existingScheduledData?.recruiter_id || actor.uid,
      recruiter_name: existingScheduledData?.recruiter_name || actor.name,
      team_id: existingScheduledData?.team_id || actor.teamId,
      share_token: existingScheduledData?.share_token || createShareToken(),
      share_enabled: existingScheduledData?.share_enabled !== false,
      sarvam_attempt_id: sarvamCall.attemptId,
      sarvam_interaction_id: null,
      sarvam_agent_id: sarvamCall.appId,
      sarvam_app_version: sarvamCall.appVersion,
      language: normalizedLanguage,
      detected_language: normalizedLanguage,
      max_duration_seconds: eligibility.maxDurationSeconds,
      questions_json: questions,
      sanitized_context_json: ctx,
      final_agent_variables: agentVariables,
      call_status: 'initiated',
      call_duration: 0,
      call_started_at: new Date(nowMs).toISOString(),
      call_ended_at: null,
      transcript_json: [],
      extracted_answers_json: createEmptyExtractedAnswers(normalizedLanguage),
      screening_summary: '',
      structured_summary_json: null,
      recording_storage_key: null,
      recording_status: 'pending',
      recording_duration_seconds: null,
      recording_size_bytes: null,
      recording_channels: null,
      recording_retry_count: 0,
      recording_next_retry_at_ms: null,
      consent_status: eligibility.consent.status,
      consent_record_id: eligibility.consent.consentRecordId,
      match_score: eligibility.matchEval?.overallScore ?? null,
      prescreen_status: eligibility.preScreen?.status || null,
      bypass_match_gate: Boolean(bypassMatchGate),
      bypass_prescreen_gate: Boolean(bypassPreScreenGate),
      rescheduled_from_id: rescheduledFromId || existingScheduledData?.rescheduled_from_id || null,
      reschedule_note: rescheduleNote || existingScheduledData?.reschedule_note || '',
      scheduled_for: existingScheduledData?.scheduled_for || null,
      scheduled_for_ms: existingScheduledData?.scheduled_for_ms || null,
      attempt_number: Math.max(1, Number(attemptNumber || existingScheduledData?.attempt_number || 1)),
      last_schedule_error: null,
      recruiter_decision: null,
      recruiter_notes: '',
      reviewed_by: null,
      reviewed_at: null,
      estimated_cost_inr: 0,
      usage_finalized: false,
      created_at: getServerTimestamp(),
      updated_at: getServerTimestamp(),
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
    };

    if (existingScheduledDocRef) {
      await screeningRef.set(record, { merge: true });
    } else {
      await screeningRef.set(record);
    }

    if (rescheduledFromId && !existingScheduledDocRef) {
      const parentRef = db.collection('ai_screenings').doc(rescheduledFromId);
      const parentSnap = await parentRef.get();
      const prevCount = parentSnap.exists ? Number(parentSnap.data()?.reschedule_count || 0) : 0;
      await parentRef.set(
        {
          rescheduled_to_id: screeningId,
          rescheduled_at: new Date(nowMs).toISOString(),
          reschedule_count: prevCount + 1,
          updated_at: getServerTimestamp(),
          updated_at_ms: nowMs,
        },
        { merge: true }
      ).catch(() => {});
    }

    await supersedeScheduledSlots(db, candidateId, jobId, screeningId).catch(() => {});
    await incrementUsageCounters(db, record.team_id, { callsInitiated: 1 });

    // Audit log
    await db.collection('auditLogs').add({
      teamId: record.team_id,
      action: rescheduledFromId ? 'ai_voice_screening_rescheduled_call' : 'ai_voice_screening_started',
      details: `${rescheduledFromId ? 'Redialed rescheduled' : 'Initiated'} Sarvam AI Voice Screening call for ${ctx.candidate_name} (${ctx.job_title}, ${normalizedLanguage}). Attempt ID: ${sarvamCall.attemptId}`,
      performedBy: {
        uid: actor.uid,
        name: actor.name,
        email: actor.email,
        role: actor.role,
      },
      createdAt: getServerTimestamp(),
      isoTimestamp: new Date(nowMs).toISOString(),
    }).catch(() => {});

    const serialized = serializeScreeningForClient({
      ...record,
      created_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    });
    return { record, serialized };
  } finally {
    await lockRef.delete().catch(() => {});
  }
}

export async function executeRescheduleAction({
  db,
  actor,
  screeningId,
  body = {},
  method = 'POST',
  req = null,
}) {
  if (!screeningId) {
    throw new HttpError(400, 'Screening ID is required.', 'MISSING_ID');
  }

  const sourceRef = db.collection('ai_screenings').doc(screeningId);
  const sourceSnap = await sourceRef.get();
  if (!sourceSnap.exists) {
    throw new HttpError(404, 'AI screening record not found.', 'NOT_FOUND');
  }

  const sourceData = sourceSnap.data();
  if (!canAccessRecord(actor, sourceData)) {
    throw new HttpError(403, 'You do not have permission to reschedule this AI screening call.', 'FORBIDDEN');
  }

  const mode =
    method === 'DELETE'
      ? 'cancel'
      : String(body.mode || (body.scheduledAtIso || body.scheduledFor ? 'schedule' : 'call_now'))
          .trim()
          .toLowerCase();

  if (!['call_now', 'schedule', 'cancel'].includes(mode)) {
    throw new HttpError(400, 'mode must be call_now, schedule, or cancel.', 'INVALID_MODE');
  }

  if (mode === 'cancel') {
    if (sourceData.call_status !== 'scheduled') {
      throw new HttpError(409, 'Only scheduled calls can be cancelled.', 'CANNOT_CANCEL');
    }
    const nowMs = Date.now();
    const cancelledAt = new Date(nowMs).toISOString();
    await sourceRef.set(
      {
        call_status: 'cancelled',
        cancelled_at: cancelledAt,
        cancelled_by: actor.uid,
        cancelled_reason: String(body.reason || 'cancelled_by_recruiter').slice(0, 120),
        updated_at: getServerTimestamp(),
        updated_at_ms: nowMs,
      },
      { merge: true }
    );
    const updatedSnap = await sourceRef.get();
    return {
      success: true,
      mode: 'cancel',
      screening: serializeScreeningForClient({ id: updatedSnap.id, ...updatedSnap.data() }),
    };
  }

  if (['initiated', 'ringing', 'in_progress', 'queued'].includes(sourceData.call_status)) {
    throw new HttpError(
      409,
      'This AI screening call is still active. Sync call status before rescheduling.',
      'CALL_STILL_ACTIVE'
    );
  }

  const isCallbackOrShortCompleted =
    sourceData.callback_requested === true ||
    sourceData.extracted_answers_json?.callback_requested === true ||
    Boolean(body.allowCompletedRecall) ||
    Number(sourceData.call_duration || 0) <= 45;

  if (sourceData.call_status === 'completed' && !isCallbackOrShortCompleted) {
    throw new HttpError(
      409,
      'This AI screening call already completed. Start a new screening call instead if another round is needed.',
      'CALL_ALREADY_COMPLETED'
    );
  }

  const [candidate, job] = await Promise.all([
    resolveCandidateRecord(db, sourceData.candidate_id, sourceData.candidate_email || ''),
    resolveJobRecord(db, sourceData.job_id),
  ]);

  if (!candidate) {
    throw new HttpError(404, 'Candidate record could not be found.', 'CANDIDATE_NOT_FOUND');
  }
  if (!job) {
    throw new HttpError(404, 'Job description record could not be found.', 'JOB_NOT_FOUND');
  }

  if (!canRecruiterAccessCandidateAndJob(actor, candidate, job)) {
    throw new HttpError(403, 'You do not have permission to screen this candidate for this job.', 'FORBIDDEN');
  }

  const { label: normalizedLanguage } = normalizeSarvamLanguage(
    body.language || body.preferredLanguage || sourceData.language
  );
  const languageChanged =
    String(normalizedLanguage || '').toLowerCase() !== String(sourceData.language || '').toLowerCase();
  const requestedMaxDuration =
    Number(body.maxDurationSeconds) || Number(sourceData.max_duration_seconds) || undefined;
  const preferredQuestions =
    !languageChanged && Array.isArray(sourceData.questions_json) && sourceData.questions_json.length > 0
      ? sourceData.questions_json
      : null;

  const rescheduleNote = String(body.note || body.rescheduleNote || '').trim().slice(0, 300);
  const bypassMatchGate = Boolean(
    body.bypassMatchGate ?? (sourceData.bypass_match_gate || sourceData.match_score !== undefined)
  );
  const bypassPreScreenGate = Boolean(
    body.bypassPreScreenGate ?? (sourceData.bypass_prescreen_gate || false)
  );

  if (mode === 'call_now') {
    const isScheduledDoc = sourceData.call_status === 'scheduled';
    const { serialized } = await dispatchOutboundSarvamCall({
      db,
      actor,
      candidate,
      candidateId: sourceData.candidate_id,
      candidateEmailHint: sourceData.candidate_email || '',
      job,
      jobId: sourceData.job_id,
      normalizedLanguage,
      requestedMaxDuration,
      preferredQuestions,
      bypassMatchGate,
      bypassPreScreenGate,
      req,
      existingScheduledDocRef: isScheduledDoc ? sourceRef : null,
      existingScheduledData: isScheduledDoc ? sourceData : null,
      rescheduledFromId: isScheduledDoc ? sourceData.rescheduled_from_id || null : screeningId,
      rescheduleNote,
      attemptNumber: isScheduledDoc
        ? Number(sourceData.attempt_number || 1)
        : Number(sourceData.attempt_number || 1) + 1,
    });

    return {
      success: true,
      mode: 'call_now',
      screening: serialized,
    };
  }

  // mode === 'schedule'
  return await saveScheduledScreeningRecord({
    db,
    actor,
    candidate,
    candidateId: sourceData.candidate_id,
    candidateEmailHint: sourceData.candidate_email || '',
    job,
    jobId: sourceData.job_id,
    normalizedLanguage,
    requestedMaxDuration,
    preferredQuestions,
    bypassMatchGate,
    bypassPreScreenGate,
    scheduledAtRaw: body.scheduledAtIso || body.scheduledFor || body.scheduled_for,
    sourceRef,
    sourceData,
    sourceScreeningId: screeningId,
    rescheduleNote,
  });
}

export async function handleReschedule(req, res, screeningId) {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    throw new HttpError(405, 'Method Not Allowed. Use POST or DELETE.');
  }
  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const { body } = await readRequestBody(req);
  const payload = await executeRescheduleAction({
    db,
    actor,
    screeningId,
    body,
    method: req.method,
    req,
  });
  return res.status(200).json(payload);
}

function isAuthorizedCronSecretRequest(req) {
  const cfg = getSarvamConfig();
  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  const onStartSecret = String(cfg.onStartSecret || '').trim();
  const secrets = [cronSecret, onStartSecret].filter(Boolean);
  if (secrets.length === 0) return false;

  const hookHeader = String(req.headers?.['x-sarvam-hook-secret'] || req.headers?.['x-hook-secret'] || '').trim();
  const authHeader = String(req.headers?.authorization || req.headers?.Authorization || '');
  const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || '';
  const querySecret = String(req.query?.secret || req.query?.token || '').trim();
  const candidateSecrets = [hookHeader, bearer, querySecret].filter(Boolean);

  for (const provided of candidateSecrets) {
    for (const expected of secrets) {
      const a = Buffer.from(provided, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return true;
      }
    }
  }
  return false;
}

const autoDueSweepCooldownMap = new Map();

export async function executeDueScheduledScreenings({
  db,
  actor = null,
  targetScreeningId = '',
  forceDialNow = false,
  req = null,
}) {
  const nowMs = Date.now();
  let candidatesToProcess = [];
  if (targetScreeningId) {
    const docSnap = await db.collection('ai_screenings').doc(targetScreeningId).get();
    if (!docSnap.exists) {
      throw new HttpError(404, 'Scheduled screening record not found.', 'NOT_FOUND');
    }
    const row = docSnap.data();
    if (actor && !canAccessRecord(actor, row)) {
      throw new HttpError(403, 'Forbidden.', 'FORBIDDEN');
    }
    if (row.call_status === 'scheduled' && (forceDialNow || Number(row.scheduled_for_ms || 0) <= nowMs)) {
      candidatesToProcess = [docSnap];
    }
  } else {
    const snap = actor
      ? await db.collection('ai_screenings').where('team_id', '==', actor.teamId).limit(100).get()
      : await db.collection('ai_screenings').where('call_status', '==', 'scheduled').limit(25).get();

    candidatesToProcess = snap.docs
      .filter((d) => {
        const row = d.data();
        return row.call_status === 'scheduled' && Number(row.scheduled_for_ms || 0) <= nowMs;
      })
      .sort((a, b) => Number(a.data().scheduled_for_ms || 0) - Number(b.data().scheduled_for_ms || 0))
      .slice(0, 10);
  }

  const executed = [];
  const failed = [];

  for (const docSnap of candidatesToProcess) {
    const data = docSnap.data();
    const effActor = actor || {
      uid: data.recruiter_id || 'system_scheduler',
      name: data.recruiter_name || 'Auto Scheduler',
      email: '',
      role: 'recruiter',
      teamId: data.team_id || data.recruiter_id || 'default_team',
      isAdmin: true,
    };

    try {
      const [candidate, job] = await Promise.all([
        resolveCandidateRecord(db, data.candidate_id, data.candidate_email || ''),
        resolveJobRecord(db, data.job_id),
      ]);
      if (!candidate || !job) {
        throw new HttpError(404, 'Candidate or job record no longer exists.', 'RECORD_MISSING');
      }

      const { label: normalizedLanguage } = normalizeSarvamLanguage(data.language);
      const { serialized } = await dispatchOutboundSarvamCall({
        db,
        actor: effActor,
        candidate,
        candidateId: data.candidate_id,
        candidateEmailHint: data.candidate_email || '',
        job,
        jobId: data.job_id,
        normalizedLanguage,
        requestedMaxDuration: data.max_duration_seconds,
        preferredQuestions: Array.isArray(data.questions_json) ? data.questions_json : null,
        bypassMatchGate: Boolean(data.bypass_match_gate ?? true),
        bypassPreScreenGate: Boolean(data.bypass_prescreen_gate ?? true),
        req,
        existingScheduledDocRef: docSnap.ref,
        existingScheduledData: data,
        rescheduledFromId: data.rescheduled_from_id || null,
        rescheduleNote: data.reschedule_note || '',
        attemptNumber: Number(data.attempt_number || 1),
      });
      executed.push(serialized);
    } catch (err) {
      const permanentCodes = new Set([
        'CONSENT_DECLINED',
        'MISSING_PHONE',
        'INVALID_PHONE',
        'CANDIDATE_NOT_FOUND',
        'JOB_NOT_FOUND',
        'RECORD_MISSING',
      ]);
      const errCode = err?.code || 'DISPATCH_FAILED';
      const errMsg = err?.message || 'Failed to place scheduled call';
      await docSnap.ref
        .set(
          {
            last_schedule_error: errMsg,
            ...(permanentCodes.has(errCode)
              ? {
                  call_status: 'failed',
                  call_ended_at: new Date().toISOString(),
                }
              : {}),
            updated_at: getServerTimestamp(),
            updated_at_ms: Date.now(),
          },
          { merge: true }
        )
        .catch(() => {});
      failed.push({ id: docSnap.id, code: errCode, error: errMsg });
    }
  }

  // Unattended background sweep: finalize in-flight/unverified outbound calls and ingest recent inbound calls
  // so complete transcript, recording, and 10-point scorecard evaluation happen with zero human clicks.
  let syncedActiveCount = 0;
  let ingestedInboundCount = 0;
  if (!targetScreeningId && !actor) {
    const cfg = getSarvamConfig();
    if (cfg.configured) {
      try {
        const activeDocsMap = new Map();
        for (const st of ['initiated', 'ringing', 'in_progress', 'queued']) {
          const s = await db
            .collection('ai_screenings')
            .where('call_status', '==', st)
            .limit(8)
            .get()
            .catch(() => ({ docs: [] }));
          for (const d of s?.docs || []) {
            if (!activeDocsMap.has(d.id)) activeDocsMap.set(d.id, d);
          }
        }
        const processingRecSnap = await db
          .collection('ai_screenings')
          .where('recording_status', '==', 'processing')
          .limit(8)
          .get()
          .catch(() => ({ docs: [] }));
        for (const d of processingRecSnap?.docs || []) {
          if (!activeDocsMap.has(d.id)) activeDocsMap.set(d.id, d);
        }

        const toFinalize = Array.from(activeDocsMap.values()).slice(0, 10);
        for (const d of toFinalize) {
          const synced = await syncScreeningWithSarvamIfNeeded(db, d, false).catch(() => null);
          if (synced && synced.call_status !== d.data()?.call_status) {
            syncedActiveCount += 1;
          }
        }
      } catch {
        // Ignore sweep error on lightweight test mocks
      }

      try {
        const ingested = await ingestRecentInboundSarvamAttempts({
          db,
          actorTeamId: null,
          sarvamCfg: cfg,
          existingDocs: [],
          force: false,
        });
        ingestedInboundCount = Array.isArray(ingested) ? ingested.length : 0;
      } catch {
        // Ignore
      }
    }
  }

  return {
    success: true,
    totalDueFound: candidatesToProcess.length,
    executedCount: executed.length,
    failedCount: failed.length,
    syncedActiveCount,
    ingestedInboundCount,
    executed,
    failed,
  };
}

export async function handleProcessScheduled(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed. Use POST or GET.');
  }

  const isCron = isAuthorizedCronSecretRequest(req);
  if (req.method === 'GET' && !isCron) {
    throw new HttpError(401, 'Unauthorized cron invocation.', 'UNAUTHORIZED');
  }

  const actor = isCron ? null : await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const { body } = req.method === 'POST' ? await readRequestBody(req) : { body: {} };
  const targetScreeningId = String(body.screeningId || req.query?.screeningId || '').trim();
  const forceDialNow = Boolean(body.forceDialNow);

  const payload = await executeDueScheduledScreenings({
    db,
    actor,
    targetScreeningId,
    forceDialNow,
    req,
  });

  return res.status(200).json(payload);
}

export async function resolveOnStartScreeningDoc(db, body = {}, query = {}) {
  const screeningId = String(body.screening_id || query?.screening_id || '').trim();
  if (screeningId) {
    const docSnap = await db.collection('ai_screenings').doc(screeningId).get();
    if (docSnap.exists) return docSnap;
  }

  const attemptId = normalizeSarvamAttemptId(body.attempt_id || query?.attempt_id);
  if (attemptId) {
    const qSnap = await db
      .collection('ai_screenings')
      .where('sarvam_attempt_id', '==', attemptId)
      .limit(1)
      .get();
    if (!qSnap.empty) return qSnap.docs[0];
  }

  const interactionId = String(body.interaction_id || query?.interaction_id || '').trim();
  if (interactionId) {
    const qSnap = await db
      .collection('ai_screenings')
      .where('sarvam_interaction_id', '==', interactionId)
      .limit(1)
      .get();
    if (!qSnap.empty) return qSnap.docs[0];
  }

  // For genuine inbound calls (channel_direction === 'inbound' or attempt_id === 'NO_JOB_ID'),
  // let handleInboundOnStartFallback resolve the caller against candidate DB and open a fresh inbound record
  // rather than reusing a previously completed outbound screening doc.
  if (isInboundSarvamPayload(body, query)) {
    return null;
  }

  const rawPhone =
    body.user_identifier ||
    body.user_phone_number ||
    body.candidate_phone ||
    body.phone_number ||
    body.phone ||
    query?.user_identifier ||
    query?.phone ||
    '';
  const normalizedPhone = normalizePhoneToE164(String(rawPhone));
  if (normalizedPhone) {
    const qSnap = await db
      .collection('ai_screenings')
      .where('candidate_phone', '==', normalizedPhone)
      .limit(10)
      .get();

    if (!qSnap.empty) {
      const cutoffMs = Date.now() - 2 * 60 * 60 * 1000;
      const sorted = qSnap.docs
        .map((doc) => ({ doc, data: doc.data() || {} }))
        .filter(({ data }) => (data.created_at_ms || 0) >= cutoffMs)
        .sort((a, b) => {
          const aActive = ['initiated', 'ringing', 'queued', 'in_progress'].includes(a.data.call_status) ? 1 : 0;
          const bActive = ['initiated', 'ringing', 'queued', 'in_progress'].includes(b.data.call_status) ? 1 : 0;
          if (bActive !== aActive) return bActive - aActive;
          return (b.data.created_at_ms || 0) - (a.data.created_at_ms || 0);
        });
      if (sorted[0]) return sorted[0].doc;
    }
  }

  return null;
}

async function handleOnStart(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }

  verifyOnStartSecret(req);
  const db = getAdminDb();
  const { body } = req.method === 'POST' ? await readRequestBody(req) : { body: {} };

  const snap = await resolveOnStartScreeningDoc(db, body, req.query);
  if (!snap) {
    const inboundResponse = await handleInboundOnStartFallback({ db, body, query: req.query });
    return res.status(200).json(inboundResponse);
  }

  const data = snap.data();
  if (data.call_status === 'initiated' || data.call_status === 'ringing') {
    await snap.ref.set(
      {
        call_status: 'in_progress',
        updated_at: getServerTimestamp(),
        updated_at_ms: Date.now(),
      },
      { merge: true }
    );
  }

  const vars = buildSarvamAgentVariables({
    screeningId: snap.id,
    ctx: data.sanitized_context_json || {},
    questions: data.questions_json || [],
    preferredLanguage: data.language || 'English',
    maxDurationSeconds: data.max_duration_seconds || 180,
  });
  const isInbound = data.call_direction === 'inbound' || isInboundSarvamPayload(body, req.query);
  const enrichedVars = {
    ...vars,
    ...(isInbound
      ? {
          call_direction: 'inbound',
          channel_direction: 'inbound',
          is_new_caller: data.is_new_caller ? 'true' : 'false',
          caller_known: data.is_new_caller ? 'false' : 'true',
          caller_type: data.is_new_caller ? 'new_caller' : 'existing_candidate',
          candidate_exists: data.is_new_caller ? 'false' : 'true',
        }
      : {
          call_direction: 'outbound',
          is_new_caller: 'false',
          caller_known: 'true',
        }),
  };

  return res.status(200).json({
    success: true,
    ...enrichedVars,
    user_name: enrichedVars.candidate_name || '',
    resume_summary: data.sanitized_context_json?.resume_summary || '',
    agent_variables: enrichedVars,
  });
}

export async function locateScreeningForWebhook(db, { metadataScreeningId, attemptId, interactionId }) {
  if (metadataScreeningId) {
    const s = await db.collection('ai_screenings').doc(metadataScreeningId).get();
    if (s.exists) return s;
  }
  if (attemptId) {
    const q = await db
      .collection('ai_screenings')
      .where('sarvam_attempt_id', '==', attemptId)
      .limit(1)
      .get();
    if (!q.empty) return q.docs[0];
  }
  if (interactionId) {
    const q = await db
      .collection('ai_screenings')
      .where('sarvam_interaction_id', '==', interactionId)
      .limit(1)
      .get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}

export async function reconcileUnsignedAttemptWebhook({
  db,
  screeningSnap,
  webhookBody = {},
  attemptId = null,
  interactionId = null,
  webhookStatus = '',
}) {
  let synced = await syncScreeningWithSarvamIfNeeded(db, screeningSnap, true);
  if (synced && !isActiveCallStatus(synced.call_status)) {
    return { synced, verifiedVia: 'sarvam_analytics_api' };
  }

  const rawWebhookStatus = String(
    webhookBody?.status ||
      webhookBody?.connectivity_status ||
      webhookBody?.call_status ||
      webhookBody?.attempt_status ||
      webhookBody?.completion_status ||
      webhookBody?.state ||
      webhookStatus ||
      ''
  ).trim();

  if (!rawWebhookStatus || rawWebhookStatus.toLowerCase() === 'unknown') {
    return { synced, verifiedVia: 'sarvam_analytics_api' };
  }

  const mapped = mapSarvamStatus(
    rawWebhookStatus,
    Number(webhookBody?.duration ?? webhookBody?.duration_in_seconds ?? 0),
    webhookBody?.final_agent_variables || webhookBody?.agent_variables || {},
    webhookBody
  );

  const currentData = synced || screeningSnap.data() || {};
  if (isActiveCallStatus(mapped)) {
    const nextInteraction = interactionId || currentData.sarvam_interaction_id || null;
    if (mapped !== currentData.call_status || nextInteraction !== (currentData.sarvam_interaction_id || null)) {
      const nowMs = Date.now();
      const livePatch = {
        call_status: mapped,
        sarvam_interaction_id: nextInteraction,
        updated_at: getServerTimestamp(),
        updated_at_ms: nowMs,
      };
      await screeningSnap.ref.set(livePatch, { merge: true });
      synced = {
        id: screeningSnap.id,
        ...currentData,
        ...livePatch,
      };
    }
    return { synced, verifiedVia: 'attempt_id_live_webhook' };
  }

  const updated = await processCompletedOrUpdatedAttempt({
    db,
    screeningDocRef: screeningSnap.ref,
    screeningData: currentData,
    sarvamPayload: {
      ...webhookBody,
      attempt_id: attemptId || currentData.sarvam_attempt_id || null,
      interaction_id: interactionId || currentData.sarvam_interaction_id || null,
      status: rawWebhookStatus,
      needs_analytics_verify: mapped === 'completed',
    },
    allowShortRecordingWait: false,
  });

  return { synced: updated, verifiedVia: 'attempt_id_fast_webhook' };
}

async function handleWebhook(req, res) {
  if (req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed. Use POST.');
  }

  const db = getAdminDb();
  const cfg = getSarvamConfig();
  const { rawBuffer, body } = await readRequestBody(req);

  const signatureHeader = String(req.headers?.['sarvam-signature'] || req.headers?.['Sarvam-Signature'] || '');
  const timestampHeader = String(req.headers?.['sarvam-timestamp'] || req.headers?.['Sarvam-Timestamp'] || '');
  const hasSignedHeaders = Boolean(signatureHeader || timestampHeader);

  const sigCheck = verifySarvamWebhookSignature({
    rawBodyBuffer: rawBuffer,
    signatureHeader,
    timestampHeader,
    secret: cfg.webhookSecret,
  });

  const attemptId = normalizeSarvamAttemptId(body?.attempt_id);
  const interactionId = String(body?.interaction_id || '').trim() || null;
  const isInboundWebhook = isInboundSarvamPayload(body, req.query);
  const webhookStatus = String(body?.status || body?.connectivity_status || body?.completion_status || 'unknown').trim();
  const metadataScreeningId = String(body?.webhook_config?.metadata?.screening_id || '').trim() || null;

  const eventHash = crypto
    .createHash('sha256')
    .update(`${attemptId || ''}|${interactionId || ''}|${webhookStatus}|${rawBuffer.toString('utf8')}`)
    .digest('hex');

  const eventRef = db.collection('ai_screening_webhook_events').doc(eventHash);

  // Sarvam /outbounds/v1 webhooks with inline `webhook_config.url` arrive unsigned (no Sarvam-Signature).
  // Never trust an unsigned body directly: if signature headers are absent and a real attempt_id matches
  // an existing screening record (or inbound interaction_id is verified via Sarvam Analytics), verify via Analytics API.
  if (!sigCheck.valid) {
    let matchedUnsignedSnap = null;
    if (!hasSignedHeaders && (attemptId || metadataScreeningId)) {
      const candidateSnap = await locateScreeningForWebhook(db, {
        metadataScreeningId,
        attemptId,
        interactionId: null,
      });
      const storedAttemptId = candidateSnap?.data()?.sarvam_attempt_id;
      if (candidateSnap && attemptId && storedAttemptId === attemptId) {
        matchedUnsignedSnap = candidateSnap;
      }
    }

    if (!matchedUnsignedSnap && !hasSignedHeaders && isInboundWebhook && interactionId && cfg.configured) {
      try {
        const nowMs = Date.now();
        const startIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
        const endIso = new Date(nowMs + 120_000).toISOString();
        const resAttempts = await fetchSarvamAttempts({
          startDatetime: startIso,
          endDatetime: endIso,
          page: 1,
          pageSize: 50,
          appId: cfg.appId,
        });
        const items = Array.isArray(resAttempts?.items) ? resAttempts.items : Array.isArray(resAttempts) ? resAttempts : [];
        const verifiedAttempt = items.find(
          (it) =>
            String(it?.channel_direction || '').toLowerCase() === 'inbound' &&
            String(it?.interaction_id || '').trim() === interactionId
        );
        if (verifiedAttempt) {
          const syncedInbound = await upsertInboundScreeningFromSarvamPayload({
            db,
            sarvamPayload: verifiedAttempt,
            allowShortRecordingWait: true,
          });
          await eventRef.set({
            id: eventHash,
            screening_id: syncedInbound?.id || null,
            sarvam_attempt_id: null,
            sarvam_interaction_id: interactionId,
            event_type: 'sarvam_inbound_webhook_analytics_verified',
            status: webhookStatus,
            signature_valid: false,
            processing_status: 'processed',
            received_at: getServerTimestamp(),
            received_at_ms: Date.now(),
            processed_at: getServerTimestamp(),
          }, { merge: true }).catch(() => {});
          return res.status(200).json({
            received: true,
            verifiedVia: 'sarvam_analytics_api',
            callDirection: 'inbound',
            eventId: eventHash,
            screeningId: syncedInbound?.id || null,
            callStatus: syncedInbound?.call_status || null,
            recordingStatus: syncedInbound?.recording_status || null,
          });
        }
      } catch {
        // Fall through to 401 below
      }
    }

    if (!matchedUnsignedSnap) {
      await eventRef.set({
        id: eventHash,
        sarvam_attempt_id: attemptId,
        sarvam_interaction_id: interactionId,
        event_type: 'sarvam_outbound_webhook',
        status: webhookStatus,
        signature_valid: false,
        signature_error: sigCheck.reason,
        processing_status: 'rejected',
        received_at: getServerTimestamp(),
        received_at_ms: Date.now(),
      }, { merge: true }).catch(() => {});

      return res.status(401).json({
        success: false,
        error: sigCheck.reason || 'Invalid webhook signature.',
      });
    }

    await eventRef.set({
      id: eventHash,
      screening_id: matchedUnsignedSnap.id,
      sarvam_attempt_id: attemptId,
      sarvam_interaction_id: interactionId,
      event_type: 'sarvam_outbound_webhook_unsigned_wakeup',
      status: webhookStatus,
      signature_valid: false,
      processing_status: 'verifying_via_analytics_api',
      received_at: getServerTimestamp(),
      received_at_ms: Date.now(),
    }, { merge: true }).catch(() => {});

    const { synced, verifiedVia } = await reconcileUnsignedAttemptWebhook({
      db,
      screeningSnap: matchedUnsignedSnap,
      webhookBody: body,
      attemptId,
      interactionId,
      webhookStatus,
    });

    await eventRef.set({
      processing_status: verifiedVia,
      processed_at: getServerTimestamp(),
    }, { merge: true }).catch(() => {});

    return res.status(200).json({
      received: true,
      verifiedVia,
      eventId: eventHash,
      screeningId: matchedUnsignedSnap.id,
      callStatus: synced?.call_status || null,
      recordingStatus: synced?.recording_status || null,
    });
  }

  if (!attemptId && !metadataScreeningId && !interactionId) {
    return res.status(400).json({
      success: false,
      error: 'Webhook payload missing attempt_id, interaction_id, or metadata.screening_id.',
    });
  }

  // Save event BEFORE acknowledging or processing (idempotency check)
  let isDuplicate = false;
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(eventRef);
    if (existing.exists && existing.data()?.processing_status === 'processed') {
      isDuplicate = true;
      tx.set(
        eventRef,
        {
          duplicate_count: (Number(existing.data()?.duplicate_count) || 0) + 1,
          last_duplicate_at: getServerTimestamp(),
        },
        { merge: true }
      );
      return;
    }

    tx.set(eventRef, {
      id: eventHash,
      sarvam_attempt_id: attemptId,
      sarvam_interaction_id: interactionId,
      screening_id: metadataScreeningId,
      event_type: 'sarvam_outbound_webhook',
      status: webhookStatus,
      signature_valid: true,
      payload_json: body,
      processing_status: 'received',
      retry_count: Number(existing.data()?.retry_count || 0),
      received_at: existing.exists ? existing.data()?.received_at : getServerTimestamp(),
      received_at_ms: existing.exists ? existing.data()?.received_at_ms : Date.now(),
      updated_at: getServerTimestamp(),
    });
  });

  if (isDuplicate) {
    return res.status(200).json({ received: true, duplicate: true, eventId: eventHash });
  }

  // Locate associated screening document
  const screeningSnap = await locateScreeningForWebhook(db, {
    metadataScreeningId,
    attemptId,
    interactionId,
  });

  if (!screeningSnap) {
    if (isInboundWebhook || (interactionId && !attemptId && !metadataScreeningId)) {
      const createdInbound = await upsertInboundScreeningFromSarvamPayload({
        db,
        sarvamPayload: body,
        allowShortRecordingWait: true,
      });
      await eventRef.set(
        {
          screening_id: createdInbound?.id || null,
          processing_status: 'processed',
          event_type: 'sarvam_inbound_webhook',
          processed_at: getServerTimestamp(),
        },
        { merge: true }
      );
      return res.status(200).json({
        received: true,
        matched: true,
        createdInbound: true,
        callDirection: 'inbound',
        eventId: eventHash,
        screeningId: createdInbound?.id || null,
        callStatus: createdInbound?.call_status || null,
        recordingStatus: createdInbound?.recording_status || null,
      });
    }

    await eventRef.set(
      {
        processing_status: 'orphaned',
        error_message: 'No matching ai_screenings record found.',
        processed_at: getServerTimestamp(),
      },
      { merge: true }
    );
    return res.status(200).json({ received: true, matched: false, eventId: eventHash });
  }

  try {
    const updated = await processCompletedOrUpdatedAttempt({
      db,
      screeningDocRef: screeningSnap.ref,
      screeningData: screeningSnap.data(),
      sarvamPayload: body,
      allowShortRecordingWait: true,
    });

    await eventRef.set(
      {
        screening_id: screeningSnap.id,
        processing_status: 'processed',
        processed_at: getServerTimestamp(),
      },
      { merge: true }
    );

    return res.status(200).json({
      received: true,
      eventId: eventHash,
      screeningId: screeningSnap.id,
      callStatus: updated.call_status,
      recordingStatus: updated.recording_status,
    });
  } catch (err) {
    await eventRef.set(
      {
        screening_id: screeningSnap.id,
        processing_status: 'failed',
        error_message: err?.message || 'Webhook processing error',
        processed_at: getServerTimestamp(),
      },
      { merge: true }
    );
    throw err;
  }
}

async function handleGetDetail(req, res, screeningId, forceSync = false) {
  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();

  const docSnap = await db.collection('ai_screenings').doc(screeningId).get();
  if (!docSnap.exists) {
    throw new HttpError(404, 'AI screening record not found.', 'NOT_FOUND');
  }

  const data = docSnap.data();
  if (!canAccessRecord(actor, data)) {
    throw new HttpError(403, 'Forbidden. You cannot access another recruiter team\'s screening.', 'FORBIDDEN');
  }

  const synced = await syncScreeningWithSarvamIfNeeded(db, docSnap, forceSync);
  const withShare = await ensureShareTokenForScreening(db, docSnap, synced);
  const withResume = await enrichScreeningWithResumeData(db, withShare);
  return res.status(200).json({
    success: true,
    screening: serializeScreeningForClient(withResume),
  });
}

async function handleCreateOrGetShareToken(req, res, screeningId) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }
  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();

  const docSnap = await db.collection('ai_screenings').doc(screeningId).get();
  if (!docSnap.exists) {
    throw new HttpError(404, 'AI screening record not found.', 'NOT_FOUND');
  }
  const data = docSnap.data();
  if (!canAccessRecord(actor, data)) {
    throw new HttpError(403, 'Forbidden. You cannot share another recruiter team\'s screening.', 'FORBIDDEN');
  }

  const withShare = await ensureShareTokenForScreening(db, docSnap, { id: docSnap.id, ...data });
  return res.status(200).json({
    success: true,
    share_token: withShare.share_token,
    share_enabled: withShare.share_enabled !== false,
  });
}

async function handlePublicGetDetail(req, res, shareToken) {
  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed. Shared reports are read-only.');
  }
  const db = getAdminDb();
  const matched = await locatePublicScreeningByToken(db, shareToken);
  if (!matched) {
    throw new HttpError(404, 'Shared AI screening report not found or sharing is disabled.', 'NOT_FOUND');
  }

  const synced = await syncScreeningWithSarvamIfNeeded(db, matched.docSnap, false);
  const withResume = await enrichScreeningWithResumeData(db, synced);
  return res.status(200).json({
    success: true,
    screening: serializePublicSharedScreening(withResume),
  });
}

async function handlePublicRecording(req, res, shareToken) {
  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed. Shared recordings cannot be modified or deleted.');
  }
  const db = getAdminDb();
  const matched = await locatePublicScreeningByToken(db, shareToken);
  if (!matched) {
    throw new HttpError(404, 'Shared AI screening report not found.', 'NOT_FOUND');
  }

  const data = matched.data;
  if (!data.recording_storage_key || data.recording_status !== 'available') {
    return res.status(404).json({
      success: false,
      recording_status: data.recording_status || 'not_applicable',
      error: 'No recording is available for this call.',
    });
  }

  const mode = String(req.query?.mode || '').toLowerCase();
  const isDownload = req.query?.download === '1' || req.query?.download === 'true';

  if (mode === 'signed-url') {
    const fileName = isDownload
      ? `${String(data.candidate_name || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_')}_screening.wav`
      : '';
    const signed = await getShortLivedRecordingUrl(data.recording_storage_key, {
      downloadFileName: fileName,
      expiresInSeconds: 300,
    });
    return res.status(200).json({
      success: true,
      signedUrl: signed.signedUrl,
      expiresInSeconds: signed.expiresInSeconds,
      contentType: 'audio/wav',
      channels: data.recording_channels || 2,
      durationSeconds: data.recording_duration_seconds || data.call_duration || null,
    });
  }

  const rangeHeader = req.headers?.range || req.headers?.Range || '';
  const streamResult = await streamPrivateRecordingFromS3(data.recording_storage_key, rangeHeader);

  res.setHeader('Content-Type', streamResult.contentType || 'audio/wav');
  res.setHeader('Accept-Ranges', streamResult.acceptRanges || 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  if (isDownload) {
    const safeName = `${String(data.candidate_name || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_')}_screening.wav`;
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }
  if (streamResult.contentRange) {
    res.setHeader('Content-Range', streamResult.contentRange);
  }
  res.setHeader('Content-Length', streamResult.buffer.length);
  return res.status(streamResult.isPartial ? 206 : 200).send(streamResult.buffer);
}

async function handleGetTranscript(req, res, screeningId) {
  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }
  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();

  const docSnap = await db.collection('ai_screenings').doc(screeningId).get();
  if (!docSnap.exists) {
    throw new HttpError(404, 'AI screening record not found.', 'NOT_FOUND');
  }
  const data = docSnap.data();
  if (!canAccessRecord(actor, data)) {
    throw new HttpError(403, 'Forbidden.', 'FORBIDDEN');
  }

  const synced = await syncScreeningWithSarvamIfNeeded(db, docSnap, false);
  return res.status(200).json({
    success: true,
    id: synced.id,
    call_status: synced.call_status,
    language: synced.detected_language || synced.language,
    transcript: synced.transcript_json || [],
    extracted_answers: synced.extracted_answers_json || null,
  });
}

async function handleRecording(req, res, screeningId) {
  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();

  const docSnap = await db.collection('ai_screenings').doc(screeningId).get();
  if (!docSnap.exists) {
    throw new HttpError(404, 'AI screening record not found.', 'NOT_FOUND');
  }

  let data = docSnap.data();
  if (!canAccessRecord(actor, data)) {
    throw new HttpError(403, 'Forbidden. You are not authorized to access this recording.', 'FORBIDDEN');
  }

  if (req.method === 'DELETE') {
    if (data.recording_storage_key) {
      await deletePrivateRecording(data.recording_storage_key);
    }
    await docSnap.ref.set(
      {
        recording_storage_key: null,
        recording_status: 'deleted',
        recording_deleted_by: actor.uid,
        recording_deleted_at: getServerTimestamp(),
        updated_at: getServerTimestamp(),
      },
      { merge: true }
    );
    await db.collection('auditLogs').add({
      teamId: actor.teamId,
      action: 'ai_voice_recording_deleted',
      details: `Deleted WAV recording for AI screening ${screeningId} (${data.candidate_name || 'Candidate'})`,
      performedBy: { uid: actor.uid, name: actor.name, email: actor.email, role: actor.role },
      createdAt: getServerTimestamp(),
      isoTimestamp: new Date().toISOString(),
    }).catch(() => {});

    return res.status(200).json({ success: true, deleted: true });
  }

  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }

  if (data.recording_status === 'processing') {
    data = await syncScreeningWithSarvamIfNeeded(db, docSnap, true);
  }

  if (!data.recording_storage_key || data.recording_status !== 'available') {
    return res.status(404).json({
      success: false,
      recording_status: data.recording_status || 'not_applicable',
      error:
        data.recording_status === 'processing'
          ? 'Call recording is still being processed by Sarvam. Please retry shortly.'
          : data.recording_status === 'deleted'
            ? 'Recording was deleted per retention policy.'
            : 'No recording is available for this call.',
    });
  }

  const mode = String(req.query?.mode || '').toLowerCase();
  const isDownload = req.query?.download === '1' || req.query?.download === 'true';

  if (mode === 'signed-url') {
    const fileName = isDownload
      ? `${String(data.candidate_name || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_')}_${screeningId}.wav`
      : '';
    const signed = await getShortLivedRecordingUrl(data.recording_storage_key, {
      downloadFileName: fileName,
      expiresInSeconds: 300,
    });
    return res.status(200).json({
      success: true,
      signedUrl: signed.signedUrl,
      expiresInSeconds: signed.expiresInSeconds,
      contentType: 'audio/wav',
      channels: data.recording_channels || 2,
      durationSeconds: data.recording_duration_seconds || data.call_duration || null,
    });
  }

  // Authenticated streaming from private S3 (supports HTTP Range seeking & download)
  const rangeHeader = req.headers?.range || req.headers?.Range || '';
  const streamResult = await streamPrivateRecordingFromS3(data.recording_storage_key, rangeHeader);

  res.setHeader('Content-Type', streamResult.contentType || 'audio/wav');
  res.setHeader('Accept-Ranges', streamResult.acceptRanges || 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  if (isDownload) {
    const safeName = `${String(data.candidate_name || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_')}_${screeningId}.wav`;
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }
  if (streamResult.contentRange) {
    res.setHeader('Content-Range', streamResult.contentRange);
  }
  res.setHeader('Content-Length', streamResult.buffer.length);
  return res.status(streamResult.isPartial ? 206 : 200).send(streamResult.buffer);
}

async function handleReview(req, res, screeningId) {
  if (req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed. Use POST.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const { body } = await readRequestBody(req);

  const docSnap = await db.collection('ai_screenings').doc(screeningId).get();
  if (!docSnap.exists) {
    throw new HttpError(404, 'AI screening record not found.', 'NOT_FOUND');
  }

  const data = docSnap.data();
  if (!canAccessRecord(actor, data)) {
    throw new HttpError(403, 'Forbidden.', 'FORBIDDEN');
  }

  const allowedDecisions = new Set([
    'Shortlist',
    'Needs review',
    'Not proceeding',
    'Schedule interview',
  ]);

  const decision = body.decision !== undefined ? String(body.decision || '').trim() : data.recruiter_decision;
  if (decision && !allowedDecisions.has(decision)) {
    throw new HttpError(
      400,
      'Invalid recruiter decision. Allowed: Shortlist, Needs review, Not proceeding, Schedule interview.',
      'INVALID_DECISION'
    );
  }

  const notes =
    body.notes !== undefined
      ? String(body.notes || '').trim().slice(0, 4000)
      : data.recruiter_notes || '';

  const nowIso = new Date().toISOString();
  await docSnap.ref.set(
    {
      recruiter_decision: decision || null,
      recruiter_notes: notes,
      reviewed_by: actor.uid,
      reviewed_by_name: actor.name,
      reviewed_at: nowIso,
      updated_at: getServerTimestamp(),
      updated_at_ms: Date.now(),
    },
    { merge: true }
  );

  await db.collection('auditLogs').add({
    teamId: actor.teamId,
    action: 'ai_voice_screening_reviewed',
    details: `Updated AI Voice Screening review for ${data.candidate_name || screeningId}: ${decision || 'Notes updated'}`,
    performedBy: { uid: actor.uid, name: actor.name, email: actor.email, role: actor.role },
    createdAt: getServerTimestamp(),
    isoTimestamp: nowIso,
  }).catch(() => {});

  const refreshed = await docSnap.ref.get();
  return res.status(200).json({
    success: true,
    screening: serializeScreeningForClient({ id: refreshed.id, ...refreshed.data() }),
  });
}

async function handleCandidateList(req, res, candidateId) {
  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const emailHint = String(req.query?.email || '').trim().toLowerCase();
  const jobIdFilter = String(req.query?.jobId || '').trim();

  const queries = [
    db.collection('ai_screenings').where('candidate_id', '==', candidateId).limit(30).get(),
  ];

  if (emailHint) {
    queries.push(
      db.collection('ai_screenings').where('candidate_email', '==', emailHint).limit(30).get()
    );
  }

  const snaps = await Promise.all(queries);
  const docMap = new Map();
  for (const snap of snaps) {
    for (const d of snap.docs) {
      if (!docMap.has(d.id)) docMap.set(d.id, d);
    }
  }

  const authorizedDocs = Array.from(docMap.values()).filter((d) => {
    const data = d.data();
    if (!canAccessRecord(actor, data)) return false;
    if (jobIdFilter && data.job_id !== jobIdFilter) return false;
    return true;
  });

  // Sync any in-flight or delayed-recording screenings opportunistically
  const synced = await Promise.all(
    authorizedDocs.map((d) => syncScreeningWithSarvamIfNeeded(db, d, false))
  );

  synced.sort((a, b) => (b.created_at_ms || 0) - (a.created_at_ms || 0));

  return res.status(200).json({
    success: true,
    screenings: synced.map(serializeScreeningForClient),
  });
}

async function handleConsentUpdate(req, res) {
  if (req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed. Use POST.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const { body } = await readRequestBody(req);

  const candidateId = String(body.candidateId || '').trim();
  const jobId = String(body.jobId || '').trim();
  const consentMethod = String(body.method || '').trim();
  const consentNote = String(body.note || '').trim().slice(0, 500);
  const granted = body.granted === true;

  if (!candidateId) {
    throw new HttpError(400, 'candidateId is required.', 'MISSING_CANDIDATE_ID');
  }
  if (!granted || !consentMethod) {
    throw new HttpError(400, 'Explicit consent confirmation and documented source method are required.', 'INVALID_CONSENT_PAYLOAD');
  }

  const candidate = await resolveCandidateRecord(db, candidateId, String(body.candidateEmail || ''));
  const job = jobId ? await resolveJobRecord(db, jobId) : null;
  if (!candidate) {
    throw new HttpError(404, 'Candidate record not found.', 'CANDIDATE_NOT_FOUND');
  }
  if (!canRecruiterAccessCandidateAndJob(actor, candidate, job || candidate)) {
    throw new HttpError(403, 'Forbidden.', 'FORBIDDEN');
  }

  const consentId = `consent_voice_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const nowIso = new Date().toISOString();

  await db.collection('candidateConsents').doc(consentId).set({
    consentId,
    consentType: 'ai_voice_screening',
    aiVoiceCallConsent: true,
    candidateId,
    jobId: jobId || null,
    candidateName: candidate.name || '',
    candidateEmail: String(candidate.email || '').toLowerCase(),
    candidatePhone: candidate.phone || candidate.phoneNumber || '',
    acceptedItemIds: ['ai_voice_call', 'call_recording', 'ai_processing'],
    acceptedAll: true,
    consentMethod,
    documentedNote: consentNote,
    documentedByUid: actor.uid,
    documentedByName: actor.name,
    teamId: actor.teamId,
    status: 'accepted',
    acceptedAt: getServerTimestamp(),
    createdAt: getServerTimestamp(),
    isoTimestamp: nowIso,
  });

  if (candidate.collection === 'resumeDumpCandidates' || candidate.collection === 'resumeDump') {
    await db.collection(candidate.collection).doc(candidate.id).set(
      {
        aiCallConsentStatus: 'granted',
        aiCallConsentId: consentId,
        aiCallConsentMethod: consentMethod,
        aiCallConsentAt: nowIso,
      },
      { merge: true }
    );
  } else if (candidate.collection === 'candidateApplications' || candidate.collection === 'jobApplications') {
    await db.collection(candidate.collection).doc(candidate.id).set(
      {
        aiCallConsentStatus: 'granted',
        aiCallConsentId: consentId,
        aiCallConsentMethod: consentMethod,
        aiCallConsentAt: nowIso,
      },
      { merge: true }
    );
  }

  return res.status(200).json({
    success: true,
    consent: {
      status: 'granted',
      consentRecordId: consentId,
      method: consentMethod,
      acceptedAt: nowIso,
    },
  });
}

function resolvePublicOrigin(req) {
  const explicit = String(process.env.SITE_URL || process.env.PUBLIC_APP_URL || '').trim().replace(/\/$/, '');
  if (explicit && /^https?:\/\//i.test(explicit)) return explicit;
  const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').trim();
  const proto = String(req.headers?.['x-forwarded-proto'] || '').trim() || (/localhost|127\.0\.0\.1/i.test(host) ? 'http' : 'https');
  if (host) return `${proto}://${host}`;
  return 'https://www.interviewxpert.in';
}

async function handleSettingsUpdate(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();

  if (req.method === 'GET') {
    const settings = await getTeamScreeningSettings(db, actor.teamId);
    return res.status(200).json({ success: true, settings });
  }

  const { body } = await readRequestBody(req);
  const policy = getScreeningPolicyConfig();
  const prev = await getTeamScreeningSettings(db, actor.teamId);

  const minScoreRaw = body.min_match_score ?? body.minMatchScore;
  const parsedMinScore =
    minScoreRaw !== undefined && minScoreRaw !== null && Number.isFinite(Number(minScoreRaw))
      ? Math.min(100, Math.max(0, Math.round(Number(minScoreRaw))))
      : prev.min_match_score;

  const durRaw = body.default_max_duration_seconds ?? body.defaultMaxDurationSeconds;
  const parsedDuration =
    durRaw !== undefined && durRaw !== null && Number.isFinite(Number(durRaw))
      ? Math.min(policy.maxDurationSeconds, Math.max(120, Math.round(Number(durRaw))))
      : prev.default_max_duration_seconds;

  const reqPreScreen =
    body.require_prescreen_before_call !== undefined
      ? Boolean(body.require_prescreen_before_call)
      : body.requirePreScreenBeforeCall !== undefined
        ? Boolean(body.requirePreScreenBeforeCall)
        : prev.require_prescreen_before_call;

  const autoScheduleCallbacks =
    body.auto_schedule_callbacks !== undefined
      ? Boolean(body.auto_schedule_callbacks)
      : body.autoScheduleCallbacks !== undefined
        ? Boolean(body.autoScheduleCallbacks)
        : prev.auto_schedule_callbacks !== false;

  const settingsPayload = {
    team_id: actor.teamId,
    min_match_score: parsedMinScore,
    require_prescreen_before_call: reqPreScreen,
    auto_schedule_callbacks: autoScheduleCallbacks,
    default_max_duration_seconds: parsedDuration,
    updated_by: actor.uid,
    updated_by_name: actor.name,
    updated_at: getServerTimestamp(),
    updated_at_ms: Date.now(),
  };

  await db.collection('ai_screening_settings').doc(actor.teamId).set(settingsPayload, { merge: true });

  return res.status(200).json({
    success: true,
    settings: {
      min_match_score: parsedMinScore,
      require_prescreen_before_call: reqPreScreen,
      auto_schedule_callbacks: autoScheduleCallbacks,
      default_max_duration_seconds: parsedDuration,
    },
  });
}

async function handleCreatePreScreen(req, res) {
  if (req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed. Use POST.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const { body } = await readRequestBody(req);

  const candidateId = String(body.candidateId || '').trim();
  const jobId = String(body.jobId || '').trim();
  const candidateEmailHint = String(body.candidateEmail || '').trim().toLowerCase();

  if (!candidateId || !jobId) {
    throw new HttpError(400, 'candidateId and jobId are required.', 'MISSING_PARAMS');
  }

  const [candidate, job] = await Promise.all([
    resolveCandidateRecord(db, candidateId, candidateEmailHint),
    resolveJobRecord(db, jobId),
  ]);

  if (!candidate) {
    throw new HttpError(404, 'Candidate record could not be found.', 'CANDIDATE_NOT_FOUND');
  }
  if (!job) {
    throw new HttpError(404, 'Job description record could not be found.', 'JOB_NOT_FOUND');
  }
  if (!canRecruiterAccessCandidateAndJob(actor, candidate, job)) {
    throw new HttpError(403, 'You do not have permission to pre-screen this candidate for this job.', 'FORBIDDEN');
  }

  const existing = await resolveCandidatePreScreen(db, candidate, candidateId, jobId);
  const forceNew = Boolean(body.forceNew);
  const customBudgetMaxLpa =
    body.maxBudgetLpa !== undefined && body.maxBudgetLpa !== '' && Number(body.maxBudgetLpa) > 0
      ? Number(body.maxBudgetLpa)
      : parseSalaryBudgetInrLpa(job?.maxSalary ?? job?.budgetMaxLpa ?? job?.salaryRange ?? job?.salary);
  const customMaxNoticeDays =
    body.maxNoticeDays !== undefined && body.maxNoticeDays !== '' && Number(body.maxNoticeDays) >= 0
      ? Math.round(Number(body.maxNoticeDays))
      : parseNoticeDays(job?.maxNoticeDays ?? job?.maxNoticePeriod ?? job?.noticePeriod);

  const origin = resolvePublicOrigin(req);
  const ctx = buildSanitizedScreeningContext(candidate, job);
  const matchEval = computeResumeJdMatchScore(candidate, job);

  let token = existing?.token && existing.status === 'sent' && !forceNew ? existing.token : '';
  if (!token) {
    token = crypto.randomBytes(12).toString('hex');
  }

  const shareUrl = `${origin}/pre-screen/${encodeURIComponent(token)}`;
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const docData = {
    token,
    candidate_id: candidate.id,
    candidate_collection: candidate.collection || 'resumeDumpCandidates',
    candidate_name: ctx.candidate_name,
    candidate_first_name: ctx.candidate_first_name,
    candidate_phone: candidate.phone || candidate.phoneNumber || candidate.candidatePhone || '',
    candidate_email: String(candidate.email || candidateEmailHint || '').toLowerCase(),
    job_id: job.id,
    job_title: ctx.job_title,
    company_name: ctx.company_name,
    job_location: ctx.job_location || '',
    work_mode: String(job.workMode || job.workType || job.locationType || ''),
    budget_max_lpa: customBudgetMaxLpa || null,
    max_notice_days: customMaxNoticeDays ?? null,
    match_score: matchEval.overallScore,
    recruiter_id: actor.uid,
    recruiter_name: actor.name,
    team_id: actor.teamId,
    status: existing?.token === token ? existing.status : 'sent',
    created_at: getServerTimestamp(),
    created_at_ms: nowMs,
    updated_at: getServerTimestamp(),
    updated_at_ms: nowMs,
  };

  await db.collection('ai_prescreens').doc(token).set(docData, { merge: true });

  if (
    candidate.collection &&
    ['resumeDumpCandidates', 'resumeDump', 'candidateApplications', 'jobApplications'].includes(candidate.collection)
  ) {
    const updateStatus = existing?.token === token ? existing.status : 'sent';
    await db
      .collection(candidate.collection)
      .doc(candidate.id)
      .set(
        {
          preScreenStatus: updateStatus,
          preScreenToken: token,
          preScreenJobId: job.id,
          preScreenSentAt: nowIso,
        },
        { merge: true }
      )
      .catch(() => {});
  }

  const whatsappMessageText =
    `Hi ${ctx.candidate_first_name}, thanks for applying for *${ctx.job_title}* at *${ctx.company_name}*!\n\n` +
    `Before we schedule your short AI voice screening call, please take 20 seconds to confirm your notice period, current/expected CTC, and location here:\n${shareUrl}\n\n` +
    `This helps us fast-track your application right away.`;

  return res.status(200).json({
    success: true,
    token,
    shareUrl,
    whatsappMessageText,
    matchScore: matchEval.overallScore,
    budgetMaxLpa: customBudgetMaxLpa || null,
    maxNoticeDays: customMaxNoticeDays ?? null,
    preScreen: {
      token,
      status: docData.status,
      answers: existing?.answers || null,
      disqualification_reasons: existing?.disqualification_reasons || [],
    },
  });
}

async function handlePublicGetPreScreen(req, res, token) {
  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length < 10) {
    throw new HttpError(404, 'Pre-screening link is invalid or expired.', 'NOT_FOUND');
  }

  const db = getAdminDb();
  const snap = await db.collection('ai_prescreens').doc(cleanToken).get();
  if (!snap.exists) {
    throw new HttpError(404, 'Pre-screening link not found.', 'NOT_FOUND');
  }

  const data = snap.data() || {};
  return res.status(200).json({
    success: true,
    prescreen: {
      token: cleanToken,
      candidate_first_name: data.candidate_first_name || 'Candidate',
      job_title: data.job_title || 'Open Position',
      company_name: data.company_name || 'Hiring Team',
      job_location: data.job_location || '',
      work_mode: data.work_mode || '',
      status: data.status || 'sent',
      already_submitted: data.status === 'passed' || data.status === 'disqualified',
      answers: data.answers || null,
    },
  });
}

async function handlePublicSubmitPreScreen(req, res, token) {
  if (req.method !== 'POST') {
    throw new HttpError(405, 'Method Not Allowed.');
  }
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.length < 10) {
    throw new HttpError(404, 'Pre-screening link is invalid.', 'NOT_FOUND');
  }

  const db = getAdminDb();
  const snap = await db.collection('ai_prescreens').doc(cleanToken).get();
  if (!snap.exists) {
    throw new HttpError(404, 'Pre-screening link not found.', 'NOT_FOUND');
  }

  const data = snap.data() || {};
  const { body } = await readRequestBody(req);

  const currentCtcRaw = String(body.current_ctc_lpa ?? '').trim();
  const expectedCtcRaw = String(body.expected_ctc_lpa ?? '').trim();
  const noticeDaysVal = parseNoticeDays(body.notice_period_days ?? body.notice_period_label);
  const noticeLabel = String(body.notice_period_label || (noticeDaysVal !== null ? `${noticeDaysVal} days` : '')).trim();
  const currentLocation = String(body.current_location || '').trim().slice(0, 120);
  const openToRelocate = body.open_to_relocate === 'no' ? 'no' : 'yes';
  const { label: preferredLanguage } = normalizeSarvamLanguage(body.preferred_language || 'English');
  const willingAiCall = body.willing_ai_call !== false;

  if (!noticeLabel) {
    throw new HttpError(400, 'Please select your notice period.', 'MISSING_NOTICE');
  }
  if (!currentLocation) {
    throw new HttpError(400, 'Please enter your current city / location.', 'MISSING_LOCATION');
  }
  if (willingAiCall && !expectedCtcRaw) {
    throw new HttpError(400, 'Please enter your expected annual CTC (in LPA).', 'MISSING_CTC');
  }

  const job = (data.job_id ? await resolveJobRecord(db, data.job_id) : null) || {
    location: data.job_location,
    workMode: data.work_mode,
  };

  const answers = {
    current_ctc_lpa: currentCtcRaw || '0',
    expected_ctc_lpa: expectedCtcRaw || '0',
    notice_period_days: noticeDaysVal,
    notice_period_label: noticeLabel,
    current_location: currentLocation,
    open_to_relocate: openToRelocate,
    preferred_language: preferredLanguage,
    willing_ai_call: willingAiCall,
  };

  const evalRes = evaluatePreScreenDisqualifiers({
    answers,
    job,
    customBudgetMaxLpa: data.budget_max_lpa,
    customMaxNoticeDays: data.max_notice_days,
  });

  const newStatus = evalRes.passed ? 'passed' : 'disqualified';
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  await snap.ref.set(
    {
      status: newStatus,
      answers,
      disqualification_reasons: evalRes.reasons,
      evaluated_budget_max_lpa: evalRes.budgetMaxLpa || null,
      evaluated_expected_ctc_lpa: evalRes.expectedCtcLpa || null,
      submitted_at: nowIso,
      submitted_at_ms: nowMs,
      updated_at: getServerTimestamp(),
      updated_at_ms: nowMs,
    },
    { merge: true }
  );

  // Sync verified details back to the candidate document
  if (data.candidate_id) {
    const collections = [
      data.candidate_collection,
      'resumeDumpCandidates',
      'resumeDump',
      'candidateApplications',
      'jobApplications',
    ].filter(Boolean);

    const candUpdate = {
      currentCTC: answers.current_ctc_lpa,
      expectedCTC: answers.expected_ctc_lpa,
      noticePeriod: answers.notice_period_label,
      currentCity: answers.current_location,
      preferredScreeningLanguage: preferredLanguage,
      preScreenStatus: newStatus,
      preScreenToken: cleanToken,
      preScreenJobId: data.job_id || null,
      preScreenAnswers: answers,
      preScreenDisqualificationReasons: evalRes.reasons,
      preScreenAt: nowIso,
      aiCallConsentStatus: willingAiCall ? 'granted' : 'declined',
      aiCallConsentMethod: willingAiCall ? 'whatsapp_prescreen_link' : 'whatsapp_prescreen_declined',
      aiCallConsentAt: nowIso,
    };

    for (const col of Array.from(new Set(collections))) {
      try {
        const ref = db.collection(col).doc(String(data.candidate_id));
        const existingSnap = await ref.get();
        if (existingSnap.exists) {
          await ref.set(candUpdate, { merge: true });
        }
      } catch {
        // Ignore individual collection update errors
      }
    }
  }

  return res.status(200).json({
    success: true,
    status: newStatus,
    submitted: true,
    message: willingAiCall
      ? 'Thank you! Your availability, location, and CTC details have been recorded for the hiring team.'
      : 'Thank you for letting us know your preference.',
  });
}

async function handleUsage(req, res) {
  if (req.method !== 'GET') {
    throw new HttpError(405, 'Method Not Allowed.');
  }

  const actor = await authenticateRecruiterRequest(req);
  const db = getAdminDb();
  const policy = getScreeningPolicyConfig();
  const sarvamCfg = getSarvamConfig();
  const { dayKey, monthKey } = getDateKeys();

  const forceInboundSync = req.query?.refresh === '1' || req.query?.sync === '1';
  const fastMode = req.query?.fast === '1' && !forceInboundSync;

  const [
    dailySnap,
    monthlySnap,
    recentSnap,
    sharedInboundSnap,
    adminInboundSnap,
    teamSettings,
    sarvamAgentInfo,
  ] = await Promise.all([
    db.collection('ai_screening_usage_daily').doc(`${actor.teamId}_${dayKey}`).get(),
    db.collection('ai_screening_usage').doc(`${actor.teamId}_${monthKey}`).get(),
    db
      .collection('ai_screenings')
      .where('team_id', '==', actor.teamId)
      .limit(100)
      .get(),
    db
      .collection('ai_screenings')
      .where('team_id', '==', 'inbound_shared')
      .limit(30)
      .get()
      .catch(() => ({ docs: [] })),
    actor.isAdmin
      ? db
          .collection('ai_screenings')
          .where('call_direction', '==', 'inbound')
          .limit(50)
          .get()
          .catch(() => ({ docs: [] }))
      : Promise.resolve({ docs: [] }),
    getTeamScreeningSettings(db, actor.teamId),
    getSarvamAgentRuntimeInfo(sarvamCfg, {
      forceRefresh: forceInboundSync,
    }).catch(() => null),
  ]);

  const combinedDocMap = new Map();
  for (const d of [...(recentSnap?.docs || []), ...(sharedInboundSnap?.docs || []), ...(adminInboundSnap?.docs || [])]) {
    if (d && d.id && !combinedDocMap.has(d.id)) {
      combinedDocMap.set(d.id, d);
    }
  }

  const syncedById = new Map();
  let hadStatusTransition = false;

  if (!fastMode) {
    // Automatically dial any overdue scheduled calls on team usage load/poll (15s cooldown guard)
    const sweepNowMs = Date.now();
    const hasDueScheduledCalls = Array.from(combinedDocMap.values()).some((d) => {
      const r = d.data() || {};
      if (r.call_status !== 'scheduled') return false;
      if (Number(r.scheduled_for_ms || 0) > sweepNowMs) return false;
      if (r.last_schedule_error && sweepNowMs - (Number(r.updated_at_ms) || 0) < 120_000) return false;
      return true;
    });

    if (sarvamCfg.configured && hasDueScheduledCalls) {
      const lastSweepMs = autoDueSweepCooldownMap.get(actor.teamId) || 0;
      if (sweepNowMs - lastSweepMs >= 15_000) {
        autoDueSweepCooldownMap.set(actor.teamId, sweepNowMs);
        const schedRes = await executeDueScheduledScreenings({
          db,
          actor,
          req,
        }).catch(() => null);
        if (schedRes?.executed?.length > 0) {
          for (const item of schedRes.executed) {
            if (item?.id) {
              syncedById.set(item.id, item);
              combinedDocMap.set(item.id, { id: item.id, data: () => item });
              hadStatusTransition = true;
            }
          }
        }
      }
    }

    // Automatically discover & ingest recent inbound calls from Sarvam Analytics (channel_direction === 'inbound')
    if (sarvamCfg.configured) {
      const ingestedInbound = await ingestRecentInboundSarvamAttempts({
        db,
        actorTeamId: actor.teamId,
        sarvamCfg,
        existingDocs: Array.from(combinedDocMap.values()),
        force: forceInboundSync,
      }).catch(() => []);

      for (const item of ingestedInbound) {
        if (item?.id) {
          syncedById.set(item.id, item);
          if (!combinedDocMap.has(item.id)) {
            combinedDocMap.set(item.id, {
              id: item.id,
              data: () => item,
            });
          }
          hadStatusTransition = true;
        }
      }
    }
  }

  const sortedDocs = Array.from(combinedDocMap.values()).sort(
    (a, b) => (Number(b.data()?.created_at_ms) || 0) - (Number(a.data()?.created_at_ms) || 0)
  );

  // Sync in-flight or recently unverified calls only on background/refresh requests so initial load returns immediately
  const nowMs = Date.now();
  const docsToSync = fastMode
    ? []
    : sortedDocs
        .filter((d) => {
          if (syncedById.has(d.id)) return false;
          const row = d.data() || {};
          const st = String(row.call_status || '').toLowerCase();
          const recSt = String(row.recording_status || '').toLowerCase();
          const recentEnough = nowMs - (Number(row.created_at_ms) || 0) < 48 * 60 * 60 * 1000;
          if (!recentEnough) return false;
          const hasCandidateSpeech =
            Array.isArray(row.transcript_json) && row.transcript_json.some((t) => t?.speaker === 'candidate');
          return (
            ACTIVE_CALL_STATUSES.has(st) ||
            recSt === 'processing' ||
            (Boolean(row.needs_analytics_verify) && nowMs - (Number(row.created_at_ms) || 0) < 30 * 60_000) ||
            (st === 'completed' && hasCandidateSpeech && row.callback_checked !== true) ||
            (row.call_direction === 'inbound' && hasCandidateSpeech && row.intake_checked !== true && !row.intake_details_json)
          );
        })
        .slice(0, 6);

  if (docsToSync.length > 0 && sarvamCfg.configured) {
    const preloadedAttemptsByApp = new Map();
    const callSyncDocs = docsToSync.filter((d) => {
      const row = d.data() || {};
      return ACTIVE_CALL_STATUSES.has(String(row.call_status || '').toLowerCase()) || Boolean(row.needs_analytics_verify);
    });

    if (callSyncDocs.length > 0) {
      const earliestMs = Math.min(
        ...callSyncDocs.map((d) => Number(d.data()?.created_at_ms) || nowMs - 3600_000)
      );
      const startIso = new Date(earliestMs - 120_000).toISOString();
      const endIso = new Date(nowMs + 120_000).toISOString();
      const uniqueApps = Array.from(
        new Set(callSyncDocs.map((d) => String(d.data()?.sarvam_agent_id || '').trim() || '__default__'))
      );

      await Promise.all(
        uniqueApps.map(async (appKey) => {
          try {
            const resAttempts = await fetchSarvamAttempts({
              startDatetime: startIso,
              endDatetime: endIso,
              page: 1,
              pageSize: 50,
              appId: appKey === '__default__' ? null : appKey,
            });
            const list = Array.isArray(resAttempts?.items)
              ? resAttempts.items
              : Array.isArray(resAttempts)
                ? resAttempts
                : [];
            preloadedAttemptsByApp.set(appKey, list);
          } catch {
            // Stale timeout reconciliation inside syncScreeningWithSarvamIfNeeded still proceeds
          }
        })
      );
    }

    const syncedResults = await Promise.all(
      docsToSync.map((d) =>
        syncScreeningWithSarvamIfNeeded(db, d, false, { preloadedAttemptsByApp }).catch(() => ({
          id: d.id,
          ...d.data(),
        }))
      )
    );

    syncedResults.forEach((resDoc, idx) => {
      if (!resDoc) return;
      syncedById.set(resDoc.id, resDoc);
      const prevSt = docsToSync[idx].data()?.call_status;
      if (prevSt && resDoc.call_status && prevSt !== resDoc.call_status) {
        hadStatusTransition = true;
      }
    });
  } else if (docsToSync.length > 0) {
    // Even if Sarvam env isn't set locally, still clear stale >3m calls
    const syncedResults = await Promise.all(
      docsToSync.map((d) =>
        syncScreeningWithSarvamIfNeeded(db, d, false).catch(() => ({ id: d.id, ...d.data() }))
      )
    );
    syncedResults.forEach((resDoc) => {
      if (resDoc) syncedById.set(resDoc.id, resDoc);
    });
  }

  let freshDaily = dailySnap;
  let freshMonthly = monthlySnap;
  if (hadStatusTransition) {
    [freshDaily, freshMonthly] = await Promise.all([
      db.collection('ai_screening_usage_daily').doc(`${actor.teamId}_${dayKey}`).get(),
      db.collection('ai_screening_usage').doc(`${actor.teamId}_${monthKey}`).get(),
    ]);
  }

  const daily = freshDaily.exists
    ? freshDaily.data()
    : { calls_initiated: 0, calls_connected: 0, calls_failed: 0, total_duration_seconds: 0, estimated_cost_inr: 0 };
  const monthly = freshMonthly.exists
    ? freshMonthly.data()
    : { calls_initiated: 0, calls_connected: 0, calls_failed: 0, total_duration_seconds: 0, estimated_cost_inr: 0 };

  const recentCalls = sortedDocs
    .map((d) => serializeScreeningForList(syncedById.get(d.id) || { id: d.id, ...d.data() }))
    .slice(0, 100);

  const monthlyConnected = Number(monthly.calls_connected || 0);
  const monthlyTotalCost = Number(monthly.estimated_cost_inr || 0);
  const avgCostPerCandidate =
    monthlyConnected > 0 ? Number((monthlyTotalCost / monthlyConnected).toFixed(2)) : 0;

  return res.status(200).json({
    success: true,
    sarvamConfigured: sarvamCfg.configured,
    sarvamAgentInfo,
    missingSarvamKeys: sarvamCfg.missingKeys,
    dayKey,
    monthKey,
    settings: teamSettings,
    limits: {
      dailyCallLimit: policy.dailyCallLimit,
      monthlyCallLimit: policy.monthlyCallLimit,
      maxDurationSeconds: policy.maxDurationSeconds,
      defaultMaxDurationSeconds: policy.defaultMaxDurationSeconds,
      defaultMinMatchScore: policy.defaultMinMatchScore,
      duplicateWindowMinutes: policy.duplicateWindowMinutes,
      retentionDays: policy.retentionDays,
      maxRecordingRetries: policy.maxRecordingRetries,
      sarvamCostPerMinInr: policy.sarvamCostPerMinInr,
      telephonyCostPerMinInr: policy.telephonyCostPerMinInr,
      platformMarginPerMinInr: policy.platformMarginPerMinInr,
      billedRatePerMinInr: policy.billedRatePerMinInr,
    },
    daily,
    monthly: {
      ...monthly,
      avg_cost_per_candidate_inr: avgCostPerCandidate,
    },
    recentCalls,
  });
}

export default async function handler(req, res) {
  const origin = req.headers?.origin || req.headers?.Origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  if (origin !== '*') {
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With, Range, X-Sarvam-Hook-Secret'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const { route, id } = parseRoute(req);

    switch (route) {
      case 'start':
        return await handleStart(req, res);
      case 'on-start':
        return await handleOnStart(req, res);
      case 'webhook':
        return await handleWebhook(req, res);
      case 'usage':
        return await handleUsage(req, res);
      case 'settings':
        return await handleSettingsUpdate(req, res);
      case 'process-scheduled':
        return await handleProcessScheduled(req, res);
      case 'prescreen-create':
        return await handleCreatePreScreen(req, res);
      case 'public-prescreen':
        return req.method === 'POST'
          ? await handlePublicSubmitPreScreen(req, res, id)
          : await handlePublicGetPreScreen(req, res, id);
      case 'consent':
        return await handleConsentUpdate(req, res);
      case 'public-recording':
        return await handlePublicRecording(req, res, id);
      case 'public-detail':
        return await handlePublicGetDetail(req, res, id);
      case 'share':
        return await handleCreateOrGetShareToken(req, res, id);
      case 'detail':
        if (req.method !== 'GET') throw new HttpError(405, 'Method Not Allowed.');
        return await handleGetDetail(req, res, id, req.query?.sync === '1');
      case 'sync':
        if (req.method !== 'POST') throw new HttpError(405, 'Method Not Allowed.');
        return await handleGetDetail(req, res, id, true);
      case 'reschedule':
        return await handleReschedule(req, res, id);
      case 'transcript':
        return await handleGetTranscript(req, res, id);
      case 'recording':
        return await handleRecording(req, res, id);
      case 'review':
        return await handleReview(req, res, id);
      case 'candidate-list':
        return await handleCandidateList(req, res, id);
      default:
        return res.status(404).json({ success: false, error: 'AI Screening endpoint not found.' });
    }
  } catch (err) {
    const statusCode = Number(err?.statusCode) || 500;
    if (statusCode >= 500) {
      console.error('[AI Screening API Error]:', err);
    } else if (statusCode === 422) {
      console.warn(`[AI Screening API Error (${statusCode})]:`, err?.message || 'Validation error');
    }
    return res.status(statusCode).json({
      success: false,
      code: err?.code || 'INTERNAL_ERROR',
      error: err?.message || 'Internal Server Error',
      ...(err?.missingKeys ? { missingKeys: err.missingKeys } : {}),
    });
  }
}
