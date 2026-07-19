"use client";

type JournalProfileInput = {
  journalName: string;
  startYear: number;
  endYear: number;
  includeYtd: boolean;
};

type OpenAlexSource = {
  id?: string;
  display_name?: string;
  type?: string;
  homepage_url?: string | null;
  host_organization_name?: string;
  is_oa?: boolean;
  is_in_doaj?: boolean;
  works_count?: number;
  oa_works_count?: number;
  cited_by_count?: number;
  issn_l?: string | null;
  issn?: string[] | null;
};

type OpenAlexWork = {
  id: string;
  doi?: string | null;
  display_name?: string | null;
  type?: string | null;
  publication_year?: number | null;
  publication_date?: string | null;
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  primary_location?: {
    is_oa?: boolean;
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: OpenAlexSource | null;
  } | null;
  locations?: Array<{
    is_oa?: boolean;
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: OpenAlexSource | null;
  }>;
  open_access?: {
    is_oa?: boolean;
    oa_status?: string | null;
    oa_url?: string | null;
  };
  concepts?: Array<{ display_name?: string | null; score?: number }>;
  topics?: Array<{ display_name?: string | null; score?: number }>;
  authorships?: Array<{
    countries?: string[];
    institutions?: Array<{ country_code?: string | null; display_name?: string }>;
  }>;
};

type ProfilePaper = {
  id: string;
  title: string;
  openAlexType: string | null;
  articleType: string;
  articleTypeLabel: string;
  includedInPublicationCount: boolean;
  includedInPreferenceProfile: boolean;
  exclusionReason: string | null;
  year: number | null;
  date: string | null;
  doi: string | null;
  citedBy: number;
  abstract: string;
  abstractSource: string | null;
  hasAbstract: boolean;
  hasFullText: boolean;
  fullTextSource: string | null;
  evidencePool: "fullTextOrOa" | "abstractOnly" | "titleOnly";
  topics: string[];
  methods: string[];
  methodSummary: string;
  countries: string[];
  metadataSources: string[];
  publicationListSource: string;
  officialUrl: string | null;
  issueLabel: string | null;
};

export type ClientJournalSuggestion = {
  name: string;
  publisher: string;
  issnL: string | null;
  issn: string[];
  worksCount: number | null;
};

export class JournalProfileLookupError extends Error {
  suggestions: ClientJournalSuggestion[];

  constructor(message: string, suggestions: ClientJournalSuggestion[] = []) {
    super(message);
    this.name = "JournalProfileLookupError";
    this.suggestions = suggestions;
  }
}

const OPENALEX_MAILTO = "journalfit@example.com";
const STOPWORDS = new Set(
  "the and for with from that this are was were has have had using use across into about after before between among each paper study studies research results findings based test tests examine examines examined through under over their there these those within which while also than then where what how why can may our its they them adult adults article issue volume journal research analysis data effect effects role roles association associations relationship relationships impact impacts using use new".split(
    " "
  )
);

const METHOD_RULES: Record<string, string[]> = {
  "survey experiment": ["survey experiment", "vignette", "conjoint", "randomized experiment", "experimental condition", "treatment condition"],
  "field/quasi experiment": ["field experiment", "audit study", "correspondence experiment", "natural experiment", "difference-in-differences", "regression discontinuity"],
  "survey/observational study": ["survey", "questionnaire", "respondents", "participants", "nationally representative", "sample of"],
  "longitudinal/panel study": ["longitudinal", "panel", "wave", "cohort", "follow-up", "daily diary", "experience sampling"],
  "qualitative study": ["interview", "focus group", "ethnograph", "qualitative", "thematic analysis", "case study"],
  "statistical modeling/regression": ["regression", "multilevel", "hierarchical model", "logit", "probit", "structural equation", "mediation", "bayesian"],
  "computational/text analysis": ["machine learning", "algorithm", "nlp", "computational", "text analysis", "large language model", "topic model"],
  "review/synthesis": ["systematic review", "scoping review", "meta-analysis", "meta analysis", "literature review"],
  "neuro/physio": ["fmri", "eeg", "neural", "brain", "physiological", "psychophysiology"]
};

