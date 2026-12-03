import OpenAI from 'openai';

function cleanEnv(value) {
  return String(value || '').replace(/^['"]|['"]$/g, '').trim();
}

function getBedrockServerClient() {
  const apiKey = cleanEnv(process.env.ANTHROPIC_API_KEY || process.env.BEDROCK_API_KEY);
  if (!apiKey) return null;

  const baseURL = (
    cleanEnv(process.env.BEDROCK_CHAT_BASE_URL) || 'https://bedrock-mantle.ap-south-1.api.aws/v1'
  ).replace(/\/$/, '');

  const model = cleanEnv(process.env.BEDROCK_MODEL_DEFAULT) || 'zai.glm-4.7-flash';
  const workspaceId = cleanEnv(process.env.ANTHROPIC_WORKSPACE_ID) || 'default';

  const client = new OpenAI({
    apiKey,
    baseURL,
    defaultHeaders: { 'OpenAI-Project': workspaceId },
  });

  return { client, model };
}

function stripPiiFromText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted-email]')
    .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4}/g, '[redacted-phone]')
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, '[redacted-id]')
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, '[redacted-id]')
    .replace(/\s+/g, ' ')
    .trim();
}

function toStringArray(val, maxItems = 15) {
  if (!val) return [];
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === 'string' ? item : item?.name || item?.title || ''))
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, maxItems);
  }
  if (typeof val === 'string') {
    return val
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, maxItems);
  }
  return [];
}

function extractProjectsFromCandidate(candidate) {
  const projects = [];
  if (Array.isArray(candidate?.projects)) {
    for (const p of candidate.projects) {
      if (typeof p === 'string' && p.trim()) {
        projects.push({ name: p.trim(), description: '', technologies: [] });
      } else if (p && typeof p === 'object') {
        const name = String(p.name || p.title || '').trim();
        const description = stripPiiFromText(String(p.description || p.summary || '')).slice(0, 240);
        const technologies = toStringArray(p.technologies || p.skills, 8);
        if (name || description) {
          projects.push({ name: name || 'Project', description, technologies });
        }
      }
    }
  }

  // Fallback: pull concise project snippets from resumeText if structured projects are absent
  if (projects.length === 0 && typeof candidate?.resumeText === 'string' && candidate.resumeText.trim()) {
    const lines = candidate.resumeText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const projIdx = lines.findIndex((l) => /^(?:key\s+|academic\s+|personal\s+|major\s+)?projects?\s*:?$/i.test(l));
    if (projIdx >= 0) {
      const stopRegex = /^(?:education|experience|work experience|skills|certifications|achievements|languages|summary)\s*:?$/i;
      for (let i = projIdx + 1; i < Math.min(lines.length, projIdx + 12); i++) {
        if (stopRegex.test(lines[i])) break;
        const cleanLine = stripPiiFromText(lines[i]);
        if (cleanLine.length >= 8) {
          projects.push({ name: cleanLine.slice(0, 120), description: '', technologies: [] });
        }
        if (projects.length >= 4) break;
      }
    }
  }

  return projects.slice(0, 5);
}

function extractExperienceDetails(candidate) {
  const entries = Array.isArray(candidate?.experience) ? candidate.experience : [];
  const previousCompanies = [];
  const highlights = [];

  for (const entry of entries.slice(0, 6)) {
    if (!entry || typeof entry !== 'object') continue;
    const company = String(entry.company || '').trim();
    const title = String(entry.title || '').trim();
    if (company) previousCompanies.push(company);
    const entryHighlights = Array.isArray(entry.highlights)
      ? entry.highlights.map((h) => stripPiiFromText(String(h))).filter(Boolean).slice(0, 3)
      : [];
    if (title || company || entryHighlights.length > 0) {
      highlights.push({
        title: title || 'Role',
        company: company || '',
        period: [entry.startDate, entry.endDate].filter(Boolean).join(' - '),
        highlights: entryHighlights,
        skills: toStringArray(entry.skills, 8),
      });
    }
  }

  const currentCompany = String(
    candidate?.currentCompanyName || candidate?.company || previousCompanies[0] || ''
  ).trim();
  const currentRole = String(
    candidate?.currentTitle || candidate?.designation || highlights[0]?.title || ''
  ).trim();

  return {
    currentCompany,
    currentRole,
    previousCompanies: Array.from(new Set(previousCompanies)).slice(0, 5),
    experienceEntries: highlights,
  };
}

/**
 * Builds minimal, privacy-preserving candidate + JD screening context.
 * Never ships full raw resumes or PII (email, DOB, ID numbers) to Sarvam.
 */
