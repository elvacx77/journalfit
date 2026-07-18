import { NextResponse } from "next/server";
import {
  OpenAlexSource,
  OpenAlexWork,
  abstractFromInvertedIndex,
  affiliationGeography,
  classifyMethodPatternFromText,
  fetchClarivateJournalIndex,
  fetchJournalWorksByYearWindow,
  frequencyTable,
  resolveJournalSources,
  tokenize
} from "@/lib/scholarly";

type JournalProfileInput = {
  journalName: string;
  startYear?: number;
  endYear?: number;
  includeYtd?: boolean;
};

type JournalSuggestion = {
  name: string;
  publisher: string;
  issnL: string | null;
  issn: string[];
  worksCount: number | null;
};

type PublicEnrichment = {
  abstract?: string;
  abstractSource?: string;
  date?: string | null;
  hasFullText?: boolean;
  fullTextUrl?: string;
  fullTextSource?: string;
  sources: string[];
  citationCount?: number;
};

type CountValidation = {
  recommendedPublicationCount: number;
  recommendedCountLabel: string;
  recommendedCountSource: string;
  countConfidence: "high" | "medium" | "low";
  notes: string[];
  sources: Array<{
    name: string;
    status: "matched" | "mismatch" | "available" | "unavailable";
    count: number | null;
    matchedDoiCount?: number;
    note: string;
  }>;
};

type OfficialPublicationList = {
  provider: string;
  status: "authoritative" | "unavailable";
  note: string;
  articles: OfficialArticle[];
};

type OfficialArticle = {
  id: string;
  title: string;
  doi: string | null;
  date: string | null;
  year: number | null;
  abstract?: string;
  articleTypeLabel: string | null;
  url: string | null;
  issueLabel: string | null;
  sourceProvider: string;
};

type ProfilePaper = {
  id: string;
  title: string;
  openAlexType: string | null;
  articleType:
    | "researchArticle"
    | "reviewArticle"
    | "essayCommentary"
    | "issueInformation"
    | "issueRecord"
    | "correction"
    | "bookReview"
    | "supplementalMaterial"
    | "other";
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
  fullTextUrl: string | null;
  fullTextSource: string | null;
  evidencePool: "fullTextOrOa" | "abstractOnly" | "titleOnly";
  topics: string[];
  concepts: string[];
  methods: string[];
  methodSummary: string;
  countries: string[];
  metadataSources: string[];
  publicationListSource: string;
  officialUrl: string | null;
  issueLabel: string | null;
};

const DEFAULT_PUBLIC_MAILTO = "journalfit@example.com";
const JOURNAL_QUERY_STOPWORDS = new Set(["journal", "of", "the", "and", "for", "in", "on", "a", "an", "international"]);
const COMMON_JOURNAL_TERMS = [
  "psychology",
  "sociology",
  "social",
  "issues",
  "research",
  "science",
  "sciences",
  "education",
  "medicine",
  "public",
  "health",
  "development",
  "behavior",
  "behaviour",
  "management",
  "communication",
  "personality",
  "clinical",
  "experimental",
  "applied",
  "political",
  "economic",
  "economics"
];
const KNOWN_JOURNAL_ALIASES: Record<string, JournalSuggestion[]> = {
  josi: [
    {
      name: "Journal of Social Issues",
      publisher: "Wiley",
      issnL: "0022-4537",
      issn: ["0022-4537", "1540-4560"],
      worksCount: null
    }
  ]
};