export async function profileJournalInBrowser(input: JournalProfileInput) {
  const sources = await resolveJournalSources(input.journalName);
  const selected = pickVerifiedSource(input.journalName, sources);
  if (!selected?.id || !selected.display_name) {
    throw new JournalProfileLookupError(
      "We could not verify that exact journal title. Please check the spelling or choose one of the suggested journals.",
      sources.map(toSuggestion)
    );
  }

  const startYear = Math.min(input.startYear, input.endYear);
  const endYear = Math.max(input.startYear, input.endYear);
  const completeWindowPapers = await fetchJournalWorksByYearWindow(selected.id, startYear, endYear);
  const profilePapers = completeWindowPapers.map((work) => toProfilePaper(work));
  const publicationPapers = profilePapers.filter((paper) => paper.includedInPublicationCount);
  const coverage = buildCoverage(profilePapers, publicationPapers, selected);
  const publicationCalendar = buildPublicationCalendar(publicationPapers, startYear, endYear);
  const methodProfile = buildMethodProfile(publicationPapers, startYear, endYear);
  const topicProfile = buildTopicProfile(publicationPapers, startYear, endYear);
  const trend = buildTrendSummary(topicProfile, methodProfile);

  return {
    publicationListAuthority: {
      provider: "OpenAlex public metadata",
      status: "unavailable" as const,
      note: "Publisher website scraping is not used in the browser fallback. Counts are based on OpenAlex journal/source metadata."
    },
    selectedJournal: {
      name: selected.display_name,
      publisher: selected.host_organization_name || "Unknown publisher",
      issnL: selected.issn_l || null,
      worksCount: selected.works_count ?? null
    },
    journalIndex: {
      provider: "Clarivate Web of Science Journals API" as const,
      status: "not_configured" as const,
      message: "Clarivate JCR/Web of Science data is not configured.",
      jcrYear: null,
      journalId: null,
      journalName: null,
      issn: null,
      eIssn: null,
      ssciQuartile: "Not configured",
      impactFactor: "Not configured",
      jci: "Not configured",
      jciQuartile: "Not configured",
      categories: [],
      totalCites: null,
      fiveYearImpactFactor: null,
      immediacyIndex: null,
      citedHalfLife: null,
      source: "Clarivate JCR/Web of Science"
    },
    alternatives: sources
      .filter((source) => source.id !== selected.id)
      .slice(0, 5)
      .map((source) => ({
        name: source.display_name || "Untitled source",
        publisher: source.host_organization_name || "Unknown publisher",
        worksCount: source.works_count ?? null
      })),
    years: { start: startYear, end: endYear, currentYtd: input.includeYtd ? new Date().getFullYear() : null },
    connectorStatus: [
      { name: "OpenAlex", status: "active", role: "Journal resolution, article metadata, abstracts, dates, topics, citations" },
      { name: "Crossref / publisher adapters", status: "server route unavailable", role: "Skipped in browser fallback" },
      { name: "Clarivate / paid indexes", status: "not configured", role: "Not used" }
    ],
    totals: {
      completeWindowPapers: publicationPapers.length,
      ytdPapers: 0,
      allProfiledPapers: profilePapers.length
    },
    coverage,
    topicProfile,
    methodProfile,
    publicationCalendar,
    geography: affiliationGeography(profilePapers),
    trend,
    evidencePools: {
      fullTextOrOa: profilePapers.filter((paper) => paper.evidencePool === "fullTextOrOa"),
      abstractOnly: profilePapers.filter((paper) => paper.evidencePool === "abstractOnly"),
      titleOnly: profilePapers.filter((paper) => paper.evidencePool === "titleOnly")
    },
    papers: profilePapers,
    report: buildJournalReport(selected, publicationCalendar, coverage, startYear, endYear)
  };
}

function toSuggestion(source: OpenAlexSource): ClientJournalSuggestion {
  return {
    name: source.display_name || "Untitled source",
    publisher: source.host_organization_name || "Unknown publisher",
    issnL: source.issn_l || null,
    issn: source.issn || [],
    worksCount: source.works_count ?? null
  };
}