export function buildSanitizedScreeningContext(candidate = {}, job = {}) {
  const expDetails = extractExperienceDetails(candidate);
  const projects = extractProjectsFromCandidate(candidate);
  const candidateSkills = toStringArray(candidate.skills, 20);
  const jobSkills = Array.from(
    new Set([
      ...toStringArray(job.skills, 15),
      ...toStringArray(job.requiredSkills, 15),
      ...toStringArray(job.requirements, 15),
    ])
  ).slice(0, 15);

  const rawExpNum =
    candidate.totalExperienceYears ??
    candidate.experienceYears ??
    (typeof candidate.experience === 'number' ? candidate.experience : null);
  const totalExperienceYears =
    rawExpNum !== null && rawExpNum !== undefined && Number.isFinite(Number(rawExpNum))
      ? Number(rawExpNum)
      : null;

  const cleanJdDesc = stripPiiFromText(
    String(job.description || job.jobDescription || '')
  ).slice(0, 1400);

  const responsibilities = Array.isArray(job.responsibilities)
    ? job.responsibilities.map((r) => stripPiiFromText(String(r))).filter(Boolean).slice(0, 6)
    : cleanJdDesc
        .split(/(?<=[.!?])\s+/)
        .filter((s) => s.length > 20)
        .slice(0, 4);

  const resumeSummary = stripPiiFromText(
    String(candidate.summary || candidate.professionalSummary || '')
  ).slice(0, 600);

  const hasResumeText = Boolean(
    (typeof candidate.resumeText === 'string' && candidate.resumeText.trim().length > 80) ||
      expDetails.experienceEntries.length > 0 ||
      candidateSkills.length > 0 ||
      resumeSummary.length > 30
  );

  const resumeAnalysisStatus =
    expDetails.experienceEntries.length > 0 || (candidateSkills.length >= 3 && hasResumeText)
      ? 'analyzed'
      : hasResumeText
        ? 'partial'
        : 'missing';

  const jobMinExp = job.minExperience ?? job.experience ?? null;
  const jobMaxExp = job.maxExperience ?? null;
  const requiredExperience =
    jobMinExp !== null && jobMaxExp !== null && Number(jobMaxExp) > Number(jobMinExp)
      ? `${jobMinExp}-${jobMaxExp} years`
      : jobMinExp !== null && String(jobMinExp).trim() !== ''
        ? `${jobMinExp}+ years`
        : String(job.experience || 'Not specified');

  const salaryStr = String(job.salaryRange || job.salary || '').toLowerCase();
  const employmentStr = String(job.employmentType || '').toLowerCase();
  const salaryRelevant =
    !employmentStr.includes('volunteer') &&
    !employmentStr.includes('unpaid') &&
    !salaryStr.includes('unpaid');

  const candidateFirstName = String(candidate.name || 'Candidate').trim().split(/\s+/)[0] || 'Candidate';

  return {
    candidate_name: String(candidate.name || 'Candidate').trim(),
    candidate_first_name: candidateFirstName,
    total_experience_years: totalExperienceYears,
    is_fresher: Boolean(candidate.isFresher),
    current_role: expDetails.currentRole,
    current_company: expDetails.currentCompany,
    previous_companies: expDetails.previousCompanies,
    experience_entries: expDetails.experienceEntries,
    technical_skills: candidateSkills,
    projects,
    resume_summary: resumeSummary,
    current_location: String(candidate.currentCity || candidate.location || candidate.city || '').trim(),
    known_notice_period: String(candidate.noticePeriod || '').trim(),
    resume_analysis_status: resumeAnalysisStatus,
    job_title: String(job.title || job.jobTitle || 'Open Role').trim(),
    company_name: String(job.companyName || job.company || 'our client').trim(),
    job_location: String(job.location || job.city || '').trim(),
    required_skills: jobSkills,
    required_experience: requiredExperience,
    job_responsibilities: responsibilities,
    job_description_excerpt: cleanJdDesc,
    salary_relevant: salaryRelevant,
  };
}

