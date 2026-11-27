/**
 * Strict privacy and navigation/API scope enforcement for InstaScraper extension.
 *
 * Allows ONLY:
 *   - Own profile & list pages: https://www.instagram.com/<own_username>/{,followers/,following/}
 *   - Own friendships API: https://www.instagram.com/api/v1/friendships/<own_user_id>/{followers,following}/
 *
 * Strictly blocks /direct/, /explore/, /reels/, /stories/, /p/, /accounts/,
 * other user IDs/profiles, extra cookies, and non-username user fields.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.InstaScraperPrivacy = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  class PrivacyViolationError extends Error {
    constructor(message) {
      super(message);
      this.name = "PrivacyViolationError";
    }
  }

  const ALLOWED_INSTAGRAM_HOSTS = new Set([
    "www.instagram.com",
    "instagram.com",
  ]);

  const RESERVED_INSTAGRAM_PATHS = new Set([
    "about",
    "accounts",
    "activity",
    "ads",
    "api",
    "ar",
    "audio",
    "blog",
    "business",
    "challenge",
    "channels",
    "consent",
    "creators",
    "developer",
    "direct",
    "directory",
    "download",
    "emails",
    "explore",
    "fxcal",
    "graphql",
    "help",
    "jobs",
    "legal",
    "live",
    "locations",
    "login",
    "nametag",
    "notifications",
    "oauth",
    "p",
    "press",
    "privacy",
    "reel",
    "reels",
    "safety",
    "security",
    "session",
    "settings",
    "shop",
    "signup",
    "static",
    "stories",
    "support",
    "tags",
    "terms",
    "tv",
    "your_activity",
  ]);

  const BLOCKED_PATH_PREFIXES = [
    "/direct",
    "/explore",
    "/reels",
    "/reel",
    "/stories",
    "/p",
    "/tv",
    "/accounts",
    "/your_activity",
    "/settings",
    "/notifications",
    "/activity",
    "/graphql",
    "/api/graphql",
    "/api/v1/direct_v2",
    "/api/v1/direct",
    "/api/v1/feed",
    "/api/v1/clips",
    "/api/v1/news",
    "/api/v1/accounts",
    "/api/v1/media",
    "/api/v1/discover",
    "/api/v1/stories",
    "/api/v1/reels",
    "/api/v1/notifications",
    "/api/v1/highlights",
    "/api/v1/live",
    "/api/v1/comments",
    "/api/v1/usertags",
    "/api/v1/collections",
    "/api/v1/archive",
    "/api/v1/users",
  ];

  const ALLOWED_API_QUERY_PARAMS = new Set([
    "count",
    "max_id",
    "search_surface",
  ]);
  const PROFILE_COUNT_API_PATH = "/api/v1/users/web_profile_info";

  const ALLOWED_COOKIE_NAMES = new Set(["ds_user_id", "csrftoken"]);
  const ALLOWED_USER_FIELDS = new Set(["username"]);
  const ALLOWED_META_FIELDS = new Set([
    "username",
    "isVerified",
    "followerCount",
  ]);

  const USERNAME_RE = /^[a-z0-9._]{1,30}$/;
  const NUMERIC_ID_RE = /^[0-9]+$/;
  const FRIENDSHIPS_API_RE =
    /^\/api\/v1\/friendships\/([0-9]+)\/(followers|following)\/?$/;
  const USER_INFO_API_RE = /^\/api\/v1\/users\/([0-9]+)\/info\/?$/;
  const PROFILE_PAGE_RE = /^\/([a-z0-9._]{1,30})\/?$/;
  const OWN_PROFILE_PATH_RE =
    /^\/([a-z0-9._]{1,30})(?:\/(followers|following))?\/?$/;

  function isValidUsername(username) {
    if (typeof username !== "string") {
      return false;
    }
    const candidate = username.trim().replace(/^@+/, "").trim().toLowerCase();
    if (!USERNAME_RE.test(candidate)) {
      return false;
    }
    if (candidate === "." || candidate === ".." || candidate.includes("..")) {
      return false;
    }
    if (RESERVED_INSTAGRAM_PATHS.has(candidate)) {
      return false;
    }
    return true;
  }

  function normalizeUsername(raw) {
    if (typeof raw !== "string") {
      throw new TypeError("Username must be a string.");
    }
    const cleaned = raw.trim().replace(/^@+/, "").trim().toLowerCase();
    if (!isValidUsername(cleaned)) {
      throw new Error(`Invalid Instagram username: ${JSON.stringify(raw)}`);
    }
    return cleaned;
  }

  function normalizePosixPath(rawPath) {
    const input = typeof rawPath === "string" && rawPath ? rawPath : "/";
    const prefixed = input.startsWith("/") ? input : "/" + input;
    const parts = [];
    for (const seg of prefixed.split("/")) {
      if (!seg || seg === ".") {
        continue;
      }
      if (seg === "..") {
        if (parts.length > 0) {
          parts.pop();
        }
        continue;
      }
      parts.push(seg);
    }
    return "/" + parts.join("/");
  }

  function parseAndNormalizeUrl(url) {
    if (typeof url !== "string" || !url.trim()) {
      throw new PrivacyViolationError("Empty or invalid URL is not allowed.");
    }
    let parsed;
    try {
      parsed = new URL(url.trim());
    } catch {
      throw new PrivacyViolationError(`Malformed URL is not allowed: ${url}`);
    }
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    const normPath = normalizePosixPath(parsed.pathname || "/");
    return { parsed, scheme, hostname, normPath };
  }

  function isBlockedPath(normPath) {
    const lowered = normPath.toLowerCase();
    for (const prefix of BLOCKED_PATH_PREFIXES) {
      if (lowered === prefix || lowered.startsWith(prefix + "/")) {
        return true;
      }
    }
    return false;
  }

  function validateCookieName(name) {
    if (typeof name !== "string" || !ALLOWED_COOKIE_NAMES.has(name)) {
      throw new PrivacyViolationError(
        `Blocked cookie access for ${JSON.stringify(name)}; only ds_user_id and csrftoken are permitted.`
      );
    }
    return name;
  }

  function assertNoExtraFields(record, allowedKeys = ALLOWED_USER_FIELDS) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new PrivacyViolationError("Expected an object record.");
    }
    const allowed =
      allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys);
    for (const key of Object.keys(record)) {
      if (!allowed.has(key)) {
        throw new PrivacyViolationError(
          `Blocked extra field ${JSON.stringify(key)}; only minimal username fields are allowed.`
        );
      }
    }
    return record;
  }

  function sanitizeUserRecord(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return null;
    }
    const raw = record.username;
    if (typeof raw !== "string" || !isValidUsername(raw)) {
      return null;
    }
    return { username: normalizeUsername(raw) };
  }

  function sanitizeUserMetadata(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return null;
    }
    const raw = record.username;
    if (typeof raw !== "string" || !isValidUsername(raw)) {
      return null;
    }
    const rawVerified =
      typeof record.isVerified === "boolean"
        ? record.isVerified
        : typeof record.is_verified === "boolean"
        ? record.is_verified
        : null;
    const rawCount =
      typeof record.followerCount === "number"
        ? record.followerCount
        : typeof record.follower_count === "number"
        ? record.follower_count
        : null;
    const followerCount =
      typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 0
        ? Math.floor(rawCount)
        : null;
    return {
      username: normalizeUsername(raw),
      isVerified: rawVerified,
      followerCount,
    };
  }

  class ScopeGuard {
    constructor(optionsOrUsername = null, maybeUserId = null) {
      this._ownUsername = null;
      this._ownUserId = null;
      this._allowFollowerCountLookup = false;

      if (
        optionsOrUsername !== null &&
        typeof optionsOrUsername === "object" &&
        !Array.isArray(optionsOrUsername)
      ) {
        const {
          ownUsername = null,
          ownUserId = null,
          allowFollowerCountLookup = false,
        } = optionsOrUsername;
        this._allowFollowerCountLookup = Boolean(allowFollowerCountLookup);
        if (ownUsername !== null && ownUsername !== undefined) {
          this.setIdentity(ownUsername, ownUserId);
        } else if (ownUserId !== null && ownUserId !== undefined) {
          this.setUserId(ownUserId);
        }
      } else {
        if (optionsOrUsername !== null && optionsOrUsername !== undefined) {
          this.setIdentity(optionsOrUsername, maybeUserId);
        } else if (maybeUserId !== null && maybeUserId !== undefined) {
          this.setUserId(maybeUserId);
        }
      }
    }

    get allowFollowerCountLookup() {
      return this._allowFollowerCountLookup;
    }

    setAllowFollowerCountLookup(enabled) {
      this._allowFollowerCountLookup = Boolean(enabled);
      return this._allowFollowerCountLookup;
    }

    get ownUsername() {
      return this._ownUsername;
    }

    get ownUserId() {
      return this._ownUserId;
    }

    setIdentity(username, userId = null) {
      const normalized = normalizeUsername(username);
      if (this._ownUsername !== null && this._ownUsername !== normalized) {
        throw new PrivacyViolationError(
          `ScopeGuard is already locked to @${this._ownUsername}; refusing to switch scope to @${normalized}.`
        );
      }
      this._ownUsername = normalized;
      if (userId !== null && userId !== undefined) {
        this.setUserId(userId);
      }
      return normalized;
    }

    setUserId(userId) {
      const uid = String(userId).trim();
      if (!NUMERIC_ID_RE.test(uid)) {
        throw new Error(
          `Invalid Instagram numeric userId: ${JSON.stringify(userId)}`
        );
      }
      if (this._ownUserId !== null && this._ownUserId !== uid) {
        throw new PrivacyViolationError(
          `ScopeGuard userId mismatch (${this._ownUserId} !== ${uid}).`
        );
      }
      this._ownUserId = uid;
      return uid;
    }

    validateNavigationUrl(url, options = {}) {
      const { allowHomeDiscovery = false } = options || {};
      const { scheme, hostname, normPath } = parseAndNormalizeUrl(url);

      if (scheme !== "https") {
        throw new PrivacyViolationError(
          `Blocked non-HTTPS navigation URL: ${url}`
        );
      }
      if (!ALLOWED_INSTAGRAM_HOSTS.has(hostname)) {
        throw new PrivacyViolationError(
          `Blocked off-domain navigation URL: ${url}`
        );
      }
      if (isBlockedPath(normPath)) {
        throw new PrivacyViolationError(
          `Blocked forbidden Instagram path (${normPath}): ${url}`
        );
      }

      if (normPath === "/") {
        if (allowHomeDiscovery && this._ownUsername === null) {
          return url;
        }
        throw new PrivacyViolationError(
          "Blocked navigation to Instagram home feed."
        );
      }

      if (this._ownUsername === null) {
        throw new PrivacyViolationError(
          `Blocked navigation to ${url}: own username is not yet established.`
        );
      }

      const match = OWN_PROFILE_PATH_RE.exec(normPath.toLowerCase());
      if (!match) {
        throw new PrivacyViolationError(
          `Blocked navigation outside own profile/lists: ${url}`
        );
      }

      const targetUser = match[1];
      if (targetUser !== this._ownUsername) {
        throw new PrivacyViolationError(
          `Blocked navigation to another user's profile (@${targetUser}); only @${this._ownUsername} is allowed.`
        );
      }

      return url;
    }

    isAllowedNavigationUrl(url, options = {}) {
      try {
        this.validateNavigationUrl(url, options);
        return true;
      } catch (err) {
        if (err instanceof PrivacyViolationError) {
          return false;
        }
        throw err;
      }
    }

    validateApiUrl(url) {
      const { parsed, scheme, hostname, normPath } = parseAndNormalizeUrl(url);

      if (scheme !== "https" || !ALLOWED_INSTAGRAM_HOSTS.has(hostname)) {
        throw new PrivacyViolationError(
          `Blocked non-Instagram API URL: ${url}`
        );
      }
      if (isBlockedPath(normPath)) {
        throw new PrivacyViolationError(`Blocked forbidden API path: ${url}`);
      }

      const match = FRIENDSHIPS_API_RE.exec(normPath.toLowerCase());
      if (!match) {
        throw new PrivacyViolationError(
          `Blocked API endpoint outside own friendships followers/following scope: ${url}`
        );
      }

      const targetUserId = match[1];
      if (this._ownUserId === null) {
        throw new PrivacyViolationError(
          "Blocked friendships API call before own user ID is established."
        );
      }
      if (targetUserId !== this._ownUserId) {
        throw new PrivacyViolationError(
          `Blocked friendships API call for another user ID (${targetUserId}); only ${this._ownUserId} is allowed.`
        );
      }

      for (const param of parsed.searchParams.keys()) {
        if (!ALLOWED_API_QUERY_PARAMS.has(param)) {
          throw new PrivacyViolationError(
            `Blocked unexpected API query parameter ${JSON.stringify(param)} on ${url}`
          );
        }
      }

      return url;
    }

    isAllowedApiUrl(url) {
      try {
        this.validateApiUrl(url);
        return true;
      } catch (err) {
        if (err instanceof PrivacyViolationError) {
          return false;
        }
        throw err;
      }
    }

    isAllowedFriendshipsResponse(url) {
      return this.isAllowedApiUrl(url);
    }

    validateProfileCountApiUrl(url) {
      if (!this._allowFollowerCountLookup) {
        throw new PrivacyViolationError(
          `Blocked profile follower-count lookup (filter disabled): ${url}`
        );
      }

      const { parsed, scheme, hostname, normPath } = parseAndNormalizeUrl(url);

      if (scheme !== "https" || !ALLOWED_INSTAGRAM_HOSTS.has(hostname)) {
        throw new PrivacyViolationError(
          `Blocked non-Instagram profile count API URL: ${url}`
        );
      }
      const lowerPath = normPath.toLowerCase();
      if (lowerPath === PROFILE_COUNT_API_PATH) {
        const keys = Array.from(parsed.searchParams.keys());
        if (keys.length !== 1 || keys[0] !== "username") {
          throw new PrivacyViolationError(
            `Blocked unexpected query parameters on web_profile_info: ${url}`
          );
        }

        const targetUsername = parsed.searchParams.get("username") || "";
        if (!isValidUsername(targetUsername)) {
          throw new PrivacyViolationError(
            `Blocked invalid or reserved username in web_profile_info: ${targetUsername}`
          );
        }
        return url;
      }

      if (USER_INFO_API_RE.test(lowerPath)) {
        const keys = Array.from(parsed.searchParams.keys());
        if (keys.length > 0) {
          throw new PrivacyViolationError(
            `Blocked unexpected query parameters on users info API: ${url}`
          );
        }
        return url;
      }

      throw new PrivacyViolationError(
        `Blocked profile API endpoint outside web_profile_info or users info: ${url}`
      );
    }

    isAllowedProfileCountApiUrl(url) {
      try {
        this.validateProfileCountApiUrl(url);
        return true;
      } catch (err) {
        if (err instanceof PrivacyViolationError) {
          return false;
        }
        throw err;
      }
    }

    validateProfileCountPageUrl(url) {
      if (!this._allowFollowerCountLookup) {
        throw new PrivacyViolationError(
          `Blocked profile follower-count page lookup (filter disabled): ${url}`
        );
      }

      const { parsed, scheme, hostname, normPath } = parseAndNormalizeUrl(url);

      if (scheme !== "https" || !ALLOWED_INSTAGRAM_HOSTS.has(hostname)) {
        throw new PrivacyViolationError(
          `Blocked non-Instagram profile count page URL: ${url}`
        );
      }
      if (isBlockedPath(normPath)) {
        throw new PrivacyViolationError(
          `Blocked forbidden profile count page path (${normPath}): ${url}`
        );
      }

      const keys = Array.from(parsed.searchParams.keys());
      if (keys.length > 0 || parsed.search) {
        throw new PrivacyViolationError(
          `Blocked unexpected query parameters on profile count page: ${url}`
        );
      }

      const match = PROFILE_PAGE_RE.exec(normPath.toLowerCase());
      if (!match || !isValidUsername(match[1])) {
        throw new PrivacyViolationError(
          `Blocked invalid or non-profile path for follower count lookup: ${url}`
        );
      }

      return url;
    }

    isAllowedProfileCountPageUrl(url) {
      try {
        this.validateProfileCountPageUrl(url);
        return true;
      } catch (err) {
        if (err instanceof PrivacyViolationError) {
          return false;
        }
        throw err;
      }
    }

    isAllowedUrl(url, options = {}) {
      return (
        this.isAllowedApiUrl(url) ||
        this.isAllowedProfileCountApiUrl(url) ||
        this.isAllowedProfileCountPageUrl(url) ||
        this.isAllowedNavigationUrl(url, options)
      );
    }
  }

  return {
    PrivacyViolationError,
    ALLOWED_INSTAGRAM_HOSTS,
    RESERVED_INSTAGRAM_PATHS,
    BLOCKED_PATH_PREFIXES,
    ALLOWED_API_QUERY_PARAMS,
    PROFILE_COUNT_API_PATH,
    ALLOWED_COOKIE_NAMES,
    ALLOWED_USER_FIELDS,
    ALLOWED_META_FIELDS,
    ScopeGuard,
    isValidUsername,
    normalizeUsername,
    normalizePosixPath,
    validateCookieName,
    assertNoExtraFields,
    sanitizeUserRecord,
    sanitizeUserMetadata,
  };
});