async function resolveJournalSources(journalName: string) {
  const url =
    `https://api.openalex.org/sources?search=${encodeURIComponent(journalName)}` +
    "&filter=type:journal&per-page=8&select=id,display_name,type,homepage_url,host_organization_name,is_oa,is_in_doaj,works_count,oa_works_count,cited_by_count,issn_l,issn";
  const data = await fetchOpenAlex<OpenAlexSource>(url);
  return (data.results || []).filter((source) => source.id && source.display_name);
}

function pickVerifiedSource(query: string, sources: OpenAlexSource[]) {
  const normalizedQuery = normalizeTitle(query);
  return (
    sources.find((source) => normalizeTitle(source.display_name || "") === normalizedQuery) ||
    sources.find((source) => normalizeTitle(source.display_name || "").includes(normalizedQuery) && normalizedQuery.length >= 8) ||
    null
  );
}

async function fetchJournalWorksByYearWindow(sourceId: string, startYear: number, endYear: number) {
  const sourceKey = sourceId.replace("https://openalex.org/", "");
  const works: OpenAlexWork[] = [];
  const seen = new Set<string>();
  const perPage = 200;
  const years = Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index);

  for (const year of years) {
    let cursor = "*";
    let pageCount = 0;
    while (cursor && pageCount < 10) {
      pageCount += 1;
      const url =
        `https://api.openalex.org/works?filter=primary_location.source.id:${sourceKey},from_publication_date:${year}-01-01,to_publication_date:${year}-12-31` +
        `&per-page=${perPage}&cursor=${encodeURIComponent(cursor)}&sort=publication_date:desc&select=id,doi,display_name,type,publication_year,publication_date,cited_by_count,abstract_inverted_index,primary_location,locations,open_access,concepts,topics,authorships`;
      const data = await fetchOpenAlex<OpenAlexWork>(url);
      for (const work of data.results || []) {
        if (!work.id || seen.has(work.id)) continue;
        seen.add(work.id);
        works.push(work);
      }
      cursor = data.meta?.next_cursor || "";
      if ((data.results || []).length < perPage) break;
    }
  }

  return works.sort((a, b) => String(b.publication_date || "").localeCompare(String(a.publication_date || "")));
}

async function fetchOpenAlex<T>(url: string): Promise<{ results?: T[]; meta?: { next_cursor?: string } }> {
  const separator = url.includes("?") ? "&" : "?";
  const response = await fetch(`${url}${separator}mailto=${OPENALEX_MAILTO}`, {
    headers: { Accept: "application/json" }
  });
  if (!response.ok) throw new Error(`OpenAlex request failed (${response.status})`);
  return (await response.json()) as { results?: T[]; meta?: { next_cursor?: string } };
}

function toProfilePaper(work: OpenAlexWork): ProfilePaper {
  const title = work.display_name || "Untitled OpenAlex work";
  const abstract = abstractFromInvertedIndex(work.abstract_inverted_index);
  const typeInfo = classifyArticleType(title, work.type || null);
  const hasFullText = Boolean(work.open_access?.is_oa || work.primary_location?.pdf_url || work.open_access?.oa_url || work.locations?.some((location) => location.is_oa || location.pdf_url));
  const methods = inferMethodsFromText(`${title} ${abstract}`);
  const countries = [...new Set((work.authorships || []).flatMap((authorship) => [...(authorship.countries || []), ...(authorship.institutions || []).map((institution) => institution.country_code || "")]).filter(Boolean))];
  const hasAbstract = Boolean(abstract);
  const evidencePool = hasFullText ? "fullTextOrOa" : hasAbstract ? "abstractOnly" : "titleOnly";

  return {
    id: work.id,
    title,
    openAlexType: work.type || null,
    articleType: typeInfo.articleType,
    articleTypeLabel: typeInfo.articleTypeLabel,
    includedInPublicationCount: typeInfo.includedInPublicationCount,
    includedInPreferenceProfile: typeInfo.includedInPreferenceProfile,
    exclusionReason: typeInfo.exclusionReason,
    year: work.publication_year || null,
    date: work.publication_date || null,
    doi: normalizeDoi(work.doi),
    citedBy: work.cited_by_count || 0,
    abstract,
    abstractSource: hasAbstract ? "OpenAlex" : null,
    hasAbstract,
    hasFullText,
    fullTextSource: hasFullText ? "OpenAlex OA metadata" : null,
    evidencePool,
    topics: [...(work.topics || []).map((topic) => topic.display_name || ""), ...(work.concepts || []).map((concept) => concept.display_name || "")].filter(Boolean).slice(0, 8),
    methods,
    methodSummary: summarizeMethods(methods),
    countries,
    metadataSources: ["OpenAlex"],
    publicationListSource: "OpenAlex",
    officialUrl: work.primary_location?.landing_page_url || work.open_access?.oa_url || null,
    issueLabel: null
  };
}