function buildDeterministicGroundedQuestions(ctx) {
  const questions = [];
  const role = ctx.job_title || 'this role';
  const companyRef = ctx.current_company || ctx.previous_companies[0] || '';
  const sharedSkills = ctx.technical_skills.filter((s) =>
    ctx.required_skills.some((req) => req.toLowerCase() === s.toLowerCase())
  );
  const focusSkills = (sharedSkills.length > 0 ? sharedSkills : ctx.required_skills).slice(0, 4);

  // 1-2. Experience-specific questions strictly grounded in actual profile/resume
  if (companyRef) {
    questions.push({
      id: 'q_exp_1',
      category: 'experience',
      question: `Could you describe your key responsibilities and day-to-day contributions at ${companyRef}?`,
      grounded_in: `company:${companyRef}`,
    });
  } else if (ctx.total_experience_years !== null && ctx.total_experience_years > 0) {
    questions.push({
      id: 'q_exp_1',
      category: 'experience',
      question: `You have around ${ctx.total_experience_years} years of experience. Could you walk me through your most recent role and core responsibilities?`,
      grounded_in: `experience:${ctx.total_experience_years}y`,
    });
  } else {
    questions.push({
      id: 'q_exp_1',
      category: 'experience',
      question: `Could you briefly introduce your work background or training relevant to the ${role} role?`,
      grounded_in: 'jd_fallback_missing_resume',
    });
  }

  if (ctx.projects.length > 0) {
    const p = ctx.projects[0];
    questions.push({
      id: 'q_exp_2',
      category: 'experience',
      question: `Tell me about your project "${p.name}". What specific challenges did you solve and what was your direct contribution?`,
      grounded_in: `project:${p.name}`,
    });
  } else if (ctx.experience_entries.length > 0 && ctx.experience_entries[0].highlights.length > 0) {
    questions.push({
      id: 'q_exp_2',
      category: 'experience',
      question: `What was the most challenging technical or operational problem you solved in your recent role${ctx.experience_entries[0].company ? ` at ${ctx.experience_entries[0].company}` : ''}?`,
      grounded_in: `experience_entry:${ctx.experience_entries[0].title}`,
    });
  } else {
    questions.push({
      id: 'q_exp_2',
      category: 'experience',
      question: `What practical project or hands-on assignment best demonstrates your readiness for ${role}?`,
      grounded_in: 'jd_role_readiness',
    });
  }

  // 3-5. Job-specific skill & responsibility questions (3-5 questions)
  if (focusSkills.length > 0) {
    focusSkills.slice(0, 3).forEach((skill, idx) => {
      questions.push({
        id: `q_job_${idx + 1}`,
        category: 'job_specific',
        question: `How have you applied ${skill} in real production work or projects, and what best practices do you follow?`,
        grounded_in: `skill:${skill}`,
      });
    });
  } else {
    questions.push(
      {
        id: 'q_job_1',
        category: 'job_specific',
        question: `What specific skills and tools do you use most confidently that align with our ${role} requirements?`,
        grounded_in: `job_title:${role}`,
      },
      {
        id: 'q_job_2',
        category: 'job_specific',
        question: `How do you handle debugging, edge cases, or unexpected failures in your day-to-day work?`,
        grounded_in: `job_title:${role}`,
      },
      {
        id: 'q_job_3',
        category: 'job_specific',
        question: `Can you share an example where you improved quality, speed, or reliability in a project?`,
        grounded_in: `job_title:${role}`,
      }
    );
  }

  if (ctx.job_responsibilities.length > 0) {
    questions.push({
      id: 'q_job_resp',
      category: 'job_specific',
      question: `This role involves ${ctx.job_responsibilities[0].replace(/\.$/, '')}. How does your background prepare you for that?`,
      grounded_in: 'jd_responsibility',
    });
  }

  // Logistics & Availability questions
  questions.push({
    id: 'q_notice',
    category: 'notice_period',
    question: 'What is your current notice period, and how soon could you join if selected?',
    grounded_in: 'standard_screening_logistics',
  });

  questions.push({
    id: 'q_location',
    category: 'current_location',
    question: ctx.job_location
      ? `What is your current city/location, and are you comfortable working from or relocating to ${ctx.job_location}?`
      : 'What is your current city and work location preference?',
    grounded_in: ctx.job_location ? `job_location:${ctx.job_location}` : 'standard_screening_logistics',
  });

  if (ctx.salary_relevant) {
    questions.push({
      id: 'q_salary',
      category: 'salary_expectation',
      question: 'What are your current and expected compensation (CTC) expectations for this role?',
      grounded_in: 'standard_screening_compensation',
    });
  }

  questions.push({
    id: 'q_interest',
    category: 'interest_availability',
    question: `Are you actively looking for a change right now, and what interests you most about this ${role} opportunity?`,
    grounded_in: 'standard_screening_availability',
  });

  return questions;
}

