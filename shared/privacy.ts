export type PrivacyConfidence = "high" | "medium" | "low";

export type PrivacyReasonCode =
  | "known_tracker_url"
  | "zero_size_pixel"
  | "tiny_pixel"
  | "hidden_element_pixel"
  | "hidden_tracker_url"
  | "css_background_pixel"
  | "link_ping_attribute"
  | "suspicious_tracking_url"
  | "tracking_redirect_link"
  | "unsubscribe_tracking_link"
  | "tracking_query_params";

export type PrivacySourceKind =
  | "img"
  | "css_inline"
  | "css_style"
  | "background_attr"
  | "source"
  | "ping"
  | "link"
  | "plain_text";

export interface PrivacyFinding {
  url: string;
  host: string;
  confidence: PrivacyConfidence;
  reasonCode: PrivacyReasonCode;
  signals: string[];
  source: PrivacySourceKind;
  blocked: boolean;
  classification?: "tracking-pixel" | "suspicious-image" | "tracking-link";
}

export interface CleanedLinkFinding {
  originalUrl: string;
  cleanedUrl: string;
  host: string;
  removedParams: string[];
  source?: "link" | "plain_text";
}

export interface ExternalImageFinding {
  url: string;
  host: string;
  source: PrivacySourceKind;
  sameSender: boolean;
}

export interface TrackingLinkFinding {
  url: string;
  host: string;
  confidence: PrivacyConfidence;
  reasonCode: PrivacyReasonCode;
  signals: string[];
  isRedirect: boolean;
  cleanedUrl?: string;
  removedParams?: string[];
  source?: "link" | "plain_text";
}

export interface EmailPrivacySummary {
  blockedPixels: number;
  suspiciousImages: number;
  externalImages: number;
  cleanedLinks: number;
  trackingLinks: number;
  totalAlerts: number;
}

export interface EmailPrivacyReport {
  blockedPixels: PrivacyFinding[];
  suspiciousImages: PrivacyFinding[];
  externalImages: ExternalImageFinding[];
  externalImageHosts: string[];
  cleanedLinks: CleanedLinkFinding[];
  trackingLinks: TrackingLinkFinding[];
  summary: EmailPrivacySummary;
}

export type LinkRiskLevel = "none" | "caution" | "high";

export type LinkWarningReason =
  | "display_domain_mismatch"
  | "userinfo_in_url"
  | "ip_address_host"
  | "punycode_homograph"
  | "tracking_redirect";

export interface OutgoingLinkInspection {
  url: string;
  cleanedUrl: string;
  strippedParams: string[];
  protocol: string;
  targetHost: string;
  displayedHost: string | null;
  risk: LinkRiskLevel;
  reasons: LinkWarningReason[];
}

export interface InspectOutgoingLinkOptions {
  stripTracking?: boolean;
  warnTrackingRedirect?: boolean;
}

export interface AnalyzePlainTextPrivacyOptions {
  senderDomain?: string;
  maxUrls?: number;
  stripTracking?: boolean;
}

export interface ImageUrlSignalAnalysis {
  url: string;
  host: string;
  sameSender: boolean;
  isKnownTracker: boolean;
  strongSignalCategories: string[];
  signals: string[];
  hasMarketingParams: boolean;
}

export interface TrackingLinkAnalysis {
  url: string;
  host: string;
  confidence: PrivacyConfidence;
  reasonCode: PrivacyReasonCode;
  signals: string[];
  isRedirect: boolean;
  cleanedUrl?: string;
  removedParams?: string[];
}

// ============================================================================
// Domain helpers
// ============================================================================

export function normalizeSenderDomain(input?: string): string | null {
  if (!input || typeof input !== "string") return null;
  let cleaned = input.trim().toLowerCase();
  if (!cleaned) return null;
  // Strip angle brackets if a full formatted address like "<alice@example.com>" was passed
  const angleMatch = /<([^<>]+)>/.exec(cleaned);
  if (angleMatch) {
    cleaned = angleMatch[1].trim();
  }
  const atIdx = cleaned.lastIndexOf("@");
  if (atIdx !== -1) {
    cleaned = cleaned.slice(atIdx + 1).trim();
  }
  // Strip trailing dots and whitespace
  cleaned = cleaned.replace(/\.+$/, "").trim();
  if (!cleaned || /\s/.test(cleaned)) return null;
  return cleaned;
}

export function sameSenderHost(host: string, senderDomain?: string): boolean {
  const normalizedDomain = normalizeSenderDomain(senderDomain);
  if (!normalizedDomain) return false;
  const normalizedHost = host.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalizedHost) return false;
  return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "net.uk",
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "ac.cn",
  "com.hk",
  "org.hk",
  "edu.hk",
  "gov.hk",
  "net.hk",
  "com.tw",
  "org.tw",
  "edu.tw",
  "gov.tw",
  "net.tw",
  "co.jp",
  "ne.jp",
  "or.jp",
  "go.jp",
  "ac.jp",
  "ed.jp",
  "com.au",
  "net.au",
  "org.au",
  "edu.au",
  "gov.au",
  "co.nz",
  "org.nz",
  "govt.nz",
  "ac.nz",
  "co.kr",
  "or.kr",
  "go.kr",
  "ac.kr",
  "ne.kr",
  "com.sg",
  "org.sg",
  "edu.sg",
  "gov.sg",
  "com.br",
  "org.br",
  "gov.br",
  "net.br",
  "com.mx",
  "org.mx",
  "gob.mx",
  "co.in",
  "org.in",
  "gov.in",
  "ac.in",
  "net.in",
  "co.za",
  "org.za",
  "gov.za",
  "ac.za",
  "co.id",
  "or.id",
  "go.id",
  "ac.id",
  "com.tr",
  "org.tr",
  "gov.tr",
  "com.ar",
  "com.my",
  "com.ph",
  "com.vn",
  "co.th",
  "com.ua",
  "com.pl",
  "com.es",
  "com.fr",
  "com.de",
]);

