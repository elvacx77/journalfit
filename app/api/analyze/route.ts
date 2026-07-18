import { NextResponse } from "next/server";
import {
  OpenAlexWork,
  JournalCandidate,
  abstractFromInvertedIndex,
  collectCandidateJournals,
  fetchOpenAlexWorks,
  tokenize
} from "@/lib/scholarly";

type MatcherInput = {
  title: string;
  abstract: string;
  articleType: string;
};

type InferredManuscript = {
  methods: string[];
  sampleSize: string;
  sampleSignal: number;
  designStrength: number;
  keyTerms: string[];
};

export async function POST(request: Request) {
  try {
    const input = normalizeInput((await request.json()) as MatcherInput);
    const manuscript = inferManuscript(input);
    const query = buildQuery(input, manuscript);

    const seedWorks = await fetchSeedWorks(input, manuscript, query);

    const candidates = collectCandidateJournals(seedWorks).slice(0, 45);
    if (!candidates.length) {
      return NextResponse.json(
        {
          error: "No candidate journals were discovered from the public metadata search. Try adding a more specific title or a fuller abstract."
        },
        { status: 422 }
      );
    }

    const profiles = await mapInChunks(candidates, 8, async (candidate) => {
      const recentWorks = await fetchRecentJournalWorks(candidate.sourceId);
      return scoreJournal(input, manuscript, candidate, recentWorks);
    });
    const ranked = profiles.sort((a, b) => b.matchScore - a.matchScore || b.confidenceScore - a.confidenceScore).slice(0, 30);

    return NextResponse.json({
      query,
      generatedAt: new Date().toISOString(),
      source: "OpenAlex public metadata",
      manuscript: {
        title: input.title,
        articleType: input.articleType,
        inferredMethods: manuscript.methods,
        inferredSampleSize: manuscript.sampleSize,
        keyTerms: manuscript.keyTerms.slice(0, 14)
      },
      scoringLogic: {
        matchScore:
          "0.34 topic overlap + 0.16 comparable recent papers + 0.14 inferred method fit + 0.12 article-type fit + 0.12 journal scope/tier signal + 0.12 evidence depth.",
        confidenceScore:
          "Relative publication confidence, not an acceptance probability: 0.45 match score + 0.18 tier appropriateness + 0.14 evidence depth + 0.13 manuscript design signal + 0.10 metadata coverage, with a selectivity penalty for very high-tier journals.",
        caveat:
          "The app cannot observe private editorial decisions or rejected manuscripts. Confidence means relative targeting realism from public metadata, not guaranteed acceptance."
      },
      totals: {
        seedWorks: seedWorks.length,
        candidateJournals: candidates.length,
        recentWorks: ranked.reduce((sum, item) => sum + item.recentWorksCount, 0)
      },
      results: ranked,
      report: buildReport(input, manuscript, ranked)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown matcher error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function normalizeInput(input: MatcherInput): MatcherInput {
  return {
    title: input.title?.trim() || "Untitled manuscript",
    abstract: input.abstract?.trim() || "",
    articleType: input.articleType || "Empirical article"
  };
}

function inferManuscript(input: MatcherInput): InferredManuscript {
  const text = `${input.title} ${input.abstract}`;
  const methods = inferMethodsFromText(text);
  const sample = inferSampleSize(text);
  const keyTerms = tokenize(text)
    .filter((term) => term.length > 3)
    .slice(0, 28);
  const designStrength = manuscriptDesignStrength(text, methods, sample.score, input.articleType);
  return {
    methods,
    sampleSize: sample.label,
    sampleSignal: sample.score,
    designStrength,
    keyTerms: [...new Set(keyTerms)]
  };
}

function buildQuery(input: MatcherInput, manuscript: InferredManuscript) {
  const terms = tokenize(`${input.title} ${input.abstract} ${manuscript.methods.join(" ")}`)
    .filter((term) => term.length > 3)
    .slice(0, 22);
  return [...new Set(terms)].join(" ");
}

async function fetchSeedWorks(input: MatcherInput, manuscript: InferredManuscript, primaryQuery: string) {
  const queries = [
    primaryQuery,
    input.title,
    manuscript.keyTerms.slice(0, 10).join(" "),
    manuscript.keyTerms.slice(0, 6).join(" "),
    tokenize(input.abstract).slice(0, 12).join(" ")
  ].filter((item) => item.trim().length > 0);
  const works: OpenAlexWork[] = [];
  const seen = new Set<string>();
  for (const query of [...new Set(queries)]) {
    try {
      const page = await fetchOpenAlexWorks(
        `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=80&select=id,doi,display_name,type,publication_year,publication_date,cited_by_count,abstract_inverted_index,primary_location,locations,open_access,concepts,topics,authorships`
      );
      for (const work of page) {
        if (!work.id || seen.has(work.id)) continue;
        seen.add(work.id);
        works.push(work);
      }
      if (collectCandidateJournals(works).length >= 35) break;
    } catch {
      // Try the next, broader query.
    }
  }
  return works;
}

async function fetchRecentJournalWorks(sourceId: string): Promise<OpenAlexWork[]> {
  const year = new Date().getFullYear();
  const sourceKey = sourceId.replace("https://openalex.org/", "");
  const url =
    `https://api.openalex.org/works?filter=primary_location.source.id:${sourceKey},from_publication_date:${year - 5}-01-01` +
    "&per-page=80&sort=publication_date:desc&select=id,doi,display_name,type,publication_year,publication_date,cited_by_count,abstract_inverted_index,primary_location,locations,open_access,concepts,topics,authorships";
  try {
    return await fetchOpenAlexWorks(url);
  } catch {
    return [];
  }
}

function scoreJournal(input: MatcherInput, manuscript: InferredManuscript, candidate: JournalCandidate, recentWorks: OpenAlexWork[]) {
  const manuscriptTerms = expandTerms(tokenize(`${input.title} ${input.abstract}`));
  const journalText = recentWorks
    .flatMap((work) => [
      work.display_name,
      abstractFromInvertedIndex(work.abstract_inverted_index),
      ...(work.concepts || []).map((concept) => concept.display_name || ""),
      ...(work.topics || []).map((topic) => topic.display_name || "")
    ])
    .join(" ");
  const journalTerms = expandTerms(tokenize(journalText));
  const topicFit = weightedTopicFit(manuscriptTerms, journalTerms);
  const comparable = comparablePapers(manuscriptTerms, recentWorks);
  const comparableFit = comparable.length ? Math.round(comparable.slice(0, 5).reduce((sum, item) => sum + item.score, 0) / Math.min(comparable.length, 5)) : 35;
  const methodFit = manuscript.methods.length ? publicationMethodFit(manuscript.methods, recentWorks) : 58;
  const articleTypeFit = articleTypeScore(input.articleType, recentWorks);
  const tier = tierSignal(candidate, recentWorks);
  const tierFit = tierAppropriateness(tier.score, manuscript.designStrength);
  const evidenceDepth = evidenceDepthScore(candidate, recentWorks, comparableFit);
  const scopeFit = Math.round(topicFit * 0.65 + comparableFit * 0.35);
  const metadataCoverage = metadataCoverageScore(recentWorks);
  const matchScore = clampScore(
    topicFit * 0.34 + comparableFit * 0.16 + methodFit * 0.14 + articleTypeFit * 0.12 + scopeFit * 0.12 + evidenceDepth * 0.12
  );
  const confidenceScore = clampScore(
    matchScore * 0.45 +
      tierFit * 0.18 +
      evidenceDepth * 0.14 +
      manuscript.designStrength * 0.13 +
      metadataCoverage * 0.1 -
      selectivityPenalty(tier.score, manuscript.designStrength)
  );

  return {
    sourceId: candidate.sourceId,
    name: candidate.name,
    publisher: candidate.publisher,
    matchScore,
    confidenceScore,
    score: matchScore,
    lane: laneFor(matchScore, confidenceScore),
    recentWorksCount: recentWorks.length,
    seedCount: candidate.seedCount,
    tierSignal: tier,
    inferredPaperSignals: {
      methods: manuscript.methods,
      sampleSize: manuscript.sampleSize,
      designStrength: manuscript.designStrength
    },
    components: {
      topicFit,
      comparableFit,
      methodFit,
      articleTypeFit,
      scopeFit,
      tierFit,
      evidenceDepth,
      metadataCoverage,
      manuscriptDesign: manuscript.designStrength
    },
    comparable,
    diagnosis: buildDiagnosis(matchScore, confidenceScore, topicFit, comparableFit, methodFit, tier, evidenceDepth),
    scoreNotes: [
      `Match score is mainly topic/scope fit plus comparable-paper and method signals.`,
      `Publication confidence is relative targeting realism; it is not an acceptance probability.`,
      `Tier signal is estimated from public citation metadata, not SSCI/JCR or private editorial selectivity.`
    ]
  };
}

function inferMethodsFromText(text: string) {
  const normalized = text.toLowerCase();
  const methods: string[] = [];
  const has = (pattern: RegExp) => pattern.test(normalized);
  if (has(/\b(systematic review|scoping review|meta-analysis|meta analysis|literature review)\b/)) methods.push("review/synthesis");
  if (has(/\b(survey experiment|vignette|conjoint|randomized experiment|randomised experiment|experimental condition|treatment condition)\b/)) methods.push("survey experiment");
  if (has(/\b(field experiment|audit study|correspondence experiment|natural experiment|difference-in-differences|regression discontinuity)\b/)) methods.push("field/quasi experiment");
  if (has(/\b(survey|questionnaire|respondents|participants|nationally representative|sample of)\b/)) methods.push("survey/observational study");
  if (has(/\b(longitudinal|panel|wave|cohort|follow-up|daily diary|experience sampling)\b/)) methods.push("longitudinal/panel study");
  if (has(/\b(interview|focus group|ethnograph|qualitative|thematic analysis|case study)\b/)) methods.push("qualitative study");
  if (has(/\b(regression|multilevel|hierarchical model|logit|probit|structural equation|sem\b|mediation|bayesian)\b/)) methods.push("statistical modeling/regression");
  if (has(/\b(machine learning|algorithm|nlp|computational|text analysis|large language model|topic model)\b/)) methods.push("computational/text analysis");
  if (has(/\b(fmri|eeg|neural|brain|physiological|psychophysiology)\b/)) methods.push("neuro/physio");
  if (!methods.length && has(/\b(theory|theoretical|conceptual|framework)\b/)) methods.push("theoretical/conceptual");
  return [...new Set(methods)].slice(0, 5);
}

function inferSampleSize(text: string) {
  const normalized = text.toLowerCase();
  const patterns = [
    /\bn\s*=\s*([\d,]+)/g,
    /\bsample(?:\s+of)?\s+([\d,]+)/g,
    /\b([\d,]+)\s+(?:participants|respondents|adults|students|workers|children|adolescents)\b/g
  ];
  const numbers = patterns.flatMap((pattern) => [...normalized.matchAll(pattern)].map((match) => Number(match[1].replace(/,/g, "")))).filter(Boolean);
  const n = Math.max(...numbers, 0);
  if (!n) return { label: "not detected", score: 55 };
  if (n < 80) return { label: `N approx. ${n}`, score: 38 };
  if (n < 150) return { label: `N approx. ${n}`, score: 52 };
  if (n < 300) return { label: `N approx. ${n}`, score: 66 };
  if (n < 800) return { label: `N approx. ${n}`, score: 78 };
  return { label: `N approx. ${n}`, score: 88 };
}

function manuscriptDesignStrength(text: string, methods: string[], sampleScore: number, articleType: string) {
  const normalized = text.toLowerCase();
  let score = sampleScore;
  if (methods.length) score += 6;
  if (/\b(preregistered|pre-registered|registered report|replication|robustness|sensitivity|multi-study|multiple studies)\b/.test(normalized)) score += 10;
  if (/\b(longitudinal|panel|experiment|randomized|randomised|meta-analysis|systematic review)\b/.test(normalized)) score += 7;
  if (/review|meta|registered/i.test(articleType)) score += 4;
  return clampScore(score);
}

function comparablePapers(manuscriptTerms: string[], works: OpenAlexWork[]) {
  return works
    .map((work) => {
      const title = work.display_name || "Untitled OpenAlex work";
      const abstract = abstractFromInvertedIndex(work.abstract_inverted_index);
      return {
        title,
        year: work.publication_year || null,
        citedBy: work.cited_by_count || 0,
        score: weightedTopicFit(manuscriptTerms, expandTerms(tokenize(`${title} ${abstract}`)))
      };
    })
    .sort((a, b) => b.score - a.score || b.citedBy - a.citedBy)
    .slice(0, 5);
}

function expandTerms(terms: string[]) {
  return [
    ...terms,
    ...terms.flatMap((term) => (term.includes("-") ? term.split("-") : []))
  ].filter((term) => term.length > 2);
}

function weightedTopicFit(manuscriptTerms: string[], journalTerms: string[]) {
  const source = [...new Set(manuscriptTerms)].slice(0, 34);
  const target = new Set(journalTerms);
  if (!source.length || !target.size) return 30;
  const totalWeight = source.reduce((sum, term) => sum + termWeight(term), 0);
  const hitWeight = source.reduce((sum, term) => sum + (target.has(term) ? termWeight(term) : 0), 0);
  const coverage = totalWeight ? (hitWeight / totalWeight) * 100 : 30;
  return clampScore(coverage);
}

function termWeight(term: string) {
  if (/^(study|studies|paper|research|analysis|model|effect|effects|social|using|based)$/.test(term)) return 0.35;
  if (term.length >= 11) return 2.4;
  if (term.length >= 8) return 1.8;
  if (term.includes("-")) return 2.1;
  return 1;
}

function publicationMethodFit(manuscriptMethods: string[], works: OpenAlexWork[]) {
  const methodTexts = works.map((work) => `${work.display_name || ""} ${abstractFromInvertedIndex(work.abstract_inverted_index)}`);
  const journalMethods = methodTexts.flatMap((text) => inferMethodsFromText(text));
  if (!journalMethods.length) return 45;
  const journalMethodSet = new Set(journalMethods);
  const hits = manuscriptMethods.filter((method) => journalMethodSet.has(method)).length;
  const directScore = (hits / manuscriptMethods.length) * 100;
  const relatedScore = manuscriptMethods.some((method) => method.includes("survey")) && journalMethods.some((method) => method.includes("survey")) ? 18 : 0;
  return clampScore(directScore + relatedScore);
}

function articleTypeScore(articleType: string, works: OpenAlexWork[]) {
  const type = articleType.toLowerCase();
  const recentText = works.map((work) => `${work.type || ""} ${work.display_name || ""}`).join(" ").toLowerCase();
  if (/review|meta/.test(type)) return /\b(review|meta-analysis|systematic review|scoping review)\b/.test(recentText) ? 88 : 58;
  if (/registered/.test(type)) return /\bregistered report|preregistered|pre-registered\b/.test(recentText) ? 82 : 55;
  if (/brief/.test(type)) return /\bbrief report|short report|research note\b/.test(recentText) ? 82 : 62;
  if (/method/.test(type)) return /\bmethod|measurement|scale|validation|instrument\b/.test(recentText) ? 84 : 58;
  return works.length ? 76 : 55;
}

function tierSignal(candidate: JournalCandidate, works: OpenAlexWork[]) {
  const recentCitations = works.map((work) => work.cited_by_count || 0);
  const averageRecentCitations = recentCitations.length ? recentCitations.reduce((sum, value) => sum + value, 0) / recentCitations.length : 0;
  const citationBase = Math.log10(candidate.citedBy + 10) * 18;
  const recentBase = Math.log10(averageRecentCitations + 1) * 20;
  const score = clampScore(35 + citationBase + recentBase);
  const label = score >= 82 ? "very selective / high visibility" : score >= 68 ? "selective / established" : score >= 52 ? "mid-tier / field-specific" : "niche or lower-visibility";
  return {
    score,
    label,
    basis: `Estimated from ${candidate.seedCount} seed hit(s), ${works.length} recent works, and public citation signals.`
  };
}

function tierAppropriateness(tierScore: number, designStrength: number) {
  const gap = Math.abs(tierScore - designStrength);
  return clampScore(100 - gap * 0.85);
}

function selectivityPenalty(tierScore: number, designStrength: number) {
  if (tierScore < 72) return 0;
  return Math.max(0, Math.round((tierScore - designStrength) * 0.28));
}

function evidenceDepthScore(candidate: JournalCandidate, works: OpenAlexWork[], comparableFit: number) {
  const seedSignal = Math.min(35, candidate.seedCount * 7);
  const recentSignal = Math.min(30, works.length * 0.55);
  return clampScore(25 + seedSignal + recentSignal + comparableFit * 0.1);
}

function metadataCoverageScore(works: OpenAlexWork[]) {
  if (!works.length) return 35;
  const withAbstract = works.filter((work) => Boolean(abstractFromInvertedIndex(work.abstract_inverted_index))).length;
  return clampScore(45 + (withAbstract / works.length) * 55);
}

function laneFor(matchScore: number, confidenceScore: number) {
  if (matchScore >= 82 && confidenceScore >= 72) return "Strong match and realistic target";
  if (matchScore >= 76) return "Strong match, selective target";
  if (matchScore >= 68 && confidenceScore >= 62) return "Promising target";
  if (matchScore >= 60) return "Possible but needs reframing";
  return "Low-priority match";
}

function buildDiagnosis(matchScore: number, confidenceScore: number, topicFit: number, comparableFit: number, methodFit: number, tier: ReturnType<typeof tierSignal>, evidenceDepth: number) {
  return [
    topicFit >= 70 ? "Topic vocabulary overlaps well with recent journal publications." : "Topic overlap is moderate; framing would need to be adjusted for this journal.",
    comparableFit >= 68 ? "The journal has several recent papers close to this manuscript." : "Comparable recent papers are thinner, so the recommendation is less grounded.",
    methodFit >= 68 ? "Inferred methods are visible in the journal's recent publication pattern." : "Method fit is weaker or not clearly detectable from the abstract.",
    `Journal tier signal: ${tier.label}; ${tier.basis}`,
    evidenceDepth >= 70 ? "The evidence base for this recommendation is reasonably deep." : "Evidence depth is limited, so treat this as exploratory.",
    `Scores: match ${matchScore}/100; publication confidence ${confidenceScore}/100.`
  ];
}

function buildReport(input: MatcherInput, manuscript: InferredManuscript, ranked: ReturnType<typeof scoreJournal>[]) {
  return [
    "JOURNAL MATCHER REPORT",
    "",
    `Manuscript: ${input.title}`,
    `Article type: ${input.articleType}`,
    `Inferred methods: ${manuscript.methods.join(", ") || "not detected"}`,
    `Inferred sample signal: ${manuscript.sampleSize}`,
    "",
    "Scoring logic:",
    "- Match score = topic/scope overlap, comparable recent papers, inferred method fit, article-type fit, journal tier/scope signal, and evidence depth.",
    "- Publication confidence = relative targeting realism from match score, tier appropriateness, evidence depth, manuscript design signal, and metadata coverage.",
    "- This is not a true acceptance probability because private editorial decisions and rejected manuscripts are not observable.",
    "",
    "Top journal matches:",
    ...ranked.slice(0, 30).map(
      (item, index) =>
        `${index + 1}. ${item.name} | match ${item.matchScore}/100 | confidence ${item.confidenceScore}/100 | ${item.lane} | ${item.tierSignal.label}`
    )
  ].join("\n");
}

async function mapInChunks<T, R>(items: T[], chunkSize: number, mapper: (item: T) => Promise<R>) {
  const output: R[] = [];
  for (let index = 0; index < items.length; index += chunkSize) {
    output.push(...(await Promise.all(items.slice(index, index + chunkSize).map(mapper))));
  }
  return output;
}

function clampScore(value: number) {
  return Math.max(20, Math.min(100, Math.round(value)));
}