function safeParseJsonObject(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function generatePersonalizedScreeningQuestions(candidate, job, preferredLanguage = 'English') {
  const ctx = buildSanitizedScreeningContext(candidate, job);
  const clientBundle = getBedrockServerClient();

  if (!clientBundle) {
    return {
      context: ctx,
      questions: buildDeterministicGroundedQuestions(ctx),
      generator: 'deterministic_grounded',
    };
  }

  const systemInstruction = `You are a senior technical recruiter creating grounded phone-screening questions for InterviewXpert.
CRITICAL GROUNDING RULES:
1. NEVER invent companies, projects, skills, years of experience, or tools that are not explicitly present in the provided Candidate Context or Job Description.
2. If candidate resume details are sparse or missing, ask open discovery questions about their background and role requirements without fabricating prior employers or projects.
3. Generate concise, natural spoken-phone questions (one clear question per item, conversational tone, easy to ask over a phone call).
4. Include:
   - 3 to 5 job_specific questions grounded in JD skills/responsibilities and matching candidate skills/projects
   - 2 to 3 experience questions grounded in candidate's actual previous companies, role, or projects (or open discovery if missing)
   - 1 notice_period question
   - 1 current_location question
   - ${ctx.salary_relevant ? '1 salary_expectation question' : '0 salary questions (not relevant)'}
   - 1 interest_availability question
5. Keep questions in English (the Sarvam voice agent dynamically adapts/translates into ${preferredLanguage} or candidate-chosen language on the call).
6. Output valid JSON only matching:
{
  "questions": [
    {
      "id": "q_1",
      "category": "experience" | "job_specific" | "notice_period" | "current_location" | "salary_expectation" | "interest_availability",
      "question": "string",
      "grounded_in": "brief source reference from candidate or JD"
    }
  ]
}`;

  const userPrompt = JSON.stringify(
    {
      candidate: {
        first_name: ctx.candidate_first_name,
        total_experience_years: ctx.total_experience_years,
        is_fresher: ctx.is_fresher,
        current_role: ctx.current_role || null,
        current_company: ctx.current_company || null,
        previous_companies: ctx.previous_companies,
        technical_skills: ctx.technical_skills,
        projects: ctx.projects,
        experience_entries: ctx.experience_entries,
        resume_summary: ctx.resume_summary || null,
        current_location: ctx.current_location || null,
        resume_analysis_status: ctx.resume_analysis_status,
      },
      job: {
        title: ctx.job_title,
        company_name: ctx.company_name,
        required_experience: ctx.required_experience,
        required_skills: ctx.required_skills,
        job_location: ctx.job_location || null,
        responsibilities: ctx.job_responsibilities,
        description_excerpt: ctx.job_description_excerpt,
      },
    },
    null,
    2
  );

  try {
    const completion = await clientBundle.client.chat.completions.create({
      model: clientBundle.model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
      max_tokens: 1800,
    });

    const raw = completion.choices?.[0]?.message?.content || '';
    const parsed = safeParseJsonObject(raw);
    const items = Array.isArray(parsed?.questions) ? parsed.questions : [];

    const validCategories = new Set([
      'experience',
      'job_specific',
      'notice_period',
      'current_location',
      'salary_expectation',
      'interest_availability',
    ]);

    const normalized = items
      .map((item, idx) => {
        const text = String(item?.question || '').trim();
        if (!text) return null;
        const cat = validCategories.has(item?.category) ? item.category : 'job_specific';
        return {
          id: String(item?.id || `q_${idx + 1}`),
          category: cat,
          question: text,
          grounded_in: String(item?.grounded_in || 'candidate_and_jd'),
        };
      })
      .filter(Boolean)
      .slice(0, 12);

    if (normalized.length >= 6) {
      return {
        context: ctx,
        questions: normalized,
        generator: 'bedrock_mantle',
      };
    }
  } catch (err) {
    console.warn('[QuestionGenerator] Bedrock fallback to deterministic grounded generator:', err?.message);
  }

  return {
    context: ctx,
    questions: buildDeterministicGroundedQuestions(ctx),
    generator: 'deterministic_grounded',
  };
}

export function buildSarvamAgentVariables({
  screeningId,
  ctx,
  questions,
  preferredLanguage,
  maxDurationSeconds,
}) {
  const formattedQuestions = (questions || [])
    .map((q, idx) => `${idx + 1}. [${q.category}] ${q.question}`)
    .join('\n');

  const candidateDisplayName = ctx.candidate_first_name || ctx.candidate_name || 'Candidate';
  const summaryFallback =
    ctx.resume_summary ||
    (ctx.technical_skills?.length
      ? `${ctx.total_experience_years !== null ? `${ctx.total_experience_years}y exp; ` : ''}Skills: ${ctx.technical_skills.slice(0, 8).join(', ')}`
      : 'Not specified');

  return {
    screening_id: String(screeningId),
    platform_name: 'InterviewXpert',
    company_name: ctx.company_name || 'Hiring Team',
    user_name: candidateDisplayName,
    candidate_name: candidateDisplayName,
    job_title: ctx.job_title || 'Open Position',
    required_experience: ctx.required_experience || 'Not specified',
    required_skills: (ctx.required_skills || []).slice(0, 10).join(', ') || 'Role-relevant skills',
    job_location: ctx.job_location || 'Not specified',
    resume_summary: summaryFallback.slice(0, 500),
    job_responsibilities: (ctx.job_responsibilities || []).slice(0, 3).join(' | ').slice(0, 450) || ctx.job_title,
    candidate_experience_years:
      ctx.total_experience_years !== null ? String(ctx.total_experience_years) : 'Not specified',
    candidate_current_role: ctx.current_role || 'Not specified',
    candidate_current_company: ctx.current_company || 'Not specified',
    candidate_previous_companies: (ctx.previous_companies || []).join(', ') || 'Not specified',
    candidate_skills: (ctx.technical_skills || []).slice(0, 12).join(', ') || 'Not specified',
    candidate_projects:
      (ctx.projects || []).map((p) => p.name).slice(0, 3).join('; ').slice(0, 400) || 'Not specified',
    preferred_language:
      preferredLanguage === 'Auto'
        ? 'Ask candidate at call start (English, Hindi, or Marathi)'
        : preferredLanguage || 'English',
    allowed_languages: 'English, Hindi, Marathi',
    ask_language_first: 'true',
    preferred_voice_gender: 'female',
    language_check_prompt:
      'Before starting the interview questions, ask politely: "Which language are you most comfortable speaking for this interview — English, Hindi, or Marathi?" Then switch to that language using a natural female voice for the entire screening.',
    max_duration_seconds: String(maxDurationSeconds || 420),
    screening_questions: formattedQuestions,
  };
}

export function createEmptyExtractedAnswers(preferredLanguage = null) {
  return {
    notice_period: null,
    current_location: null,
    total_experience: null,
    relevant_experience: null,
    current_company: null,
    technical_skills: [],
    project_experience: [],
    salary_expectation: null,
    job_interest: null,
    joining_availability: null,
    preferred_language: preferredLanguage || null,
    candidate_questions: [],
    screening_summary: '',
    follow_up_required: true,
    qa_pairs: [],
  };
}

const SCORECARD_DIMENSION_SPECS = [
  { key: 'resume_match', label: 'Resume & Experience Match', weight_percent: 20 },
  { key: 'qa_depth', label: 'Q&A Depth & Problem Solving', weight_percent: 30 },
  { key: 'technical_jd_fit', label: 'JD Skills & Stack Alignment', weight_percent: 25 },
  { key: 'communication_clarity', label: 'Communication & Clarity', weight_percent: 15 },
  { key: 'logistics_readiness', label: 'Availability, Location & Pay Fit', weight_percent: 10 },
];

function clampScore10(val, fallback = 5) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(10, Math.max(0, num)) * 10) / 10;
}

