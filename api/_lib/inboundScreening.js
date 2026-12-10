import crypto from 'node:crypto';
import { getServerTimestamp } from './firebaseServer.js';
import {
  fetchSarvamAttempts,
  getSarvamConfig,
  normalizePhoneToE164,
  normalizeSarvamAttemptId,
} from './sarvamClient.js';
import { resolveJobRecord } from './screeningPolicy.js';
import {
  buildSanitizedScreeningContext,
  buildSarvamAgentVariables,
  createEmptyExtractedAnswers,
  generatePersonalizedScreeningQuestions,
} from './questionGenerator.js';
import { isConnectedCallStatus, processCompletedOrUpdatedAttempt } from './screeningSync.js';

const inboundSyncCooldownMap = new Map();
const INBOUND_SYNC_COOLDOWN_MS = 12_000;

export function buildInboundDocId(interactionId = null) {
  const clean = String(interactionId || '').trim();
  if (!clean) {
    return `scr_inb_live_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  }
  const hash = crypto.createHash('sha1').update(clean).digest('hex').slice(0, 14);
  return `scr_inb_${hash}`;
}

export function parseSarvamDatetimeMs(rawIso, fallbackMs = Date.now()) {
  const s = String(rawIso || '').trim();
  if (!s) return fallbackMs;
  // Sarvam Analytics timestamps (e.g. "2026-12-06T07:30:23") are UTC without a Z suffix
  const normalized =
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

export function isInboundSarvamPayload(body = {}, query = {}) {
  const dir = String(
    body?.channel_direction ||
      body?.direction ||
      body?.call_direction ||
      query?.channel_direction ||
      query?.direction ||
      ''
  )
    .trim()
    .toLowerCase();
  if (dir === 'inbound') return true;
  const rawAttempt = String(body?.attempt_id || body?.outbound_attempt_id || '').trim().toUpperCase();
  if (rawAttempt === 'NO_JOB_ID') return true;
  return false;
}

export function extractCallerPhoneFromPayload(body = {}, query = {}) {
  const raw =
    body?.user_contact ||
    body?.user_phone_number ||
    body?.user_identifier ||
    body?.user_config?.user_phone_number ||
    body?.caller_number ||
    body?.caller_id ||
    body?.from ||
    body?.phone_number ||
    body?.phone ||
    query?.user_contact ||
    query?.user_phone_number ||
    query?.user_identifier ||
    query?.caller_number ||
    query?.phone ||
    '';
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  return normalizePhoneToE164(trimmed) || trimmed;
}

export function extractPhoneQueryVariants(rawPhone) {
  const clean = String(rawPhone || '').trim();
  if (!clean) return [];
  const e164 = normalizePhoneToE164(clean);
  const digits = clean.replace(/\D/g, '');
  const ten = digits.length >= 10 ? digits.slice(-10) : '';
  return Array.from(
    new Set(
      [
        e164,
        clean,
        ten,
        ten ? `+91${ten}` : null,
        ten ? `91${ten}` : null,
      ].filter(Boolean)
    )
  ).slice(0, 4);
}

async function queryFirstMatchingDoc(db, collectionName, fields, phoneVariants) {
  for (const field of fields) {
    for (const phoneVal of phoneVariants) {
      try {
        const snap = await db
          .collection(collectionName)
          .where(field, '==', phoneVal)
          .limit(3)
          .get();
        if (snap && !snap.empty && snap.docs.length > 0) {
          const docs = [...snap.docs].sort(
            (a, b) => (Number(b.data()?.created_at_ms) || 0) - (Number(a.data()?.created_at_ms) || 0)
          );
          return docs[0];
        }
      } catch {
        // Ignore single index/mock error and check remaining sources
      }
    }
  }
  return null;
}

async function queryScreeningDocsForPhone(db, phoneVariants) {
  const docMap = new Map();
  for (const phoneVal of phoneVariants) {
    try {
      const snap = await db
        .collection('ai_screenings')
        .where('candidate_phone', '==', phoneVal)
        .limit(15)
        .get();
      if (snap && !snap.empty) {
        for (const d of snap.docs) {
          if (!docMap.has(d.id)) docMap.set(d.id, d);
        }
      }
    } catch {
      // Ignore single query error
    }
  }
  const allDocs = Array.from(docMap.values());
  const pendingScheduledDocs = allDocs
    .filter((d) => d.data()?.call_status === 'scheduled')
    .sort((a, b) => (Number(a.data()?.scheduled_for_ms) || 0) - (Number(b.data()?.scheduled_for_ms) || 0));

  const sortedByRecent = [...allDocs].sort(
    (a, b) => (Number(b.data()?.created_at_ms) || 0) - (Number(a.data()?.created_at_ms) || 0)
  );
  const preferredDoc =
    pendingScheduledDocs[0] ||
    sortedByRecent.find(
      (d) => d.data()?.job_id && Array.isArray(d.data()?.questions_json) && d.data().questions_json.length > 0
    ) ||
    sortedByRecent.find((d) => Boolean(d.data()?.job_id)) ||
    sortedByRecent[0] ||
    null;

  return {
    preferredDoc,
    pendingScheduledDocs,
  };
}

export async function supersedePendingScheduledCallsOnInbound(db, pendingScheduledDocs = [], inboundDocId) {
  if (!Array.isArray(pendingScheduledDocs) || pendingScheduledDocs.length === 0 || !inboundDocId) {
    return 0;
  }
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  let updatedCount = 0;

  for (const schedSnap of pendingScheduledDocs) {
    const sData = typeof schedSnap?.data === 'function' ? schedSnap.data() : schedSnap;
    const schedId = schedSnap?.id || sData?.id;
    if (!schedId || sData?.call_status !== 'scheduled') continue;
    const targetRef = schedSnap?.ref || db.collection('ai_screenings').doc(schedId);
    await targetRef
      .set(
        {
          call_status: 'cancelled',
          cancelled_at: nowIso,
          cancel_reason: 'Candidate called our inbound screening line directly.',
          completed_via_inbound_id: inboundDocId,
          rescheduled_to_id: inboundDocId,
          updated_at: getServerTimestamp(),
          updated_at_ms: nowMs,
        },
        { merge: true }
      )
      .catch(() => {});

    if (sData?.rescheduled_from_id) {
      await db
        .collection('ai_screenings')
        .doc(String(sData.rescheduled_from_id))
        .set(
          {
            superseded_by_inbound_id: inboundDocId,
            rescheduled_to_id: inboundDocId,
            updated_at: getServerTimestamp(),
            updated_at_ms: nowMs,
          },
          { merge: true }
        )
        .catch(() => {});
    }
    updatedCount += 1;
  }

  return updatedCount;
}

export async function resolveCandidateAndJobByPhone(db, rawPhone) {
  const e164Phone = normalizePhoneToE164(rawPhone) || String(rawPhone || '').trim() || null;
  const variants = extractPhoneQueryVariants(rawPhone);
  if (variants.length === 0) {
    return {
      found: false,
      e164Phone,
      candidate: null,
      job: null,
      existingScreening: null,
      pendingScheduledDocs: [],
      teamId: null,
      recruiterId: null,
      recruiterName: null,
    };
  }

  const [dumpSnap, candAppSnap, jobAppSnap, screeningLookup] = await Promise.all([
    queryFirstMatchingDoc(db, 'resumeDumpCandidates', ['phone', 'phoneNumber'], variants),
    queryFirstMatchingDoc(db, 'candidateApplications', ['phone', 'candidatePhone', 'phoneNumber'], variants),
    queryFirstMatchingDoc(db, 'jobApplications', ['phone', 'candidatePhone', 'phoneNumber'], variants),
    queryScreeningDocsForPhone(db, variants),
  ]);

  const primarySnap = dumpSnap || candAppSnap || jobAppSnap;
  const prevScreeningSnap = screeningLookup?.preferredDoc || null;
  const pendingScheduledDocs = screeningLookup?.pendingScheduledDocs || [];
  const prevScreeningData = prevScreeningSnap
    ? { id: prevScreeningSnap.id, ...(prevScreeningSnap.data() || {}) }
    : null;

  if (!primarySnap && !prevScreeningData) {
    return {
      found: false,
      e164Phone,
      candidate: null,
      job: null,
      existingScreening: null,
      pendingScheduledDocs: [],
      teamId: null,
      recruiterId: null,
      recruiterName: null,
    };
  }

  let candidate = null;
  if (primarySnap) {
    const d = primarySnap.data() || {};
    const coll = dumpSnap ? 'resumeDumpCandidates' : candAppSnap ? 'candidateApplications' : 'jobApplications';
    candidate = {
      id: primarySnap.id,
      collection: coll,
      ...d,
      ...(d.profile && typeof d.profile === 'object' ? d.profile : {}),
      email: d.email || d.candidateEmail || prevScreeningData?.candidate_email || '',
      phone: d.phone || d.phoneNumber || d.candidatePhone || e164Phone || '',
      name:
        d.name ||
        d.candidateName ||
        d.fullName ||
        d.profile?.name ||
        prevScreeningData?.candidate_name ||
        'Candidate',
    };
  } else if (prevScreeningData && prevScreeningData.candidate_id && prevScreeningData.candidate_id !== 'inbound_caller') {
    candidate = {
      id: prevScreeningData.candidate_id,
      collection: 'ai_screenings',
      name: prevScreeningData.candidate_name || 'Candidate',
      email: prevScreeningData.candidate_email || '',
      phone: prevScreeningData.candidate_phone || e164Phone || '',
      resumeUrl: prevScreeningData.candidate_resume_url || null,
      resumeFileName: prevScreeningData.candidate_resume_file_name || null,
      resumeText: prevScreeningData.candidate_resume_text || null,
      currentCompany: prevScreeningData.sanitized_context_json?.current_company || null,
      currentRole: prevScreeningData.sanitized_context_json?.current_role || null,
      experienceYears: prevScreeningData.sanitized_context_json?.total_experience_years ?? null,
      skills: prevScreeningData.sanitized_context_json?.technical_skills || [],
      projects: prevScreeningData.sanitized_context_json?.projects || [],
    };
  }

  if (!candidate) {
    return {
      found: false,
      e164Phone,
      candidate: null,
      job: null,
      existingScreening: prevScreeningData,
      pendingScheduledDocs: [],
      teamId: null,
      recruiterId: null,
      recruiterName: null,
    };
  }

  const resolvedJobId =
    prevScreeningData?.job_id ||
    candidate.jobId ||
    candidate.interviewId ||
    '';
  const job = resolvedJobId ? await resolveJobRecord(db, resolvedJobId).catch(() => null) : null;

  const teamId =
    prevScreeningData?.team_id ||
    candidate.teamId ||
    candidate.primaryRecruiterUID ||
    candidate.parentRecruiterId ||
    job?.teamId ||
    job?.recruiterUID ||
    null;

  const recruiterId =
    prevScreeningData?.recruiter_id ||
    candidate.recruiterUID ||
    job?.recruiterUID ||
    teamId ||
    null;

  const recruiterName =
    prevScreeningData?.recruiter_name || job?.recruiterName || 'Recruiter';

  return {
    found: true,
    e164Phone,
    candidate,
    job,
    existingScreening: prevScreeningData,
    pendingScheduledDocs,
    teamId,
    recruiterId,
    recruiterName,
  };
}

export async function resolveDefaultInboundTeamId(db, candidateMatch = null, actorTeamId = null) {
  if (candidateMatch?.teamId && candidateMatch.teamId !== 'inbound_shared') {
    return candidateMatch.teamId;
  }
  if (candidateMatch?.recruiterId && candidateMatch.recruiterId !== 'inbound_shared') {
    return candidateMatch.recruiterId;
  }
  const envTeam = String(process.env.SARVAM_INBOUND_TEAM_ID || '').trim();
  if (envTeam) return envTeam;

  const cleanActorTeam = String(actorTeamId || '').trim();
  if (cleanActorTeam) return cleanActorTeam;

  try {
    const settingsSnap = await db.collection('ai_screening_settings').limit(1).get();
    if (settingsSnap && !settingsSnap.empty) {
      return settingsSnap.docs[0].id;
    }
  } catch {
    // Ignore
  }

  try {
    const recentSnap = await db.collection('ai_screenings').limit(5).get();
    if (recentSnap && !recentSnap.empty) {
      for (const doc of recentSnap.docs) {
        const tid = doc.data()?.team_id;
        if (tid && tid !== 'inbound_shared') return tid;
      }
    }
  } catch {
    // Ignore
  }

  return 'inbound_shared';
}

function createShareToken() {
  return crypto.randomBytes(16).toString('base64url');
}

export async function handleInboundOnStartFallback({ db, body = {}, query = {} }) {
  const callerPhone = extractCallerPhoneFromPayload(body, query);
  const interactionId = String(
    body?.interaction_id || query?.interaction_id || ''
  ).trim() || null;
  const attemptId = normalizeSarvamAttemptId(
    body?.attempt_id || body?.outbound_attempt_id || query?.attempt_id
  );
  const nowMs = Date.now();
  const docId = buildInboundDocId(interactionId);

  const match = await resolveCandidateAndJobByPhone(db, callerPhone);
  const teamId = await resolveDefaultInboundTeamId(db, match, null);
  const cfg = getSarvamConfig();

  if (match.found && match.candidate) {
    const candidate = match.candidate;
    const job = match.job || {
      id: match.existingScreening?.job_id || '',
      title: match.existingScreening?.job_title || 'Open Position Screening',
      companyName: match.existingScreening?.company_name || 'Our Hiring Team',
      requiredSkills: match.existingScreening?.sanitized_context_json?.required_skills || [],
      requiredExperience: match.existingScreening?.sanitized_context_json?.required_experience || null,
      location: match.existingScreening?.sanitized_context_json?.job_location || null,
    };
    const language = match.existingScreening?.language || 'Auto';
    const targetMaxDuration = Number(match.existingScreening?.max_duration_seconds) || 240;
    const ctx = buildSanitizedScreeningContext(candidate, job);
    ctx.call_direction = 'inbound';
    ctx.is_new_caller = false;

    let questions = Array.isArray(match.existingScreening?.questions_json)
      ? match.existingScreening.questions_json
      : [];
    if (questions.length === 0) {
      const generated = await generatePersonalizedScreeningQuestions(candidate, job, language, {
        maxDurationSeconds: targetMaxDuration,
      }).catch(() => ({ questions: [] }));
      questions = generated.questions || [];
    }

    const agentVariables = {
      ...buildSarvamAgentVariables({
        screeningId: docId,
        ctx,
        questions,
        preferredLanguage: language,
        maxDurationSeconds: targetMaxDuration,
      }),
      call_direction: 'inbound',
      channel_direction: 'inbound',
      is_new_caller: 'false',
      caller_known: 'true',
      caller_type: 'existing_candidate',
      candidate_exists: 'true',
      candidate_phone: match.e164Phone || callerPhone || '',
    };

    if (interactionId || callerPhone) {
      const ref = db.collection('ai_screenings').doc(docId);
      const existingDoc = await ref.get();
      if (!existingDoc.exists) {
        await ref.set(
          {
            id: docId,
            call_direction: 'inbound',
            is_new_caller: false,
            candidate_id: String(candidate.id),
            candidate_email: String(candidate.email || '').toLowerCase(),
            candidate_name: ctx.candidate_name || 'Candidate',
            candidate_phone: match.e164Phone || callerPhone || '',
            candidate_resume_url: candidate.resumeUrl || candidate.resumeURL || null,
            candidate_resume_file_name: candidate.resumeFileName || candidate.fileName || null,
            candidate_resume_text: String(candidate.resumeText || candidate.additionalText || '')
              .trim()
              .slice(0, 18000) || null,
            job_id: String(job.id || ''),
            job_title: ctx.job_title || 'Inbound Screening',
            company_name: ctx.company_name || '',
            recruiter_id: match.recruiterId || teamId,
            recruiter_name: match.recruiterName || 'Recruiter',
            team_id: teamId,
            share_token: createShareToken(),
            share_enabled: true,
            sarvam_attempt_id: attemptId,
            sarvam_interaction_id: interactionId,
            sarvam_agent_id: cfg.appId || null,
            sarvam_deployment_id: body?.deployment_id || cfg.deploymentId || null,
            sarvam_app_version: Number(body?.app_version) || null,
            bot_contact_identifier: body?.bot_contact_identifier || cfg.agentPhone || null,
            language,
            detected_language: null,
            max_duration_seconds: targetMaxDuration,
            questions_json: questions,
            sanitized_context_json: ctx,
            call_status: 'in_progress',
            call_duration: 0,
            call_started_at: new Date(nowMs).toISOString(),
            call_ended_at: null,
            transcript_json: [],
            extracted_answers_json: createEmptyExtractedAnswers(language),
            screening_summary: '',
            structured_summary_json: null,
            recording_storage_key: null,
            recording_status: 'pending',
            consent_status: 'granted',
            consent_record_id: match.existingScreening?.consent_record_id || null,
            match_score: match.existingScreening?.match_score ?? null,
            prescreen_status: match.existingScreening?.prescreen_status || null,
            rescheduled_from_id: match.pendingScheduledDocs?.[0]?.id || match.existingScreening?.id || null,
            recruiter_decision: null,
            recruiter_notes: '',
            estimated_cost_inr: 0,
            usage_finalized: false,
            needs_analytics_verify: true,
            created_at: getServerTimestamp(),
            updated_at: getServerTimestamp(),
            created_at_ms: nowMs,
            updated_at_ms: nowMs,
          },
          { merge: true }
        );
        if (match.pendingScheduledDocs?.length > 0) {
          await supersedePendingScheduledCallsOnInbound(db, match.pendingScheduledDocs, docId);
        }
      }
    }

    return {
      success: true,
      screeningId: docId,
      callDirection: 'inbound',
      isNewCaller: false,
      callerKnown: true,
      candidateName: ctx.candidate_name,
      jobTitle: ctx.job_title,
      language,
      questions,
      sanitizedContext: ctx,
      agentVariables,
      agent_variables: agentVariables,
    };
  }

  // Brand-new / unknown caller -> return empty/intake agentVariables so Samvaad v6 gathers full intake one question at a time
  const newCallerContext = {
    call_direction: 'inbound',
    is_new_caller: true,
    candidate_name: '',
    job_title: '',
    company_name: '',
    required_skills: [],
    required_experience: null,
    job_location: null,
    total_experience_years: null,
    current_role: null,
    current_company: null,
    technical_skills: [],
    projects: [],
    resume_analysis_status: 'not_on_file',
  };

  const agentVariables = {
    screening_id: docId,
    call_direction: 'inbound',
    channel_direction: 'inbound',
    is_new_caller: 'true',
    caller_known: 'false',
    caller_type: 'new_caller',
    candidate_exists: 'false',
    candidate_phone: callerPhone || '',
    user_name: '',
    candidate_name: '',
    job_title: '',
    desired_job_role: '',
    company_name: '',
    job_location: '',
    current_location: '',
    location_fit: '',
    work_arrangement: '',
    experience_notes: '',
    total_experience: '',
    current_company: '',
    current_salary: '',
    expected_salary: '',
    salary_expectation: '',
    notice_period_availability: '',
    interest_level: '',
    resume_summary: '',
    call_summary: '',
    recording_consent: '',
    preferred_language: 'Auto',
    max_duration_seconds: '300',
  };

  if (interactionId || callerPhone) {
    const ref = db.collection('ai_screenings').doc(docId);
    const existingDoc = await ref.get();
    if (!existingDoc.exists) {
      await ref.set(
        {
          id: docId,
          call_direction: 'inbound',
          is_new_caller: true,
          candidate_id: 'inbound_caller',
          candidate_email: '',
          candidate_name: callerPhone ? `New Inbound Caller (${callerPhone})` : 'New Inbound Caller',
          candidate_phone: callerPhone || '',
          candidate_resume_url: null,
          candidate_resume_file_name: null,
          candidate_resume_text: null,
          job_id: '',
          job_title: 'Inbound Screening Intake',
          company_name: '',
          recruiter_id: teamId,
          recruiter_name: 'Inbound Line',
          team_id: teamId,
          share_token: createShareToken(),
          share_enabled: true,
          sarvam_attempt_id: attemptId,
          sarvam_interaction_id: interactionId,
          sarvam_agent_id: cfg.appId || null,
          sarvam_deployment_id: body?.deployment_id || cfg.deploymentId || null,
          sarvam_app_version: Number(body?.app_version) || null,
          bot_contact_identifier: body?.bot_contact_identifier || cfg.agentPhone || null,
          language: 'Auto',
          detected_language: null,
          max_duration_seconds: 300,
          questions_json: [],
          sanitized_context_json: newCallerContext,
          call_status: 'in_progress',
          call_duration: 0,
          call_started_at: new Date(nowMs).toISOString(),
          call_ended_at: null,
          transcript_json: [],
          extracted_answers_json: createEmptyExtractedAnswers(null),
          screening_summary: '',
          structured_summary_json: null,
          recording_storage_key: null,
          recording_status: 'pending',
          consent_status: 'pending',
          recruiter_decision: null,
          recruiter_notes: '',
          estimated_cost_inr: 0,
          usage_finalized: false,
          needs_analytics_verify: true,
          created_at: getServerTimestamp(),
          updated_at: getServerTimestamp(),
          created_at_ms: nowMs,
          updated_at_ms: nowMs,
        },
        { merge: true }
      );
    }
  }

  return {
    success: true,
    screeningId: docId,
    callDirection: 'inbound',
    isNewCaller: true,
    callerKnown: false,
    candidateName: null,
    jobTitle: null,
    language: 'Auto',
    questions: [],
    sanitizedContext: newCallerContext,
    agentVariables,
    agent_variables: agentVariables,
  };
}

export async function findInboundDocSnapBySarvamPayload(db, { interactionId, callerPhone, referenceMs = Date.now() }) {
  const cleanInter = String(interactionId || '').trim();
  if (cleanInter) {
    const detSnap = await db.collection('ai_screenings').doc(buildInboundDocId(cleanInter)).get();
    if (detSnap.exists) return detSnap;

    const byInter = await db
      .collection('ai_screenings')
      .where('sarvam_interaction_id', '==', cleanInter)
      .limit(1)
      .get();
    if (byInter && !byInter.empty) return byInter.docs[0];
  }

  if (callerPhone) {
    const variants = extractPhoneQueryVariants(callerPhone);
    for (const phoneVal of variants) {
      try {
        const recentByPhone = await db
          .collection('ai_screenings')
          .where('candidate_phone', '==', phoneVal)
          .limit(10)
          .get();
        if (recentByPhone && !recentByPhone.empty) {
          const match = recentByPhone.docs
            .filter((d) => {
              const row = d.data() || {};
              const rowMs = Number(row.created_at_ms) || 0;
              return (
                row.call_direction === 'inbound' &&
                !row.sarvam_interaction_id &&
                Math.abs(referenceMs - rowMs) <= 15 * 60_000
              );
            })
            .sort((a, b) => (Number(b.data()?.created_at_ms) || 0) - (Number(a.data()?.created_at_ms) || 0))[0];
          if (match) return match;
        }
      } catch {
        // Ignore and continue
      }
    }
  }

  return null;
}

export async function upsertInboundScreeningFromSarvamPayload({
  db,
  sarvamPayload,
  defaultTeamId = null,
  allowShortRecordingWait = false,
  appIdOverride = null,
}) {
  const interactionId = String(sarvamPayload?.interaction_id || '').trim() || null;
  const callerPhone = extractCallerPhoneFromPayload(sarvamPayload);
  const referenceMs = parseSarvamDatetimeMs(
    sarvamPayload?.start_datetime || sarvamPayload?.started_at || sarvamPayload?.created_at,
    Date.now()
  );
  const existingSnap = await findInboundDocSnapBySarvamPayload(db, {
    interactionId,
    callerPhone,
    referenceMs,
  });

  if (existingSnap) {
    const existingData = existingSnap.data() || {};
    const teamPatch =
      (!existingData.team_id || existingData.team_id === 'inbound_shared') &&
      defaultTeamId &&
      defaultTeamId !== 'inbound_shared'
        ? { team_id: defaultTeamId, recruiter_id: existingData.recruiter_id || defaultTeamId }
        : {};
    const baseData = {
      ...existingData,
      ...teamPatch,
      call_direction: 'inbound',
      ...(appIdOverride && !existingData.sarvam_agent_id ? { sarvam_agent_id: appIdOverride } : {}),
    };
    if (Object.keys(teamPatch).length > 0) {
      await existingSnap.ref.set(teamPatch, { merge: true }).catch(() => {});
    }
    return await processCompletedOrUpdatedAttempt({
      db,
      screeningDocRef: existingSnap.ref,
      screeningData: baseData,
      sarvamPayload: {
        ...sarvamPayload,
        channel_direction: 'inbound',
      },
      allowShortRecordingWait,
    });
  }

  const cfg = getSarvamConfig();
  const match = await resolveCandidateAndJobByPhone(db, callerPhone);
  const teamId = await resolveDefaultInboundTeamId(db, match, defaultTeamId);
  const nowMs = Date.now();
  const createdMs = parseSarvamDatetimeMs(
    sarvamPayload?.start_datetime || sarvamPayload?.started_at || sarvamPayload?.created_at,
    nowMs
  );
  const docId = buildInboundDocId(interactionId);
  const docRef = db.collection('ai_screenings').doc(docId);

  const isNewCaller = !match.found;
  const candidate = match.candidate;
  const job = match.job;
  const ctx = candidate
    ? buildSanitizedScreeningContext(candidate, job || {})
    : {
        call_direction: 'inbound',
        is_new_caller: true,
        candidate_name: '',
        job_title: '',
        company_name: '',
        required_skills: [],
        required_experience: null,
        job_location: null,
        technical_skills: [],
        projects: [],
        resume_analysis_status: 'not_on_file',
      };
  ctx.call_direction = 'inbound';
  ctx.is_new_caller = isNewCaller;

  const initialRecord = {
    id: docId,
    call_direction: 'inbound',
    is_new_caller: isNewCaller,
    candidate_id: candidate ? String(candidate.id) : 'inbound_caller',
    candidate_email: String(candidate?.email || '').toLowerCase(),
    candidate_name:
      ctx.candidate_name ||
      (callerPhone ? `New Inbound Caller (${callerPhone})` : 'New Inbound Caller'),
    candidate_phone: match.e164Phone || callerPhone || '',
    candidate_resume_url: candidate?.resumeUrl || candidate?.resumeURL || null,
    candidate_resume_file_name: candidate?.resumeFileName || candidate?.fileName || null,
    candidate_resume_text:
      String(candidate?.resumeText || candidate?.additionalText || '')
        .trim()
        .slice(0, 18000) || null,
    job_id: String(job?.id || match.existingScreening?.job_id || ''),
    job_title:
      ctx.job_title ||
      match.existingScreening?.job_title ||
      'Inbound Screening Intake',
    company_name: ctx.company_name || match.existingScreening?.company_name || '',
    recruiter_id: match.recruiterId || teamId,
    recruiter_name: match.recruiterName || 'Inbound Line',
    team_id: teamId,
    share_token: createShareToken(),
    share_enabled: true,
    sarvam_attempt_id: normalizeSarvamAttemptId(sarvamPayload?.attempt_id),
    sarvam_interaction_id: interactionId,
    sarvam_agent_id: appIdOverride || cfg.appId || null,
    sarvam_deployment_id: sarvamPayload?.deployment_id || cfg.deploymentId || null,
    sarvam_app_version: Number(sarvamPayload?.app_version) || null,
    bot_contact_identifier: sarvamPayload?.bot_contact_identifier || cfg.agentPhone || null,
    ended_by: sarvamPayload?.ended_by || null,
    language: sarvamPayload?.language_name || match.existingScreening?.language || 'Auto',
    detected_language: sarvamPayload?.language_name || null,
    max_duration_seconds: Number(match.existingScreening?.max_duration_seconds) || 300,
    questions_json: Array.isArray(match.existingScreening?.questions_json)
      ? match.existingScreening.questions_json
      : [],
    sanitized_context_json: ctx,
    call_status: 'in_progress',
    call_duration: Number(sarvamPayload?.duration_in_seconds ?? sarvamPayload?.duration ?? 0) || 0,
    call_started_at:
      sarvamPayload?.start_datetime || sarvamPayload?.started_at || new Date(createdMs).toISOString(),
    call_ended_at: sarvamPayload?.end_datetime || sarvamPayload?.ended_at || null,
    transcript_json: [],
    extracted_answers_json: createEmptyExtractedAnswers(sarvamPayload?.language_name || null),
    screening_summary: '',
    structured_summary_json: null,
    recording_storage_key: null,
    recording_status: 'pending',
    consent_status: match.existingScreening?.consent_status || 'pending',
    ...(match.pendingScheduledDocs?.[0]?.id
      ? { rescheduled_from_id: match.pendingScheduledDocs[0].id }
      : {}),
    recruiter_decision: null,
    recruiter_notes: '',
    estimated_cost_inr: 0,
    usage_finalized: false,
    needs_analytics_verify: false,
    created_at: getServerTimestamp(),
    updated_at: getServerTimestamp(),
    created_at_ms: createdMs,
    updated_at_ms: nowMs,
  };

  await docRef.set(initialRecord, { merge: true });
  if (match.pendingScheduledDocs?.length > 0) {
    await supersedePendingScheduledCallsOnInbound(db, match.pendingScheduledDocs, docId);
  }

  return await processCompletedOrUpdatedAttempt({
    db,
    screeningDocRef: docRef,
    screeningData: initialRecord,
    sarvamPayload: {
      ...sarvamPayload,
      channel_direction: 'inbound',
    },
    allowShortRecordingWait,
  });
}

export async function ingestRecentInboundSarvamAttempts({
  db,
  actorTeamId = null,
  sarvamCfg = null,
  existingDocs = [],
  force = false,
  lookbackHours = force ? 168 : 48,
}) {
  const cfg = sarvamCfg || getSarvamConfig();
  if (!cfg.configured) return [];

  const cacheKey = String(actorTeamId || 'global');
  const nowMs = Date.now();
  const lastSyncMs = inboundSyncCooldownMap.get(cacheKey) || 0;
  if (!force && nowMs - lastSyncMs < INBOUND_SYNC_COOLDOWN_MS) {
    return [];
  }
  inboundSyncCooldownMap.set(cacheKey, nowMs);

  const existingByInteraction = new Map();
  for (const d of existingDocs || []) {
    const row = typeof d?.data === 'function' ? d.data() : d;
    if (row?.sarvam_interaction_id) {
      existingByInteraction.set(String(row.sarvam_interaction_id).trim(), {
        id: d.id || row.id,
        ref: d.ref,
        data: row,
      });
    }
  }

  const uniqueAppIds = Array.from(
    new Set([cfg.appId, cfg.appId3m, cfg.appId5m].map((v) => String(v || '').trim()).filter(Boolean))
  );
  if (uniqueAppIds.length === 0) return [];

  const startIso = new Date(nowMs - lookbackHours * 60 * 60 * 1000).toISOString();
  const endIso = new Date(nowMs + 120_000).toISOString();

  const discoveredInbound = [];
  await Promise.all(
    uniqueAppIds.map(async (appId) => {
      try {
        const res = await fetchSarvamAttempts({
          startDatetime: startIso,
          endDatetime: endIso,
          page: 1,
          pageSize: 50,
          appId,
        });
        const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        for (const item of items) {
          if (
            String(item?.channel_direction || '').trim().toLowerCase() === 'inbound' &&
            item?.interaction_id
          ) {
            discoveredInbound.push({ item, appId });
          }
        }
      } catch (err) {
        console.warn('[InboundScreening] Analytics inbound fetch warning:', err?.message);
      }
    })
  );

  const seenInteractions = new Set();
  const toProcess = [];

  for (const { item, appId } of discoveredInbound) {
    const interId = String(item.interaction_id).trim();
    if (!interId || seenInteractions.has(interId)) continue;
    seenInteractions.add(interId);

    const existing = existingByInteraction.get(interId);
    if (existing) {
      const ed = existing.data || {};
      const st = String(ed.call_status || '').toLowerCase();
      const recSt = String(ed.recording_status || '').toLowerCase();
      const hasCandidateSpeech =
        Array.isArray(ed.transcript_json) && ed.transcript_json.some((t) => t?.speaker === 'candidate');
      const needsSync =
        force ||
        !isConnectedCallStatus(st) ||
        Boolean(ed.needs_analytics_verify) ||
        (!ed.intake_checked && !ed.intake_details_json && hasCandidateSpeech) ||
        (recSt === 'processing' && (!ed.recording_next_retry_at_ms || nowMs >= ed.recording_next_retry_at_ms));
      if (!needsSync) continue;
    }

    toProcess.push({ item, appId, interId });
  }

  const maxBatchItems = force ? 12 : 5;
  const limited = toProcess.slice(0, maxBatchItems);
  const results = [];
  const batchSize = 4;

  for (let i = 0; i < limited.length; i += batchSize) {
    const chunk = limited.slice(i, i + batchSize);
    const settled = await Promise.all(
      chunk.map(async ({ item, appId, interId }) => {
        try {
          return await upsertInboundScreeningFromSarvamPayload({
            db,
            sarvamPayload: item,
            defaultTeamId: actorTeamId,
            allowShortRecordingWait: false,
            appIdOverride: appId,
          });
        } catch (err) {
          console.warn('[InboundScreening] Failed ingesting inbound interaction', interId, err?.message);
          return null;
        }
      })
    );
    for (const s of settled) {
      if (s) results.push(s);
    }
  }

  return results;
}