function classifyArticleType(title: string, openAlexType: string | null) {
  const normalized = `${title} ${openAlexType || ""}`.toLowerCase();
  const excluded =
    /\b(supplementary|supplemental|appendix|correction|erratum|corrigendum|retraction|issue information|front matter|back matter|cover|editorial board|index|contents)\b/.test(
      normalized
    ) || openAlexType === "paratext";
  const review = /\b(systematic review|scoping review|meta-analysis|meta analysis|review)\b/.test(normalized) || openAlexType === "review";
  const editorial = /\b(editorial|introduction|commentary|invited article|perspective|letter)\b/.test(normalized);
  const articleTypeLabel = excluded ? "Excluded non-article record" : review ? "Review article" : editorial ? "Editorial/commentary" : "Article";
  return {
    articleType: excluded ? "excluded" : review ? "review" : editorial ? "editorial" : "article",
    articleTypeLabel,
    includedInPublicationCount: !excluded,
    includedInPreferenceProfile: !excluded,
    exclusionReason: excluded ? "Supplementary, issue, correction, or other non-article record" : null
  };
}

function buildCoverage(allPapers: ProfilePaper[], publicationPapers: ProfilePaper[], source: OpenAlexSource) {
  const withAbstract = publicationPapers.filter((paper) => paper.hasAbstract).length;
  const withFullText = publicationPapers.filter((paper) => paper.hasFullText).length;
  const titleOnly = publicationPapers.filter((paper) => !paper.hasAbstract && !paper.hasFullText).length;
  return {
    total: allPapers.length,
    recommendedPublicationCount: publicationPapers.length,
    recommendedCountLabel: "OpenAlex-cleaned article records",
    recommendedCountSource: "OpenAlex",
    countConfidence: "Medium: public metadata can lag publisher websites, but records are deduplicated and cleaned for non-article material.",
    countAuditNotes: [
      "Browser fallback uses OpenAlex only because the hosted server route is unavailable.",
      "Supplementary, issue-information, correction, and paratext records are excluded from publication counts.",
      "For exact publisher-site counts, use this as a beta estimate and manually verify months that matter."
    ],
    countValidationSources: [
      {
        name: "OpenAlex",
        status: "active",
        count: publicationPapers.length,
        matchedDoiCount: publicationPapers.filter((paper) => paper.doi).length,
        note: `Resolved source: ${source.display_name || "unknown journal"}.`
      }
    ],
    publicationCountTotal: publicationPapers.length,
    publicationWithAbstract: withAbstract,
    publicationWithFullText: withFullText,
    publicationTitleOnly: titleOnly,
    issueContainerRecords: allPapers.length - publicationPapers.length,
    preferenceProfileTotal: publicationPapers.length,
    excludedFromPreferenceProfile: allPapers.length - publicationPapers.length,
    preferenceWithAbstract: withAbstract,
    preferenceWithFullText: withFullText,
    withTitleOnly: titleOnly,
    withAbstract,
    withFullText,
    missingAbstract: publicationPapers.length - withAbstract,
    missingFullText: publicationPapers.length - withFullText,
    abstractOnly: publicationPapers.filter((paper) => paper.evidencePool === "abstractOnly").length,
    fullTextOrOa: publicationPapers.filter((paper) => paper.evidencePool === "fullTextOrOa").length,
    sourceBreakdown: [{ label: "OpenAlex", count: allPapers.length }],
    articleTypeBreakdown: frequencyTable(publicationPapers.map((paper) => paper.articleTypeLabel), 10),
    excludedRecords: allPapers
      .filter((paper) => !paper.includedInPublicationCount)
      .slice(0, 20)
      .map((paper) => ({
        title: paper.title,
        date: paper.date,
        doi: paper.doi,
        type: paper.articleTypeLabel,
        reason: paper.exclusionReason
      }))
  };
}