function resolveScoreBand(overall) {
  if (overall >= 7.5) return 'Strong Match';
  if (overall >= 6.0) return 'Promising';
  if (overall >= 4.0) return 'Needs Review';
  return 'Low Match';
}

export function normalizeScorecard(rawScorecard, fallbackDimensions = [], scorer = 'bedrock_mantle') {
  const incomingList = Array.isArray(rawScorecard?.dimensions) ? rawScorecard.dimensions : [];
  const dimensions = SCORECARD_DIMENSION_SPECS.map((spec) => {
    const inc = incomingList.find((d) => d?.key === spec.key) || {};
    const fb = fallbackDimensions.find((d) => d?.key === spec.key) || {};
    const score = clampScore10(
      inc?.score !== undefined && inc?.score !== null ? inc.score : fb.score,
      5
    );
    const rationale =
      String(inc?.rationale || fb.rationale || '').trim() ||
      'Evaluated based on observed screening responses and role context.';
    const evidence = Array.isArray(inc?.evidence) && inc.evidence.length > 0
      ? inc.evidence.map((e) => String(e || '').trim()).filter(Boolean).slice(0, 4)
      : Array.isArray(fb.evidence)
        ? fb.evidence
        : [];
    return {
      key: spec.key,
      label: spec.label,
      score,
      max_score: 10,
      weight_percent: spec.weight_percent,
      rationale,
      evidence,
    };
  });

  const weighted = dimensions.reduce(
    (sum, d) => sum + d.score * (d.weight_percent / 100),
    0
  );
  const overall = Math.round(weighted * 10) / 10;
  const band = resolveScoreBand(overall);

  return {
    overall_score: overall,
    max_score: 10,
    score_band: band,
    verdict_headline:
      String(rawScorecard?.verdict_headline || '').trim() ||
      `AI screening composite score ${overall.toFixed(1)}/10 (${band}) — advisory assessment for human review.`,
    dimensions,
    evaluated_at: new Date().toISOString(),
    scorer,
  };
}