function isIpLiteralHost(host: string): boolean {
  if (!host) return false;
  if (host.startsWith("[") && host.endsWith("]")) return true;
  if (host.includes(":")) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) return true;
  return false;
}

export function getRegistrableDomain(host: string): string {
  const normalized = host.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized || isIpLiteralHost(normalized)) return normalized;
  const labels = normalized.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

// ============================================================================
// Tracking query parameters
// ============================================================================

export const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "twclid",
  "ttclid",
  "yclid",
  "li_fat_id",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "hsenc",
  "hsmi",
  "hsctatracking",
  "mkt_tok",
  "oly_anon_id",
  "oly_enc_id",
  "vero_id",
  "vero_conv",
  "rb_clickid",
  "clickid",
  "wickedid",
  "_openstat",
  "igshid",
  "_ke",
  "ck_subscriber_id",
  "trk_contact",
  "trk_msg",
  "trk_module",
  "trk_sid",
  "ml_subscriber",
  "ml_subscriber_hash",
  "bsft_eid",
  "bsft_uid",
  "sc_lid",
  "sc_llid",
  "sc_eh",
  "sc_uid",
  "elqtrackid",
  "elqtrack",
  "elqaid",
  "elqat",
  "s_cid",
  "spm",
  "tracelog",
]);

const TRACKING_QUERY_PARAM_PREFIXES = ["utm_", "hsa_", "mtm_", "pk_", "piwik_"] as const;

export function isTrackingQueryParam(name: string): boolean {
  const lower = name.toLowerCase();
  if (TRACKING_QUERY_PARAMS.has(lower)) return true;
  for (const prefix of TRACKING_QUERY_PARAM_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  return false;
}

export function stripTrackingParamsFromUrl(rawUrl: string): {
  url: string;
  strippedCount: number;
  removedParams: string[];
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { url: rawUrl, strippedCount: 0, removedParams: [] };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { url: rawUrl, strippedCount: 0, removedParams: [] };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { url: rawUrl, strippedCount: 0, removedParams: [] };
  }

  let strippedCount = 0;
  const removedParams: string[] = [];
  const keys = Array.from(new Set(parsed.searchParams.keys()));
  for (const key of keys) {
    if (isTrackingQueryParam(key)) {
      strippedCount += parsed.searchParams.getAll(key).length;
      removedParams.push(key);
      parsed.searchParams.delete(key);
    }
  }

  if (strippedCount === 0) {
    return { url: rawUrl, strippedCount: 0, removedParams: [] };
  }

  return { url: parsed.toString(), strippedCount, removedParams };
}

// ============================================================================
// High-confidence tracking resource URL detection
// ============================================================================

const TRACKING_HOST_SUFFIXES = [
  "google-analytics.com",
  "doubleclick.net",
  "mailtrack.io",
  "mailstat.us",
  "mailfoogae.appspot.com",
  "emltrk.com",
  "t.yesware.com",
  "t.hubspotemail.net",
  "track.hubspot.com",
  "mktotracking.com",
  "bat.bing.com",
  "px.ads.linkedin.com",
  "tr.snapchat.com",
  "analytics.twitter.com",
  "hm.baidu.com",
  "mc.yandex.ru",
  "everestengagement.com",
  "pixel.app.returnpath.net",
  "pixel.monitor1.returnpath.net",
  "pixel.inbox.exacttarget.com",
  "pstmrk.it",
] as const;

const TRACKING_HOST_PATTERNS = [
  /^t\.sidekickopen\d*\.com$/i,
  /^trk\.klclick\d*\.com$/i,
  /^open\.s\d+\.exacttarget\.com$/i,
  /^(?:email-open|mailtrack)\./i,
] as const;