export async function POST(request: Request) {
  try {
    const input = normalizeInput((await request.json()) as JournalProfileInput);
    const sources = await resolveJournalSources(input.journalName);
    if (!sources.length) {
      const suggestionSources = await findSuggestionSources(input.journalName, []);
      return NextResponse.json(
        {
          error: "Journal not found.",
          message: "We could not find a journal with that title. Please check the spelling or search with the journal's full official title or ISSN.",
          suggestions: sourceSuggestions(suggestionSources, input.journalName)
        },
        { status: 404 }
      );
    }

    const selectedSource = pickSource(input.journalName, sources);
    if (!selectedSource) {
      const suggestionSources = await findSuggestionSources(input.journalName, sources);
      return NextResponse.json(
        {
          error: "Journal not found.",
          message: "We could not verify this as an exact journal title or ISSN, so no profile was generated.",
          suggestions: sourceSuggestions(suggestionSources, input.journalName)
        },
        { status: 404 }
      );
    }

    if (!selectedSource.id) {
      return NextResponse.json({ error: "The matching OpenAlex source did not include a source id." }, { status: 422 });
    }

    const completeWorks = await fetchJournalWorksByYearWindow(selectedSource.id, input.startYear, input.endYear);
    const officialCandidate = await fetchOfficialPublicationList(selectedSource, input.startYear, input.endYear);
    const officialComplete = officialListLooksComplete(officialCandidate, completeWorks)
      ? officialCandidate
      : unavailableOfficialList(
          officialCandidate.articles.length
            ? `${officialCandidate.provider} returned ${officialCandidate.articles.length} article record(s), which appears partial against the database count for this window. Falling back to OpenAlex/Crossref-validated records rather than undercounting.`
            : officialCandidate.note
        );
    const currentYear = new Date().getFullYear();
    const ytdWorks =
      input.includeYtd && input.endYear < currentYear
        ? await fetchJournalWorksByYearWindow(selectedSource.id, currentYear, currentYear)
        : [];
    const officialYtdCandidate =
      input.includeYtd && input.endYear < currentYear
        ? await fetchOfficialPublicationList(selectedSource, currentYear, currentYear)
        : unavailableOfficialList("Current-year official publisher lookup was not requested.");
    const officialYtd = officialListLooksComplete(officialYtdCandidate, ytdWorks)
      ? officialYtdCandidate
      : unavailableOfficialList(
          officialYtdCandidate.articles.length
            ? `${officialYtdCandidate.provider} returned ${officialYtdCandidate.articles.length} current-year record(s), which appears partial. Falling back to OpenAlex/Crossref-validated records for YTD.`
            : officialYtdCandidate.note
        );

    const completePapers = officialComplete.articles.length
      ? await enrichOfficialArticles(officialComplete.articles, completeWorks)
      : await enrichWorks(completeWorks);
    const ytdPapers = officialYtd.articles.length ? await enrichOfficialArticles(officialYtd.articles, ytdWorks) : await enrichWorks(ytdWorks);
    const profilePapers = [...completePapers, ...ytdPapers];
    const preferencePapers = completePapers.filter((paper) => paper.includedInPreferenceProfile);
    const countValidation = await validatePublicationCount(selectedSource, completePapers, input.startYear, input.endYear, officialComplete);
    const coverage = buildCoverage(profilePapers, countValidation);
    const topicProfile = buildTopicProfile(preferencePapers, input.startYear, input.endYear);
    const methodProfile = buildMethodProfile(preferencePapers, input.startYear, input.endYear);
    const geography = affiliationGeography([...completeWorks, ...ytdWorks]);
    const trend = buildTrendSummary(topicProfile, methodProfile);
    const journalIndex = await fetchClarivateJournalIndex(selectedSource, input.endYear);
    const calendarEndYear = ytdPapers.length ? currentYear : input.endYear;
    const publicationCalendar = buildPublicationCalendar(profilePapers.filter((paper) => paper.includedInPublicationCount), input.startYear, calendarEndYear);
    const report = buildJournalReport({
      source: selectedSource,
      input,
      completePapers,
      ytdPapers,
      coverage,
      topicProfile,
      methodProfile,
      geography,
      trend,
      officialComplete
    });

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      source: officialComplete.articles.length ? `${officialComplete.provider} official list + public DOI enrichers` : "OpenAlex + public DOI enrichers",
      publicationListAuthority: {
        provider: officialComplete.provider,
        status: officialComplete.status,
        note: officialComplete.note
      },
      selectedJournal: {
        id: selectedSource.id,
        name: selectedSource.display_name,
        publisher: selectedSource.host_organization_name || "Unknown publisher",
        homepageUrl: selectedSource.homepage_url || null,
        issnL: selectedSource.issn_l || null,
        issn: selectedSource.issn || [],
        openAccess: Boolean(selectedSource.is_oa),
        inDoaj: Boolean(selectedSource.is_in_doaj),
        worksCount: selectedSource.works_count || null
      },
      journalIndex,
      alternatives: sources
        .filter((source) => source.id !== selectedSource.id)
        .slice(0, 4)
        .map((source) => ({
          id: source.id,
          name: source.display_name,
          publisher: source.host_organization_name || "Unknown publisher",
          worksCount: source.works_count || null
        })),
      years: {
        start: input.startYear,
        end: input.endYear,
        currentYtd: input.includeYtd ? currentYear : null
      },
      connectorStatus: connectorStatus(),
      totals: {
        completeWindowPapers: completePapers.length,
        completeWindowPreferencePapers: preferencePapers.length,
        excludedNonArticleRecords: completePapers.length - preferencePapers.length,
        ytdPapers: ytdPapers.length,
        allProfiledPapers: profilePapers.length
      },
      coverage,
      topicProfile,
      methodProfile,
      publicationCalendar,
      geography,
      trend,
      evidencePools: {
        fullTextOrOa: profilePapers.filter((paper) => paper.evidencePool === "fullTextOrOa").slice(0, 25),
        abstractOnly: profilePapers.filter((paper) => paper.evidencePool === "abstractOnly").slice(0, 25),
        titleOnly: profilePapers.filter((paper) => paper.evidencePool === "titleOnly").slice(0, 25)
      },
      papers: profilePapers
        .filter((paper) => paper.includedInPublicationCount)
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
        .slice(0, 80),
      report
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown journal profile error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function normalizeInput(input: JournalProfileInput) {
  const currentYear = new Date().getFullYear();
  const endYear = clampYear(input.endYear || currentYear - 1, 1990, currentYear);
  const startYear = clampYear(input.startYear || endYear - 4, 1990, endYear);
  return {
    journalName: input.journalName?.trim() || "Journal of Social Issues",
    startYear,
    endYear,
    includeYtd: input.includeYtd !== false
  };
}

function clampYear(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function pickSource(query: string, sources: OpenAlexSource[]) {
  const normalized = normalizeJournalTitle(query);
  const normalizedIssn = normalizeIssn(query);
  return (
    sources.find((source) => normalizeJournalTitle(source.display_name || "") === normalized) ||
    sources.find((source) => normalizeJournalTitle(removeLeadingArticle(source.display_name || "")) === removeLeadingArticle(normalized)) ||
    sources.find((source) => Boolean(normalizedIssn) && [source.issn_l, ...(source.issn || [])].some((issn) => normalizeIssn(issn) === normalizedIssn)) ||
    null
  );
}

async function findSuggestionSources(query: string, seedSources: OpenAlexSource[]) {
  const sources = [...seedSources];
  for (const suggestionQuery of suggestionQueries(query)) {
    try {
      sources.push(...(await resolveJournalSources(suggestionQuery)));
    } catch {
      // Suggestions should never block the user-facing error message.
    }
  }

  return uniqueSources(sources)
    .sort((a, b) => journalTitleScore(query, b) - journalTitleScore(query, a) || (b.works_count || 0) - (a.works_count || 0))
    .slice(0, 8);
}

function suggestionQueries(query: string) {
  const normalized = normalizeJournalTitle(query);
  const tokens = normalized.split(" ").filter((token) => token && !JOURNAL_QUERY_STOPWORDS.has(token));
  const correctedTokens = tokens.map((token) => correctLikelyJournalToken(token));
  const queries = [
    normalized,
    correctedTokens.join(" "),
    ["journal", ...correctedTokens].join(" "),
    correctedTokens.slice(0, 3).join(" "),
    correctedTokens[0] || ""
  ];
  return [...new Set(queries.map((item) => item.trim()).filter((item) => item.length >= 3))].slice(0, 5);
}

function correctLikelyJournalToken(token: string) {
  const best = COMMON_JOURNAL_TERMS.map((term) => ({ term, distance: levenshtein(token, term) })).sort((a, b) => a.distance - b.distance)[0];
  if (!best) return token;
  const threshold = token.length <= 6 ? 4 : 3;
  return best.distance <= threshold ? best.term : token;
}

function sourceSuggestions(sources: OpenAlexSource[], query = ""): JournalSuggestion[] {
  const aliasSuggestions = KNOWN_JOURNAL_ALIASES[normalizeJournalTitle(query)] || [];
  const sourceItems = sources.slice(0, 5).map((source) => ({
    name: source.display_name || "Untitled journal",
    publisher: source.host_organization_name || "Unknown publisher",
    issnL: source.issn_l || null,
    issn: source.issn || [],
    worksCount: source.works_count || null
  }));
  return uniqueByJournal([...aliasSuggestions, ...sourceItems]).slice(0, 5);
}

function normalizeJournalTitle(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeIssn(value?: string | null) {
  const normalized = String(value || "").toUpperCase().replace(/[^0-9X]/g, "");
  return normalized.length === 8 ? normalized : "";
}

function removeLeadingArticle(value: string) {
  return value.replace(/^(the|a|an)\s+/, "");
}

function uniqueByJournal(items: JournalSuggestion[]) {
  const seen = new Set<string>();
  const uniqueItems: JournalSuggestion[] = [];
  for (const item of items) {
    const key = normalizeJournalTitle(item.name);
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueItems.push(item);
  }
  return uniqueItems;
}

function uniqueSources(sources: OpenAlexSource[]) {
  const seen = new Set<string>();
  const uniqueItems: OpenAlexSource[] = [];
  for (const source of sources) {
    const key = source.id || normalizeJournalTitle(source.display_name || "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueItems.push(source);
  }
  return uniqueItems;
}

function journalTitleScore(query: string, source: OpenAlexSource) {
  const title = normalizeJournalTitle(source.display_name || "");
  const correctedFullPhrase = normalizeJournalTitle(query)
    .split(" ")
    .map((token) => correctLikelyJournalToken(token))
    .join(" ");
  const titleWithoutArticle = removeLeadingArticle(title);
  const queryTokens = normalizeJournalTitle(query)
    .split(" ")
    .filter((token) => token && !JOURNAL_QUERY_STOPWORDS.has(token));
  const correctedQueryTokens = queryTokens.map((token) => correctLikelyJournalToken(token));
  const titleTokens = normalizeJournalTitle(source.display_name || "")
    .split(" ")
    .filter((token) => token && !JOURNAL_QUERY_STOPWORDS.has(token));
  if (!correctedQueryTokens.length || !titleTokens.length) return 0;

  let score = 0;
  if (title === correctedFullPhrase || titleWithoutArticle === correctedFullPhrase) score += 30;
  if (title.includes(correctedFullPhrase) || titleWithoutArticle.includes(correctedFullPhrase)) score += 12;
  for (const queryToken of correctedQueryTokens) {
    const bestDistance = Math.min(...titleTokens.map((titleToken) => levenshtein(queryToken, titleToken)));
    const bestSimilarity = 1 - bestDistance / Math.max(queryToken.length, ...titleTokens.map((titleToken) => titleToken.length), 1);
    if (titleTokens.includes(queryToken)) score += 4;
    else if (bestSimilarity >= 0.72) score += 2.5;
  }
  const correctedPhrase = correctedQueryTokens.join(" ");
  if (title.includes(correctedPhrase)) score += 6;
  if (title.startsWith(correctedPhrase)) score += 2;
  return score;
}

function levenshtein(a: string, b: string) {
  const matrix = Array.from({ length: a.length + 1 }, (_, row) => Array.from({ length: b.length + 1 }, (_, col) => (row === 0 ? col : col === 0 ? row : 0)));
  for (let row = 1; row <= a.length; row += 1) {
    for (let col = 1; col <= b.length; col += 1) {
      const cost = a[row - 1] === b[col - 1] ? 0 : 1;
      matrix[row][col] = Math.min(matrix[row - 1][col] + 1, matrix[row][col - 1] + 1, matrix[row - 1][col - 1] + cost);
    }
  }
  return matrix[a.length][b.length];
}

async function fetchOfficialPublicationList(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  const adapters: Array<() => Promise<OfficialPublicationList>> = [
    () => fetchWileyOfficialArticles(source, startYear, endYear),
    () => fetchAtyponFeedArticles(source, startYear, endYear),
    () => fetchSageOfficialArticles(source, startYear, endYear),
    () => fetchMdpiOfficialArticles(source, startYear, endYear),
    () => fetchFrontiersOfficialArticles(source, startYear, endYear),
    () => fetchPlosOfficialArticles(source, startYear, endYear),
    () => fetchSpringerNatureArticles(source, startYear, endYear),
    () => fetchElsevierArticles(source, startYear, endYear),
    () => fetchGenericHomepageFeeds(source, startYear, endYear)
  ];
  const notes: string[] = [];
  for (const adapter of adapters) {
    const result = await adapter();
    if (result.articles.length) return result;
    if (result.note) notes.push(`${result.provider}: ${result.note}`);
  }
  return unavailableOfficialList(
    notes.length
      ? `No supported complete official publisher list was retrieved. ${notes.slice(0, 5).join(" ")}`
      : "No supported official publisher list was retrieved. The app fell back to OpenAlex records and public DOI enrichment."
  );
}

function unavailableOfficialList(note: string): OfficialPublicationList {
  return {
    provider: "Official publisher website",
    status: "unavailable",
    note,
    articles: []
  };
}

function officialListLooksComplete(officialList: OfficialPublicationList, works: OpenAlexWork[]) {
  if (!officialList.articles.length) return false;
  const databasePublicationEstimate = works.filter((work) => {
    const type = classifyArticleType(work.display_name || "", normalizeDoi(work.doi), work.type || null, "");
    return type.includedInPublicationCount;
  }).length;
  if (!databasePublicationEstimate) return true;
  return officialList.articles.length >= Math.max(3, Math.round(databasePublicationEstimate * 0.8));
}

async function fetchWileyOfficialArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  const keys = wileySeriesKeys(source);
  if (!keys.length) {
    return unavailableOfficialList("Wiley lookup skipped because no ISSN/eISSN was available.");
  }

  const articleMap = new Map<string, OfficialArticle>();
  const notes: string[] = [];
  for (const key of keys) {
    const rssArticles = await fetchWileyRssArticles(key, startYear, endYear);
    for (const article of rssArticles) {
      articleMap.set(article.doi || article.url || article.title, article);
    }
    if (articleMap.size) break;

    const issueLinks = await fetchWileyIssueLinks(key, startYear, endYear);
    for (const link of issueLinks) {
      const html = await fetchOfficialHtml(link);
      if (!html) continue;
      for (const article of parseWileyArticles(html, link, startYear, endYear)) {
        articleMap.set(article.doi || article.url || article.title, article);
      }
    }
    if (articleMap.size) break;

    const searchArticles = await fetchWileySearchArticles(key, startYear, endYear);
    for (const article of searchArticles) {
      articleMap.set(article.doi || article.url || article.title, article);
    }
    if (articleMap.size) break;
    notes.push(`No Wiley issue/search records found for series key ${key}.`);
  }

  const articles = [...articleMap.values()]
    .filter((article) => article.year && article.year >= startYear && article.year <= endYear)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.title.localeCompare(b.title));

  if (!articles.length) {
    return {
      provider: "Wiley Online Library official pages",
      status: "unavailable",
      note: notes.join(" ") || "Wiley pages did not return parseable article records for this journal and year window.",
      articles: []
    };
  }

  return {
    provider: articles.some((article) => article.sourceProvider.includes("RSS"))
      ? "Wiley Online Library official RSS/eTOC"
      : "Wiley Online Library official pages",
    status: "authoritative",
    note: "Article count and monthly list are based on Wiley official eTOC/page records; DOI databases are used only to enrich citations, OA links, topics, and affiliations.",
    articles
  };
}

function wileySeriesKeys(source: OpenAlexSource) {
  return unique([source.issn_l, ...(source.issn || [])])
    .map((issn) => issn.replace(/[^0-9Xx]/g, ""))
    .filter(Boolean);
}

async function fetchWileyIssueLinks(seriesKey: string, startYear: number, endYear: number) {
  const hosts = ["https://onlinelibrary.wiley.com", "https://spssi.onlinelibrary.wiley.com"];
  const links = new Set<string>();
  for (const host of hosts) {
    for (const path of [`/loi/${seriesKey}`, `/journal/${seriesKey}`]) {
      const html = await fetchOfficialHtml(`${host}${path}`);
      if (!html) continue;
      const pattern = new RegExp(`href=["']([^"']*/toc/${seriesKey}/(\\d{4})/[^"']+)["']`, "gi");
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(html))) {
        const year = Number(match[2]);
        if (year >= startYear && year <= endYear) {
          links.add(new URL(match[1].replace(/&amp;/g, "&"), host).toString());
        }
      }
    }
    if (links.size) break;
  }
  return [...links];
}

async function fetchWileySearchArticles(seriesKey: string, startYear: number, endYear: number) {
  const hosts = ["https://onlinelibrary.wiley.com", "https://spssi.onlinelibrary.wiley.com"];
  const articles = new Map<string, OfficialArticle>();
  for (const host of hosts) {
    for (let page = 0; page < 8; page += 1) {
      const url =
        `${host}/action/doSearch?SeriesKey=${seriesKey}&AfterYear=${startYear - 1}&BeforeYear=${endYear + 1}` +
        `&startPage=${page}&pageSize=100&sortBy=Earliest`;
      const html = await fetchOfficialHtml(url);
      if (!html) break;
      const parsed = parseWileyArticles(html, url, startYear, endYear);
      for (const article of parsed) articles.set(article.doi || article.url || article.title, article);
      if (!parsed.length) break;
    }
    if (articles.size) break;
  }
  return [...articles.values()];
}

async function fetchWileyRssArticles(seriesKey: string, startYear: number, endYear: number) {
  const hosts = ["https://onlinelibrary.wiley.com", "https://spssi.onlinelibrary.wiley.com"];
  for (const host of hosts) {
    const xml = await fetchOfficialHtml(`${host}/action/showFeed?jc=${seriesKey}&type=etoc&feed=rss`);
    if (!xml || /Feed Not Available/i.test(xml)) continue;
    const articles = parseWileyRssArticles(xml, startYear, endYear);
    if (articles.length) return articles;
  }
  return [];
}

async function fetchAtyponFeedArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  const hosts = atyponHostsForSource(source);
  const keys = unique([...wileySeriesKeys(source), ...journalCodesFromHomepage(source.homepage_url)]);
  const articles = new Map<string, OfficialArticle>();
  for (const host of hosts) {
    for (const key of keys) {
      for (const feed of [
        `${host}/action/showFeed?jc=${encodeURIComponent(key)}&type=etoc&feed=rss`,
        `${host}/action/showFeed?jc=${encodeURIComponent(key)}&type=etoc&feed=atom`
      ]) {
        const parsed = await fetchFeedArticles(feed, `${hostLabel(host)} official eTOC feed`, startYear, endYear);
        for (const article of parsed) articles.set(article.doi || article.url || article.title, article);
        if (articles.size) break;
      }
      if (articles.size) break;
    }
    if (articles.size) break;
  }
  if (!articles.size) {
    return unavailableOfficialList("Atypon-style eTOC feed lookup returned no parseable records.");
  }
  return officialListFromArticles(`${[...articles.values()][0].sourceProvider}`, [...articles.values()]);
}