export function buildDeterministicGroundedScorecard({
  callStatus,
  transcriptTurns = [],
  extractedAnswers = null,
  candidateContext = {},
}) {
  const candidateTurns = (transcriptTurns || []).filter((t) => t.speaker === 'candidate');
  if (
    !['connected', 'completed', 'disconnected', 'consent_declined'].includes(callStatus) ||
    candidateTurns.length === 0
  ) {
    return {
      overall_score: 0,
      max_score: 10,
      score_band: 'Not Evaluated',
      verdict_headline: 'No candidate screening responses were collected on this call.',
      dimensions: [],
      evaluated_at: new Date().toISOString(),
      scorer: 'not_evaluated',
    };
  }

  const reqSkills = Array.isArray(candidateContext?.required_skills)
    ? candidateContext.required_skills
    : [];
  const candSkills = Array.from(
    new Set([
      ...(Array.isArray(candidateContext?.technical_skills) ? candidateContext.technical_skills : []),
      ...(Array.isArray(extractedAnswers?.technical_skills) ? extractedAnswers.technical_skills : []),
    ])
  );
  const matchedSkills = reqSkills.filter((req) =>
    candSkills.some(
      (cs) =>
        cs.toLowerCase().includes(req.toLowerCase()) ||
        req.toLowerCase().includes(cs.toLowerCase())
    )
  );

  const qaPairs = Array.isArray(extractedAnswers?.qa_pairs) ? extractedAnswers.qa_pairs : [];
  const answeredPairs = qaPairs.filter((p) => p?.answered && p?.candidate_answer);
  const answerRatio = qaPairs.length > 0 ? answeredPairs.length / qaPairs.length : Math.min(1, candidateTurns.length / 6);
  const avgTurnWords =
    candidateTurns.reduce((sum, t) => sum + String(t.original_text || '').split(/\s+/).filter(Boolean).length, 0) /
    Math.max(1, candidateTurns.length);

  const resumeScore = clampScore10(
    4.5 +
      (candidateContext?.resume_analysis_status === 'analyzed' ? 2.5 : candidateContext?.resume_analysis_status === 'partial' ? 1.5 : 0.5) +
      (candidateContext?.projects?.length || extractedAnswers?.project_experience?.length ? 1.5 : 0) +
      (candidateContext?.total_experience_years !== null && candidateContext?.total_experience_years !== undefined ? 1 : 0)
  );

  const qaScore = clampScore10(3.5 + answerRatio * 4.5 + Math.min(2, avgTurnWords / 15));

  const skillRatio = reqSkills.length > 0 ? matchedSkills.length / Math.min(reqSkills.length, 6) : Math.min(1, candSkills.length / 5);
  const techScore = clampScore10(3.5 + Math.min(1, skillRatio) * 5 + (extractedAnswers?.project_experience?.length ? 1.5 : 0));

  const commScore = clampScore10(4.5 + Math.min(3, candidateTurns.length * 0.35) + Math.min(2.5, avgTurnWords / 12));

  const logisticsCount = [
    extractedAnswers?.notice_period,
    extractedAnswers?.current_location,
    extractedAnswers?.salary_expectation,
    extractedAnswers?.job_interest,
  ].filter(Boolean).length;
  const logisticsScore = clampScore10(4 + logisticsCount * 1.4);

  const dimensions = [
    {
      key: 'resume_match',
      score: resumeScore,
      rationale: `Profile analysis status is "${candidateContext?.resume_analysis_status || 'partial'}" with ${candSkills.length} listed/discussed skills and ${candidateContext?.projects?.length || extractedAnswers?.project_experience?.length || 0} project highlight(s).`,
      evidence: [
        candidateContext?.current_company || extractedAnswers?.current_company
          ? `Company context: ${candidateContext?.current_company || extractedAnswers?.current_company}`
          : 'No prior employer verified on file',
      ],
    },
    {
      key: 'qa_depth',
      score: qaScore,
      rationale: `Candidate completed ${candidateTurns.length} conversational turns (avg ~${Math.round(avgTurnWords)} words/turn) and addressed ${answeredPairs.length} of ${qaPairs.length || candidateTurns.length} tracked prompts.`,
      evidence: answeredPairs.slice(0, 2).map((p) => String(p.candidate_answer).slice(0, 120)),
    },
    {
      key: 'technical_jd_fit',
      score: techScore,
      rationale:
        reqSkills.length > 0
          ? `Matched ${matchedSkills.length} of ${reqSkills.length} JD skill keywords (${matchedSkills.slice(0, 5).join(', ') || 'partial overlap'}).`
          : `Candidate discussed ${candSkills.slice(0, 5).join(', ') || 'general stack experience'}.`,
      evidence: matchedSkills.slice(0, 4).map((s) => `Matched skill: ${s}`),
    },
    {
      key: 'communication_clarity',
      score: commScore,
      rationale: `Maintained ${candidateTurns.length} spoken turn(s) in ${extractedAnswers?.preferred_language || 'call language'} with ~${Math.round(avgTurnWords)} words per reply.`,
      evidence: candidateTurns.slice(0, 2).map((t) => String(t.original_text || '').slice(0, 110)),
    },
    {
      key: 'logistics_readiness',
      score: logisticsScore,
      rationale: `Captured ${logisticsCount}/4 core logistics signals (notice period, location, pay expectation, interest).`,
      evidence: [
        extractedAnswers?.notice_period ? `Notice: ${extractedAnswers.notice_period}` : null,
        extractedAnswers?.current_location ? `Location: ${extractedAnswers.current_location}` : null,
        extractedAnswers?.salary_expectation ? `Expectation: ${extractedAnswers.salary_expectation}` : null,
      ].filter(Boolean),
    },
  ];

  return normalizeScorecard({ dimensions }, dimensions, 'deterministic_grounded');
}