function buildPublicationCalendar(papers: ProfilePaper[], startYear: number, endYear: number) {
  const monthKeys: string[] = [];
  for (let year = endYear; year >= startYear; year -= 1) {
    for (let month = 12; month >= 1; month -= 1) {
      monthKeys.push(`${year}-${String(month).padStart(2, "0")}`);
    }
  }
  const months = monthKeys.map((month) => {
    const monthPapers = papers
      .filter((paper) => paper.date?.startsWith(month))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    return {
      month,
      count: monthPapers.length,
      papers: monthPapers.map((paper) => ({
        id: paper.id,
        title: paper.title,
        abstract: paper.abstract,
        abstractSource: paper.abstractSource,
        hasAbstract: paper.hasAbstract,
        date: paper.date,
        year: paper.year,
        doi: paper.doi,
        articleTypeLabel: paper.articleTypeLabel,
        methodSummary: paper.methodSummary,
        evidencePool: paper.evidencePool,
        issueLabel: paper.issueLabel,
        officialUrl: paper.officialUrl
      }))
    };
  });
  const activeMonths = months.filter((month) => month.count > 0);
  const cadence = activeMonths.length
    ? `Average ${Math.round((papers.length / activeMonths.length) * 10) / 10} listed papers per active month`
    : "No active publication months found";
  return {
    totalMonths: months.length,
    activeMonths: activeMonths.length,
    cadence,
    busiestMonths: [...activeMonths].sort((a, b) => b.count - a.count).slice(0, 5).map(({ month, count }) => ({ month, count })),
    months
  };
}

function buildTopicProfile(papers: ProfilePaper[], startYear: number, endYear: number) {
  const topicItems = papers.flatMap((paper) => paper.topics);
  const emerging: Array<{ label: string; change: number }> = [];
  const declining: Array<{ label: string; change: number }> = [];
  return {
    topTopics: frequencyTable(topicItems, 12),
    keywordClusters: frequencyTable(papers.flatMap((paper) => tokenize(`${paper.title} ${paper.abstract}`).slice(0, 12)), 12),
    byYear: Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index).map((year) => {
      const yearPapers = papers.filter((paper) => paper.year === year);
      return { year, count: yearPapers.length, topTopics: frequencyTable(yearPapers.flatMap((paper) => paper.topics), 5) };
    }),
    emerging,
    declining
  };
}

function buildMethodProfile(papers: ProfilePaper[], startYear: number, endYear: number) {
  const methodCounts = frequencyTable(papers.flatMap((paper) => paper.methods), 10);
  return {
    methodCounts,
    byYear: Array.from({ length: endYear - startYear + 1 }, (_, index) => startYear + index).map((year) => {
      const yearPapers = papers.filter((paper) => paper.year === year);
      return { year, count: yearPapers.length, methods: frequencyTable(yearPapers.flatMap((paper) => paper.methods), 5) };
    }),
    methodDiversityScore: Math.min(100, methodCounts.length * 12),
    experimentFriendlinessScore: methodShareScore(methodCounts, ["survey experiment", "field/quasi experiment"]),
    computationalMomentumScore: methodShareScore(methodCounts, ["computational/text analysis"])
  };
}