function atyponHostsForSource(source: OpenAlexSource) {
  const publisher = `${source.host_organization_name || ""} ${source.homepage_url || ""}`.toLowerCase();
  const hosts = new Set<string>();
  if (publisher.includes("taylor") || publisher.includes("tandfonline")) hosts.add("https://www.tandfonline.com");
  if (publisher.includes("wiley") || publisher.includes("onlinelibrary.wiley")) hosts.add("https://onlinelibrary.wiley.com");
  if (publisher.includes("liebert")) hosts.add("https://www.liebertpub.com");
  if (source.homepage_url) {
    try {
      const url = new URL(source.homepage_url);
      if (/tandfonline|liebertpub|onlinelibrary\.wiley/i.test(url.hostname)) hosts.add(url.origin);
    } catch {
      // Ignore malformed homepage metadata.
    }
  }
  return [...hosts];
}

async function fetchSageOfficialArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  if (!publisherMatches(source, ["sage", "journals.sagepub"])) {
    return unavailableOfficialList("SAGE adapter skipped because publisher/homepage does not look like SAGE.");
  }
  const codes = journalCodesFromHomepage(source.homepage_url);
  const articles = new Map<string, OfficialArticle>();
  for (const code of codes) {
    for (const feed of [
      `https://journals.sagepub.com/rss/${encodeURIComponent(code)}`,
      `https://journals.sagepub.com/action/showFeed?jc=${encodeURIComponent(code)}&type=etoc&feed=rss`
    ]) {
      const parsed = await fetchFeedArticles(feed, "SAGE Journals official feed", startYear, endYear);
      for (const article of parsed) articles.set(article.doi || article.url || article.title, article);
      if (articles.size) break;
    }
    if (articles.size) break;
  }
  return articles.size ? officialListFromArticles("SAGE Journals official feed", [...articles.values()]) : unavailableOfficialList("SAGE official feed lookup returned no parseable records.");
}

async function fetchMdpiOfficialArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  if (!publisherMatches(source, ["mdpi", "mdpi.com"])) {
    return unavailableOfficialList("MDPI adapter skipped because publisher/homepage does not look like MDPI.");
  }
  const slugs = mdpiSlugs(source);
  const articles = new Map<string, OfficialArticle>();
  for (const slug of slugs) {
    for (const feed of [`https://www.mdpi.com/rss/journal/${slug}`, `https://www.mdpi.com/journal/${slug}/rss`]) {
      const parsed = await fetchFeedArticles(feed, "MDPI official journal feed", startYear, endYear);
      for (const article of parsed) articles.set(article.doi || article.url || article.title, article);
      if (articles.size) break;
    }
    if (articles.size) break;
  }
  return articles.size ? officialListFromArticles("MDPI official journal feed", [...articles.values()]) : unavailableOfficialList("MDPI official feed lookup returned no parseable records.");
}