export async function extractStructuredScreeningResult({
  callStatus,
  transcriptTurns,
  finalAgentVariables,
  questions,
  candidateContext,
  preferredLanguage,
}) {
  const candidateTurns = (transcriptTurns || []).filter((t) => t.speaker === 'candidate');
  const vars = finalAgentVariables && typeof finalAgentVariables === 'object' ? finalAgentVariables : {};

  // Do NOT fabricate answers when call didn't connect or candidate did not speak
  if (!['connected', 'completed', 'disconnected', 'consent_declined'].includes(callStatus) || candidateTurns.length === 0) {
    const empty = createEmptyExtractedAnswers(preferredLanguage);
    const reasonText =
      callStatus === 'no_answer'
        ? 'Candidate did not answer the call. No screening answers were collected.'
        : callStatus === 'busy'
          ? 'Candidate line was busy. No screening answers were collected.'
          : callStatus === 'failed'
            ? 'Call failed before connecting. No screening answers were collected.'
            : callStatus === 'consent_declined'
              ? 'Candidate declined recording/AI screening consent during the call.'
              : 'No candidate speech recorded in transcript.';

    empty.screening_summary = reasonText;
    return {
      extractedAnswers: empty,
      screeningSummary: reasonText,
      structuredSummary: {
        candidate_experience_summary: null,
        jd_relevance: null,
        relevant_technical_experience: null,
        missing_information: ['No candidate answers captured on call'],
        potential_follow_up_questions: [],
      },
      scorecard: buildDeterministicGroundedScorecard({
        callStatus,
        transcriptTurns,
        extractedAnswers: empty,
        candidateContext,
      }),
    };
  }

  const clientBundle = getBedrockServerClient();
  const cleanStrOrNull = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    if (!s || /^(null|undefined|n\/a|none|not mentioned|not provided)$/i.test(s)) return null;
    return s;
  };

  if (!clientBundle) {
    const fallback = {
      notice_period: cleanStrOrNull(vars.notice_period || vars.notice_period_availability),
      current_location: cleanStrOrNull(vars.current_location || vars.location_fit),
      total_experience: cleanStrOrNull(vars.total_experience),
      relevant_experience: cleanStrOrNull(vars.relevant_experience || vars.experience_notes),
      current_company: cleanStrOrNull(vars.current_company),
      technical_skills: toStringArray(vars.technical_skills, 15),
      project_experience: toStringArray(vars.project_experience, 10),
      salary_expectation: cleanStrOrNull(vars.salary_expectation),
      job_interest: cleanStrOrNull(vars.job_interest || vars.interest_level),
      joining_availability: cleanStrOrNull(vars.joining_availability || vars.notice_period_availability),
      preferred_language:
        cleanStrOrNull(vars.preferred_language) ||
        (preferredLanguage && preferredLanguage !== 'Auto' ? preferredLanguage : null),
      candidate_questions: toStringArray(vars.candidate_questions, 10),
      screening_summary:
        cleanStrOrNull(vars.call_summary) ||
        `Screening call captured ${candidateTurns.length} candidate responses.`,
      follow_up_required: true,
      qa_pairs: [],
    };
    return {
      extractedAnswers: fallback,
      screeningSummary: fallback.screening_summary,
      structuredSummary: {
        candidate_experience_summary: fallback.screening_summary,
        jd_relevance: 'Review candidate transcript directly.',
        relevant_technical_experience: fallback.technical_skills.join(', ') || null,
        missing_information: [],
        potential_follow_up_questions: [],
      },
      scorecard: buildDeterministicGroundedScorecard({
        callStatus,
        transcriptTurns,
        extractedAnswers: fallback,
        candidateContext,
      }),
    };
  }

  const systemInstruction = `You extract structured candidate screening information and produce an objective 10-point evaluation strictly grounded in the candidate's resume context, job description, and real call transcript.
STRICT ACCURACY RULES:
1. Only extract facts EXPLICITLY stated by the candidate in the transcript (or confirmed via final_agent_variables from the call).
2. If the candidate did NOT provide an answer for a field, output null (or [] for arrays). NEVER invent, infer from the resume, or guess missing answers.
3. Preserve candidate-stated answers in qa_pairs verbatim/faithfully and clearly separate them from AI summary commentary.
4. Score each of the 5 scorecard dimensions from 0.0 to 10.0 using ONLY verified evidence from resume_context, jd_requirements, Q&A responses, and transcript. Cite concrete evidence snippets for every dimension.
5. NEVER recommend automatic rejection. Provide objective observations, missing information, and helpful follow-up questions for the human recruiter.
6. Output valid JSON only matching this exact structure:
{
  "extracted_answers": {
    "notice_period": string | null,
    "current_location": string | null,
    "total_experience": string | null,
    "relevant_experience": string | null,
    "current_company": string | null,
    "technical_skills": string[],
    "project_experience": string[],
    "salary_expectation": string | null,
    "job_interest": string | null,
    "joining_availability": string | null,
    "preferred_language": string | null,
    "candidate_questions": string[],
    "screening_summary": string,
    "follow_up_required": boolean,
    "qa_pairs": [
      {
        "question": string,
        "candidate_answer": string | null,
        "language": string | null,
        "answered": boolean
      }
    ]
  },
  "structured_summary": {
    "candidate_experience_summary": string,
    "jd_relevance": string,
    "relevant_technical_experience": string,
    "missing_information": string[],
    "potential_follow_up_questions": string[]
  },
  "scorecard": {
    "verdict_headline": string,
    "dimensions": [
      {
        "key": "resume_match" | "qa_depth" | "technical_jd_fit" | "communication_clarity" | "logistics_readiness",
        "score": number,
        "rationale": string,
        "evidence": string[]
      }
    ]
  }
}`;

  const transcriptText = (transcriptTurns || [])
    .map(
      (t) =>
        `[Turn ${t.turn_id} | ${t.speaker === 'ai' ? 'AI' : 'Candidate'}${t.language ? ` (${t.language})` : ''}]: ${t.english_translation ? `${t.original_text} [EN: ${t.english_translation}]` : t.original_text}`
    )
    .join('\n');

  const userPrompt = JSON.stringify(
    {
      job_title: candidateContext?.job_title || null,
      required_skills: candidateContext?.required_skills || [],
      required_experience: candidateContext?.required_experience || null,
      job_location: candidateContext?.job_location || null,
      resume_context: {
        total_experience_years: candidateContext?.total_experience_years ?? null,
        current_role: candidateContext?.current_role || null,
        current_company: candidateContext?.current_company || null,
        technical_skills: candidateContext?.technical_skills || [],
        projects: candidateContext?.projects || [],
        resume_analysis_status: candidateContext?.resume_analysis_status || null,
      },
      planned_questions: (questions || []).map((q) => q.question),
      final_agent_variables: vars,
      transcript: transcriptText,
    },
    null,
    2
  );

  try {
    const completion = await clientBundle.client.chat.completions.create({
      model: clientBundle.model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.1,
      max_tokens: 3000,
    });

    const raw = completion.choices?.[0]?.message?.content || '';
    const parsed = safeParseJsonObject(raw);
    const ea = parsed?.extracted_answers || {};
    const ss = parsed?.structured_summary || {};

    const extractedAnswers = {
      notice_period: cleanStrOrNull(ea.notice_period),
      current_location: cleanStrOrNull(ea.current_location),
      total_experience: cleanStrOrNull(ea.total_experience),
      relevant_experience: cleanStrOrNull(ea.relevant_experience),
      current_company: cleanStrOrNull(ea.current_company),
      technical_skills: toStringArray(ea.technical_skills, 20),
      project_experience: toStringArray(ea.project_experience, 10),
      salary_expectation: cleanStrOrNull(ea.salary_expectation),
      job_interest: cleanStrOrNull(ea.job_interest),
      joining_availability: cleanStrOrNull(ea.joining_availability),
      preferred_language:
        cleanStrOrNull(ea.preferred_language) ||
        (preferredLanguage && preferredLanguage !== 'Auto' ? preferredLanguage : null),
      candidate_questions: toStringArray(ea.candidate_questions, 10),
      screening_summary: String(ea.screening_summary || ss.candidate_experience_summary || '').trim(),
      follow_up_required: ea.follow_up_required !== undefined ? Boolean(ea.follow_up_required) : true,
      qa_pairs: Array.isArray(ea.qa_pairs)
        ? ea.qa_pairs.map((p) => ({
            question: String(p?.question || ''),
            candidate_answer: cleanStrOrNull(p?.candidate_answer),
            language: cleanStrOrNull(p?.language),
            answered: Boolean(p?.answered && cleanStrOrNull(p?.candidate_answer)),
          }))
        : [],
    };

    const structuredSummary = {
      candidate_experience_summary:
        cleanStrOrNull(ss.candidate_experience_summary) || extractedAnswers.screening_summary,
      jd_relevance: cleanStrOrNull(ss.jd_relevance),
      relevant_technical_experience: cleanStrOrNull(ss.relevant_technical_experience),
      missing_information: toStringArray(ss.missing_information, 10),
      potential_follow_up_questions: toStringArray(ss.potential_follow_up_questions, 8),
    };

    const deterministicBackup = buildDeterministicGroundedScorecard({
      callStatus,
      transcriptTurns,
      extractedAnswers,
      candidateContext,
    });
    const scorecard =
      Array.isArray(parsed?.scorecard?.dimensions) && parsed.scorecard.dimensions.length > 0
        ? normalizeScorecard(parsed.scorecard, deterministicBackup.dimensions, 'bedrock_mantle')
        : deterministicBackup;

    return {
      extractedAnswers,
      screeningSummary: extractedAnswers.screening_summary,
      structuredSummary,
      scorecard,
    };
  } catch (err) {
    console.warn('[AnswerExtractor] Bedrock extraction fallback:', err?.message);
    const fallback = createEmptyExtractedAnswers(preferredLanguage);
    fallback.screening_summary = `Screening transcript recorded (${candidateTurns.length} candidate responses). Automatic extraction unavailable; review transcript directly.`;
    return {
      extractedAnswers: fallback,
      screeningSummary: fallback.screening_summary,
      structuredSummary: {
        candidate_experience_summary: fallback.screening_summary,
        jd_relevance: null,
        relevant_technical_experience: null,
        missing_information: [],
        potential_follow_up_questions: [],
      },
      scorecard: buildDeterministicGroundedScorecard({
        callStatus,
        transcriptTurns,
        extractedAnswers: fallback,
        candidateContext,
      }),
    };
  }
}