function buildTrendSummary(topicProfile: ReturnType<typeof buildTopicProfile>, methodProfile: ReturnType<typeof buildMethodProfile>) {
  return {
    interpretation: [
      "This browser fallback provides descriptive trends from OpenAlex titles, abstracts, topics, and method keywords.",
      "Treat these as discovery signals rather than proof of editorial preference."
    ],
    dominantTopics: topicProfile.topTopics.slice(0, 5).map((topic) => topic.label),
    emergingTopics: topicProfile.emerging.slice(0, 5).map((topic) => topic.label),
    dominantMethods: methodProfile.methodCounts.slice(0, 5).map((method) => method.label)
  };
}

function buildJournalReport(source: OpenAlexSource, calendar: ReturnType<typeof buildPublicationCalendar>, coverage: ReturnType<typeof buildCoverage>, startYear: number, endYear: number) {
  const activeMonths = calendar.months.filter((month) => month.count > 0);
  return [
    "JOURNAL INTELLIGENCE REPORT",
    "",
    `Journal: ${source.display_name || "Unknown journal"}`,
    `Publisher: ${source.host_organization_name || "Unknown publisher"}`,
    `Window: ${startYear}-${endYear}`,
    `Source: OpenAlex public metadata browser fallback`,
    "",
    "Coverage:",
    `- Papers listed: ${coverage.publicationCountTotal}`,
    `- With abstracts: ${coverage.publicationWithAbstract}`,
    `- With OA/full-text signal: ${coverage.publicationWithFullText}`,
    `- Excluded non-article records: ${coverage.issueContainerRecords}`,
    "",
    "Month-by-month publication list:",
    ...activeMonths.flatMap((month) => [
      "",
      `${month.month} (${month.count} articles)`,
      ...month.papers.map((paper, index) => `  ${index + 1}. ${paper.title} | ${paper.articleTypeLabel}; ${paper.date || "date n/a"}; methods: ${paper.methodSummary}; DOI: ${paper.doi || "n/a"}`)
    ])
  ].join("\n");
}

function inferMethodsFromText(text: string) {
  const normalized = text.toLowerCase();
  const methods = Object.entries(METHOD_RULES)
    .filter(([, terms]) => terms.some((term) => normalized.includes(term)))
    .map(([method]) => method);
  return [...new Set(methods)].slice(0, 5);
}

function summarizeMethods(methods: string[]) {
  return methods.length ? methods.slice(0, 3).join(", ") : "not detected";
}

function affiliationGeography(papers: ProfilePaper[]) {
  const counts = new Map<string, number>();
  for (const paper of papers) {
    for (const country of paper.countries) counts.set(country, (counts.get(country) || 0) + 1);
  }
  const total = Math.max([...counts.values()].reduce((sum, count) => sum + count, 0), 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([country, count]) => ({ country, count, share: Math.round((count / total) * 100) }));
}

function methodShareScore(methodCounts: Array<{ label: string; count: number }>, targets: string[]) {
  const total = Math.max(methodCounts.reduce((sum, method) => sum + method.count, 0), 1);
  const targetCount = methodCounts.filter((method) => targets.includes(method.label)).reduce((sum, method) => sum + method.count, 0);
  return Math.round((targetCount / total) * 100);
}

function abstractFromInvertedIndex(index?: Record<string, number[]> | null) {
  if (!index) return "";
  const words: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) words.push([position, word]);
  }
  return words
    .sort((a, b) => a[0] - b[0])
    .map(([, word]) => word)
    .join(" ");
}

function normalizeDoi(doi?: string | null) {
  if (!doi) return null;
  return doi.replace(/^https?:\/\/doi.org\//i, "");
}

function normalizeTitle(value: string) {
  return value.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
}

function tokenize(text: unknown) {
  return String(text || "")
    .toLowerCase()
    .replace(/<[^>]*>/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((term) => term.length > 2 && !STOPWORDS.has(term));
}

function frequencyTable(items: string[], limit = 12) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const cleaned = item.trim();
    if (!cleaned) continue;
    counts.set(cleaned, (counts.get(cleaned) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([label, count]) => ({ label, count }));
}