function mdpiSlugs(source: OpenAlexSource) {
  const slugs = new Set<string>();
  if (source.homepage_url) {
    try {
      const path = new URL(source.homepage_url).pathname;
      const match = path.match(/\/journal\/([^/?#]+)/i);
      if (match?.[1]) slugs.add(match[1]);
    } catch {
      // Ignore malformed homepage metadata.
    }
  }
  if (source.display_name) slugs.add(source.display_name.toLowerCase().replace(/^the\s+/, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
  return [...slugs].filter(Boolean);
}

async function fetchFrontiersOfficialArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  if (!publisherMatches(source, ["frontiers", "frontiersin.org"])) {
    return unavailableOfficialList("Frontiers adapter skipped because publisher/homepage does not look like Frontiers.");
  }
  const slugs = frontiersSlugs(source);
  const articles = new Map<string, OfficialArticle>();
  for (const slug of slugs) {
    for (const feed of [
      `https://www.frontiersin.org/journals/${slug}/rss`,
      `https://www.frontiersin.org/journals/${slug}/articles/rss`
    ]) {
      const parsed = await fetchFeedArticles(feed, "Frontiers official journal feed", startYear, endYear);
      for (const article of parsed) articles.set(article.doi || article.url || article.title, article);
      if (articles.size) break;
    }
    if (articles.size) break;
  }
  return articles.size ? officialListFromArticles("Frontiers official journal feed", [...articles.values()]) : unavailableOfficialList("Frontiers official feed lookup returned no parseable records.");
}

function frontiersSlugs(source: OpenAlexSource) {
  const slugs = new Set<string>();
  if (source.homepage_url) {
    try {
      const match = new URL(source.homepage_url).pathname.match(/\/journals\/([^/?#]+)/i);
      if (match?.[1]) slugs.add(match[1]);
    } catch {
      // Ignore malformed homepage metadata.
    }
  }
  if (source.display_name) slugs.add(source.display_name.toLowerCase().replace(/^frontiers in\s+/, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
  return [...slugs].filter(Boolean);
}

async function fetchPlosOfficialArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  if (!publisherMatches(source, ["plos", "public library of science"])) {
    return unavailableOfficialList("PLOS adapter skipped because publisher/homepage does not look like PLOS.");
  }
  const journalName = source.display_name || "";
  if (!journalName) return unavailableOfficialList("PLOS adapter skipped because journal title is unavailable.");
  const articles = new Map<string, OfficialArticle>();
  for (let start = 0; start < 1000; start += 100) {
    const query = `journal:"${journalName}" AND publication_date:[${startYear}-01-01T00:00:00Z TO ${endYear}-12-31T23:59:59Z]`;
    const url =
      `https://api.plos.org/search?q=${encodeURIComponent(query)}` +
      "&fl=id,title,publication_date,journal,article_type,abstract&rows=100&sort=publication_date%20desc" +
      `&start=${start}`;
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        next: { revalidate: 60 * 60 * 24 * 7 },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) break;
      const data = (await response.json()) as {
        response?: {
          docs?: Array<{ id?: string; title?: string; publication_date?: string; article_type?: string; abstract?: string[] | string }>;
        };
      };
      const docs = data.response?.docs || [];
      for (const doc of docs) {
        const doi = normalizeDoi(doc.id);
        const date = doc.publication_date?.slice(0, 10) || null;
        const year = date ? Number(date.slice(0, 4)) : null;
        const title = cleanText(doc.title || "");
        if (!title || !year || year < startYear || year > endYear) continue;
        articles.set(doi || title, {
          id: `plos:${doi || title}`,
          title,
          doi,
          date,
          year,
          abstract: Array.isArray(doc.abstract) ? cleanText(doc.abstract.join(" ")) : cleanText(doc.abstract || ""),
          articleTypeLabel: cleanText(doc.article_type || "") || null,
          url: doi ? `https://doi.org/${doi}` : null,
          issueLabel: null,
          sourceProvider: "PLOS official Search API"
        });
      }
      if (docs.length < 100) break;
    } catch {
      break;
    }
  }
  return articles.size ? officialListFromArticles("PLOS official Search API", [...articles.values()]) : unavailableOfficialList("PLOS API lookup returned no parseable records.");
}

async function fetchSpringerNatureArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  const apiKey = process.env.SPRINGER_API_KEY;
  if (!apiKey) return unavailableOfficialList("Springer Nature metadata API skipped because SPRINGER_API_KEY is not configured.");
  if (!publisherMatches(source, ["springer", "nature", "biomed central", "bmc"])) {
    return unavailableOfficialList("Springer adapter skipped because publisher/homepage does not look like Springer Nature.");
  }
  const issn = source.issn_l || source.issn?.[0];
  if (!issn) return unavailableOfficialList("Springer adapter skipped because no ISSN is available.");
  const articles = new Map<string, OfficialArticle>();
  for (let page = 1; page <= 20; page += 1) {
    const start = (page - 1) * 100 + 1;
    const url = `https://api.springernature.com/metadata/json?q=issn:${encodeURIComponent(issn)} date:${startYear}-${endYear}&p=100&s=${start}&api_key=${encodeURIComponent(apiKey)}`;
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        next: { revalidate: 60 * 60 * 24 * 7 },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) break;
      const data = (await response.json()) as {
        records?: Array<{
          doi?: string;
          title?: string;
          publicationDate?: string;
          onlineDate?: string;
          contentType?: string;
          abstract?: string;
          url?: Array<{ value?: string }>;
          volume?: string;
          number?: string;
        }>;
      };
      const records = data.records || [];
      for (const record of records) {
        const doi = normalizeDoi(record.doi);
        const date = (record.onlineDate || record.publicationDate || "").slice(0, 10) || null;
        const year = date ? Number(date.slice(0, 4)) : null;
        const title = cleanText(record.title || "");
        if (!title || !year || year < startYear || year > endYear) continue;
        articles.set(doi || title, {
          id: `springer:${doi || title}`,
          title,
          doi,
          date,
          year,
          abstract: cleanText(record.abstract || ""),
          articleTypeLabel: record.contentType || null,
          url: record.url?.find((item) => item.value)?.value || (doi ? `https://doi.org/${doi}` : null),
          issueLabel: record.volume || record.number ? `Volume ${record.volume || "n/a"}, Issue ${record.number || "n/a"}` : null,
          sourceProvider: "Springer Nature official Metadata API"
        });
      }
      if (records.length < 100) break;
    } catch {
      break;
    }
  }
  return articles.size ? officialListFromArticles("Springer Nature official Metadata API", [...articles.values()]) : unavailableOfficialList("Springer Nature API returned no parseable records.");
}

async function fetchElsevierArticles(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  const apiKey = process.env.ELSEVIER_API_KEY;
  if (!apiKey) return unavailableOfficialList("Elsevier API skipped because ELSEVIER_API_KEY is not configured.");
  if (!publisherMatches(source, ["elsevier", "sciencedirect"])) {
    return unavailableOfficialList("Elsevier adapter skipped because publisher/homepage does not look like Elsevier.");
  }
  const issn = source.issn_l || source.issn?.[0];
  if (!issn) return unavailableOfficialList("Elsevier adapter skipped because no ISSN is available.");
  const articles = new Map<string, OfficialArticle>();
  for (let year = startYear; year <= endYear; year += 1) {
    for (let start = 0; start < 1000; start += 25) {
      const query = `ISSN(${issn.replace(/-/g, "")}) AND PUBYEAR = ${year}`;
      const url =
        `https://api.elsevier.com/content/search/scopus?query=${encodeURIComponent(query)}` +
        `&start=${start}&count=25&apiKey=${encodeURIComponent(apiKey)}&field=dc:title,prism:doi,prism:coverDate,prism:publicationName,subtypeDescription,prism:volume,prism:issueIdentifier,prism:url`;
      try {
        const response = await fetch(url, {
          headers: { Accept: "application/json", "X-ELS-APIKey": apiKey },
          next: { revalidate: 60 * 60 * 24 * 7 },
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) break;
        const data = (await response.json()) as {
          "search-results"?: {
            entry?: Array<Record<string, string>>;
          };
        };
        const entries = data["search-results"]?.entry || [];
        for (const entry of entries) {
          const doi = normalizeDoi(entry["prism:doi"]);
          const date = entry["prism:coverDate"] || null;
          const recordYear = date ? Number(date.slice(0, 4)) : year;
          const title = cleanText(entry["dc:title"] || "");
          if (!title || !recordYear || recordYear < startYear || recordYear > endYear) continue;
          articles.set(doi || title, {
            id: `elsevier:${doi || title}`,
            title,
            doi,
            date,
            year: recordYear,
            articleTypeLabel: entry.subtypeDescription || null,
            url: entry["prism:url"] || (doi ? `https://doi.org/${doi}` : null),
            issueLabel: entry["prism:volume"] || entry["prism:issueIdentifier"] ? `Volume ${entry["prism:volume"] || "n/a"}, Issue ${entry["prism:issueIdentifier"] || "n/a"}` : null,
            sourceProvider: "Elsevier Scopus API"
          });
        }
        if (entries.length < 25) break;
      } catch {
        break;
      }
    }
  }
  return articles.size ? officialListFromArticles("Elsevier Scopus API", [...articles.values()]) : unavailableOfficialList("Elsevier API returned no parseable records.");
}

async function fetchGenericHomepageFeeds(source: OpenAlexSource, startYear: number, endYear: number): Promise<OfficialPublicationList> {
  if (!source.homepage_url) return unavailableOfficialList("Generic feed discovery skipped because no homepage URL is available.");
  const feedUrls = await discoverFeedUrls(source.homepage_url);
  const articles = new Map<string, OfficialArticle>();
  for (const feed of feedUrls.slice(0, 8)) {
    const parsed = await fetchFeedArticles(feed, `${hostLabel(feed)} discovered official feed`, startYear, endYear);
    for (const article of parsed) articles.set(article.doi || article.url || article.title, article);
    if (articles.size) break;
  }
  return articles.size
    ? officialListFromArticles(`${[...articles.values()][0].sourceProvider}`, [...articles.values()])
    : unavailableOfficialList("Generic homepage RSS/Atom discovery returned no parseable records.");
}

async function discoverFeedUrls(homepageUrl: string) {
  const urls = new Set<string>();
  try {
    const homepage = new URL(homepageUrl);
    const html = await fetchOfficialHtml(homepage.toString());
    const linkPattern = /<link\b[^>]*>/gi;
    const hrefPattern = /\bhref=["']([^"']+)["']/i;
    const typePattern = /\btype=["']([^"']+)["']/i;
    let match: RegExpExecArray | null;
    while ((match = linkPattern.exec(html))) {
      const tag = match[0];
      const type = tag.match(typePattern)?.[1] || "";
      const href = tag.match(hrefPattern)?.[1];
      if (href && /rss|atom|xml/i.test(type)) urls.add(new URL(href.replace(/&amp;/g, "&"), homepage).toString());
    }
    for (const path of ["/feed", "/rss", "/rss.xml", "/atom.xml"]) {
      urls.add(new URL(path, homepage).toString());
    }
  } catch {
    // Ignore malformed homepage metadata.
  }
  return [...urls];
}

async function fetchOfficialHtml(url: string) {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "JournalFit/0.1 research-metadata-audit"
      },
      next: { revalidate: 60 * 60 * 24 * 7 },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return "";
    return await response.text();
  } catch {
    return "";
  }
}

function parseWileyArticles(html: string, pageUrl: string, startYear: number, endYear: number): OfficialArticle[] {
  const host = new URL(pageUrl).origin;
  const issueMatch = pageUrl.match(/\/toc\/[^/]+\/(\d{4})\/([^/?#]+)\/([^/?#]+)/);
  const issueLabel = issueMatch ? `Volume ${issueMatch[2]}, Issue ${issueMatch[3]}` : null;
  const articles = new Map<string, OfficialArticle>();
  const doiPattern = /href=["'][^"']*\/doi\/(?:abs|full|epdf|pdf)?\/?(10\.\d{4,9}\/[^"'?#<\s]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = doiPattern.exec(html))) {
    const doi = normalizeDoi(decodeHtml(match[1]));
    if (!doi) continue;
    const linkStart = Math.max(0, match.index - 2600);
    const linkEnd = Math.min(html.length, match.index + 3600);
    const surrounding = html.slice(linkStart, linkEnd);
    const rawTitle = cleanText(match[2]);
    const title = bestWileyTitle(rawTitle, surrounding, doi);
    if (!title || isNavigationText(title)) continue;
    const date = extractWileyDate(surrounding);
    const year = date ? Number(date.slice(0, 4)) : yearFromWileyBlock(surrounding);
    if (!year || year < startYear || year > endYear) continue;
    const articleTypeLabel = extractWileyArticleType(surrounding);
    const href = extractWileyDoiHref(surrounding, doi);
    articles.set(doi, {
      id: `wiley:${doi}`,
      title,
      doi,
      date,
      year,
      articleTypeLabel,
      url: href ? new URL(href, host).toString() : `https://doi.org/${doi}`,
      issueLabel: extractWileyIssueLabel(surrounding) || issueLabel,
      sourceProvider: "Wiley Online Library official pages"
    });
  }
  return [...articles.values()];
}

function parseWileyRssArticles(xml: string, startYear: number, endYear: number): OfficialArticle[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const articles = new Map<string, OfficialArticle>();
  for (const item of items) {
    const doi = normalizeDoi(extractXmlTag(item, "prism:doi") || extractXmlTag(item, "dc:identifier") || extractXmlTag(item, "guid"));
    const title = cleanText(extractXmlTag(item, "dc:title") || extractXmlTag(item, "title"));
    if (!title || !doi) continue;
    const date = dateFromRss(extractXmlTag(item, "dc:date") || extractXmlTag(item, "pubDate"));
    const year = date ? Number(date.slice(0, 4)) : null;
    if (!year || year < startYear || year > endYear) continue;
    const volume = extractXmlTag(item, "prism:volume");
    const issue = extractXmlTag(item, "prism:number");
    const articleTypeLabel = cleanText(extractXmlTag(item, "prism:section") || extractXmlTag(item, "category")) || null;
    articles.set(doi, {
      id: `wiley-rss:${doi}`,
      title,
      doi,
      date,
      year,
      abstract: cleanOfficialAbstract(extractXmlTag(item, "dc:description") || extractXmlTag(item, "content:encoded")),
      articleTypeLabel,
      url: cleanText(extractXmlTag(item, "prism:url") || extractXmlTag(item, "link")) || `https://doi.org/${doi}`,
      issueLabel: volume && issue ? `Volume ${volume}, Issue ${issue}` : null,
      sourceProvider: "Wiley Online Library official RSS/eTOC"
    });
  }
  return [...articles.values()].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.title.localeCompare(b.title));
}

async function fetchFeedArticles(feedUrl: string, provider: string, startYear: number, endYear: number) {
  const xml = await fetchOfficialHtml(feedUrl);
  if (!xml || /Feed Not Available|Just a moment|Enable JavaScript and cookies/i.test(xml)) return [];
  return parseGenericFeedArticles(xml, provider, startYear, endYear);
}

function parseGenericFeedArticles(xml: string, provider: string, startYear: number, endYear: number): OfficialArticle[] {
  const blocks = [...(xml.match(/<item\b[\s\S]*?<\/item>/gi) || []), ...(xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [])];
  const articles = new Map<string, OfficialArticle>();
  for (const block of blocks) {
    const title = cleanText(
      extractXmlTag(block, "dc:title") ||
        extractXmlTag(block, "atom:title") ||
        extractXmlTag(block, "title")
    );
    if (!title || isNavigationText(title)) continue;
    const doi = normalizeDoi(
      extractXmlTag(block, "prism:doi") ||
        extractXmlTag(block, "dc:identifier") ||
        extractXmlTag(block, "guid") ||
        doiFromText(block)
    );
    const rawDate =
      extractXmlTag(block, "dc:date") ||
      extractXmlTag(block, "prism:publicationDate") ||
      extractXmlTag(block, "pubDate") ||
      extractXmlTag(block, "published") ||
      extractXmlTag(block, "updated");
    const date = dateFromRss(rawDate);
    const year = date ? Number(date.slice(0, 4)) : null;
    if (!year || year < startYear || year > endYear) continue;
    const volume = extractXmlTag(block, "prism:volume");
    const issue = extractXmlTag(block, "prism:number") || extractXmlTag(block, "prism:issueIdentifier");
    const link = cleanText(extractXmlTag(block, "prism:url") || extractXmlTag(block, "link")) || linkFromXmlBlock(block);
    articles.set(doi || link || title, {
      id: `${provider.toLowerCase().replace(/[^a-z0-9]+/g, "-")}:${doi || link || title}`,
      title,
      doi,
      date,
      year,
      abstract: cleanOfficialAbstract(
        extractXmlTag(block, "dc:description") ||
          extractXmlTag(block, "description") ||
          extractXmlTag(block, "summary") ||
          extractXmlTag(block, "content:encoded")
      ),
      articleTypeLabel: cleanText(extractXmlTag(block, "prism:section") || extractXmlTag(block, "category")) || null,
      url: link || (doi ? `https://doi.org/${doi}` : null),
      issueLabel: volume || issue ? `Volume ${volume || "n/a"}, Issue ${issue || "n/a"}` : null,
      sourceProvider: provider
    });
  }
  return [...articles.values()].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.title.localeCompare(b.title));
}

function doiFromText(text: string) {
  return text.match(/10\.\d{4,9}\/[^\s"'<>]+/i)?.[0]?.replace(/[).,;]+$/, "") || "";
}

function linkFromXmlBlock(block: string) {
  const href = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i)?.[1] || "";
  if (href) return decodeHtml(href);
  const link = extractXmlTag(block, "link");
  return cleanText(link);
}

function officialListFromArticles(provider: string, articles: OfficialArticle[]): OfficialPublicationList {
  const sorted = articles
    .filter((article) => article.title && article.year)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.title.localeCompare(b.title));
  return {
    provider,
    status: "authoritative",
    note: `Article count and monthly list are based on ${provider}; DOI databases are used only to enrich citations, OA links, topics, and affiliations.`,
    articles: sorted
  };
}

function publisherMatches(source: OpenAlexSource, keywords: string[]) {
  const text = `${source.host_organization_name || ""} ${source.homepage_url || ""} ${source.display_name || ""}`.toLowerCase();
  return keywords.some((keyword) => text.includes(keyword.toLowerCase()));
}

function journalCodesFromHomepage(homepageUrl?: string | null) {
  if (!homepageUrl) return [];
  const codes = new Set<string>();
  try {
    const url = new URL(homepageUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    const last = parts.at(-1);
    if (last) codes.add(last);
    const homeIndex = parts.findIndex((part) => part.toLowerCase() === "home");
    if (homeIndex >= 0 && parts[homeIndex + 1]) codes.add(parts[homeIndex + 1]);
    const journalIndex = parts.findIndex((part) => part.toLowerCase() === "journal" || part.toLowerCase() === "journals");
    if (journalIndex >= 0 && parts[journalIndex + 1]) codes.add(parts[journalIndex + 1]);
  } catch {
    // Ignore malformed homepage metadata.
  }
  return [...codes].map((code) => code.replace(/[^A-Za-z0-9_-]/g, "")).filter(Boolean);
}

function hostLabel(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function extractXmlTag(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? decodeHtml(match[1]).replace(/<!\[CDATA\[|\]\]>/g, "").trim() : "";
}

function dateFromRss(raw: string) {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  const parsed = Date.parse(cleaned);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

function cleanOfficialAbstract(raw: string) {
  return cleanText(raw).replace(/^(abstract|summary)\s*/i, "").trim();
}

function bestWileyTitle(rawTitle: string, htmlBlock: string, doi: string) {
  if (rawTitle && !isNavigationText(rawTitle)) return rawTitle;
  const escaped = doi.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const anchors = [...htmlBlock.matchAll(new RegExp(`<a[^>]+href=["'][^"']*${escaped}[^"']*["'][^>]*>([\\s\\S]*?)<\\/a>`, "gi"))]
    .map((match) => cleanText(match[1]))
    .filter((value) => value && !isNavigationText(value))
    .sort((a, b) => b.length - a.length);
  return anchors[0] || "";
}

function extractWileyDoiHref(htmlBlock: string, doi: string) {
  const escaped = doi.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return htmlBlock.match(new RegExp(`href=["']([^"']*${escaped}[^"']*)["']`, "i"))?.[1]?.replace(/&amp;/g, "&") || null;
}

function extractWileyDate(htmlBlock: string) {
  const raw =
    htmlBlock.match(/First published:\s*(?:<[^>]+>\s*)*([^<\n]+)/i)?.[1] ||
    htmlBlock.match(/Published:\s*(?:<[^>]+>\s*)*([^<\n]+)/i)?.[1] ||
    "";
  if (!raw) return null;
  const parsed = Date.parse(cleanText(raw));
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

function yearFromWileyBlock(htmlBlock: string) {
  const year = htmlBlock.match(/\/toc\/[^/]+\/(\d{4})\//)?.[1] || htmlBlock.match(/\b(20\d{2}|19\d{2})\b/)?.[1];
  return year ? Number(year) : null;
}

function extractWileyArticleType(htmlBlock: string) {
  const cleaned = cleanText(htmlBlock.slice(0, 1600));
  const labels = [
    "Original Article",
    "Invited Article",
    "Review Article",
    "Systematic Review",
    "Issue Information",
    "Editorial",
    "Commentary",
    "Book Review",
    "Correction",
    "Supporting Information",
    "Supplemental Material"
  ];
  return labels.find((label) => new RegExp(`\\b${label}\\b`, "i").test(cleaned)) || null;
}

function extractWileyIssueLabel(htmlBlock: string) {
  const volume = cleanText(htmlBlock.match(/Volume\s+\d+/i)?.[0] || "");
  const issue = cleanText(htmlBlock.match(/Issue\s+\d+/i)?.[0] || "");
  return volume && issue ? `${volume}, ${issue}` : null;
}

function cleanText(value: string) {
  return decodeHtml(value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function decodeHtml(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function isNavigationText(value: string) {
  return /^(abstract|full text|pdf|epdf|references|cited by|view article|download|supporting information)$/i.test(value.trim());
}

async function enrichWorks(works: OpenAlexWork[]): Promise<ProfilePaper[]> {
  const chunks: OpenAlexWork[][] = [];
  for (let index = 0; index < works.length; index += 8) chunks.push(works.slice(index, index + 8));
  const papers: ProfilePaper[] = [];
  for (const chunk of chunks) {
    const enriched = await Promise.all(chunk.map((work) => enrichWork(work)));
    papers.push(...enriched);
  }
  return papers;
}

async function enrichOfficialArticles(articles: OfficialArticle[], openAlexWorks: OpenAlexWork[]): Promise<ProfilePaper[]> {
  const worksByDoi = new Map(openAlexWorks.map((work) => [normalizeDoi(work.doi), work]).filter(([doi]) => Boolean(doi)) as Array<[string, OpenAlexWork]>);
  const chunks: OfficialArticle[][] = [];
  for (let index = 0; index < articles.length; index += 8) chunks.push(articles.slice(index, index + 8));
  const papers: ProfilePaper[] = [];
  for (const chunk of chunks) {
    const enriched = await Promise.all(
      chunk.map(async (article) => {
        const matchedWork = article.doi ? worksByDoi.get(article.doi) : undefined;
        if (matchedWork) {
          const paper = await enrichWork(matchedWork);
          const abstract = article.abstract || paper.abstract;
          const type = classifyArticleType(article.title, article.doi, matchedWork.type || null, abstract, article.articleTypeLabel);
          const methods = inferPublicationMethods(article.title, abstract);
          const evidencePool: ProfilePaper["evidencePool"] = paper.hasFullText ? "fullTextOrOa" : abstract ? "abstractOnly" : "titleOnly";
          return {
            ...paper,
            id: article.id,
            title: article.title || paper.title,
            ...type,
            year: article.year || paper.year,
            date: article.date || paper.date,
            doi: article.doi || paper.doi,
            abstract,
            abstractSource: article.abstract ? article.sourceProvider : paper.abstractSource,
            hasAbstract: Boolean(abstract),
            evidencePool,
            methods,
            methodSummary: summarizeMethods(methods, article.title, abstract),
            metadataSources: unique([article.sourceProvider, ...paper.metadataSources]),
            publicationListSource: article.sourceProvider,
            officialUrl: article.url,
            issueLabel: article.issueLabel
          };
        }
        return enrichOfficialArticleWithoutOpenAlex(article);
      })
    );
    papers.push(...enriched);
  }
  return papers.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.title.localeCompare(b.title));
}

async function enrichOfficialArticleWithoutOpenAlex(article: OfficialArticle): Promise<ProfilePaper> {
  const enrichments = article.doi ? await Promise.all([fetchCrossref(article.doi), fetchSemanticScholar(article.doi), fetchUnpaywall(article.doi)]) : [];
  const merged = mergeEnrichments(enrichments);
  const abstract = article.abstract || merged.abstract || "";
  const methods = inferPublicationMethods(article.title, abstract);
  const articleType = classifyArticleType(article.title, article.doi, null, abstract, article.articleTypeLabel);
  return {
    id: article.id,
    title: article.title,
    openAlexType: null,
    ...articleType,
    year: article.year,
    date: article.date,
    doi: article.doi,
    citedBy: merged.citationCount ?? 0,
    abstract,
    abstractSource: article.abstract ? article.sourceProvider : merged.abstractSource || null,
    hasAbstract: Boolean(abstract),
    hasFullText: Boolean(merged.hasFullText),
    fullTextUrl: merged.fullTextUrl || null,
    fullTextSource: merged.fullTextSource || null,
    evidencePool: merged.hasFullText ? "fullTextOrOa" : abstract ? "abstractOnly" : "titleOnly",
    topics: [],
    concepts: [],
    methods,
    methodSummary: summarizeMethods(methods, article.title, abstract),
    countries: [],
    metadataSources: unique([article.sourceProvider, ...merged.sources]),
    publicationListSource: article.sourceProvider,
    officialUrl: article.url,
    issueLabel: article.issueLabel
  };
}

async function enrichWork(work: OpenAlexWork): Promise<ProfilePaper> {
  const doi = normalizeDoi(work.doi);
  const title = cleanText(work.display_name || "Untitled OpenAlex work");
  const openAlexAbstract = abstractFromInvertedIndex(work.abstract_inverted_index);
  const openAlexFullText = bestOpenAlexFullText(work);
  const enrichments = doi ? await Promise.all([fetchCrossref(doi), fetchSemanticScholar(doi), fetchUnpaywall(doi)]) : [];
  const merged = mergeEnrichments(enrichments);
  const abstract = openAlexAbstract || merged.abstract || "";
  const hasFullText = Boolean(openAlexFullText.url || merged.hasFullText);
  const fullTextUrl = openAlexFullText.url || merged.fullTextUrl || null;
  const fullTextSource = openAlexFullText.source || merged.fullTextSource || null;
  const textForClassification = `${title} ${abstract}`;
  const articleType = classifyArticleType(title, doi, work.type || null, abstract);
  const methods = inferPublicationMethods(title, abstract);
  const countries = new Set<string>();
  for (const authorship of work.authorships || []) {
    for (const country of authorship.countries || []) countries.add(country);
    for (const institution of authorship.institutions || []) {
      if (institution.country_code) countries.add(institution.country_code);
    }
  }

  return {
    id: work.id,
    title,
    openAlexType: work.type || null,
    ...articleType,
    year: work.publication_year || null,
    date: merged.date || work.publication_date || null,
    doi,
    citedBy: merged.citationCount ?? work.cited_by_count ?? 0,
    abstract,
    abstractSource: openAlexAbstract ? "OpenAlex" : merged.abstractSource || null,
    hasAbstract: Boolean(abstract),
    hasFullText,
    fullTextUrl,
    fullTextSource,
    evidencePool: hasFullText ? "fullTextOrOa" : abstract ? "abstractOnly" : "titleOnly",
    topics: (work.topics || []).map((topic) => topic.display_name || "").filter(Boolean).slice(0, 6),
    concepts: (work.concepts || []).map((concept) => concept.display_name || "").filter(Boolean).slice(0, 6),
    methods,
    methodSummary: summarizeMethods(methods, title, abstract),
    countries: [...countries],
    metadataSources: ["OpenAlex", ...merged.sources],
    publicationListSource: "OpenAlex works",
    officialUrl: null,
    issueLabel: null
  };
}

function classifyArticleType(title: string, doi: string | null, openAlexType: string | null, abstract: string, officialLabel?: string | null) {
  const normalizedTitle = title.trim().toLowerCase();
  const normalizedDoi = (doi || "").toLowerCase();
  const normalizedLabel = (officialLabel || "").toLowerCase();
  const normalizedText = `${normalizedTitle} ${abstract.toLowerCase()}`;

  if (/\b(supplemental|supplementary|supporting information|appendix|additional material)\b/.test(`${normalizedTitle} ${normalizedLabel}`)) {
    return articleTypeResult("supplementalMaterial", "Supplemental material", false, false, "Supplemental/supporting material, not a standalone journal article.");
  }
  if (!normalizedTitle || normalizedTitle === "untitled openalex work" || /\.v\d+(\.|$)/i.test(normalizedDoi) || /josi\.v\d+/i.test(normalizedDoi)) {
    return articleTypeResult("issueRecord", "Issue/volume record", false, false, "Likely issue or volume container rather than an article.");
  }
  if (normalizedTitle === "issue information" || normalizedTitle.includes("issue information") || normalizedLabel.includes("issue information")) {
    return articleTypeResult("issueInformation", "Issue information", true, false, "Front matter/issue information, not a substantive article.");
  }
  if (/\b(correction|erratum|retraction|corrigendum)\b/.test(normalizedTitle)) {
    return articleTypeResult("correction", "Correction/retraction", true, false, "Correction, erratum, or retraction record.");
  }
  if (/\bbook review\b/.test(normalizedTitle) || openAlexType === "book-review") {
    return articleTypeResult("bookReview", "Book review", true, false, "Book review excluded from journal-preference profiling.");
  }
  if (/\b(systematic review|scoping review|meta-analysis|meta analysis|review)\b/.test(normalizedText) || normalizedLabel.includes("review") || openAlexType === "review") {
    return articleTypeResult("reviewArticle", "Review article", true, true, null);
  }
  if (/\b(editorial|commentary|comment|introduction|response|perspective|essay|reflection|reflections)\b/.test(normalizedTitle) || /\b(editorial|commentary|essay)\b/.test(normalizedLabel)) {
    return articleTypeResult("essayCommentary", "Essay/commentary", true, true, null);
  }
  if (normalizedLabel.includes("invited article")) {
    return articleTypeResult("essayCommentary", "Invited article", true, true, null);
  }
  if (normalizedLabel.includes("original article") || normalizedLabel.includes("research article")) {
    return articleTypeResult("researchArticle", normalizedLabel.includes("original") ? "Original article" : "Research article", true, true, null);
  }
  if (openAlexType && openAlexType !== "article") {
    return articleTypeResult("other", `Other (${openAlexType})`, true, true, null);
  }
  return articleTypeResult("researchArticle", "Research article", true, true, null);
}

function articleTypeResult(
  articleType: ProfilePaper["articleType"],
  articleTypeLabel: string,
  includedInPublicationCount: boolean,
  includedInPreferenceProfile: boolean,
  exclusionReason: string | null
) {
  return { articleType, articleTypeLabel, includedInPublicationCount, includedInPreferenceProfile, exclusionReason };
}

function normalizeDoi(doi?: string | null) {
  if (!doi) return null;
  return doi.replace(/^https?:\/\/doi\.org\//i, "").trim().toLowerCase() || null;
}

function bestOpenAlexFullText(work: OpenAlexWork) {
  const oaLocation = (work.locations || []).find((location) => location.is_oa && (location.pdf_url || location.landing_page_url));
  if (oaLocation?.pdf_url) return { url: oaLocation.pdf_url, source: "OpenAlex OA PDF" };
  if (work.open_access?.oa_url) return { url: work.open_access.oa_url, source: "OpenAlex OA location" };
  if (oaLocation?.landing_page_url) return { url: oaLocation.landing_page_url, source: "OpenAlex OA landing page" };
  return { url: null, source: null };
}

async function fetchCrossref(doi: string): Promise<PublicEnrichment> {
  try {
    const response = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      headers: { Accept: "application/json" },
      next: { revalidate: 60 * 60 * 24 * 14 },
      signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) return { sources: [] };
    const data = (await response.json()) as {
      message?: {
        abstract?: string;
        link?: Array<{ URL?: string; "content-type"?: string }>;
        published?: { "date-parts"?: number[][] };
        issued?: { "date-parts"?: number[][] };
        published_online?: { "date-parts"?: number[][] };
        published_print?: { "date-parts"?: number[][] };
      };
    };
    const pdf = data.message?.link?.find((link) => link["content-type"]?.includes("pdf") && link.URL);
    return {
      abstract: cleanAbstract(data.message?.abstract),
      abstractSource: data.message?.abstract ? "Crossref" : undefined,
      date: data.message ? dateFromCrossref(data.message) : null,
      hasFullText: Boolean(pdf?.URL),
      fullTextUrl: pdf?.URL,
      fullTextSource: pdf?.URL ? "Crossref link" : undefined,
      sources: ["Crossref"]
    };
  } catch {
    return { sources: [] };
  }
}

async function fetchSemanticScholar(doi: string): Promise<PublicEnrichment> {
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (process.env.SEMANTIC_SCHOLAR_API_KEY) headers["x-api-key"] = process.env.SEMANTIC_SCHOLAR_API_KEY;
    const response = await fetch(
      `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=abstract,citationCount,openAccessPdf,tldr`,
      {
        headers,
        next: { revalidate: 60 * 60 * 24 * 14 },
        signal: AbortSignal.timeout(6000)
      }
    );
    if (!response.ok) return { sources: [] };
    const data = (await response.json()) as {
      abstract?: string;
      citationCount?: number;
      openAccessPdf?: { url?: string | null };
      tldr?: { text?: string | null };
    };
    const abstract = data.abstract || data.tldr?.text || "";
    return {
      abstract,
      abstractSource: abstract ? "Semantic Scholar" : undefined,
      citationCount: data.citationCount,
      hasFullText: Boolean(data.openAccessPdf?.url),
      fullTextUrl: data.openAccessPdf?.url || undefined,
      fullTextSource: data.openAccessPdf?.url ? "Semantic Scholar OA PDF" : undefined,
      sources: ["Semantic Scholar"]
    };
  } catch {
    return { sources: [] };
  }
}

async function fetchUnpaywall(doi: string): Promise<PublicEnrichment> {
  try {
    const response = await fetch(`https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${DEFAULT_PUBLIC_MAILTO}`, {
      headers: { Accept: "application/json" },
      next: { revalidate: 60 * 60 * 24 * 14 },
      signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) return { sources: [] };
    const data = (await response.json()) as {
      is_oa?: boolean;
      best_oa_location?: { url_for_pdf?: string | null; url?: string | null };
    };
    const url = data.best_oa_location?.url_for_pdf || data.best_oa_location?.url || undefined;
    return {
      hasFullText: Boolean(data.is_oa && url),
      fullTextUrl: data.is_oa ? url : undefined,
      fullTextSource: data.is_oa && url ? "Unpaywall OA location" : undefined,
      sources: ["Unpaywall"]
    };
  } catch {
    return { sources: [] };
  }
}

function mergeEnrichments(enrichments: PublicEnrichment[]) {
  const sources = new Set<string>();
  for (const enrichment of enrichments) {
    for (const source of enrichment.sources) sources.add(source);
  }
  const abstractSource = enrichments.find((item) => item.abstract)?.abstractSource;
  const fullText = enrichments.find((item) => item.hasFullText && item.fullTextUrl);
  return {
    abstract: enrichments.find((item) => item.abstract)?.abstract,
    abstractSource,
    hasFullText: Boolean(fullText),
    fullTextUrl: fullText?.fullTextUrl,
    fullTextSource: fullText?.fullTextSource,
    date: enrichments.find((item) => item.date)?.date,
    citationCount: enrichments.find((item) => typeof item.citationCount === "number")?.citationCount,
    sources: [...sources]
  };
}

function cleanAbstract(value?: string) {
  return value?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

async function validatePublicationCount(
  source: OpenAlexSource,
  completePapers: ProfilePaper[],
  startYear: number,
  endYear: number,
  officialList?: OfficialPublicationList
): Promise<CountValidation> {
  const primaryPublicationCount = completePapers.filter((paper) => paper.includedInPublicationCount).length;
  const preferenceCount = completePapers.filter((paper) => paper.includedInPreferenceProfile).length;
  const primaryDois = new Set(completePapers.map((paper) => paper.doi).filter(Boolean));
  const hasOfficialList = Boolean(officialList?.articles.length);
  const base: CountValidation = {
    recommendedPublicationCount: primaryPublicationCount,
    recommendedCountLabel: "publisher article records",
    recommendedCountSource: hasOfficialList ? officialList?.provider || "Official publisher website" : "OpenAlex-cleaned",
    countConfidence: hasOfficialList ? "high" : "medium",
    notes: hasOfficialList
      ? [
          officialList?.note || "Recommended count uses official publisher website records.",
          "Publisher-visible front matter such as Issue Information is retained in publisher article records but excluded from preference profiling.",
          "Supplemental/supporting material and issue containers are removed from the citable article count."
        ]
      : [
          "Recommended count removes issue/volume container records from OpenAlex.",
          "Publisher-visible front matter such as Issue Information is retained in publisher article records but excluded from preference profiling.",
          "Count is metadata-cleaned from public sources; publisher table-of-contents validation is needed for highest certainty."
        ],
    sources: [
      {
        name: hasOfficialList ? officialList?.provider || "Official publisher website" : "OpenAlex cleaned",
        status: "available",
        count: primaryPublicationCount,
        note: `${preferenceCount} records are used for preference profiling after removing front matter, supplements, and corrections.`
      }
    ]
  };

  const issn = source.issn_l || source.issn?.[0];
  if (!issn) {
    return {
      ...base,
      countConfidence: "low",
      notes: [...base.notes, "Crossref validation was skipped because no ISSN was available."]
    };
  }

  const crossref = await fetchCrossrefJournalWindow(issn, startYear, endYear);
  if (!crossref.available) {
    return {
      ...base,
      sources: [
        ...base.sources,
        {
          name: "Crossref ISSN/date validation",
          status: "unavailable",
          count: null,
          note: crossref.note
        }
      ],
      notes: [...base.notes, crossref.note]
    };
  }

  const crossrefPublicationCount = crossref.items.filter((item) => item.includedInPublicationCount).length;
  const matchedDoiCount = crossref.items.filter((item) => item.doi && primaryDois.has(item.doi)).length;
  const difference = Math.abs(crossrefPublicationCount - primaryPublicationCount);
  const status = difference <= Math.max(1, Math.round(primaryPublicationCount * 0.03)) ? "matched" : "mismatch";
  const countConfidence = hasOfficialList ? "high" : status === "matched" ? "high" : "medium";
  return {
    ...base,
    recommendedCountSource: hasOfficialList
      ? `${officialList?.provider || "Official publisher website"}${status === "matched" ? " + Crossref-checked" : ""}`
      : status === "matched"
        ? "OpenAlex-cleaned + Crossref-validated"
        : "OpenAlex-cleaned, Crossref mismatch",
    countConfidence,
    sources: [
      ...base.sources,
      {
        name: "Crossref ISSN/date validation",
        status,
        count: crossrefPublicationCount,
        matchedDoiCount,
        note:
          status === "matched"
            ? `Crossref count matched within tolerance; ${matchedDoiCount} DOI(s) overlap with OpenAlex records.`
            : `Crossref returned ${crossrefPublicationCount} publication-count records versus ${primaryPublicationCount} primary-list records; ${matchedDoiCount} DOI(s) overlap.`
      }
    ],
    notes: [
      ...base.notes,
      status === "matched"
        ? "Crossref ISSN/date validation agrees with the primary publication count within tolerance."
        : hasOfficialList
          ? "Crossref differs from the official publisher list; the official list remains the displayed count authority."
          : "Crossref ISSN/date validation disagrees with cleaned OpenAlex; inspect publisher table of contents before citing the count."
    ]
  };
}

type CrossrefWindowItem = {
  doi: string | null;
  title: string;
  date: string | null;
  type: string | null;
  includedInPublicationCount: boolean;
};

async function fetchCrossrefJournalWindow(issn: string, startYear: number, endYear: number): Promise<{ available: true; items: CrossrefWindowItem[] } | { available: false; note: string }> {
  const rows = 1000;
  let cursor = "*";
  const items: CrossrefWindowItem[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < 20; page += 1) {
    try {
      const url =
        `https://api.crossref.org/journals/${encodeURIComponent(issn)}/works?filter=from-pub-date:${startYear}-01-01,until-pub-date:${endYear}-12-31` +
        `&rows=${rows}&cursor=${encodeURIComponent(cursor)}`;
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        next: { revalidate: 60 * 60 * 24 * 7 },
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) return { available: false, note: `Crossref validation failed with status ${response.status}.` };
      const data = (await response.json()) as {
        message?: {
          items?: Array<{ DOI?: string; title?: string[]; type?: string; published?: { "date-parts"?: number[][] }; issued?: { "date-parts"?: number[][] }; published_online?: { "date-parts"?: number[][] }; published_print?: { "date-parts"?: number[][] } }>;
          "next-cursor"?: string;
        };
      };
      const pageItems = data.message?.items || [];
      for (const item of pageItems) {
        const doi = normalizeDoi(item.DOI);
        const key = doi || `${item.title?.[0] || "untitled"}-${dateFromCrossref(item) || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const title = item.title?.[0] || "Untitled Crossref work";
        const articleType = classifyArticleType(title, doi, item.type || null, "");
        items.push({
          doi,
          title,
          date: dateFromCrossref(item),
          type: item.type || null,
          includedInPublicationCount: articleType.includedInPublicationCount
        });
      }
      const nextCursor = data.message?.["next-cursor"];
      if (!nextCursor || nextCursor === cursor || pageItems.length < rows) break;
      cursor = nextCursor;
    } catch {
      return { available: false, note: "Crossref validation failed or timed out." };
    }
  }
  return { available: true, items };
}

function dateFromCrossref(item: {
  published?: { "date-parts"?: number[][] };
  issued?: { "date-parts"?: number[][] };
  published_online?: { "date-parts"?: number[][] };
  published_print?: { "date-parts"?: number[][] };
}) {
  const parts =
    item.published?.["date-parts"]?.[0] ||
    item.published_online?.["date-parts"]?.[0] ||
    item.published_print?.["date-parts"]?.[0] ||
    item.issued?.["date-parts"]?.[0];
  if (!parts?.[0]) return null;
  const [year, month = 1, day = 1] = parts;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function buildCoverage(papers: ProfilePaper[], countValidation: CountValidation) {
  const total = papers.length;
  const publicationCountPapers = papers.filter((paper) => paper.includedInPublicationCount);
  const preferencePapers = papers.filter((paper) => paper.includedInPreferenceProfile);
  const withAbstract = papers.filter((paper) => paper.hasAbstract).length;
  const withFullText = papers.filter((paper) => paper.hasFullText).length;
  const publicationWithAbstract = publicationCountPapers.filter((paper) => paper.hasAbstract).length;
  const publicationWithFullText = publicationCountPapers.filter((paper) => paper.hasFullText).length;
  const publicationTitleOnly = publicationCountPapers.filter((paper) => paper.evidencePool === "titleOnly").length;
  const titleOnly = papers.filter((paper) => paper.evidencePool === "titleOnly").length;
  const sourceCounts = frequencyTable(papers.flatMap((paper) => paper.metadataSources), 12);
  return {
    total,
    recommendedPublicationCount: countValidation.recommendedPublicationCount,
    recommendedCountLabel: countValidation.recommendedCountLabel,
    recommendedCountSource: countValidation.recommendedCountSource,
    countConfidence: countValidation.countConfidence,
    countAuditNotes: countValidation.notes,
    countValidationSources: countValidation.sources,
    publicationCountTotal: publicationCountPapers.length,
    publicationWithAbstract,
    publicationWithFullText,
    publicationTitleOnly,
    issueContainerRecords: total - publicationCountPapers.length,
    preferenceProfileTotal: preferencePapers.length,
    excludedFromPreferenceProfile: total - preferencePapers.length,
    preferenceWithAbstract: preferencePapers.filter((paper) => paper.hasAbstract).length,
    preferenceWithFullText: preferencePapers.filter((paper) => paper.hasFullText).length,
    withTitleOnly: titleOnly,
    withAbstract,
    withFullText,
    missingAbstract: total - withAbstract,
    missingFullText: total - withFullText,
    abstractOnly: papers.filter((paper) => paper.evidencePool === "abstractOnly").length,
    fullTextOrOa: withFullText,
    sourceBreakdown: sourceCounts,
    articleTypeBreakdown: frequencyTable(papers.map((paper) => paper.articleTypeLabel), 10),
    excludedRecords: papers
      .filter((paper) => !paper.includedInPreferenceProfile)
      .map((paper) => ({
        title: paper.title,
        date: paper.date,
        doi: paper.doi,
        type: paper.articleTypeLabel,
        reason: paper.exclusionReason
      }))
  };
}

function buildTopicProfile(papers: ProfilePaper[], startYear: number, endYear: number) {
  const topTopics = frequencyTable(papers.flatMap((paper) => paper.topics.length ? paper.topics : paper.concepts), 14);
  const keywordClusters = frequencyTable(
    papers.flatMap((paper) => tokenize(`${paper.title} ${paper.abstract}`)).filter((term) => term.length > 4),
    14
  );
  const byYear = range(startYear, endYear).map((year) => {
    const yearPapers = papers.filter((paper) => paper.year === year);
    return {
      year,
      count: yearPapers.length,
      topTopics: frequencyTable(yearPapers.flatMap((paper) => paper.topics.length ? paper.topics : paper.concepts), 6)
    };
  });
  const midpoint = Math.floor((startYear + endYear) / 2);
  const early = papers.filter((paper) => paper.year && paper.year <= midpoint);
  const late = papers.filter((paper) => paper.year && paper.year > midpoint);
  const earlyTopicShare = shareMap(early.flatMap((paper) => paper.topics.length ? paper.topics : paper.concepts));
  const lateTopicShare = shareMap(late.flatMap((paper) => paper.topics.length ? paper.topics : paper.concepts));
  const deltas = [...new Set([...earlyTopicShare.keys(), ...lateTopicShare.keys()])]
    .map((topic) => ({ label: topic, change: Math.round(((lateTopicShare.get(topic) || 0) - (earlyTopicShare.get(topic) || 0)) * 100) }))
    .filter((item) => item.label)
    .sort((a, b) => b.change - a.change);
  return {
    topTopics,
    keywordClusters,
    byYear,
    emerging: deltas.filter((item) => item.change > 0).slice(0, 8),
    declining: deltas.filter((item) => item.change < 0).slice(-8).reverse()
  };
}

function buildMethodProfile(papers: ProfilePaper[], startYear: number, endYear: number) {
  const methodCounts = frequencyTable(papers.flatMap((paper) => paper.methods), 12);
  const byYear = range(startYear, endYear).map((year) => {
    const yearPapers = papers.filter((paper) => paper.year === year);
    return {
      year,
      count: yearPapers.length,
      methods: frequencyTable(yearPapers.flatMap((paper) => paper.methods), 10)
    };
  });
  const allText = papers.map((paper) => `${paper.title} ${paper.abstract}`).join(" ");
  const pattern = classifyMethodPatternFromText(allText);
  const totalSignals = Math.max(Object.values(pattern).reduce((sum, value) => sum + value, 0), 1);
  const methodDiversityScore = Math.round((Object.values(pattern).filter((value) => value > 0).length / Object.keys(pattern).length) * 100);
  const experimentFriendlinessScore = Math.min(100, Math.round((((pattern["survey experiment"] || 0) + (pattern["field experiment"] || 0) * 1.25) / totalSignals) * 300));
  const computationalMomentumScore = trendScore(papers, "computational", startYear, endYear);
  return {
    methodCounts,
    byYear,
    methodDiversityScore,
    experimentFriendlinessScore,
    computationalMomentumScore
  };
}

function trendScore(papers: ProfilePaper[], method: string, startYear: number, endYear: number) {
  const midpoint = Math.floor((startYear + endYear) / 2);
  const early = papers.filter((paper) => paper.year && paper.year <= midpoint);
  const late = papers.filter((paper) => paper.year && paper.year > midpoint);
  const earlyShare = early.length ? early.filter((paper) => paper.methods.includes(method)).length / early.length : 0;
  const lateShare = late.length ? late.filter((paper) => paper.methods.includes(method)).length / late.length : 0;
  return Math.max(0, Math.min(100, Math.round((lateShare - earlyShare + 0.2) * 250)));
}

function buildTrendSummary(topicProfile: ReturnType<typeof buildTopicProfile>, methodProfile: ReturnType<typeof buildMethodProfile>) {
  const dominantTopics = topicProfile.topTopics.slice(0, 4).map((item) => item.label);
  const emergingTopics = topicProfile.emerging.slice(0, 4).map((item) => item.label);
  const decliningTopics = topicProfile.declining.slice(0, 4).map((item) => item.label);
  const dominantMethods = methodProfile.methodCounts.slice(0, 4).map((item) => item.label);
  return {
    dominantTopics,
    emergingTopics,
    decliningTopics,
    dominantMethods,
    interpretation: [
      dominantTopics.length ? `Dominant themes are ${dominantTopics.join(", ")}.` : "Topic signals are thin in the available metadata.",
      emergingTopics.length ? `Recent-year growth is strongest around ${emergingTopics.join(", ")}.` : "No clear emerging topic shift is visible.",
      dominantMethods.length ? `Visible methods include ${dominantMethods.join(", ")}.` : "Method signals are sparse because many records lack abstracts/full text.",
      `Method diversity score is ${methodProfile.methodDiversityScore}/100; experiment-friendliness is ${methodProfile.experimentFriendlinessScore}/100; computational-method momentum is ${methodProfile.computationalMomentumScore}/100.`
    ]
  };
}

function buildJournalReport({
  source,
  input,
  completePapers,
  ytdPapers,
  coverage,
  topicProfile,
  methodProfile,
  geography,
  trend,
  officialComplete
}: {
  source: OpenAlexSource;
  input: ReturnType<typeof normalizeInput>;
  completePapers: ProfilePaper[];
  ytdPapers: ProfilePaper[];
  coverage: ReturnType<typeof buildCoverage>;
  topicProfile: ReturnType<typeof buildTopicProfile>;
  methodProfile: ReturnType<typeof buildMethodProfile>;
  geography: Array<{ country: string; count: number; share: number }>;
  trend: ReturnType<typeof buildTrendSummary>;
  officialComplete: OfficialPublicationList;
}) {
  const allPapers = [...completePapers, ...ytdPapers];
  const preferencePapers = allPapers.filter((paper) => paper.includedInPreferenceProfile);
  const calendarEndYear = ytdPapers.length ? new Date().getFullYear() : input.endYear;
  const publicationCalendar = buildPublicationCalendar(allPapers.filter((paper) => paper.includedInPublicationCount), input.startYear, calendarEndYear);
  const preferenceCalendar = buildPublicationCalendar(preferencePapers, input.startYear, calendarEndYear);
  const rawPublicationCalendar = buildPublicationCalendar(allPapers, input.startYear, calendarEndYear);
  const lines = [
    "MONTH-BY-MONTH JOURNAL PUBLICATION LIST",
    "",
    `Journal: ${source.display_name}`,
    `Publisher: ${source.host_organization_name || "Unknown publisher"}`,
    `Window: ${input.startYear}-${input.endYear} (${completePapers.length} raw records; ${completePapers.filter((paper) => paper.includedInPreferenceProfile).length} included in preference profile)`,
    ytdPapers.length ? `Current-year YTD: ${new Date().getFullYear()} (${ytdPapers.length} papers, reported separately)` : "Current-year YTD: none included or none found",
    "",
    "Publication rhythm:",
    `- Pattern: ${publicationCalendar.cadence}`,
    `- Active publication months in the selected window: ${publicationCalendar.activeMonths}/${publicationCalendar.totalMonths}`,
    `- Papers listed: ${coverage.publicationCountTotal}`,
    `- With abstracts: ${coverage.publicationWithAbstract}`,
    `- OA/full-text signals: ${coverage.publicationWithFullText}`,
    "",
    "Month-by-month publication list:",
    publicationCalendar.months
      .filter((month) => month.count > 0)
      .map((month) => {
        const preferenceMonth = preferenceCalendar.months.find((item) => item.month === month.month);
        const rawMonth = rawPublicationCalendar.months.find((item) => item.month === month.month);
        const preferenceCount = preferenceMonth?.count ?? month.count;
        const rawCount = rawMonth?.count ?? month.count;
        const countText =
          rawCount === month.count
            ? `${month.count} publisher article record(s)`
            : `${month.count} publisher article record(s), ${preferenceCount} preference-profile article(s), ${rawCount} raw record(s)`;
        const paperLines = month.papers
          .map(
            (paper, index) =>
              `  ${index + 1}. ${paper.title} | ${paper.articleTypeLabel}; ${paper.issueLabel || "issue n/a"}; ${paper.date || "date n/a"}; methods: ${paper.methodSummary}; DOI: ${paper.doi || "n/a"}`
          )
          .join("\n");
        return `- ${month.month}: ${countText}.\n${paperLines}`;
      })
      .join("\n") || "- No dated publication records found.",
    "",
    "Audit note: this list uses the best available publisher/public metadata path and keeps the technical count audit in the app."
  ];
  return lines.join("\n");
}

function buildPublicationCalendar(papers: ProfilePaper[], startYear: number, endYear: number) {
  const months = range(startYear, endYear).flatMap((year) =>
    Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`)
  );
  const rows = months.map((month) => {
    const monthPapers = papers
      .filter((paper) => monthKey(paper.date, paper.year) === month)
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || a.title.localeCompare(b.title));
    return {
      month,
      count: monthPapers.length,
      topTopics: frequencyTable(monthPapers.flatMap((paper) => paper.topics.length ? paper.topics : paper.concepts), 4),
      keywords: frequencyTable(monthPapers.flatMap((paper) => tokenize(`${paper.title} ${paper.abstract}`)).filter((term) => term.length > 4), 5),
      methods: frequencyTable(monthPapers.flatMap((paper) => paper.methods), 4),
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
  const activeMonths = rows.filter((row) => row.count > 0).length;
  return {
    totalMonths: rows.length,
    activeMonths,
    cadence: inferPublicationCadence(rows),
    busiestMonths: [...rows].sort((a, b) => b.count - a.count).filter((row) => row.count > 0).slice(0, 5),
    months: [...rows].sort((a, b) => b.month.localeCompare(a.month))
  };
}

function inferPublicationCadence(months: Array<{ month: string; count: number }>) {
  const activeByYear = new Map<string, number>();
  for (const month of months) {
    const year = month.month.slice(0, 4);
    if (month.count > 0) activeByYear.set(year, (activeByYear.get(year) || 0) + 1);
  }
  const values = [...activeByYear.values()];
  const averageActiveMonths = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  if (averageActiveMonths >= 10) return "approximately monthly or continuous publication";
  if (averageActiveMonths >= 6) return "frequent multi-issue publication";
  if (averageActiveMonths >= 3) return "quarterly or issue-clustered publication";
  if (averageActiveMonths > 0) return "strongly clustered publication pattern";
  return "no dated publication pattern available";
}

function monthKey(date: string | null, year: number | null) {
  if (date && /^\d{4}-\d{2}/.test(date)) return date.slice(0, 7);
  return year ? `${year}-01` : "";
}

function formatTopList(items: Array<{ label: string; count: number }>) {
  return items.length ? items.slice(0, 3).map((item) => `${item.label} (${item.count})`).join(", ") : "not detected";
}

function inferPublicationMethods(title: string, abstract: string) {
  const text = `${title} ${abstract}`.toLowerCase();
  const methods: string[] = [];
  const has = (pattern: RegExp) => pattern.test(text);
  const isLifeScience =
    has(
      /\b(plant|plants|microbial|microbe|microbiome|fungal|fungi|bacteria|bacterial|soil|abiotic|biotic|species|genome|genomic|gene|genes|ecology|ecological|seedling|root|roots|crop|crops|photosynthesis|nutrient|nutrients|protein|cell|cells|molecular|physiological)\b/
    ) ||
    has(/\b(clinical|patient|patients|biomedical|disease|treatment response|randomized controlled trial|trial)\b/);

  if (has(/\b(systematic review|scoping review|meta-analysis|meta analysis|literature review|narrative review|review)\b/)) {
    methods.push("review/synthesis");
  }

  if (isLifeScience) {
    if (has(/\b(field study|field experiment|field survey|field trial|common garden|field site|ecosystem|field-collected)\b/)) {
      methods.push("field/ecological study");
    }
    if (has(/\b(experiment|experimental|controlled|greenhouse|growth chamber|inoculation|assay|stress treatment|treatment group|lab|laboratory)\b/)) {
      methods.push("experimental/lab study");
    }
    if (has(/\b(genome|genomic|transcriptome|transcriptomic|sequencing|metagenomic|dna|rna|gene expression|molecular)\b/)) {
      methods.push("genomics/molecular analysis");
    }
    if (has(/\b(model|models|modeling|modelling|regression|mixed model|linear model|bayesian|simulation|estimate|estimated)\b/)) {
      methods.push("statistical/modeling analysis");
    }
    if (has(/\b(patient|patients|clinical trial|randomized controlled trial|cohort|case-control|case control)\b/)) {
      methods.push("clinical/biomedical study");
    }
    return unique(methods).slice(0, 4);
  }

  if (has(/\b(survey experiment|vignette experiment|conjoint experiment|online experiment|randomized experiment|randomised experiment)\b/)) {
    methods.push("survey experiment");
  } else if (
    has(/\b(vignette|conjoint|respondents|participants|survey respondents|questionnaire)\b/) &&
    has(/\b(randomized|randomised|treatment condition|experimental condition|between-subjects|between subjects)\b/)
  ) {
    methods.push("survey experiment");
  }

  if (has(/\b(field experiment|audit study|correspondence experiment|natural experiment|difference-in-differences|regression discontinuity)\b/)) {
    methods.push("field/quasi experiment");
  }
  if (has(/\b(longitudinal|panel|wave|cohort|follow-up|follow up|daily diary|experience sampling)\b/)) {
    methods.push("longitudinal/panel study");
  }
  if (has(/\b(survey|questionnaire|respondents|participants|sample of adults|nationally representative)\b/)) {
    methods.push("survey/observational study");
  }
  if (has(/\b(interview|focus group|ethnography|qualitative|thematic analysis|case study|discourse analysis)\b/)) {
    methods.push("qualitative study");
  }
  if (has(/\b(mixed methods|survey and interview|qualitative and quantitative)\b/)) {
    methods.push("mixed methods");
  }
  if (has(/\b(machine learning|algorithm|nlp|computational|text analysis|large language model|topic model|transformer|classification model)\b/)) {
    methods.push("computational/text analysis");
  }
  if (has(/\b(regression|multilevel|hierarchical model|logit|probit|structural equation|sem\b|mediation|latent variable|bayesian|simulation)\b/)) {
    methods.push("statistical modeling/regression");
  }
  if (has(/\b(fmri|eeg|brain|neural|physiological|psychophysiology|neuroscience)\b/)) {
    methods.push("neuro/physio");
  }
  if (!methods.length && has(/\b(theory|theoretical|conceptual|framework|model)\b/)) {
    methods.push("theoretical/conceptual");
  }
  if (!methods.length && has(/\b(commentary|reflection|essay|invited article)\b/)) {
    methods.push("essay/commentary");
  }
  if (!methods.length && has(/\b(experiment|experimental|controlled|laboratory|lab)\b/)) {
    methods.push("experimental/lab study");
  }
  return unique(methods).slice(0, 4);
}

function summarizeMethods(methods: string[], title: string, abstract: string) {
  if (methods.length) return methods.slice(0, 3).join(", ");
  const text = `${title} ${abstract}`.toLowerCase();
  if (/\b(systematic review|scoping review|review)\b/.test(text)) return "review/synthesis";
  if (/\b(theory|theoretical|conceptual)\b/.test(text)) return "theoretical/conceptual";
  if (/\bessay|reflection|commentary|invited article\b/.test(text)) return "essay/commentary";
  return "not detectable from title/abstract";
}

function unique<T>(items: Array<T | null | undefined>) {
  return [...new Set(items.filter((item): item is T => item !== null && item !== undefined && String(item).length > 0))];
}

function connectorStatus() {
  return [
    { name: "Publisher official adapters", status: "enabled when available", role: "Wiley/Atypon, SAGE, MDPI, Frontiers, PLOS, and homepage RSS/Atom discovery; used only when complete enough for the selected window" },
    { name: "Springer Nature Metadata API", status: process.env.SPRINGER_API_KEY ? "configured" : "not configured", role: "official Springer/Nature/BMC metadata when SPRINGER_API_KEY is available" },
    { name: "Elsevier Scopus API", status: process.env.ELSEVIER_API_KEY ? "configured" : "not configured", role: "Elsevier/Scopus records when ELSEVIER_API_KEY is available" },
    { name: "OpenAlex", status: "enabled", role: "journal resolution, works, concepts, topics, affiliations, OA metadata" },
    { name: "Crossref", status: "enabled", role: "DOI metadata and occasional abstracts/full-text links" },
    {
      name: "Semantic Scholar",
      status: process.env.SEMANTIC_SCHOLAR_API_KEY ? "enabled with key" : "enabled public/no key",
      role: "abstracts, citation count, OA PDF when public API allows"
    },
    { name: "Unpaywall", status: "enabled", role: "OA/full-text availability by DOI" },
    { name: "Clarivate JCR/WoS", status: process.env.CLARIVATE_API_KEY ? "configured" : "not configured", role: "official SSCI quartile, JIF, JCI, categories" }
  ];
}

function shareMap(items: string[]) {
  const map = new Map<string, number>();
  for (const item of items) map.set(item, (map.get(item) || 0) + 1);
  const total = Math.max([...map.values()].reduce((sum, value) => sum + value, 0), 1);
  for (const [key, value] of map.entries()) map.set(key, value / total);
  return map;
}

function range(start: number, end: number) {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}
