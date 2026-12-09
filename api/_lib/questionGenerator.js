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

  const rawSalary = String(
    job.salaryRange ||
      job.salary ||
      job.ctc ||
      (job.minSalary && job.maxSalary ? `${job.minSalary} - ${job.maxSalary}` : job.minSalary || job.maxSalary || '')
  ).trim();
  const salaryStr = rawSalary.toLowerCase();
  const employmentStr = String(job.employmentType || '').toLowerCase();
  const salaryRelevant =
    !employmentStr.includes('volunteer') &&
    !employmentStr.includes('unpaid') &&
    !salaryStr.includes('unpaid');
  const salaryRangeDisplay = rawSalary
    ? stripPiiFromText(rawSalary).slice(0, 120)
    : !salaryRelevant
      ? 'Unpaid / Volunteer'
      : '';

  const companyDetails = stripPiiFromText(
    String(job.companyDetails || job.companyProfile || job.aboutCompany || '')
  )
    .trim()
    .slice(0, 1200);
  const department = String(job.department || job.industryName || job.category || '').trim().slice(0, 140);
  const employmentType = String(job.employmentType || '').trim().slice(0, 80);
  const workMode = String(job.workMode || job.workType || job.locationType || '').trim().slice(0, 80);
  const qualifications = stripPiiFromText(
    String(job.qualifications || job.education || '')
  )
    .trim()
    .slice(0, 220);
  const jobDeadline = String(job.deadline || '').trim().slice(0, 60);
  const customFields = Array.isArray(job.customFields)
    ? job.customFields
        .map((cf) => ({
          key: String(cf?.key || '').trim().slice(0, 80),
          value: stripPiiFromText(String(cf?.value || '')).trim().slice(0, 200),
        }))
        .filter((cf) => cf.key && cf.value)
        .slice(0, 15)
    : [];

  const explicitBenefits = Array.isArray(job.benefits || job.perks || job.benefitsPerks)
    ? toStringArray(job.benefits || job.perks || job.benefitsPerks, 10)
    : String(job.benefits || job.perks || job.benefitsPerks || '').trim()
      ? [stripPiiFromText(String(job.benefits || job.perks || job.benefitsPerks)).trim().slice(0, 300)]
      : [];

  const candidateFirstName = String(candidate.name || 'Candidate').trim().split(/\s+/)[0] || 'Candidate';

  const knownExpectedCtc = String(
    candidate.expectedCTC ||
      candidate.expectedCtc ||
      candidate.preScreenAnswers?.expected_ctc_lpa ||
      ''
  ).trim();
  const knownCurrentCtc = String(
    candidate.currentCTC ||
      candidate.currentCtc ||
      candidate.preScreenAnswers?.current_ctc_lpa ||
      ''
  ).trim();
  const preScreenPassed =
    String(candidate.preScreenStatus || '').toLowerCase() === 'passed';

  const jobTitleClean = String(job.title || job.jobTitle || job.roleName || 'Open Role').trim();
  const companyNameClean = String(job.companyName || job.company || 'our client').trim();
  const companyOverviewClean = [
    companyNameClean && companyNameClean.toLowerCase() !== 'our client' ? companyNameClean : '',
    companyDetails,
  ]
    .filter(Boolean)
    .join(' — ')
    .slice(0, 1200);
  const jobLocationClean = String(job.location || job.city || '').trim();
  const customFieldsText = customFields.map((cf) => `${cf.key}: ${cf.value}`).join(' | ');
  const benefitsPerksClean = Array.from(
    new Set([
      ...explicitBenefits,
      ...(customFieldsText ? [customFieldsText] : []),
    ])
  )
    .filter(Boolean)
    .join(' | ')
    .slice(0, 600);
  const fullBriefParts = [
    `Role: ${jobTitleClean}`,
    `Company: ${companyNameClean}`,
    companyDetails ? `About Company: ${companyDetails}` : '',
    salaryRangeDisplay ? `Salary/CTC: ${salaryRangeDisplay}` : '',
    jobLocationClean ? `Location: ${jobLocationClean}${workMode ? ` (${workMode})` : ''}` : workMode ? `Work Mode: ${workMode}` : '',
    employmentType ? `Employment Type: ${employmentType}` : '',
    department ? `Department: ${department}` : '',
    requiredExperience && requiredExperience !== 'Not specified' ? `Experience Required: ${requiredExperience}` : '',
    qualifications ? `Qualifications: ${qualifications}` : '',
    jobSkills.length ? `Key Skills: ${jobSkills.join(', ')}` : '',
    cleanJdDesc ? `Job Description: ${cleanJdDesc}` : '',
    benefitsPerksClean ? `Benefits & Perks: ${benefitsPerksClean}` : '',
    jobDeadline ? `Application Deadline: ${jobDeadline}` : '',
  ].filter(Boolean);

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
    known_notice_period: String(candidate.noticePeriod || candidate.preScreenAnswers?.notice_period_label || '').trim(),
    known_expected_ctc: knownExpectedCtc,
    known_current_ctc: knownCurrentCtc,
    prescreen_passed: preScreenPassed,
    resume_analysis_status: resumeAnalysisStatus,
    job_title: jobTitleClean,
    company_name: companyNameClean,
    company_details: companyDetails,
    company_overview: companyOverviewClean,
    salary_range: salaryRangeDisplay,
    job_salary: salaryRangeDisplay,
    job_location: jobLocationClean,
    work_mode: workMode,
    employment_type: employmentType,
    department,
    qualifications,
    job_deadline: jobDeadline,
    custom_fields: customFields,
    custom_fields_text: customFieldsText,
    benefits_perks: benefitsPerksClean,
    required_skills: jobSkills,
    required_experience: requiredExperience,
    job_responsibilities: responsibilities,
    job_description_excerpt: cleanJdDesc,
    job_full_brief: fullBriefParts.join('\n').slice(0, 2400),
    salary_relevant: salaryRelevant,
  };
}

function normalizeMatchToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\.js\b/g, 'js')
    .replace(/[^a-z0-9+#\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMinMaxExpYears(job = {}) {
  const minRaw = job.minExperience ?? job.minExp ?? job.experience;
  const maxRaw = job.maxExperience ?? job.maxExp;
  let minExp = Number.isFinite(Number(minRaw)) ? Number(minRaw) : null;
  let maxExp = Number.isFinite(Number(maxRaw)) ? Number(maxRaw) : null;

  if (minExp === null && typeof job.experience === 'string') {
    const nums = (job.experience.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
    if (nums.length === 1) minExp = nums[0];
    else if (nums.length >= 2) {
      minExp = Math.min(nums[0], nums[1]);
      maxExp = Math.max(nums[0], nums[1]);
    }
  }
  return { minExp, maxExp };
}

export function computeResumeJdMatchScore(candidate = {}, job = {}) {
  const ctx = buildSanitizedScreeningContext(candidate, job);
  const jobId = String(job.id || '').trim();

  const haystackRaw = [
    ctx.current_role,
    ctx.current_company,
    ctx.previous_companies.join(' '),
    ctx.technical_skills.join(' '),
    ctx.projects.map((p) => `${p.name} ${p.description}`).join(' '),
    ctx.resume_summary,
    typeof candidate.resumeText === 'string' ? candidate.resumeText.slice(0, 6000) : '',
  ]
    .filter(Boolean)
    .join(' ');
  const haystackNorm = ` ${normalizeMatchToken(haystackRaw)} `;
  const haystackCompact = haystackNorm.replace(/\s+/g, '');

  const requiredSkills = ctx.required_skills || [];
  const matchedSkills = [];
  const missingSkills = [];

  for (const skill of requiredSkills) {
    const token = normalizeMatchToken(skill);
    if (!token) continue;
    const compact = token.replace(/\s+/g, '');
    const aliases = [token, compact];
    if (token === 'react' || token === 'reactjs') aliases.push('react', 'reactjs');
    if (token === 'node' || token === 'nodejs') aliases.push('node', 'nodejs');
    if (token === 'next' || token === 'nextjs') aliases.push('next', 'nextjs');
    if (token === 'typescript') aliases.push('typescript', 'ts');
    if (token === 'javascript') aliases.push('javascript', 'js');

    const matched = aliases.some(
      (a) =>
        a.length >= 2 &&
        (haystackNorm.includes(` ${a} `) ||
          (a.length >= 4 && haystackCompact.includes(a)))
    );
    if (matched) matchedSkills.push(skill);
    else missingSkills.push(skill);
  }

  let skillScore = 0;
  if (requiredSkills.length > 0) {
    skillScore = Math.round((matchedSkills.length / requiredSkills.length) * 55);
  } else {
    const jdWords = normalizeMatchToken(`${ctx.job_title} ${ctx.job_description_excerpt}`)
      .split(' ')
      .filter((w) => w.length >= 4);
    const uniqueJd = Array.from(new Set(jdWords)).slice(0, 12);
    if (uniqueJd.length > 0 && haystackNorm.trim()) {
      const hits = uniqueJd.filter((w) => haystackNorm.includes(` ${w} `)).length;
      skillScore = Math.round((hits / uniqueJd.length) * 55);
    }
  }

  // Title & responsibility keyword match (0..25 pts)
  const titleWords = normalizeMatchToken(ctx.job_title)
    .split(' ')
    .filter((w) => w.length >= 3 && !['senior', 'junior', 'lead', 'engineer', 'developer', 'manager'].includes(w));
  const fallbackTitleWords = titleWords.length > 0 ? titleWords : normalizeMatchToken(ctx.job_title).split(' ').filter((w) => w.length >= 3);
  let roleScore = 0;
  if (fallbackTitleWords.length > 0 && haystackNorm.trim()) {
    const titleHits = fallbackTitleWords.filter((w) => haystackNorm.includes(` ${w} `)).length;
    roleScore = Math.round((titleHits / fallbackTitleWords.length) * 25);
  }

  // Experience fit (0..20 pts)
  const { minExp, maxExp } = parseMinMaxExpYears(job);
  const candExp = ctx.total_experience_years;
  let experienceScore = 0;
  if (candExp !== null) {
    if (minExp === null) {
      experienceScore = candExp > 0 ? 18 : 12;
    } else if (candExp >= minExp && (maxExp === null || candExp <= maxExp + 2)) {
      experienceScore = 20;
    } else if (candExp >= Math.max(0, minExp - 1)) {
      experienceScore = 14;
    } else if (candExp >= Math.max(0, minExp - 2)) {
      experienceScore = 8;
    } else {
      experienceScore = 3;
    }
  }

  const computedScore = Math.min(100, Math.max(0, skillScore + roleScore + experienceScore));

  // Preserve an explicit persisted matchScore when it came from an application/match for this specific job
  const appliedIds = Array.isArray(candidate.appliedJobs) ? candidate.appliedJobs.map(String) : [];
  const candidateForThisJob =
    !jobId ||
    String(candidate.jobId || candidate.interviewId || '').trim() === jobId ||
    appliedIds.includes(jobId);
  const storedScoreNum = Number(candidate.matchScore);
  const hasStoredScoreForJob =
    candidateForThisJob &&
    Number.isFinite(storedScoreNum) &&
    storedScoreNum >= 0 &&
    storedScoreNum <= 100 &&
    candidate.matchScore !== '' &&
    candidate.matchScore !== null &&
    candidate.matchScore !== undefined;

  const overallScore = hasStoredScoreForJob
    ? Math.max(computedScore, Math.round(storedScoreNum))
    : computedScore;

  return {
    overallScore,
    computedScore,
    storedScoreUsed: hasStoredScoreForJob,
    matchedSkills,
    missingSkills,
    skillScore,
    roleScore,
    experienceScore,
    resumeAnalysisStatus: ctx.resume_analysis_status,
  };
}

function getQuestionCountBudget(maxDurationSeconds = 300, skipLogistics = false) {
  const dur = Number(maxDurationSeconds) || 300;
  if (dur <= 180) {
    return {
      maxQuestions: skipLogistics ? 3 : 4,
      minAccept: 3,
      targetMinutes: 3,
      jobSkillCount: 2,
      expCount: 1,
    };
  }
  if (dur <= 300) {
    return {
      maxQuestions: skipLogistics ? 5 : 6,
      minAccept: skipLogistics ? 4 : 5,
      targetMinutes: 5,
      jobSkillCount: 2,
      expCount: 1,
    };
  }
  return {
    maxQuestions: 7,
    minAccept: 5,
    targetMinutes: Math.max(6, Math.round(dur / 60)),
    jobSkillCount: 3,
    expCount: 2,
  };
}

function buildDeterministicGroundedQuestions(ctx, options = {}) {
  const maxDurationSeconds = Number(options.maxDurationSeconds) || 300;
  const skipLogistics = Boolean(
    options.skipLogistics ||
      (ctx.prescreen_passed && ctx.known_notice_period && ctx.known_expected_ctc)
  );
  const budget = getQuestionCountBudget(maxDurationSeconds, skipLogistics);
  const questions = [];
  const role = ctx.job_title || 'this role';
  const companyRef = ctx.current_company || ctx.previous_companies[0] || '';
  const sharedSkills = ctx.technical_skills.filter((s) =>
    ctx.required_skills.some((req) => req.toLowerCase() === s.toLowerCase())
  );
  const focusSkills = (sharedSkills.length > 0 ? sharedSkills : ctx.required_skills).slice(0, 4);

  // 1. Experience-specific question(s) strictly grounded in actual profile/resume
  if (companyRef) {
    const projectSuffix =
      budget.expCount === 1 && ctx.projects.length > 0
        ? `, including "${ctx.projects[0].name}"`
        : '';
    questions.push({
      id: 'q_exp_1',
      category: 'experience',
      question: `Briefly, what were your main contributions at ${companyRef}${projectSuffix} for ${role}?`,
      grounded_in: `company:${companyRef}`,
    });
  } else if (ctx.total_experience_years !== null && ctx.total_experience_years > 0) {
    questions.push({
      id: 'q_exp_1',
      category: 'experience',
      question: `With ${ctx.total_experience_years} years of experience, what core work did you handle recently?`,
      grounded_in: `experience:${ctx.total_experience_years}y`,
    });
  } else {
    questions.push({
      id: 'q_exp_1',
      category: 'experience',
      question: `Briefly introduce your background or hands-on experience relevant to ${role}.`,
      grounded_in: 'jd_fallback_missing_resume',
    });
  }

  if (budget.expCount >= 2) {
    if (ctx.projects.length > 0) {
      const p = ctx.projects[0];
      questions.push({
        id: 'q_exp_2',
        category: 'experience',
        question: `On project "${p.name}", what key challenge did you solve and what was your direct role?`,
        grounded_in: `project:${p.name}`,
      });
    } else if (ctx.experience_entries.length > 0 && ctx.experience_entries[0].highlights.length > 0) {
      questions.push({
        id: 'q_exp_2',
        category: 'experience',
        question: `What was the toughest technical problem you solved recently${ctx.experience_entries[0].company ? ` at ${ctx.experience_entries[0].company}` : ''}?`,
        grounded_in: `experience_entry:${ctx.experience_entries[0].title}`,
      });
    } else {
      questions.push({
        id: 'q_exp_2',
        category: 'experience',
        question: `Which hands-on project best proves your readiness for ${role}?`,
        grounded_in: 'jd_role_readiness',
      });
    }
  }

  // 2. Concise Job-specific skill questions
  if (focusSkills.length > 0) {
    focusSkills.slice(0, budget.jobSkillCount).forEach((skill, idx) => {
      questions.push({
        id: `q_job_${idx + 1}`,
        category: 'job_specific',
        question: `How have you used ${skill} in production work, and what best practices do you follow?`,
        grounded_in: `skill:${skill}`,
      });
    });
  } else {
    questions.push({
      id: 'q_job_1',
      category: 'job_specific',
      question: `Which tools and core skills make you strongest for our ${role} opening?`,
      grounded_in: `job_title:${role}`,
    });
    if (budget.jobSkillCount >= 2) {
      questions.push({
        id: 'q_job_2',
        category: 'job_specific',
        question: `Can you share a real issue or bug you resolved and how you verified the fix?`,
        grounded_in: `job_title:${role}`,
      });
    }
  }

  // 3. Logistics questions (skipped automatically if already confirmed in WhatsApp Pre-Screen!)
  if (!skipLogistics) {
    if (maxDurationSeconds <= 180) {
      questions.push({
        id: 'q_notice',
        category: 'notice_period',
        question: ctx.salary_relevant
          ? `What is your notice period, current city, and expected CTC for this ${role} role?`
          : `What is your current city, notice period, and joining availability?`,
        grounded_in: 'standard_screening_logistics',
      });
    } else {
      questions.push({
        id: 'q_notice',
        category: 'notice_period',
        question: 'What is your current notice period and earliest joining date?',
        grounded_in: 'standard_screening_logistics',
      });

      questions.push({
        id: 'q_location',
        category: 'current_location',
        question: ctx.job_location
          ? `What is your current city, and are you comfortable working in ${ctx.job_location}?`
          : 'What is your current city and work location preference?',
        grounded_in: ctx.job_location ? `job_location:${ctx.job_location}` : 'standard_screening_logistics',
      });

      if (ctx.salary_relevant) {
        questions.push({
          id: 'q_salary',
          category: 'salary_expectation',
          question: 'What are your current and expected CTC expectations?',
          grounded_in: 'standard_screening_compensation',
        });
      }
    }
  }

  return questions.slice(0, budget.maxQuestions);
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

export async function generatePersonalizedScreeningQuestions(
  candidate,
  job,
  preferredLanguage = 'English',
  options = {}
) {
  const ctx = buildSanitizedScreeningContext(candidate, job);
  const maxDurationSeconds = Number(options.maxDurationSeconds) || 300;
  const skipLogistics = Boolean(
    options.preScreenPassed ||
      (ctx.prescreen_passed && ctx.known_notice_period && ctx.known_expected_ctc)
  );
  const budget = getQuestionCountBudget(maxDurationSeconds, skipLogistics);
  const clientBundle = getBedrockServerClient();

  if (!clientBundle) {
    return {
      context: ctx,
      questions: buildDeterministicGroundedQuestions(ctx, { maxDurationSeconds, skipLogistics }),
      generator: 'deterministic_grounded',
    };
  }

  const logisticsLine = skipLogistics
    ? '- DO NOT ask notice_period, current_location, or salary_expectation questions because the candidate already submitted them via pre-screening.'
    : budget.targetMinutes <= 3
      ? `- 1 concise combined logistics question covering notice period${ctx.salary_relevant ? ', expected CTC,' : ''} and city`
      : `- 1 notice_period question, 1 current_location question${ctx.salary_relevant ? ', 1 salary_expectation question' : ''}`;

  const systemInstruction = `You are a senior technical recruiter creating ultra-concise grounded phone-screening questions for InterviewXpert.
CRITICAL GROUNDING RULES:
1. NEVER invent companies, projects, skills, years of experience, or tools not explicitly present in Candidate Context or Job Description.
2. Keep EVERY question short and natural for phone TTS (under 18 words per question) so the entire interview finishes strictly within ${budget.targetMinutes} minutes.
3. Generate EXACTLY ${budget.maxQuestions} total questions prioritizing:
   - ${budget.jobSkillCount} core job_specific skill/project questions grounded in JD & candidate skills
   - ${budget.expCount} experience question(s) grounded in candidate's actual previous companies/projects (or open discovery if missing)
   ${logisticsLine}
4. Keep questions in English (the Sarvam voice agent dynamically adapts into ${preferredLanguage} or candidate-chosen language).
5. Output valid JSON only matching:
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
      .slice(0, budget.maxQuestions);

    if (normalized.length >= budget.minAccept) {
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
    questions: buildDeterministicGroundedQuestions(ctx, { maxDurationSeconds, skipLogistics }),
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
  const safeMaxDuration = Math.min(900, Math.max(120, Number(maxDurationSeconds) || 180));
  const targetMinutes = Math.max(1, Math.round(safeMaxDuration / 60));
  const softWrapUpSeconds = Math.max(90, safeMaxDuration - 35);
  const formattedQuestions = (questions || [])
    .map((q, idx) => `${idx + 1}. [${q.category}] ${q.question}`)
    .join('\n');

  const benefitsText = ctx.benefits_perks || ctx.custom_fields_text || '';
  const experienceText =
    ctx.required_experience && ctx.required_experience !== 'Not specified'
      ? ctx.required_experience
      : '';
  const companyOverviewText = ctx.company_overview || ctx.company_details || (
    ctx.company_name && ctx.company_name.toLowerCase() !== 'our client' ? ctx.company_name : ''
  );

  const jobAndCompanyFacts = [
    ctx.company_name ? `Company: ${ctx.company_name}` : '',
    ctx.company_details ? `About Company: ${ctx.company_details}` : '',
    ctx.salary_range ? `Salary / CTC Offered: ${ctx.salary_range}` : '',
    ctx.job_location ? `Job Location: ${ctx.job_location}${ctx.work_mode ? ` (${ctx.work_mode})` : ''}` : ctx.work_mode ? `Work Mode: ${ctx.work_mode}` : '',
    ctx.employment_type ? `Type: ${ctx.employment_type}` : '',
    ctx.department ? `Department: ${ctx.department}` : '',
    ctx.qualifications ? `Qualifications: ${ctx.qualifications}` : '',
    experienceText ? `Required Experience: ${experienceText}` : '',
    benefitsText ? `Benefits & Perks: ${benefitsText}` : '',
    ctx.job_description_excerpt ? `Role Summary: ${ctx.job_description_excerpt}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const turnTakingPatienceRule =
    'PATIENT LISTENING & NO QUESTION JUMPING: Never jump to the next question until the candidate finishes answering the current question completely. Allow 2 to 4 second pauses while the candidate thinks; if they say an incomplete sentence, filler word, or "wait/one second", stay silent or briefly say "Take your time" and wait for their real answer before moving on. If the candidate asks about salary, company details, shift, perks, or role info, answer accurately using [JOB & COMPANY DETAILS], then return to your current question.';

  const strictLimitBanner = `[STRICT ${targetMinutes}-MINUTE BUDGET (${safeMaxDuration}s MAX): Ask these ${
    (questions || []).length
  } questions ONE AT A TIME. ${turnTakingPatienceRule} Wrap up gracefully by ${softWrapUpSeconds}s.]`;
  const strictTimeLimitPrompt = `TURN-TAKING & TIME RULES: ${turnTakingPatienceRule} Complete the screening gracefully before ${safeMaxDuration} seconds (${targetMinutes} minutes). If Call Length exceeds ${softWrapUpSeconds} seconds, finish the candidate's current answer, thank them briefly, and call end_call. Ask one concise question per turn.`;

  const candidateDisplayName = ctx.candidate_first_name || ctx.candidate_name || 'Candidate';
  const summaryFallback =
    ctx.resume_summary ||
    (ctx.technical_skills?.length
      ? `${ctx.total_experience_years !== null ? `${ctx.total_experience_years}y exp; ` : ''}Skills: ${ctx.technical_skills.slice(0, 8).join(', ')}`
      : 'Not specified');
  const preScreenNote = ctx.prescreen_passed
    ? `Already collected via WhatsApp Pre-Screen (DO NOT re-ask): Notice=${ctx.known_notice_period || 'N/A'}, City=${ctx.current_location || 'N/A'}, ExpectedCTC=${ctx.known_expected_ctc || 'N/A'} LPA.`
    : '';
  const openingGreeting =
    preferredLanguage && preferredLanguage !== 'Auto'
      ? `Hello, this is the InterviewXpert AI screening assistant calling about your ${ctx.job_title || 'job'} application. Is this a good time to talk? Would you like to continue in ${preferredLanguage}, or do you prefer English, Hindi, or Marathi?`
      : `Hello, this is the InterviewXpert AI screening assistant calling about your ${ctx.job_title || 'job'} application. Is this a good time to talk, and which language are you comfortable with — English, Hindi, or Marathi?`;

  const responsibilitiesBase =
    (ctx.job_responsibilities || []).slice(0, 4).join(' | ') ||
    (ctx.job_description_excerpt || '').slice(0, 600) ||
    ctx.job_title ||
    'Role-relevant responsibilities';

  return {
    screening_id: String(screeningId),
    platform_name: 'InterviewXpert',
    company_name: ctx.company_name || 'Hiring Team',
    company_overview: companyOverviewText,
    company_details: ctx.company_details || '',
    user_name: candidateDisplayName,
    candidate_name: candidateDisplayName,
    job_title: ctx.job_title || 'Open Position',
    salary_range: ctx.salary_range || '',
    job_salary: ctx.salary_range || '',
    experience_required: experienceText,
    required_experience: ctx.required_experience || 'Not specified',
    required_skills: (ctx.required_skills || []).slice(0, 10).join(', ') || 'Role-relevant skills',
    job_responsibilities: responsibilitiesBase.slice(0, 900),
    benefits_perks: benefitsText,
    work_arrangement:
      [ctx.work_mode, ctx.employment_type].filter(Boolean).join(' · ') || 'Not specified',
    employment_type: ctx.employment_type || 'Full-time',
    department: ctx.department || 'Not specified',
    required_qualifications: ctx.qualifications || 'Not specified',
    job_location: ctx.job_location || 'Not specified',
    job_description: (ctx.job_description_excerpt || '').slice(0, 1500) || ctx.job_title || 'Not specified',
    job_custom_fields: ctx.custom_fields_text || '',
    job_full_brief: ctx.job_full_brief || jobAndCompanyFacts || ctx.job_title || 'Not specified',
    resume_summary: summaryFallback.slice(0, 500),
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
    opening_greeting: openingGreeting,
    language_check_prompt:
      `In your very first opening line (${openingGreeting}), confirm it is a good time AND ask which language they prefer (English, Hindi, or Marathi). If the candidate says they are busy or asks for a callback, politely ask what date and exact time works best to call back, confirm you will schedule the recall, and call end_call right away. Otherwise switch immediately to their chosen language in a natural female voice. Wait patiently for each complete answer (never interrupt 2-3s thinking pauses or jump questions early), answer any candidate questions about salary/company/shift from [JOB & COMPANY DETAILS], complete within ${targetMinutes} minutes (${safeMaxDuration}s max), and call end_call before ${safeMaxDuration}s.`,
    max_duration_seconds: String(safeMaxDuration),
    target_duration_minutes: String(targetMinutes),
    soft_wrap_up_seconds: String(softWrapUpSeconds),
    question_count: String((questions || []).length),
    strict_time_limit_prompt: strictTimeLimitPrompt,
    ...(preScreenNote ? { prescreen_summary: preScreenNote } : {}),
    screening_questions: `${strictLimitBanner}\n${jobAndCompanyFacts ? `[JOB & COMPANY DETAILS: ${jobAndCompanyFacts}]\n` : ''}${formattedQuestions}`.trim(),
  };
}

export function createEmptyExtractedAnswers(preferredLanguage = null) {
  return {
    candidate_name: null,
    desired_job_role: null,
    notice_period: null,
    current_location: null,
    total_experience: null,
    relevant_experience: null,
    current_company: null,
    current_work_summary: null,
    technical_skills: [],
    project_experience: [],
    current_salary: null,
    expected_salary: null,
    salary_expectation: null,
    job_interest: null,
    joining_availability: null,
    preferred_language: preferredLanguage || null,
    candidate_questions: [],
    callback_requested: false,
    callback_time_text: null,
    callback_suggested_iso: null,
    callback_suggested_ms: null,
    screening_summary: '',
    follow_up_required: true,
    qa_pairs: [],
  };
}

const IST_OFFSET_MS = 330 * 60 * 1000;

function formatIstReferenceString(referenceMs = Date.now()) {
  const ist = new Date(referenceMs + IST_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `${days[ist.getUTCDay()]} ${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(
    ist.getUTCDate()
  )} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())} IST`;
}

function makeIstTimestampMs(year, month, day, hour24, minute) {
  return Date.UTC(year, month, day, hour24, minute, 0, 0) - IST_OFFSET_MS;
}

export function parseCallbackTimeExpressionIst(rawText, referenceMs = Date.now()) {
  const original = String(rawText || '').trim();
  if (!original) return null;

  // Normalize Devanagari digits to ASCII for reliable Hindi/Marathi time parsing
  const asciiDigits = original.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
  const lower = asciiDigits.toLowerCase();

  // 1. Relative offsets ("in 30 minutes", "after 2 hours", "2 घंटे बाद", "30 मिनिटांनी", "half an hour")
  if (/(half an hour|aadha ghanta|आधा घं?टा|अर्धा तास|अर्ध्या तासा)/i.test(lower)) {
    const ms = Math.ceil((referenceMs + 30 * 60_000) / (5 * 60_000)) * (5 * 60_000);
    return { ms, iso: new Date(ms).toISOString() };
  }

  const relMinMatch = lower.match(
    /(?:after|in|post|बा[दद]|नंतर|मे[ं]?|within)?\s*(\d{1,3})\s*(?:mins?|minutes?|मिनट(?:ों|ां)?|मिनिट(?:े|ां|ा)?(?:नी)?)(?=$|[\s,.;!?])/i
  );
  if (relMinMatch) {
    const mins = Number(relMinMatch[1]);
    if (mins >= 5 && mins <= 360) {
      const ms = referenceMs + mins * 60_000;
      return { ms, iso: new Date(ms).toISOString() };
    }
  }

  const relHrMatch = lower.match(
    /(?:after|in|post)?\s*(\d{1,2})\s*(?:hrs?|hours?|ghante?|घंटे?|तास(?:ा|ां)?(?:नी)?)(?=$|[\s,.;!?])/i
  );
  if (relHrMatch) {
    const hrs = Number(relHrMatch[1]);
    if (hrs >= 1 && hrs <= 48) {
      const ms = referenceMs + hrs * 3600_000;
      return { ms, iso: new Date(ms).toISOString() };
    }
  }

  // 2. Absolute day offset + clock time / part-of-day in IST
  const refIst = new Date(referenceMs + IST_OFFSET_MS);
  let dayOffset = 0;

  if (/(day after tomorrow|parso|परसों|परवा)/i.test(lower)) {
    dayOffset = 2;
  } else if (/(tomorrow|tmrw|tommorow|tomorow|\bkal\b|कल|उद्या|udya)/i.test(lower)) {
    dayOffset = 1;
  } else {
    const weekdayMap = [
      { re: /(sunday|रविवार)/i, dow: 0 },
      { re: /(monday|सोमवार)/i, dow: 1 },
      { re: /(tuesday|मंगलवार)/i, dow: 2 },
      { re: /(wednesday|बुधवार)/i, dow: 3 },
      { re: /(thursday|गुरुवार)/i, dow: 4 },
      { re: /(friday|शुक्रवार)/i, dow: 5 },
      { re: /(saturday|शनिवार)/i, dow: 6 },
    ];
    for (const wd of weekdayMap) {
      if (wd.re.test(lower)) {
        const diff = (wd.dow - refIst.getUTCDay() + 7) % 7;
        dayOffset = diff === 0 ? 7 : diff;
        break;
      }
    }
  }

  const hasEvening =
    /(evening|tonight|night|\bshaam\b|शाम|संध्याकाळ|sandhyakal|रात|रात्री)/i.test(lower);
  const hasAfternoon = /(afternoon|lunch|\bdopahar\b|दोपहर|दुपार|dupar)/i.test(lower);
  const hasMorning = /(morning|\bsubah\b|सुबह|सकाळ|sakal)/i.test(lower);

  const timeMatch = lower.match(
    /(?:(?:at|around|after|by|post|around)\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?)|(?:(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)?)|(?:(\d{1,2})(?:[.:](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|baje|बजे|wajta|vajta|वाजता))/i
  );

  let hour24 = null;
  let minute = 0;
  let explicitMeridiem = '';

  if (timeMatch) {
    const rawHour = Number(timeMatch[1] || timeMatch[4] || timeMatch[7]);
    const rawMin = Number(timeMatch[2] || timeMatch[5] || timeMatch[8] || 0);
    explicitMeridiem = String(timeMatch[3] || timeMatch[6] || timeMatch[9] || '').toLowerCase();
    if (Number.isFinite(rawHour) && rawHour >= 0 && rawHour <= 23 && rawMin >= 0 && rawMin < 60) {
      hour24 = rawHour;
      minute = rawMin;
      if (/p\.?m\.?/.test(explicitMeridiem)) {
        if (hour24 < 12) hour24 += 12;
      } else if (/a\.?m\.?/.test(explicitMeridiem)) {
        if (hour24 === 12) hour24 = 0;
      } else if (hasEvening || hasAfternoon) {
        if (hour24 < 12) hour24 += 12;
      } else if (hasMorning) {
        if (hour24 === 12) hour24 = 0;
      } else if (hour24 >= 1 && hour24 <= 7) {
        hour24 += 12;
      }
    }
  } else if (hasMorning) {
    hour24 = 10;
    minute = 30;
  } else if (hasAfternoon) {
    hour24 = 14;
    minute = 30;
  } else if (hasEvening) {
    hour24 = 17;
    minute = 30;
  } else if (dayOffset > 0) {
    hour24 = 11;
    minute = 0;
  }

  if (hour24 === null) {
    return null;
  }

  let candidateMs = makeIstTimestampMs(
    refIst.getUTCFullYear(),
    refIst.getUTCMonth(),
    refIst.getUTCDate() + dayOffset,
    hour24,
    minute
  );

  // If "today" clock time already passed, smartly roll to PM or next day
  if (dayOffset === 0 && candidateMs <= referenceMs + 2 * 60_000) {
    if (!explicitMeridiem && !hasMorning && hour24 >= 8 && hour24 <= 11) {
      const pmMs = makeIstTimestampMs(
        refIst.getUTCFullYear(),
        refIst.getUTCMonth(),
        refIst.getUTCDate(),
        hour24 + 12,
        minute
      );
      candidateMs = pmMs > referenceMs + 2 * 60_000 ? pmMs : candidateMs + 24 * 3600_000;
    } else {
      candidateMs += 24 * 3600_000;
    }
  }

  return { ms: candidateMs, iso: new Date(candidateMs).toISOString() };
}

export function extractCallbackSuggestionFromTranscript(
  transcriptTurns = [],
  finalAgentVariables = {},
  referenceMs = Date.now()
) {
  const vars = finalAgentVariables && typeof finalAgentVariables === 'object' ? finalAgentVariables : {};
  const varRequested =
    vars.callback_requested === true ||
    String(vars.callback_requested || '').toLowerCase() === 'true' ||
    String(vars.call_outcome || '').toLowerCase() === 'callback_requested';
  const varTimeText = String(
    vars.callback_time || vars.preferred_callback_time || vars.callback_time_text || ''
  ).trim();

  if (varRequested || varTimeText) {
    const resolved = parseCallbackTimeExpressionIst(varTimeText, referenceMs);
    return {
      callback_requested: true,
      callback_time_text: varTimeText || 'Candidate requested callback',
      callback_suggested_iso: resolved?.iso || null,
      callback_suggested_ms: resolved?.ms || null,
    };
  }

  const turns = Array.isArray(transcriptTurns) ? transcriptTurns : [];
  const candidateTurns = turns.filter((t) => t?.speaker === 'candidate');
  if (candidateTurns.length === 0) {
    return {
      callback_requested: false,
      callback_time_text: null,
      callback_suggested_iso: null,
      callback_suggested_ms: null,
    };
  }

  // If the candidate had a substantive multi-question interview (>3 substantive candidate answers),
  // ignore incidental time phrases unless they explicitly refused the call at the start.
  const deferRegex =
    /(call\s*(?:me\s*)?(?:back|later|again|tomorrow|tonight|evening|after|at\s*\d)|callback|call\s*after|not\s+a\s+good\s+time|bad\s+time|busy\s+(?:right\s+now|now|at\s+work|in\s+a\s+meeting)|in\s+a\s+meeting|i['’]?m\s+driving|currently\s+driving|call\s+me\s+(?:in|around)\s+\d|reschedule\s+(?:the\s+)?call|talk\s+later|speak\s+later|baad\s*me(?:in)?\s*(?:call|baat)|kal\s*(?:call|baat)|udya\s*(?:call|bolu)|nanter\s*call|busy\s*(?:ahe|aahe|hoon|hu)|बाद\s*में\s*(?:कॉल|फोन|बात)|व्यस्त\s*(?:हूँ|हूं)|मीटिंग\s*में|नंतर\s*(?:कॉल|फोन)|उद्या\s*(?:कॉल|सकाळी|दुपारी|संध्याकाळी)|कल\s*(?:कॉल|सुबह|दोपहर|शाम))/i;

  const matchedTexts = [];
  for (const turn of candidateTurns) {
    const combined = [turn.english_translation, turn.original_text].filter(Boolean).join(' ').trim();
    if (!combined) continue;
    if (deferRegex.test(combined)) {
      matchedTexts.push(combined);
    }
  }

  // Also check if candidate gave a standalone time reply right after AI asked "when should we call back?"
  for (let i = 1; i < turns.length; i += 1) {
    const prev = turns[i - 1];
    const curr = turns[i];
    if (prev?.speaker !== 'ai' || curr?.speaker !== 'candidate') continue;
    const prevText = [prev.english_translation, prev.original_text].filter(Boolean).join(' ');
    if (/(what\s*time|which\s*time|when\s*(?:can|should)\s*(?:i|we)\s*call|callback|reschedule|कब\s*कॉल|कितने\s*बजे|केव्हा\s*कॉल|कधी\s*कॉल)/i.test(prevText)) {
      const replyText = [curr.english_translation, curr.original_text].filter(Boolean).join(' ').trim();
      if (replyText) matchedTexts.push(replyText);
    }
  }

  if (matchedTexts.length === 0) {
    return {
      callback_requested: false,
      callback_time_text: null,
      callback_suggested_iso: null,
      callback_suggested_ms: null,
    };
  }

  // Prefer parsing English translation / full text across matched candidate callback turns
  const bestCandidateTurn = matchedTexts[matchedTexts.length - 1];
  const combinedText = candidateTurns
    .map((t) => [t.english_translation, t.original_text].filter(Boolean).join(' '))
    .join(' ');
  const resolved =
    parseCallbackTimeExpressionIst(bestCandidateTurn, referenceMs) ||
    parseCallbackTimeExpressionIst(combinedText, referenceMs);

  const snippet = (candidateTurns[candidateTurns.length - 1]?.english_translation ||
    candidateTurns[candidateTurns.length - 1]?.original_text ||
    bestCandidateTurn)
    .trim()
    .slice(0, 140);

  return {
    callback_requested: true,
    callback_time_text: snippet || 'Candidate asked to call back later',
    callback_suggested_iso: resolved?.iso || null,
    callback_suggested_ms: resolved?.ms || null,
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
  callDirection = 'outbound',
  isNewCaller = false,
}) {
  const candidateTurns = (transcriptTurns || []).filter((t) => t.speaker === 'candidate');
  const qaPairs = Array.isArray(extractedAnswers?.qa_pairs) ? extractedAnswers.qa_pairs : [];
  const answeredPairs = qaPairs.filter((p) => p?.answered && p?.candidate_answer);
  if (
    callStatus === 'callback_requested' &&
    answeredPairs.length <= 1
  ) {
    return {
      overall_score: 0,
      max_score: 10,
      score_band: 'Not Evaluated',
      verdict_headline: extractedAnswers?.callback_time_text
        ? `Candidate asked for callback (${extractedAnswers.callback_time_text}).`
        : 'Candidate requested a callback before screening started.',
      dimensions: [],
      evaluated_at: new Date().toISOString(),
      scorer: 'not_evaluated',
    };
  }
  if (
    !['connected', 'completed', 'disconnected', 'consent_declined', 'callback_requested'].includes(callStatus) ||
    candidateTurns.length === 0
  ) {
    return {
      overall_score: 0,
      max_score: 10,
      score_band: 'Not Evaluated',
      verdict_headline:
        callDirection === 'inbound'
          ? 'Caller disconnected before intake questions were answered.'
          : 'No candidate screening responses were collected on this call.',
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

  const answerRatio = qaPairs.length > 0 ? answeredPairs.length / qaPairs.length : Math.min(1, candidateTurns.length / 6);
  const avgTurnWords =
    candidateTurns.reduce((sum, t) => sum + String(t.original_text || '').split(/\s+/).filter(Boolean).length, 0) /
    Math.max(1, candidateTurns.length);

  const isInboundIntake =
    (callDirection === 'inbound' || Boolean(isNewCaller) || Boolean(candidateContext?.is_new_caller)) &&
    reqSkills.length === 0;

  if (isInboundIntake) {
    const intakeSignals = [
      { label: 'Caller Name', value: extractedAnswers?.candidate_name },
      { label: 'Desired Role', value: extractedAnswers?.desired_job_role },
      { label: 'Experience', value: extractedAnswers?.total_experience || extractedAnswers?.relevant_experience },
      { label: 'Current Company / Work', value: extractedAnswers?.current_company || extractedAnswers?.current_work_summary },
      { label: 'Location', value: extractedAnswers?.current_location },
      { label: 'Current Salary', value: extractedAnswers?.current_salary },
      { label: 'Expected Salary', value: extractedAnswers?.expected_salary || extractedAnswers?.salary_expectation },
    ];
    const capturedIntake = intakeSignals.filter((s) => Boolean(s.value));
    const intakeRatio = capturedIntake.length / intakeSignals.length;
    const backgroundScore = clampScore10(
      4 +
        (extractedAnswers?.total_experience ? 2 : 0) +
        (extractedAnswers?.current_company ? 2 : 0) +
        (extractedAnswers?.current_work_summary ? 2 : 0)
    );
    const qaScore = clampScore10(3.5 + intakeRatio * 5 + Math.min(1.5, candidateTurns.length * 0.25));
    const roleClarityScore = clampScore10(
      4 +
        (extractedAnswers?.desired_job_role ? 3 : 0) +
        (candSkills.length > 0 || extractedAnswers?.current_work_summary ? 2 : 0) +
        (extractedAnswers?.total_experience ? 1 : 0)
    );
    const commScore = clampScore10(4.5 + Math.min(3, candidateTurns.length * 0.35) + Math.min(2.5, avgTurnWords / 10));
    const logisticsSignals = [
      extractedAnswers?.current_location,
      extractedAnswers?.current_salary,
      extractedAnswers?.expected_salary || extractedAnswers?.salary_expectation,
      extractedAnswers?.notice_period || extractedAnswers?.joining_availability,
    ].filter(Boolean);
    const logisticsScore = clampScore10(3.5 + logisticsSignals.length * 1.6);

    const dimensions = [
      {
        key: 'resume_match',
        label: 'Background & Profile',
        score: backgroundScore,
        rationale: `Captured ${[extractedAnswers?.total_experience, extractedAnswers?.current_company].filter(Boolean).join(' at ') || 'caller background details'} during inbound intake.`,
        evidence: [
          extractedAnswers?.total_experience ? `Experience: ${extractedAnswers.total_experience}` : null,
          extractedAnswers?.current_company ? `Current company: ${extractedAnswers.current_company}` : null,
          extractedAnswers?.current_work_summary ? `Role details: ${String(extractedAnswers.current_work_summary).slice(0, 120)}` : null,
        ].filter(Boolean),
      },
      {
        key: 'qa_depth',
        label: 'Intake Completeness',
        score: qaScore,
        rationale: `Inbound caller provided ${capturedIntake.length}/${intakeSignals.length} requested intake fields across ${candidateTurns.length} spoken turn(s).`,
        evidence: capturedIntake.slice(0, 4).map((s) => `${s.label}: ${String(s.value).slice(0, 80)}`),
      },
      {
        key: 'technical_jd_fit',
        label: 'Role & Work Clarity',
        score: roleClarityScore,
        rationale: extractedAnswers?.desired_job_role
          ? `Caller expressed interest in "${extractedAnswers.desired_job_role}"${candSkills.length ? ` with mentioned skills: ${candSkills.slice(0, 4).join(', ')}` : ''}.`
          : 'Desired job role still needs confirmation with a recruiter.',
        evidence: [
          extractedAnswers?.desired_job_role ? `Desired role: ${extractedAnswers.desired_job_role}` : null,
          extractedAnswers?.current_work_summary ? `Current work: ${String(extractedAnswers.current_work_summary).slice(0, 110)}` : null,
        ].filter(Boolean),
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
        rationale: `Captured ${logisticsSignals.length}/4 logistics & compensation details (location, current CTC, expected CTC, notice).`,
        evidence: [
          extractedAnswers?.current_location ? `Location: ${extractedAnswers.current_location}` : null,
          extractedAnswers?.current_salary ? `Current salary: ${extractedAnswers.current_salary}` : null,
          extractedAnswers?.expected_salary || extractedAnswers?.salary_expectation
            ? `Expected salary: ${extractedAnswers.expected_salary || extractedAnswers.salary_expectation}`
            : null,
        ].filter(Boolean),
      },
    ];

    return normalizeScorecard(
      {
        verdict_headline: `Inbound caller intake captured ${capturedIntake.length}/${intakeSignals.length} key profile fields — review for role matching.`,
        dimensions,
      },
      dimensions,
      'deterministic_grounded'
    );
  }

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
    extractedAnswers?.expected_salary || extractedAnswers?.salary_expectation,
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
        extractedAnswers?.expected_salary || extractedAnswers?.salary_expectation
          ? `Expectation: ${extractedAnswers.expected_salary || extractedAnswers.salary_expectation}`
          : null,
      ].filter(Boolean),
    },
  ];

  return normalizeScorecard({ dimensions }, dimensions, 'deterministic_grounded');
}

function buildIntakeVarsFallback(vars = {}, preferredLanguage = null, cleanStrOrNull) {
  const expected = cleanStrOrNull(
    vars.expected_salary || vars.expected_ctc || vars.salary_expectation
  );
  return {
    candidate_name: cleanStrOrNull(vars.caller_name || vars.candidate_name || vars.user_name),
    desired_job_role: cleanStrOrNull(
      vars.desired_job_role || vars.desired_role || vars.job_wanted || vars.target_role || vars.job_title
    ),
    notice_period: cleanStrOrNull(vars.notice_period || vars.notice_period_availability),
    current_location: cleanStrOrNull(
      vars.current_location || vars.caller_location || vars.location || vars.location_fit || vars.job_location
    ),
    total_experience: cleanStrOrNull(vars.total_experience || vars.experience),
    relevant_experience: cleanStrOrNull(vars.relevant_experience || vars.experience_notes),
    current_company: cleanStrOrNull(vars.current_company || vars.company_name),
    current_work_summary: cleanStrOrNull(
      vars.current_work_summary ||
        vars.current_responsibilities ||
        vars.current_role ||
        vars.work_arrangement ||
        vars.experience_notes
    ),
    technical_skills: toStringArray(vars.technical_skills, 15),
    project_experience: toStringArray(vars.project_experience, 10),
    current_salary: cleanStrOrNull(vars.current_salary || vars.current_ctc || vars.present_salary),
    expected_salary: expected,
    salary_expectation: expected,
    job_interest: cleanStrOrNull(vars.job_interest || vars.interest_level),
    joining_availability: cleanStrOrNull(vars.joining_availability || vars.notice_period_availability),
    preferred_language:
      cleanStrOrNull(vars.preferred_language) ||
      (preferredLanguage && preferredLanguage !== 'Auto' ? preferredLanguage : null),
    candidate_questions: toStringArray(vars.candidate_questions, 10),
  };
}

export async function extractStructuredScreeningResult({
  callStatus,
  transcriptTurns,
  finalAgentVariables,
  questions,
  candidateContext,
  preferredLanguage,
  callReferenceMs = Date.now(),
  callDirection = candidateContext?.call_direction || 'outbound',
  isNewCaller = Boolean(candidateContext?.is_new_caller),
}) {
  const candidateTurns = (transcriptTurns || []).filter((t) => t.speaker === 'candidate');
  const vars = finalAgentVariables && typeof finalAgentVariables === 'object' ? finalAgentVariables : {};

  const deterministicCallback = extractCallbackSuggestionFromTranscript(
    transcriptTurns,
    vars,
    callReferenceMs
  );

  // Do NOT fabricate answers when call didn't connect or candidate did not speak
  if (!['connected', 'completed', 'disconnected', 'consent_declined', 'callback_requested'].includes(callStatus) || candidateTurns.length === 0) {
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
              : callDirection === 'inbound'
                ? 'Caller disconnected before speaking / no caller responses recorded in transcript.'
                : 'No candidate speech recorded in transcript.';

    empty.screening_summary = reasonText;
    return {
      extractedAnswers: empty,
      screeningSummary: reasonText,
      structuredSummary: {
        candidate_experience_summary: null,
        jd_relevance: null,
        relevant_technical_experience: null,
        missing_information: [
          callDirection === 'inbound' ? 'Caller hung up before intake responses' : 'No candidate answers captured on call',
        ],
        potential_follow_up_questions: [],
      },
      scorecard: buildDeterministicGroundedScorecard({
        callStatus,
        transcriptTurns,
        extractedAnswers: empty,
        candidateContext,
        callDirection,
        isNewCaller,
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
  const varsFallback = buildIntakeVarsFallback(vars, preferredLanguage, cleanStrOrNull);

  if (!clientBundle) {
    const fallback = {
      ...varsFallback,
      callback_requested: deterministicCallback.callback_requested,
      callback_time_text: deterministicCallback.callback_time_text,
      callback_suggested_iso: deterministicCallback.callback_suggested_iso,
      callback_suggested_ms: deterministicCallback.callback_suggested_ms,
      screening_summary:
        cleanStrOrNull(vars.call_summary) ||
        (deterministicCallback.callback_requested
          ? `Candidate requested a callback${
              deterministicCallback.callback_time_text
                ? `: ${deterministicCallback.callback_time_text}`
                : ''
            }.`
          : `${callDirection === 'inbound' ? 'Inbound call' : 'Screening call'} captured ${candidateTurns.length} candidate responses.`),
      follow_up_required: true,
      qa_pairs: [],
    };
    return {
      extractedAnswers: fallback,
      screeningSummary: fallback.screening_summary,
      structuredSummary: {
        candidate_experience_summary: fallback.screening_summary,
        jd_relevance:
          callDirection === 'inbound' && !candidateContext?.job_title
            ? 'Inbound caller intake — match against open requisitions.'
            : 'Review candidate transcript directly.',
        relevant_technical_experience:
          fallback.current_work_summary || fallback.technical_skills.join(', ') || null,
        missing_information: [],
        potential_follow_up_questions: [],
      },
      scorecard: buildDeterministicGroundedScorecard({
        callStatus,
        transcriptTurns,
        extractedAnswers: fallback,
        candidateContext,
        callDirection,
        isNewCaller,
      }),
    };
  }

  const systemInstruction = `You extract structured candidate screening and inbound caller intake information and produce an objective 10-point evaluation strictly grounded in the candidate's resume context (if any), job description (if any), final_agent_variables, and real call transcript.
STRICT ACCURACY RULES:
1. Only extract facts EXPLICITLY stated by the candidate/caller in the transcript (or confirmed via final_agent_variables from the call).
2. If the caller did NOT provide an answer for a field, output null (or [] for arrays). NEVER invent, infer from the resume, or guess missing answers.
3. For inbound new-caller intake calls, carefully extract ALL spoken intake fields: candidate_name, desired_job_role (the job/role they want), total_experience, current_company, current_work_summary (what they do / their day-to-day work at their current company), current_location, current_salary, expected_salary (and copy to salary_expectation), notice_period, preferred_language.
4. Preserve candidate-stated answers in qa_pairs verbatim/faithfully and clearly separate them from AI summary commentary.
5. Score each of the 5 scorecard dimensions from 0.0 to 10.0 using ONLY verified evidence from resume_context (if present), jd_requirements (if present), Q&A responses, and transcript. For open inbound intake calls without a preset JD, evaluate intake completeness, clarity of target role & current work, communication, and logistics/compensation clarity. Cite concrete evidence snippets for every dimension.
6. NEVER recommend automatic rejection. Provide objective observations, missing information, and helpful follow-up questions for the human recruiter.
7. Output valid JSON only matching this exact structure:
{
  "extracted_answers": {
    "candidate_name": string | null,
    "desired_job_role": string | null,
    "notice_period": string | null,
    "current_location": string | null,
    "total_experience": string | null,
    "relevant_experience": string | null,
    "current_company": string | null,
    "current_work_summary": string | null,
    "technical_skills": string[],
    "project_experience": string[],
    "current_salary": string | null,
    "expected_salary": string | null,
    "salary_expectation": string | null,
    "job_interest": string | null,
    "joining_availability": string | null,
    "preferred_language": string | null,
    "candidate_questions": string[],
    "callback_requested": boolean,
    "callback_time_text": string | null,
    "callback_suggested_iso": string | null,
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
      call_direction: callDirection,
      is_new_caller: Boolean(isNewCaller),
      call_timestamp_ist: formatIstReferenceString(callReferenceMs),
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

    const resolvedExpectedSalary =
      cleanStrOrNull(ea.expected_salary) ||
      cleanStrOrNull(ea.salary_expectation) ||
      varsFallback.expected_salary;
    const mergedSkills = Array.from(
      new Set([...toStringArray(ea.technical_skills, 20), ...varsFallback.technical_skills])
    ).slice(0, 20);
    const mergedProjects = Array.from(
      new Set([...toStringArray(ea.project_experience, 10), ...varsFallback.project_experience])
    ).slice(0, 10);

    const extractedAnswers = {
      candidate_name: cleanStrOrNull(ea.candidate_name) || varsFallback.candidate_name,
      desired_job_role: cleanStrOrNull(ea.desired_job_role) || varsFallback.desired_job_role,
      notice_period: cleanStrOrNull(ea.notice_period) || varsFallback.notice_period,
      current_location: cleanStrOrNull(ea.current_location) || varsFallback.current_location,
      total_experience: cleanStrOrNull(ea.total_experience) || varsFallback.total_experience,
      relevant_experience: cleanStrOrNull(ea.relevant_experience) || varsFallback.relevant_experience,
      current_company: cleanStrOrNull(ea.current_company) || varsFallback.current_company,
      current_work_summary: cleanStrOrNull(ea.current_work_summary) || varsFallback.current_work_summary,
      technical_skills: mergedSkills,
      project_experience: mergedProjects,
      current_salary: cleanStrOrNull(ea.current_salary) || varsFallback.current_salary,
      expected_salary: resolvedExpectedSalary,
      salary_expectation: resolvedExpectedSalary,
      job_interest: cleanStrOrNull(ea.job_interest) || varsFallback.job_interest,
      joining_availability: cleanStrOrNull(ea.joining_availability) || varsFallback.joining_availability,
      preferred_language:
        cleanStrOrNull(ea.preferred_language) ||
        varsFallback.preferred_language ||
        (preferredLanguage && preferredLanguage !== 'Auto' ? preferredLanguage : null),
      candidate_questions: toStringArray(ea.candidate_questions, 10),
      ...(() => {
        const llmRequested = Boolean(ea.callback_requested) || deterministicCallback.callback_requested;
        const llmTimeText = cleanStrOrNull(ea.callback_time_text) || deterministicCallback.callback_time_text;
        const llmIsoRaw = cleanStrOrNull(ea.callback_suggested_iso);
        const llmParsedMs = llmIsoRaw ? Date.parse(llmIsoRaw) : NaN;
        const resolvedFromText =
          (!Number.isFinite(llmParsedMs) && llmTimeText
            ? parseCallbackTimeExpressionIst(llmTimeText, callReferenceMs)
            : null) || null;
        const finalMs = Number.isFinite(llmParsedMs)
          ? llmParsedMs
          : resolvedFromText?.ms || deterministicCallback.callback_suggested_ms || null;
        const finalIso = finalMs ? new Date(finalMs).toISOString() : null;
        return {
          callback_requested: llmRequested,
          callback_time_text: llmTimeText,
          callback_suggested_iso: finalIso,
          callback_suggested_ms: finalMs,
        };
      })(),
      screening_summary: String(ea.screening_summary || ss.candidate_experience_summary || cleanStrOrNull(vars.call_summary) || '').trim(),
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
      relevant_technical_experience:
        cleanStrOrNull(ss.relevant_technical_experience) || extractedAnswers.current_work_summary,
      missing_information: toStringArray(ss.missing_information, 10),
      potential_follow_up_questions: toStringArray(ss.potential_follow_up_questions, 8),
    };

    const deterministicBackup = buildDeterministicGroundedScorecard({
      callStatus,
      transcriptTurns,
      extractedAnswers,
      candidateContext,
      callDirection,
      isNewCaller,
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
    const fallback = {
      ...createEmptyExtractedAnswers(preferredLanguage),
      ...varsFallback,
    };
    fallback.callback_requested = deterministicCallback.callback_requested;
    fallback.callback_time_text = deterministicCallback.callback_time_text;
    fallback.callback_suggested_iso = deterministicCallback.callback_suggested_iso;
    fallback.callback_suggested_ms = deterministicCallback.callback_suggested_ms;
    fallback.screening_summary =
      cleanStrOrNull(vars.call_summary) ||
      `Screening transcript recorded (${candidateTurns.length} candidate responses). Automatic extraction unavailable; review transcript directly.`;
    return {
      extractedAnswers: fallback,
      screeningSummary: fallback.screening_summary,
      structuredSummary: {
        candidate_experience_summary: fallback.screening_summary,
        jd_relevance: null,
        relevant_technical_experience: fallback.current_work_summary || null,
        missing_information: [],
        potential_follow_up_questions: [],
      },
      scorecard: buildDeterministicGroundedScorecard({
        callStatus,
        transcriptTurns,
        extractedAnswers: fallback,
        candidateContext,
        callDirection,
        isNewCaller,
      }),
    };
  }
}