const TRACKING_HOST_PATH_RULES: ReadonlyArray<{ suffix: string; pathRe: RegExp }> = [
  { suffix: "facebook.com", pathRe: /^\/tr(?:\/|$)/i },
  { suffix: "sendgrid.net", pathRe: /^\/(?:wf\/open|mpss\/o\/)/i },
  { suffix: "list-manage.com", pathRe: /^\/track\/open/i },
  { suffix: "mandrillapp.com", pathRe: /^\/track\/open/i },
  { suffix: "intercom-mail.com", pathRe: /^\/via\/o(?:\/|$)/i },
  { suffix: "awstrack.me", pathRe: /^\/I0\// },
  { suffix: "mailgun.org", pathRe: /^\/o\//i },
  { suffix: "mailgun.net", pathRe: /^\/o\//i },
  { suffix: "linkedin.com", pathRe: /^\/emimp\//i },
  { suffix: "substack.com", pathRe: /^\/o\//i },
  { suffix: "beehiiv.com", pathRe: /^\/o\//i },
  { suffix: "customeriomail.com", pathRe: /^\/e\/o\//i },
  { suffix: "email.mixmax.com", pathRe: /^\/(?:api\/track|e\/o\/)/i },
  { suffix: "r20.rs6.net", pathRe: /^\/on\.jsp$/i },
  { suffix: "github.com", pathRe: /^\/notifications\/beacon\//i },
  { suffix: "sparkpostmail.com", pathRe: /^\/q\//i },
  { suffix: "segment.io", pathRe: /^\/v\d+\/pixel/i },
  { suffix: "mixpanel.com", pathRe: /^\/track(?:\/|$)/i },
];

const GENERIC_TRACKING_PATH_PATTERNS = [
  /\/(?:wf\/open|track\/open(?:\.php)?|tracking\/open|tr\/open|notifications\/beacon\/|emimp\/|v\d+\/pixel\/)/i,
  /(?:^|\/)(?:1x1|email[-_]?open|mail[-_]?open)\.(?:gif|png)$/i,
  /(?:^|\/)(?:open|pixel|beacon|track|tracker|spy)\.gif$/i,
  /(?:^|\/)(?:piwik|matomo)\.php$/i,
] as const;

function hostMatchesSuffix(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

export function isTrackingResourceUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  for (const suffix of TRACKING_HOST_SUFFIXES) {
    if (hostMatchesSuffix(host, suffix)) return true;
  }

  for (const re of TRACKING_HOST_PATTERNS) {
    if (re.test(host)) return true;
  }

  for (const rule of TRACKING_HOST_PATH_RULES) {
    if (hostMatchesSuffix(host, rule.suffix) && rule.pathRe.test(pathname)) {
      return true;
    }
  }

  for (const re of GENERIC_TRACKING_PATH_PATTERNS) {
    if (re.test(pathname)) return true;
  }

  return false;
}

// ============================================================================
// Multi-signal URL analysis for images
// ============================================================================

const RECIPIENT_ID_PARAMS = new Set([
  "uid",
  "token",
  "recipient",
  "subscriber",
  "message_id",
  "signature",
  "rid",
  "cid",
  "user_id",
  "email",
  "e",
  "mid",
]);

const OPEN_EVENT_PARAMS = new Set(["open", "track", "pixel", "beacon"]);

const TRACKING_PATH_KEYWORD_RE = /(?:^|[/._-])(pixel|beacon|track|tracking|trk|open)(?:[/._-]|$)/i;
const TRACKING_HOST_KEYWORD_RE =
  /(?:^|[.-])(pixel|beacon|track|tracking|trk|analytics|events)(?:[.-]|$)/i;

export function inspectImageUrlSignals(
  rawUrl: string,
  senderDomain?: string,
): ImageUrlSignalAnalysis | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  const sameSender = sameSenderHost(host, senderDomain);
  const isKnownTracker = isTrackingResourceUrl(parsed.href);

  const strongSignalCategories: string[] = [];
  const signals: string[] = [];

  if (isKnownTracker) {
    signals.push("known_tracker_rule");
  }

  const recipientParams: string[] = [];
  const openParams: string[] = [];
  const marketingParams: string[] = [];

  for (const key of new Set(parsed.searchParams.keys())) {
    const lower = key.toLowerCase();
    if (RECIPIENT_ID_PARAMS.has(lower)) {
      recipientParams.push(lower);
    }
    if (OPEN_EVENT_PARAMS.has(lower)) {
      openParams.push(lower);
    }
    if (isTrackingQueryParam(lower)) {
      marketingParams.push(lower);
    }
  }

  if (recipientParams.length > 0) {
    strongSignalCategories.push("recipient_id_param");
    signals.push(`recipient_param:${recipientParams[0]}`);
  }
  if (openParams.length > 0) {
    strongSignalCategories.push("open_event_param");
    signals.push(`open_param:${openParams[0]}`);
  }

  const pathKeywordMatch = TRACKING_PATH_KEYWORD_RE.exec(pathname);
  if (pathKeywordMatch) {
    strongSignalCategories.push("tracking_path_keyword");
    signals.push(`path_keyword:${pathKeywordMatch[1].toLowerCase()}`);
  }

  const hostKeywordMatch = TRACKING_HOST_KEYWORD_RE.exec(host);
  if (hostKeywordMatch) {
    strongSignalCategories.push("tracking_host_keyword");
    signals.push(`host_keyword:${hostKeywordMatch[1].toLowerCase()}`);
  }

  if (marketingParams.length > 0) {
    signals.push(`marketing_param:${marketingParams[0]}`);
  }

  return {
    url: parsed.href,
    host,
    sameSender,
    isKnownTracker,
    strongSignalCategories,
    signals,
    hasMarketingParams: marketingParams.length > 0,
  };
}

// ============================================================================
// Tracking redirect / click-wrapper link detection
// ============================================================================

const KNOWN_REDIRECT_HOST_PATH_RULES: ReadonlyArray<{ suffix: string; pathRe?: RegExp }> = [
  { suffix: "sendgrid.net", pathRe: /^\/(?:ls\/click|wf\/click|mps2\/c\/|mpss\/c\/)/i },
  { suffix: "awstrack.me", pathRe: /^\/L0\// },
  { suffix: "list-manage.com", pathRe: /^\/track\/click/i },
  { suffix: "mandrillapp.com", pathRe: /^\/track\/click/i },
  { suffix: "mailgun.org", pathRe: /^\/c\//i },
  { suffix: "mailgun.net", pathRe: /^\/c\//i },
  { suffix: "sparkpostmail.com", pathRe: /^\/f\/a\//i },
  { suffix: "hubspotlinks.com" },
  { suffix: "hubspotemail.net", pathRe: /^\/e[23]t\//i },
  { suffix: "customeriomail.com", pathRe: /^\/e\/c\//i },
  { suffix: "intercom-mail.com", pathRe: /^\/via\/e\//i },
  { suffix: "pstmrk.it" },
  { suffix: "email.mixmax.com", pathRe: /^\/(?:e\/c\/|link\/)/i },
];

const KNOWN_REDIRECT_HOST_PATTERNS = [/(?:^|\.)klclick\d*\.com$/i] as const;

const STRONG_CLICK_HOST_PREFIX_RE = /^(?:click|clicks|links|trk|redir|redirect)\./i;
const CONTEXTUAL_REDIRECT_HOST_PREFIX_RE = /^(?:track|tracking|r|email)\./i;
const EXPLICIT_REDIRECT_PATH_RE =
  /^\/(?:redirect|redir|click|trk|track|cl|ls\/click|wf\/click|c|r|l)(?:\/|$)/i;
const GENERIC_HOST_TRACKING_PATH_RE = /^\/(?:ls\/click|wf\/click|track\/click|trk)(?:\/|$)/i;
const GENERIC_HOST_REDIRECT_PATH_RE = /^\/(?:redirect|redir|click)(?:\/|$)/i;
const TRACKING_LINK_PATH_KEYWORD_RE =
  /(?:^|[/._-])(click|track(?:ing)?|redirect|redir|trk|unsubscribe)(?:[/._-]|$)/i;
const REDIRECT_QUERY_TARGET_PARAMS = new Set([
  "url",
  "u",
  "redirect",
  "redir",
  "target",
  "dest",
  "destination",
  "goto",
  "next",
  "link",
  "r",
]);

function hasRedirectTargetQueryParam(parsed: URL): boolean {
  for (const [k, v] of parsed.searchParams.entries()) {
    if (REDIRECT_QUERY_TARGET_PARAMS.has(k.toLowerCase()) && /^https?:\/\//i.test(v.trim())) {
      return true;
    }
  }
  return false;
}

export function inspectTrackingLink(
  rawUrl: string,
  senderDomain?: string,
): TrackingLinkAnalysis | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  const cleaned = stripTrackingParamsFromUrl(parsed.href);
  const cleanedUrl = cleaned.strippedCount > 0 ? cleaned.url : undefined;
  const removedParams = cleaned.strippedCount > 0 ? cleaned.removedParams : undefined;
  const signals: string[] = [];

  // 1. Known ESP click-wrapper redirect hosts
  for (const rule of KNOWN_REDIRECT_HOST_PATH_RULES) {
    if (hostMatchesSuffix(host, rule.suffix) && (!rule.pathRe || rule.pathRe.test(pathname))) {
      signals.push("known_redirect_host");
      if (cleaned.strippedCount > 0) signals.push("tracking_query_params");
      return {
        url: parsed.href,
        host,
        confidence: "medium",
        reasonCode: "tracking_redirect_link",
        signals,
        isRedirect: true,
        cleanedUrl,
        removedParams,
      };
    }
  }
  for (const re of KNOWN_REDIRECT_HOST_PATTERNS) {
    if (re.test(host)) {
      signals.push("known_redirect_host");
      if (cleaned.strippedCount > 0) signals.push("tracking_query_params");
      return {
        url: parsed.href,
        host,
        confidence: "medium",
        reasonCode: "tracking_redirect_link",
        signals,
        isRedirect: true,
        cleanedUrl,
        removedParams,
      };
    }
  }

  const hasExplicitRedirectPath = EXPLICIT_REDIRECT_PATH_RE.test(pathname);
  const pathKeywordMatch = TRACKING_LINK_PATH_KEYWORD_RE.exec(pathname);
  const pathKeyword = pathKeywordMatch ? pathKeywordMatch[1].toLowerCase() : null;
  const hasRedirectParam = hasRedirectTargetQueryParam(parsed);
  const hasRecipientParam = Array.from(parsed.searchParams.keys()).some((k) =>
    RECIPIENT_ID_PARAMS.has(k.toLowerCase()),
  );

  // 2. Strong click-wrapper host prefix: click.*, links.*, trk.*, redir.*, redirect.*
  if (STRONG_CLICK_HOST_PREFIX_RE.test(host) && (pathname.length > 1 || parsed.search.length > 1)) {
    signals.push("redirect_host_prefix");
    if (hasExplicitRedirectPath) signals.push("redirect_path");
    if (pathKeyword) signals.push(`path_keyword:${pathKeyword}`);
    if (hasRedirectParam) signals.push("redirect_query_target");
    if (hasRecipientParam) signals.push("recipient_id_param");
    if (cleaned.strippedCount > 0) signals.push("tracking_query_params");
    const isStrong = hasExplicitRedirectPath || hasRedirectParam || hasRecipientParam || pathname.length > 1;
    return {
      url: parsed.href,
      host,
      confidence: isStrong ? "medium" : "low",
      reasonCode: "tracking_redirect_link",
      signals,
      isRedirect: true,
      cleanedUrl,
      removedParams,
    };
  }

  // 3. Contextual host prefix (track.*, tracking.*, r.*, email.*) + redirect path or redirect target param
  if (
    CONTEXTUAL_REDIRECT_HOST_PREFIX_RE.test(host) &&
    (hasExplicitRedirectPath ||
      (pathKeyword !== null && pathKeyword !== "unsubscribe") ||
      hasRedirectParam)
  ) {
    signals.push("redirect_host_prefix");
    if (hasExplicitRedirectPath) signals.push("redirect_path");
    if (pathKeyword) signals.push(`path_keyword:${pathKeyword}`);
    if (hasRedirectParam) signals.push("redirect_query_target");
    if (cleaned.strippedCount > 0) signals.push("tracking_query_params");
    return {
      url: parsed.href,
      host,
      confidence: "medium",
      reasonCode: "tracking_redirect_link",
      signals,
      isRedirect: true,
      cleanedUrl,
      removedParams,
    };
  }

  // 4. Generic host with strong redirect/click-tracking indicators
  //    Avoid false positives on normal URLs like /track/123 (Spotify/DHL), /r/topic (Reddit),
  //    /c/id (ChatGPT), or blog/doc slugs mentioning "redirect" or "click".
  const hasGenericTrackingPath = GENERIC_HOST_TRACKING_PATH_RE.test(pathname);
  const hasGenericRedirectPath = GENERIC_HOST_REDIRECT_PATH_RE.test(pathname);
  const hasExtraTrackingSignal = hasRedirectParam || hasRecipientParam || cleaned.strippedCount > 0;
  if (
    (hasRedirectParam && (hasExplicitRedirectPath || (pathKeyword !== null && pathKeyword !== "unsubscribe"))) ||
    hasGenericTrackingPath ||
    (hasGenericRedirectPath && hasExtraTrackingSignal)
  ) {
    if (hasExplicitRedirectPath) signals.push("redirect_path");
    if (pathKeyword) signals.push(`path_keyword:${pathKeyword}`);
    if (hasRedirectParam) signals.push("redirect_query_target");
    if (hasRecipientParam) signals.push("recipient_id_param");
    if (cleaned.strippedCount > 0) signals.push("tracking_query_params");
    const sameSender = sameSenderHost(host, senderDomain);
    return {
      url: parsed.href,
      host,
      confidence: !sameSender && hasExtraTrackingSignal ? "medium" : "low",
      reasonCode: "tracking_redirect_link",
      signals,
      isRedirect: true,
      cleanedUrl,
      removedParams,
    };
  }

  // 5. Unsubscribe tracking link (reported as low-confidence tracking link, not a click-redirect wrapper)
  if (pathKeyword === "unsubscribe" && (hasRecipientParam || cleaned.strippedCount > 0)) {
    signals.push("path_keyword:unsubscribe");
    if (hasRecipientParam) signals.push("recipient_id_param");
    if (cleaned.strippedCount > 0) signals.push("tracking_query_params");
    return {
      url: parsed.href,
      host,
      confidence: "low",
      reasonCode: "unsubscribe_tracking_link",
      signals,
      isRedirect: false,
      cleanedUrl,
      removedParams,
    };
  }

  return null;
}

// ============================================================================
// Privacy report collector
// ============================================================================

export function createEmptyPrivacyReport(): EmailPrivacyReport {
  return {
    blockedPixels: [],
    suspiciousImages: [],
    externalImages: [],
    externalImageHosts: [],
    cleanedLinks: [],
    trackingLinks: [],
    summary: {
      blockedPixels: 0,
      suspiciousImages: 0,
      externalImages: 0,
      cleanedLinks: 0,
      trackingLinks: 0,
      totalAlerts: 0,
    },
  };
}

export class PrivacyReportCollector {
  private readonly blockedPixels: PrivacyFinding[] = [];
  private readonly suspiciousImages: PrivacyFinding[] = [];
  private readonly suspiciousKeySet = new Set<string>();
  private readonly externalImages: ExternalImageFinding[] = [];
  private readonly externalImageUrlSet = new Set<string>();
  private readonly cleanedLinks: CleanedLinkFinding[] = [];
  private readonly trackingLinks: TrackingLinkFinding[] = [];
  private readonly trackingLinkKeySet = new Set<string>();

  addBlockedPixel(finding: Omit<PrivacyFinding, "blocked" | "classification">): void {
    this.blockedPixels.push({
      ...finding,
      blocked: true,
      classification: "tracking-pixel",
    });
  }

  addSuspiciousImage(finding: Omit<PrivacyFinding, "blocked" | "classification">): void {
    const key = `${finding.url}|${finding.reasonCode}`;
    if (this.suspiciousKeySet.has(key)) return;
    this.suspiciousKeySet.add(key);
    this.suspiciousImages.push({
      ...finding,
      blocked: false,
      classification: "suspicious-image",
    });
  }

  addExternalImage(finding: ExternalImageFinding): void {
    if (this.externalImageUrlSet.has(finding.url)) return;
    this.externalImageUrlSet.add(finding.url);
    this.externalImages.push(finding);
  }

  addCleanedLink(finding: CleanedLinkFinding): void {
    this.cleanedLinks.push(finding);
  }

  addTrackingLink(finding: TrackingLinkFinding): void {
    const key = `${finding.url}|${finding.reasonCode}`;
    if (this.trackingLinkKeySet.has(key)) return;
    this.trackingLinkKeySet.add(key);
    this.trackingLinks.push(finding);
  }

  build(): EmailPrivacyReport {
    const hostSet = new Set<string>();
    for (const img of this.externalImages) {
      if (img.host) hostSet.add(img.host);
    }
    const externalImageHosts = Array.from(hostSet).sort();

    const summary: EmailPrivacySummary = {
      blockedPixels: this.blockedPixels.length,
      suspiciousImages: this.suspiciousImages.length,
      externalImages: this.externalImages.length,
      cleanedLinks: this.cleanedLinks.length,
      trackingLinks: this.trackingLinks.length,
      totalAlerts:
        this.blockedPixels.length +
        this.suspiciousImages.length +
        this.cleanedLinks.length +
        this.trackingLinks.length,
    };

    return {
      blockedPixels: this.blockedPixels,
      suspiciousImages: this.suspiciousImages,
      externalImages: this.externalImages,
      externalImageHosts,
      cleanedLinks: this.cleanedLinks,
      trackingLinks: this.trackingLinks,
      summary,
    };
  }
}

// ============================================================================
// Plain-text URL extraction & privacy analysis
// ============================================================================

const PLAIN_TEXT_URL_RE = /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi;
const TRAILING_PUNCT_RE = /[.,;!?:\u3002\uff0c\uff1b\uff01\uff1f\u3001]+$/;

const CLOSING_TO_OPENING_BRACKET: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === ch) count += 1;
  }
  return count;
}

function cleanExtractedPlainTextUrl(raw: string): string | null {
  let candidate = raw;
  let changed = true;
  while (changed && candidate.length > 0) {
    changed = false;
    const strippedPunct = candidate.replace(TRAILING_PUNCT_RE, "");
    if (strippedPunct !== candidate) {
      candidate = strippedPunct;
      changed = true;
    }
    const lastCh = candidate[candidate.length - 1];
    const openCh = lastCh ? CLOSING_TO_OPENING_BRACKET[lastCh] : undefined;
    if (openCh) {
      const openCount = countChar(candidate, openCh);
      const closeCount = countChar(candidate, lastCh);
      if (closeCount > openCount) {
        candidate = candidate.slice(0, -1);
        changed = true;
      }
    }
  }

  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return candidate;
  } catch {
    return null;
  }
}

export function extractPlainTextUrls(text: string, maxUrls = 200): string[] {
  if (!text || maxUrls <= 0) return [];
  const results: string[] = [];
  const re = new RegExp(PLAIN_TEXT_URL_RE.source, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (results.length >= maxUrls) break;
    const cleaned = cleanExtractedPlainTextUrl(match[0]);
    if (cleaned) {
      results.push(cleaned);
    }
  }
  return results;
}

export function analyzePlainTextPrivacy(
  text: string,
  options?: AnalyzePlainTextPrivacyOptions,
): EmailPrivacyReport {
  const maxUrls = options?.maxUrls ?? 200;
  const senderDomain = options?.senderDomain;
  const stripTracking = options?.stripTracking ?? true;
  const urls = extractPlainTextUrls(text, maxUrls);
  const collector = new PrivacyReportCollector();
  const seenCleanedUrls = new Set<string>();

  for (const rawUrl of urls) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    const trackingLink = inspectTrackingLink(parsed.href, senderDomain);
    if (trackingLink) {
      collector.addTrackingLink({
        ...trackingLink,
        source: "plain_text",
      });
      continue;
    }

    const cleaned = stripTrackingParamsFromUrl(parsed.href);
    if (cleaned.strippedCount > 0) {
      if (stripTracking) {
        if (!seenCleanedUrls.has(parsed.href)) {
          seenCleanedUrls.add(parsed.href);
          collector.addCleanedLink({
            originalUrl: parsed.href,
            cleanedUrl: cleaned.url,
            host,
            removedParams: cleaned.removedParams,
            source: "plain_text",
          });
        }
      } else {
        collector.addTrackingLink({
          url: parsed.href,
          host,
          confidence: "low",
          reasonCode: "tracking_query_params",
          signals: ["tracking_query_params"],
          isRedirect: false,
          cleanedUrl: cleaned.url,
          removedParams: cleaned.removedParams,
          source: "plain_text",
        });
      }
    }
  }

  return collector.build();
}

// ============================================================================
// 100% Offline Anti-Phishing Link Inspection
// ============================================================================

const KNOWN_BARE_DOMAIN_TLDS = new Set([
  "com",
  "org",
  "net",
  "edu",
  "gov",
  "mil",
  "int",
  "io",
  "co",
  "ai",
  "app",
  "dev",
  "me",
  "us",
  "uk",
  "cn",
  "jp",
  "de",
  "fr",
  "ca",
  "au",
  "hk",
  "tw",
  "sg",
  "kr",
  "in",
  "ru",
  "br",
  "nl",
  "ch",
  "se",
  "no",
  "es",
  "it",
  "eu",
  "info",
  "biz",
  "xyz",
  "site",
  "online",
  "store",
  "cloud",
  "tech",
  "bank",
  "top",
  "vip",
  "cc",
  "tv",
  "gg",
  "ly",
  "to",
  "sh",
  "so",
  "fm",
  "im",
  "is",
  "la",
  "be",
  "mx",
  "nz",
  "pl",
  "pt",
  "vn",
  "za",
  "id",
  "tr",
  "ar",
  "my",
  "ph",
  "th",
  "ua",
]);

const NON_DOMAIN_FILE_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "avif",
  "bmp",
  "ico",
  "zip",
  "tar",
  "gz",
  "rar",
  "7z",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "csv",
  "json",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "md",
  "mp4",
  "mp3",
  "wav",
  "mov",
  "avi",
  "eml",
  "ics",
  "exe",
  "dmg",
  "pkg",
  "apk",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "php",
  "sql",
  "yaml",
  "yml",
  "toml",
  "ini",
  "log",
]);

function extractDisplayedHost(displayText?: string): string | null {
  if (!displayText || typeof displayText !== "string") return null;
  const text = displayText.trim();
  if (!text) return null;

  // 1. Explicit http(s):// URL in display text
  const explicitUrlMatch = /https?:\/\/[^\s"'<>`\u3000-\u303f\uff00-\uffef]+/i.exec(text);
  if (explicitUrlMatch) {
    const cleaned = cleanExtractedPlainTextUrl(explicitUrlMatch[0]);
    if (cleaned) {
      try {
        const parsed = new URL(cleaned);
        if (parsed.hostname) {
          return parsed.hostname.toLowerCase().replace(/\.+$/, "");
        }
      } catch {
        // ignore
      }
    }
  }

  // 2. www.<domain> in display text
  const wwwMatch =
    /(?:^|[^a-zA-Z0-9._@-])((?:www\.)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?=[^a-zA-Z0-9-]|$)/i.exec(
      text,
    );
  if (wwwMatch) {
    try {
      const parsed = new URL(`https://${wwwMatch[1]}`);
      if (parsed.hostname) {
        return parsed.hostname.toLowerCase().replace(/\.+$/, "");
      }
    } catch {
      // ignore
    }
  }

  // 3. Bare domain-like text (e.g., "apple.com/verify", "paypal.com", "bank.co.uk")
  // Exclude email addresses (preceded by @) and common file names (report.pdf, Node.js)
  const bareRe =
    /(^|[^a-zA-Z0-9._-])([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(\/[^\s"'<>`\u3000-\u303f\uff00-\uffef]*)?(?=[^a-zA-Z0-9-]|$)/gi;
  let bareMatch: RegExpExecArray | null;
  while ((bareMatch = bareRe.exec(text)) !== null) {
    const prefix = bareMatch[1] ?? "";
    const rawHostCandidate = bareMatch[2] ?? "";
    const hostCandidate = rawHostCandidate.toLowerCase();
    const pathPart = bareMatch[3] ?? "";
    const afterIdx = bareMatch.index + bareMatch[0].length;
    const nextChar = text[afterIdx];
    // Skip email addresses (alice@example.com, alice.in+tag@example.com, example.com@...)
    if (prefix === "@" || nextChar === "@") continue;
    if (!pathPart && /^[^\s/]*@/.test(text.slice(afterIdx))) continue;

    const rawLabels = rawHostCandidate.split(".");
    const rawTld = rawLabels[rawLabels.length - 1] ?? "";
    const tld = rawTld.toLowerCase();
    if (!tld || /^\d+$/.test(tld)) continue;
    if (NON_DOMAIN_FILE_EXTENSIONS.has(tld)) continue;

    if (!KNOWN_BARE_DOMAIN_TLDS.has(tld)) continue;

    // Avoid false positives on Title-Cased words after a period (e.g. "Dr.No", "Hello.It", "Sign.In")
    if (rawLabels.length === 2 && !pathPart && rawTld.length === 2 && /^[A-Z][a-z]$/.test(rawTld)) {
      continue;
    }

    try {
      const parsed = new URL(`https://${hostCandidate}`);
      if (parsed.hostname) {
        return parsed.hostname.toLowerCase().replace(/\.+$/, "");
      }
    } catch {
      // ignore
    }
  }

  return null;
}

function hasRawAuthorityUserinfo(rawUrl: string): boolean {
  const schemeEnd = rawUrl.indexOf("://");
  if (schemeEnd === -1) return false;
  const afterScheme = rawUrl.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  return authority.includes("@");
}

const HIGH_RISK_REASONS = new Set<LinkWarningReason>([
  "display_domain_mismatch",
  "userinfo_in_url",
  "ip_address_host",
  "punycode_homograph",
]);

export function inspectOutgoingLink(
  rawUrl: string,
  displayText?: string,
  options?: InspectOutgoingLinkOptions,
): OutgoingLinkInspection {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      url: trimmed,
      cleanedUrl: trimmed,
      strippedParams: [],
      protocol: "",
      targetHost: "",
      displayedHost: null,
      risk: "none",
      reasons: [],
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "mailto:") {
    return {
      url: parsed.href,
      cleanedUrl: parsed.href,
      strippedParams: [],
      protocol,
      targetHost: "",
      displayedHost: null,
      risk: "none",
      reasons: [],
    };
  }

  const targetHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      url: parsed.href,
      cleanedUrl: parsed.href,
      strippedParams: [],
      protocol,
      targetHost,
      displayedHost: null,
      risk: "none",
      reasons: [],
    };
  }

  const stripTracking = options?.stripTracking ?? true;
  const warnTrackingRedirect = options?.warnTrackingRedirect ?? stripTracking;
  const cleaned = stripTracking
    ? stripTrackingParamsFromUrl(parsed.href)
    : { url: parsed.href, strippedCount: 0, removedParams: [] as string[] };
  const cleanedUrl = cleaned.url;
  const strippedParams = cleaned.removedParams;

  const reasons: LinkWarningReason[] = [];
  const displayedHost = extractDisplayedHost(displayText);

  // 1. Display domain mismatch
  if (displayedHost) {
    const displayedBase = getRegistrableDomain(displayedHost);
    const targetBase = getRegistrableDomain(targetHost);
    if (displayedBase && targetBase && displayedBase !== targetBase) {
      reasons.push("display_domain_mismatch");
    }
  }

  // 2. Userinfo in URL (e.g., https://bank.com@evil.xyz)
  if (parsed.username.length > 0 || parsed.password.length > 0 || hasRawAuthorityUserinfo(trimmed)) {
    reasons.push("userinfo_in_url");
  }

  // 3. IP address host (IPv4, decimal/hex IP, IPv6)
  if (isIpLiteralHost(targetHost)) {
    reasons.push("ip_address_host");
  }

  // 4. Punycode homograph (xn-- label)
  if (targetHost.split(".").some((label) => label.startsWith("xn--"))) {
    reasons.push("punycode_homograph");
  }

  // 5. Tracking redirect / click-wrapper link
  if (warnTrackingRedirect) {
    const redirectAnalysis = inspectTrackingLink(parsed.href);
    if (redirectAnalysis?.isRedirect) {
      reasons.push("tracking_redirect");
    }
  }

  let risk: LinkRiskLevel = "none";
  if (reasons.some((r) => HIGH_RISK_REASONS.has(r))) {
    risk = "high";
  } else if (reasons.length > 0) {
    risk = "caution";
  }

  return {
    url: parsed.href,
    cleanedUrl,
    strippedParams,
    protocol,
    targetHost,
    displayedHost,
    risk,
    reasons,
  };
}

export type PrivacyPillKind =
  | "trackers_blocked"
  | "links_cleaned"
  | "privacy_notice"
  | "external_hosts";

export interface PrivacyPillState {
  kind: PrivacyPillKind;
  count: number;
  icon: "ShieldCheck" | "ShieldAlert" | "Shield";
  tone: "accent" | "warning" | "muted";
  showWarningDot: boolean;
}

export interface ResolvePrivacyPillInput {
  format: "html" | "txt" | "eml";
  report: EmailPrivacyReport | null;
  blockTrackers: boolean;
  blockTrackingLinks: boolean;
  blockedPixels?: number;
  cleanedLinks?: number;
  blockExternalImages?: boolean;
  remoteImagesHidden?: boolean;
  hasRemoteImages?: boolean;
}

export function resolvePrivacyPillState(input: ResolvePrivacyPillInput): PrivacyPillState | null {
  const { format, report, blockTrackers, blockTrackingLinks } = input;
  if ((format !== "html" && format !== "txt") || !report) {
    return null;
  }

  const totalFindings =
    report.blockedPixels.length +
    report.suspiciousImages.length +
    report.externalImages.length +
    report.cleanedLinks.length +
    report.trackingLinks.length;
  if (totalFindings === 0) return null;

  const suspiciousImageCount = report.suspiciousImages.length;
  const alertCount = suspiciousImageCount + report.trackingLinks.length;
  const externalHostCount = report.externalImageHosts.length;
  const blockExternalImages = input.blockExternalImages ?? true;
  const remoteImagesHidden = input.remoteImagesHidden ?? true;
  const hasRemoteImages = input.hasRemoteImages ?? false;
  const externalUnprotected =
    format === "html" &&
    externalHostCount > 0 &&
    (!blockExternalImages || (hasRemoteImages && !remoteImagesHidden));

  const blockedPixels =
    format === "html" ? (input.blockedPixels ?? report.blockedPixels.length) : 0;
  const cleanedLinks =
    format === "html"
      ? (input.cleanedLinks ?? report.cleanedLinks.length)
      : report.cleanedLinks.length;
  const reportedCleanedLinks = report.cleanedLinks.length;

  if (format === "html" && blockTrackers && blockedPixels > 0) {
    const blockedTotal = blockedPixels + (blockTrackingLinks ? cleanedLinks : 0);
    return {
      kind: "trackers_blocked",
      count: blockedTotal,
      icon: "ShieldCheck",
      tone: "accent",
      showWarningDot: alertCount > 0 || externalUnprotected,
    };
  }

  if (
    blockTrackingLinks &&
    reportedCleanedLinks > 0 &&
    cleanedLinks > 0 &&
    suspiciousImageCount === 0
  ) {
    return {
      kind: "links_cleaned",
      count: reportedCleanedLinks,
      icon: "ShieldCheck",
      tone: "accent",
      showWarningDot: alertCount > 0 || externalUnprotected,
    };
  }

  if (alertCount > 0) {
    return {
      kind: "privacy_notice",
      count: alertCount,
      icon: "ShieldAlert",
      tone: "warning",
      showWarningDot: false,
    };
  }

  if (externalHostCount > 0) {
    return {
      kind: "external_hosts",
      count: externalHostCount,
      icon: externalUnprotected ? "ShieldAlert" : "Shield",
      tone: externalUnprotected ? "warning" : "muted",
      showWarningDot: false,
    };
  }

  const fallbackCount = Math.max(report.summary.totalAlerts, totalFindings);
  return {
    kind: "privacy_notice",
    count: fallbackCount,
    icon: "ShieldCheck",
    tone: "accent",
    showWarningDot: false,
  };
}

export type PrivacyModuleProtectionState = "enabled" | "off" | "allowed";
export type PrivacyModuleIconTone = "success" | "warning";
export type PrivacyModuleCountTone = "muted" | "success" | "warning";

export interface PrivacyModuleVisualState {
  protectionState: PrivacyModuleProtectionState;
  iconTone: PrivacyModuleIconTone;
  countTone: PrivacyModuleCountTone;
}

export interface PrivacyInspectorVisualState {
  allProtected: boolean;
  trackers: PrivacyModuleVisualState;
  external: PrivacyModuleVisualState;
  links: PrivacyModuleVisualState;
}

export interface ResolvePrivacyInspectorVisualStateInput {
  report: EmailPrivacyReport;
  blockTrackers: boolean;
  blockExternalImages: boolean;
  blockTrackingLinks: boolean;
  remoteImagesHidden: boolean;
  hasRemoteImages: boolean;
}

export function resolvePrivacyInspectorVisualState(
  input: ResolvePrivacyInspectorVisualStateInput,
): PrivacyInspectorVisualState {
  const {
    report,
    blockTrackers,
    blockExternalImages,
    blockTrackingLinks,
    remoteImagesHidden,
    hasRemoteImages,
  } = input;

  const trackersCount = report.blockedPixels.length + report.suspiciousImages.length;
  const externalCount = report.externalImages.length;
  const linksCount = report.trackingLinks.length + report.cleanedLinks.length;

  const trackersProtection: PrivacyModuleProtectionState = blockTrackers ? "enabled" : "off";
  const trackersCountTone: PrivacyModuleCountTone =
    trackersCount === 0
      ? "muted"
      : !blockTrackers || report.suspiciousImages.length > 0
        ? "warning"
        : "success";

  const externalProtection: PrivacyModuleProtectionState = !blockExternalImages
    ? "off"
    : hasRemoteImages && !remoteImagesHidden
      ? "allowed"
      : "enabled";
  const externalCountTone: PrivacyModuleCountTone =
    externalCount === 0
      ? "muted"
      : externalProtection === "enabled"
        ? "success"
        : "warning";

  const linksProtection: PrivacyModuleProtectionState = blockTrackingLinks ? "enabled" : "off";
  const linksCountTone: PrivacyModuleCountTone =
    linksCount === 0
      ? "muted"
      : !blockTrackingLinks || report.trackingLinks.length > 0
        ? "warning"
        : "success";

  const trackers: PrivacyModuleVisualState = {
    protectionState: trackersProtection,
    iconTone: trackersProtection === "enabled" ? "success" : "warning",
    countTone: trackersCountTone,
  };
  const external: PrivacyModuleVisualState = {
    protectionState: externalProtection,
    iconTone: externalProtection === "enabled" ? "success" : "warning",
    countTone: externalCountTone,
  };
  const links: PrivacyModuleVisualState = {
    protectionState: linksProtection,
    iconTone: linksProtection === "enabled" ? "success" : "warning",
    countTone: linksCountTone,
  };

  return {
    allProtected:
      trackers.protectionState === "enabled" &&
      external.protectionState === "enabled" &&
      links.protectionState === "enabled",
    trackers,
    external,
    links,
  };
}
