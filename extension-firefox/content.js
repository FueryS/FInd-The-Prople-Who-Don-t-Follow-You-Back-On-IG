/**
 * On-demand content script for InstaScraper (runs only when triggered by popup
 * on https://www.instagram.com/*).
 *
 * Privacy guarantees:
 *   - Reads ONLY `ds_user_id` and `csrftoken` cookies (never sessionid/other cookies).
 *   - Reads optional own handle ONLY from <nav> / own profile path.
 *   - Fetches ONLY https://www.instagram.com/api/v1/friendships/<own_user_id>/{followers,following}/
 *     validated through ScopeGuard on every request, with fallback to scrolling
 *     the user's own profile followers/following dialogs.
 *   - Stores and emits ONLY normalized username strings and counts.
 */
(function () {
  "use strict";

  if (globalThis.__instaScraperContentLoaded) {
    return;
  }
  globalThis.__instaScraperContentLoaded = true;

  const extApi = typeof browser !== "undefined" ? browser : chrome;
  const privacy = globalThis.InstaScraperPrivacy;
  const extractor = globalThis.InstaScraperExtractor;
  const analyzer = globalThis.InstaScraperAnalyzer;

  const { ScopeGuard, PrivacyViolationError, isValidUsername, normalizeUsername, validateCookieName } =
    privacy;
  const {
    extractUsernameFromHref,
    extractUserMetaFromApiPayload,
    extractUserIdsFromApiPayload,
    extractUsernamesFromDialogElement,
    extractProfileCountsFromWebInfoPayload,
    extractProfileCountsFromHtml,
    extractOwnUsernameFromNavElement,
  } = extractor;
  const { compareFollowersAndFollowing } = analyzer;

  class ApiFallbackError extends Error {
    constructor(message) {
      super(message);
      this.name = "ApiFallbackError";
    }
  }

  class AuthRequiredError extends Error {
    constructor(message) {
      super(message);
      this.name = "AuthRequiredError";
    }
  }

  let activeAbortController = null;
  let userPkMap = {};

  const state = {
    status: "idle", // idle | scanning | completed | aborted | error
    phase: "",
    ownUsername: null,
    followersCount: 0,
    followingCount: 0,
    nonFollowers: [],
    mutuals: [],
    fans: [],
    userMeta: {},
    counts: {
      following: 0,
      followers: 0,
      nonFollowers: 0,
      mutuals: 0,
      fans: 0,
    },
    countsChecked: 0,
    countsTotal: 0,
    countsSucceeded: 0,
    countsFailed: 0,
    countsDiagnostic: null,
    usedFallback: false,
    error: null,
  };

  function cloneUserMeta(metaMap) {
    const out = {};
    for (const [uname, entry] of Object.entries(metaMap || {})) {
      if (entry && typeof entry === "object") {
        out[uname] = {
          isVerified:
            typeof entry.isVerified === "boolean" ? entry.isVerified : null,
          followerCount:
            typeof entry.followerCount === "number" &&
            Number.isFinite(entry.followerCount) &&
            entry.followerCount >= 0
              ? Math.floor(entry.followerCount)
              : null,
        };
      }
    }
    return out;
  }

  function mergeUserMeta(targetMap, incomingMap) {
    for (const [uname, entry] of Object.entries(incomingMap || {})) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const prev = targetMap[uname] || {
        isVerified: null,
        followerCount: null,
      };
      targetMap[uname] = {
        isVerified:
          typeof entry.isVerified === "boolean"
            ? entry.isVerified
            : prev.isVerified,
        followerCount:
          typeof entry.followerCount === "number" &&
          Number.isFinite(entry.followerCount) &&
          entry.followerCount >= 0
            ? Math.floor(entry.followerCount)
            : prev.followerCount,
      };
    }
  }

  function getPublicState() {
    return {
      status: state.status,
      phase: state.phase,
      ownUsername: state.ownUsername,
      followersCount: state.followersCount,
      followingCount: state.followingCount,
      nonFollowers: [...state.nonFollowers],
      mutuals: [...state.mutuals],
      fans: [...state.fans],
      userMeta: cloneUserMeta(state.userMeta),
      counts: { ...state.counts },
      countsChecked: state.countsChecked,
      countsTotal: state.countsTotal,
      countsSucceeded: state.countsSucceeded,
      countsFailed: state.countsFailed,
      countsDiagnostic: state.countsDiagnostic,
      usedFallback: state.usedFallback,
      error: state.error,
    };
  }

  function broadcastProgress() {
    try {
      const maybePromise = extApi.runtime.sendMessage({
        type: "SCAN_PROGRESS",
        state: getPublicState(),
      });
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => {});
      }
    } catch {
      // Popup may be closed; ignore.
    }
  }

  function readCookieByExactName(targetName) {
    validateCookieName(targetName);
    const raw = document.cookie || "";
    const pairs = raw.split(";");
    for (const pair of pairs) {
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) {
        continue;
      }
      const key = pair.slice(0, eqIdx).trim();
      if (key === targetName) {
        const val = pair.slice(eqIdx + 1).trim();
        try {
          return decodeURIComponent(val);
        } catch {
          return val;
        }
      }
    }
    return null;
  }

  function discoverOwnUsernameOptional() {
    const nav = document.querySelector('nav, [role="navigation"]');
    if (nav) {
      const fromNav = extractOwnUsernameFromNavElement(nav);
      if (fromNav) {
        return fromNav;
      }
    }

    // If the user is already on their own profile or followers/following URL,
    // extract the first path segment only if it is a valid non-reserved handle.
    const segments = window.location.pathname.split("/").filter(Boolean);
    if (
      segments.length === 1 ||
      (segments.length === 2 &&
        (segments[1].toLowerCase() === "followers" ||
          segments[1].toLowerCase() === "following"))
    ) {
      const candidate = extractUsernameFromHref("/" + segments[0] + "/");
      if (candidate) {
        return candidate;
      }
    }
    return null;
  }

  function readWwwClaim() {
    try {
      const storage =
        typeof window !== "undefined" && window.sessionStorage
          ? window.sessionStorage
          : typeof globalThis !== "undefined" && globalThis.sessionStorage
          ? globalThis.sessionStorage
          : null;
      const val = storage && storage.getItem("www-claim-v2");
      if (val && typeof val === "string") {
        return val;
      }
    } catch {
      // Ignore storage access errors.
    }
    return "0";
  }

  function updateWwwClaimFromResponse(response) {
    try {
      const claim =
        response &&
        response.headers &&
        typeof response.headers.get === "function"
          ? response.headers.get("x-ig-set-www-claim")
          : null;
      if (!claim) {
        return;
      }
      const storage =
        typeof window !== "undefined" && window.sessionStorage
          ? window.sessionStorage
          : typeof globalThis !== "undefined" && globalThis.sessionStorage
          ? globalThis.sessionStorage
          : null;
      if (storage) {
        storage.setItem("www-claim-v2", claim);
      }
    } catch {
      // Ignore storage access errors.
    }
  }

  function buildApiHeaders(csrfToken, acceptHeader = "application/json") {
    const headers = {
      Accept: acceptHeader,
      "X-Requested-With": "XMLHttpRequest",
      "X-IG-App-ID": "936619743392459",
      "X-ASBD-ID": "129477",
      "X-IG-WWW-Claim": readWwwClaim(),
    };
    if (csrfToken) {
      headers["X-CSRFToken"] = csrfToken;
    }
    return headers;
  }

  function randomDelayMs(minMs, maxMs) {
    return Math.floor(minMs + Math.random() * (maxMs - minMs));
  }

  function sleepAbortable(ms, signal) {
    if (signal && signal.aborted) {
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
        resolve();
      }, ms);

      function onAbort() {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      }

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  async function fetchFriendshipsList(
    guard,
    kind,
    ownUserId,
    csrfToken,
    signal,
    onProgress
  ) {
    const collected = new Set();
    let cursor = null;
    let page = 0;

    while (true) {
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      page += 1;

      const params = new URLSearchParams({
        count: "50",
        search_surface: "follow_list_page",
      });
      if (cursor) {
        params.set("max_id", cursor);
      }

      const url = `https://www.instagram.com/api/v1/friendships/${ownUserId}/${kind}/?${params.toString()}`;
      guard.validateApiUrl(url);

      const headers = buildApiHeaders(csrfToken, "application/json");

      let response = await fetch(url, {
        method: "GET",
        credentials: "include",
        referrer: "https://www.instagram.com/",
        redirect: "manual",
        headers,
        signal,
      });
      updateWwwClaimFromResponse(response);

      if (response.status === 429) {
        state.phase = `Rate limited on ${kind} (page ${page}); waiting politely...`;
        broadcastProgress();
        await sleepAbortable(5000, signal);
        response = await fetch(url, {
          method: "GET",
          credentials: "include",
          referrer: "https://www.instagram.com/",
          redirect: "manual",
          headers: buildApiHeaders(csrfToken, "application/json"),
          signal,
        });
        updateWwwClaimFromResponse(response);
      }

      if (response.type === "opaqueredirect") {
        throw new ApiFallbackError(
          `Friendships API redirected for ${kind}; falling back to dialog.`
        );
      }

      if (response.status === 401) {
        throw new AuthRequiredError(
          "Instagram session is not authenticated. Please log in and try again."
        );
      }

      if (!response.ok) {
        throw new ApiFallbackError(
          `Friendships API returned HTTP ${response.status} for ${kind}.`
        );
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (!contentType.includes("json")) {
        throw new ApiFallbackError(
          `Expected JSON response for ${kind}, received ${contentType || "unknown"}.`
        );
      }

      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new ApiFallbackError(`Failed to parse ${kind} JSON response.`);
      }

      if (!payload || !Array.isArray(payload.users)) {
        if (payload && payload.require_login) {
          throw new AuthRequiredError(
            "Instagram requires login. Please sign in and retry."
          );
        }
        throw new ApiFallbackError(
          `Unexpected ${kind} API payload structure.`
        );
      }

      const { usernames, nextMaxId, userMeta } = extractUserMetaFromApiPayload(
        payload,
        {
          ownUsername: guard.ownUsername,
        }
      );
      Object.assign(userPkMap, extractUserIdsFromApiPayload(payload));
      // Drop payload reference promptly.
      payload = null;

      mergeUserMeta(state.userMeta, userMeta);
      for (const uname of usernames) {
        collected.add(uname);
      }
      onProgress(collected.size, page, Array.from(collected));

      if (!nextMaxId || nextMaxId === cursor) {
        break;
      }
      cursor = nextMaxId;

      await sleepAbortable(randomDelayMs(900, 1700), signal);
    }

    return Array.from(collected);
  }

  function findDialogScrollContainer(dialog) {
    const divs = dialog.querySelectorAll("div");
    let best = null;
    let bestHeight = 0;

    for (const div of divs) {
      const style = window.getComputedStyle(div);
      const overflowY = style ? style.overflowY : "";
      const isScrollable =
        (overflowY === "auto" || overflowY === "scroll") &&
        div.scrollHeight > div.clientHeight + 4;
      if (isScrollable && div.scrollHeight > bestHeight) {
        bestHeight = div.scrollHeight;
        best = div;
      }
    }

    if (!best) {
      for (const div of divs) {
        if (
          div.scrollHeight > div.clientHeight + 20 &&
          div.scrollHeight > bestHeight
        ) {
          bestHeight = div.scrollHeight;
          best = div;
        }
      }
    }
    return best;
  }

  function closeOpenDialog() {
    const dialog = document.querySelector('div[role="dialog"]');
    if (!dialog) {
      return;
    }
    const closeBtn = dialog.querySelector(
      'button[aria-label="Close" i], svg[aria-label="Close" i]'
    );
    if (closeBtn) {
      const clickable = closeBtn.closest("button") || closeBtn;
      if (typeof clickable.click === "function") {
        clickable.click();
        return;
      }
    }
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })
    );
  }

  async function waitForSelector(selector, timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const el = document.querySelector(selector);
      if (el) {
        return el;
      }
      await sleepAbortable(250, signal);
    }
    return null;
  }

  function findOwnTabLink(ownUsername, kind) {
    const anchors = document.querySelectorAll("a[href]");
    for (const anchor of anchors) {
      const href = anchor.getAttribute("href") || "";
      const cleaned = href.split("?")[0].replace(/\/+$/, "").toLowerCase();
      if (cleaned === `/${ownUsername}/${kind}`) {
        return anchor;
      }
    }
    return null;
  }

  async function ensureOwnProfileInSpa(guard, signal) {
    const ownUsername = guard.ownUsername;
    if (!ownUsername) {
      throw new ApiFallbackError(
        "Own username is unknown for dialog fallback. Open your Instagram profile page and try again."
      );
    }

    if (findOwnTabLink(ownUsername, "followers") || findOwnTabLink(ownUsername, "following")) {
      return;
    }

    const nav = document.querySelector('nav, [role="navigation"]');
    if (nav) {
      const profileLink = Array.from(nav.querySelectorAll('a[href^="/"]')).find(
        (a) => extractUsernameFromHref(a.getAttribute("href") || "") === ownUsername
      );
      if (profileLink) {
        const resolved = new URL(
          profileLink.getAttribute("href"),
          "https://www.instagram.com"
        ).toString();
        guard.validateNavigationUrl(resolved);
        profileLink.click();

        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          if (
            findOwnTabLink(ownUsername, "followers") ||
            findOwnTabLink(ownUsername, "following")
          ) {
            return;
          }
          await sleepAbortable(250, signal);
        }
      }
    }

    throw new ApiFallbackError(
      `Could not open @${ownUsername} profile in current tab. Navigate to https://www.instagram.com/${ownUsername}/ and scan again.`
    );
  }

  function collectDialogVerifiedMap(dialog, ownUsername) {
    const map = {};
    if (!dialog || typeof dialog.querySelectorAll !== "function") {
      return map;
    }
    const verifiedIcons = dialog.querySelectorAll(
      'svg[aria-label="Verified" i], [title="Verified" i]'
    );
    for (const icon of verifiedIcons) {
      let node = icon.parentElement;
      for (let depth = 0; depth < 6 && node && node !== dialog; depth += 1) {
        const anchors = node.querySelectorAll
          ? node.querySelectorAll("a[href]")
          : [];
        if (anchors.length > 0 && anchors.length <= 4) {
          for (const a of anchors) {
            const uname = extractUsernameFromHref(a.getAttribute("href") || "");
            if (uname && uname !== ownUsername) {
              map[uname] = { isVerified: true, followerCount: null };
            }
          }
          break;
        }
        node = node.parentElement;
      }
    }
    return map;
  }

  async function scrapeViaOwnDialog(guard, kind, signal, onProgress) {
    await ensureOwnProfileInSpa(guard, signal);
    const ownUsername = guard.ownUsername;

    closeOpenDialog();
    await sleepAbortable(300, signal);

    const link = findOwnTabLink(ownUsername, kind);
    if (!link) {
      throw new ApiFallbackError(
        `Could not locate your ${kind} link on @${ownUsername}'s profile.`
      );
    }
    const targetUrl = new URL(
      link.getAttribute("href"),
      "https://www.instagram.com"
    ).toString();
    guard.validateNavigationUrl(targetUrl);
    link.click();

    const dialog = await waitForSelector('div[role="dialog"]', 8000, signal);
    if (!dialog) {
      throw new ApiFallbackError(
        `Timed out waiting for ${kind} dialog to open.`
      );
    }

    const collected = new Set();
    let idleRounds = 0;
    const maxIdleScrolls = 6;

    while (idleRounds < maxIdleScrolls) {
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const prevSize = collected.size;
      const batch = extractUsernamesFromDialogElement(dialog, {
        ownUsername,
        stopAtSuggested: true,
      });
      mergeUserMeta(
        state.userMeta,
        collectDialogVerifiedMap(dialog, ownUsername)
      );
      for (const uname of batch) {
        collected.add(uname);
      }

      onProgress(collected.size, Array.from(collected));

      if (collected.size > prevSize) {
        idleRounds = 0;
      } else {
        idleRounds += 1;
      }

      const scroller = findDialogScrollContainer(dialog);
      let atBottom = true;
      if (scroller) {
        const step = Math.max(Math.floor(scroller.clientHeight * 0.85), 360);
        const beforeTop = scroller.scrollTop;
        scroller.scrollTop = Math.min(
          scroller.scrollTop + step,
          scroller.scrollHeight
        );
        atBottom =
          scroller.scrollTop + scroller.clientHeight >=
            scroller.scrollHeight - 8 && scroller.scrollTop === beforeTop;
      }

      const loading = Boolean(
        dialog.querySelector(
          '[role="progressbar"], svg[aria-label*="Loading" i]'
        )
      );
      if (atBottom && !loading && idleRounds >= 2) {
        break;
      }

      await sleepAbortable(randomDelayMs(1100, 2100), signal);
    }

    closeOpenDialog();
    return Array.from(collected);
  }

  async function collectList(
    guard,
    kind,
    ownUserId,
    csrfToken,
    signal,
    onProgress
  ) {
    try {
      return await fetchFriendshipsList(
        guard,
        kind,
        ownUserId,
        csrfToken,
        signal,
        onProgress
      );
    } catch (err) {
      if (
        err instanceof AuthRequiredError ||
        err instanceof PrivacyViolationError ||
        err.name === "AbortError"
      ) {
        throw err;
      }
      state.usedFallback = true;
      state.phase = `API fallback: scrolling own ${kind} dialog...`;
      broadcastProgress();
      return await scrapeViaOwnDialog(guard, kind, signal, (count, items) =>
        onProgress(count, 0, items)
      );
    }
  }

  function parseMaxFollowersOption(raw) {
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return null;
    }
    return Math.floor(parsed);
  }

  async function fetchCountFromEndpoint(
    guard,
    url,
    expectedUsername,
    csrfToken,
    signal
  ) {
    guard.validateProfileCountApiUrl(url);

    let response;
    try {
      response = await fetch(url, {
        method: "GET",
        credentials: "include",
        referrer: "https://www.instagram.com/",
        redirect: "manual",
        headers: buildApiHeaders(csrfToken, "*/*"),
        signal,
      });
    } catch (err) {
      if ((signal && signal.aborted) || (err && err.name === "AbortError")) {
        throw err;
      }
      return { ok: false, status: 0, rateLimited: false, counts: null };
    }
    updateWwwClaimFromResponse(response);

    if (response.status === 429) {
      return { ok: false, status: 429, rateLimited: true, counts: null };
    }

    if (response.type === "opaqueredirect" || !response.ok) {
      return {
        ok: false,
        status: response.status || 0,
        rateLimited: false,
        counts: null,
      };
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("json")) {
      return { ok: false, status: response.status, rateLimited: false, counts: null };
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, status: response.status, rateLimited: false, counts: null };
    }

    const counts = extractProfileCountsFromWebInfoPayload(
      payload,
      expectedUsername
    );
    payload = null;
    if (!counts || typeof counts.followerCount !== "number") {
      return { ok: false, status: response.status, rateLimited: false, counts };
    }
    return { ok: true, status: response.status, rateLimited: false, counts };
  }

  async function fetchCountFromHtmlPage(
    guard,
    username,
    signal,
    endpointState = null
  ) {
    const pageUrl = `https://www.instagram.com/${encodeURIComponent(
      username
    )}/`;
    guard.validateProfileCountPageUrl(pageUrl);

    const tryHtmlFetch = async (credentialsMode) => {
      const doFetch = async () =>
        fetch(pageUrl, {
          method: "GET",
          credentials: credentialsMode,
          referrer: "https://www.instagram.com/",
          redirect: "manual",
          headers: {
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
          signal,
        });

      let response;
      try {
        response = await doFetch();
      } catch (err) {
        if ((signal && signal.aborted) || (err && err.name === "AbortError")) {
          throw err;
        }
        return {
          ok: false,
          status: 0,
          redirected: false,
          rateLimited: false,
          reason: `${credentialsMode}:network-error`,
          counts: null,
        };
      }

      if (response.status === 429) {
        state.phase = `Rate limited checking @${username}; waiting politely...`;
        broadcastProgress();
        await sleepAbortable(4000, signal);
        try {
          response = await doFetch();
        } catch (err) {
          if ((signal && signal.aborted) || (err && err.name === "AbortError")) {
            throw err;
          }
          return {
            ok: false,
            status: 0,
            redirected: false,
            rateLimited: true,
            reason: `${credentialsMode}:429`,
            counts: null,
          };
        }
        if (response.status === 429) {
          return {
            ok: false,
            status: 429,
            redirected: false,
            rateLimited: true,
            reason: `${credentialsMode}:429`,
            counts: null,
          };
        }
      }

      if (response.type === "opaqueredirect") {
        return {
          ok: false,
          status: response.status || 302,
          redirected: true,
          rateLimited: false,
          reason: `${credentialsMode}:redirect`,
          counts: null,
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status || 0,
          redirected: false,
          rateLimited: false,
          reason: `${credentialsMode}:http-${response.status || 0}`,
          counts: null,
        };
      }

      const contentType = (
        response.headers.get("content-type") || ""
      ).toLowerCase();
      if (contentType && !contentType.includes("html")) {
        return {
          ok: false,
          status: response.status,
          redirected: false,
          rateLimited: false,
          reason: `${credentialsMode}:non-html`,
          counts: null,
        };
      }

      let html = null;
      try {
        html = await response.text();
      } catch {
        return {
          ok: false,
          status: response.status,
          redirected: false,
          rateLimited: false,
          reason: `${credentialsMode}:read-error`,
          counts: null,
        };
      }

      const counts = extractProfileCountsFromHtml(html, username);
      html = null;
      if (!counts || typeof counts.followerCount !== "number") {
        return {
          ok: false,
          status: response.status,
          redirected: false,
          rateLimited: false,
          reason: `${credentialsMode}:no-count-in-html`,
          counts: null,
        };
      }
      return {
        ok: true,
        status: response.status,
        redirected: false,
        rateLimited: false,
        reason: null,
        counts,
      };
    };

    if (!endpointState || !endpointState.skipAnonHtml) {
      let anon = await tryHtmlFetch("omit");
      if (!anon.ok && anon.reason === "omit:no-count-in-html") {
        // Instagram's edge occasionally serves an empty SPA shell for omit requests;
        // pause briefly and retry once before falling back.
        await sleepAbortable(800, signal);
        anon = await tryHtmlFetch("omit");
      }
      if (anon.ok && anon.counts) {
        if (endpointState) {
          endpointState.anonHtmlFailures = 0;
          endpointState.anonHtmlSucceeded = true;
        }
        return anon;
      }
      if (endpointState && !endpointState.anonHtmlSucceeded && anon.redirected) {
        endpointState.anonHtmlFailures += 1;
        if (endpointState.anonHtmlFailures >= 6) {
          endpointState.skipAnonHtml = true;
        }
      }
      if (anon.rateLimited) {
        return anon;
      }
      const authed = await tryHtmlFetch("include");
      if (authed.ok && authed.counts) {
        return authed;
      }
      return anon.reason ? anon : authed;
    }

    const authed = await tryHtmlFetch("include");
    return authed;
  }

  async function fetchSingleProfileCount(
    guard,
    username,
    csrfToken,
    signal,
    endpointState = null
  ) {
    let bestPartial = null;
    const mergePartial = (counts) => {
      if (!counts || typeof counts !== "object") {
        return;
      }
      if (!bestPartial) {
        bestPartial = counts;
      } else if (
        bestPartial.isVerified === null &&
        typeof counts.isVerified === "boolean"
      ) {
        bestPartial = { ...bestPartial, isVerified: counts.isVerified };
      }
    };

    let sawRateLimitOrBlock = false;
    let lastReason = null;

    // Tier 1: SSR HTML page (omit first -> fast, exact follower_count / meta count).
    const htmlRes = await fetchCountFromHtmlPage(
      guard,
      username,
      signal,
      endpointState
    );
    if (htmlRes.ok && htmlRes.counts) {
      if (endpointState) {
        endpointState.consecutiveRateLimits = 0;
      }
      return htmlRes.counts;
    }
    if (htmlRes.reason) {
      lastReason = htmlRes.reason;
    }
    if (htmlRes.rateLimited || htmlRes.redirected) {
      sawRateLimitOrBlock = true;
    }

    // Tier 2: web_profile_info API (skip quickly if 404/429/403).
    if (!endpointState || !endpointState.skipWebInfo) {
      const webInfoUrl = `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(
        username
      )}`;
      const primary = await fetchCountFromEndpoint(
        guard,
        webInfoUrl,
        username,
        csrfToken,
        signal
      );
      if (primary.ok && primary.counts) {
        if (endpointState) {
          endpointState.webInfoFailures = 0;
          endpointState.webInfoSucceeded = true;
          endpointState.consecutiveRateLimits = 0;
        }
        return primary.counts;
      }
      mergePartial(primary.counts);
      if (primary.status) {
        lastReason = `web-info:${primary.status}`;
      }
      if (primary.rateLimited) {
        sawRateLimitOrBlock = true;
      }
      if (endpointState && !endpointState.webInfoSucceeded) {
        endpointState.webInfoFailures += 1;
        if (
          primary.status === 404 ||
          primary.status === 429 ||
          endpointState.webInfoFailures >= 2
        ) {
          endpointState.skipWebInfo = true;
        }
      }
    }

    // Tier 3: users/<pk>/info/ API (if numeric pk known).
    const pk = userPkMap[username];
    if (
      pk &&
      /^[0-9]+$/.test(pk) &&
      (!endpointState || !endpointState.skipUserInfo)
    ) {
      const userInfoUrl = `https://www.instagram.com/api/v1/users/${pk}/info/`;
      const fallback = await fetchCountFromEndpoint(
        guard,
        userInfoUrl,
        username,
        csrfToken,
        signal
      );
      if (fallback.ok && fallback.counts) {
        if (endpointState) {
          endpointState.userInfoFailures = 0;
          endpointState.userInfoSucceeded = true;
          endpointState.consecutiveRateLimits = 0;
        }
        return fallback.counts;
      }
      mergePartial(fallback.counts);
      if (fallback.status) {
        lastReason = `user-info:${fallback.status}`;
      }
      if (fallback.rateLimited) {
        sawRateLimitOrBlock = true;
      }
      if (endpointState && !endpointState.userInfoSucceeded) {
        endpointState.userInfoFailures += 1;
        if (
          fallback.status === 400 ||
          fallback.status === 404 ||
          fallback.status === 429 ||
          endpointState.userInfoFailures >= 2
        ) {
          endpointState.skipUserInfo = true;
        }
      }
    }

    if (endpointState && lastReason) {
      endpointState.lastReason = lastReason;
    }

    if (endpointState && sawRateLimitOrBlock) {
      endpointState.consecutiveRateLimits += 1;
    } else if (endpointState) {
      endpointState.consecutiveRateLimits = 0;
    }

    return bestPartial;
  }

  async function enrichFollowerCounts(
    guard,
    candidates,
    options,
    csrfToken,
    signal
  ) {
    const excludeVerified = Boolean(options && options.excludeVerified);
    const pending = (candidates || []).filter((uname) => {
      const meta = state.userMeta[uname];
      if (excludeVerified && meta && meta.isVerified === true) {
        return false;
      }
      if (meta && typeof meta.followerCount === "number") {
        return false;
      }
      return true;
    });

    state.countsChecked = 0;
    state.countsTotal = pending.length;
    state.countsSucceeded = 0;
    state.countsFailed = 0;
    state.countsDiagnostic = null;

    if (pending.length === 0) {
      return;
    }

    guard.setAllowFollowerCountLookup(true);

    const endpointState = {
      webInfoFailures: 0,
      webInfoSucceeded: false,
      skipWebInfo: false,
      userInfoFailures: 0,
      userInfoSucceeded: false,
      skipUserInfo: false,
      anonHtmlFailures: 0,
      anonHtmlSucceeded: false,
      skipAnonHtml: false,
      consecutiveRateLimits: 0,
      lastReason: null,
    };

    const retryQueue = [];
    let nextIdx = 0;
    let processedCount = 0;
    let shouldAbortBatch = false;
    let throttleDown = false;
    const workerCount = Math.min(2, pending.length);

    async function runWorker(workerId) {
      if (workerId > 0) {
        await sleepAbortable(250, signal);
      }
      while (!shouldAbortBatch) {
        if (signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (throttleDown && workerId > 0) {
          return;
        }
        if (nextIdx >= pending.length) {
          return;
        }
        const idx = nextIdx;
        nextIdx += 1;
        const uname = pending[idx];

        state.phase = `Checking follower counts (${processedCount + 1}/${pending.length})...`;
        broadcastProgress();

        const info = await fetchSingleProfileCount(
          guard,
          uname,
          csrfToken,
          signal,
          endpointState
        );
        if (info && typeof info.followerCount === "number") {
          state.countsSucceeded += 1;
          mergeUserMeta(state.userMeta, {
            [uname]: {
              isVerified: info.isVerified,
              followerCount: info.followerCount,
            },
          });
        } else {
          state.countsFailed += 1;
          retryQueue.push(uname);
          if (endpointState.consecutiveRateLimits > 0) {
            throttleDown = true;
          }
          if (info) {
            mergeUserMeta(state.userMeta, {
              [uname]: {
                isVerified: info.isVerified,
                followerCount: null,
              },
            });
          }
        }
        if (endpointState.lastReason) {
          state.countsDiagnostic = endpointState.lastReason;
        }
        processedCount += 1;
        state.countsChecked = processedCount;
        broadcastProgress();

        if (
          endpointState.consecutiveRateLimits >= 5 &&
          state.countsSucceeded === 0
        ) {
          shouldAbortBatch = true;
          return;
        }

        if (nextIdx < pending.length) {
          const delay = throttleDown
            ? randomDelayMs(750, 1250)
            : randomDelayMs(350, 650);
          await sleepAbortable(delay, signal);
        }
      }
    }

    const workers = [];
    for (let w = 0; w < workerCount; w += 1) {
      workers.push(runWorker(w));
    }
    await Promise.all(workers);

    if (shouldAbortBatch && processedCount < pending.length) {
      state.countsFailed += pending.length - processedCount;
    }

    // Auto-retry transient per-account misses once when lookups are generally working.
    if (retryQueue.length > 0 && state.countsSucceeded > 0 && !signal.aborted) {
      await sleepAbortable(900, signal);
      endpointState.skipAnonHtml = false;
      endpointState.consecutiveRateLimits = 0;

      for (let idx = 0; idx < retryQueue.length; idx += 1) {
        if (signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const uname = retryQueue[idx];
        state.phase = `Retrying missed follower counts (${idx + 1}/${retryQueue.length})...`;
        broadcastProgress();

        const info = await fetchSingleProfileCount(
          guard,
          uname,
          csrfToken,
          signal,
          endpointState
        );
        if (info && typeof info.followerCount === "number") {
          state.countsSucceeded += 1;
          state.countsFailed = Math.max(0, state.countsFailed - 1);
          mergeUserMeta(state.userMeta, {
            [uname]: {
              isVerified: info.isVerified,
              followerCount: info.followerCount,
            },
          });
          broadcastProgress();
        }

        if (idx + 1 < retryQueue.length) {
          await sleepAbortable(randomDelayMs(550, 950), signal);
        }
      }
    }
  }

  async function runScan(scanOptions = {}) {
    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    const { signal } = controller;

    const maxFollowers = parseMaxFollowersOption(scanOptions.maxFollowers);
    const excludeVerified = Boolean(scanOptions.excludeVerified);

    state.status = "scanning";
    state.phase = "Checking Instagram session...";
    state.ownUsername = null;
    state.followersCount = 0;
    state.followingCount = 0;
    state.nonFollowers = [];
    state.mutuals = [];
    state.fans = [];
    state.userMeta = {};
    userPkMap = {};
    state.counts = {
      following: 0,
      followers: 0,
      nonFollowers: 0,
      mutuals: 0,
      fans: 0,
    };
    state.countsChecked = 0;
    state.countsTotal = 0;
    state.countsSucceeded = 0;
    state.countsFailed = 0;
    state.countsDiagnostic = null;
    state.usedFallback = false;
    state.error = null;
    broadcastProgress();

    try {
      const dsUserId = readCookieByExactName("ds_user_id");
      const csrfToken = readCookieByExactName("csrftoken");

      if (!dsUserId || !/^[0-9]+$/.test(dsUserId)) {
        throw new AuthRequiredError(
          "Not logged in to Instagram (ds_user_id cookie missing). Please log in on www.instagram.com and try again."
        );
      }

      const discoveredUsername = discoverOwnUsernameOptional();
      const guard = new ScopeGuard({
        ownUsername:
          discoveredUsername && isValidUsername(discoveredUsername)
            ? normalizeUsername(discoveredUsername)
            : null,
        ownUserId: dsUserId,
      });

      state.ownUsername = guard.ownUsername;
      state.phase = "Fetching followers...";
      broadcastProgress();

      const followers = await collectList(
        guard,
        "followers",
        dsUserId,
        csrfToken,
        signal,
        (count, page) => {
          state.followersCount = count;
          state.phase = page
            ? `Fetching followers (page ${page}, ${count} found)...`
            : `Scanning followers dialog (${count} found)...`;
          broadcastProgress();
        }
      );

      await sleepAbortable(randomDelayMs(1000, 1800), signal);

      state.phase = "Fetching following...";
      broadcastProgress();

      const following = await collectList(
        guard,
        "following",
        dsUserId,
        csrfToken,
        signal,
        (count, page, partialFollowing) => {
          state.followingCount = count;
          if (Array.isArray(partialFollowing)) {
            const partial = compareFollowersAndFollowing(
              followers,
              partialFollowing,
              {
                ownUsername: guard.ownUsername,
              }
            );
            state.nonFollowers = partial.nonFollowers;
            state.mutuals = partial.mutuals;
            state.fans = partial.fans;
            state.counts = partial.counts;
          }
          state.phase = page
            ? `Fetching following (page ${page}, ${count} found)...`
            : `Scanning following dialog (${count} found)...`;
          broadcastProgress();
        }
      );

      const result = compareFollowersAndFollowing(followers, following, {
        ownUsername: guard.ownUsername,
      });

      state.ownUsername = result.ownUsername;
      state.followersCount = result.counts.followers;
      state.followingCount = result.counts.following;
      state.nonFollowers = result.nonFollowers;
      state.mutuals = result.mutuals;
      state.fans = result.fans;
      state.counts = result.counts;

      if (maxFollowers !== null && result.nonFollowers.length > 0) {
        await enrichFollowerCounts(
          guard,
          result.nonFollowers,
          { excludeVerified },
          csrfToken,
          signal
        );
      }

      state.status = "completed";
      if (
        maxFollowers !== null &&
        state.countsChecked > 0 &&
        state.countsSucceeded === 0
      ) {
        state.phase =
          "Done — follower count lookups failed; unverified accounts remain hidden while Followers < filter is active.";
      } else if (
        maxFollowers !== null &&
        state.countsFailed > 0
      ) {
        state.phase = `Done — loaded ${state.countsSucceeded}/${state.countsTotal} counts (${state.countsFailed} failed & hidden)`;
      } else {
        state.phase = `Done — ${result.counts.nonFollowers} not following back`;
      }
      state.error = null;
      broadcastProgress();
    } catch (err) {
      if (err && err.name === "AbortError") {
        state.status = "aborted";
        state.phase = "Scan stopped by user.";
        state.error = null;
      } else {
        state.status = "error";
        state.error =
          err && err.message ? err.message : "Unexpected error during scan.";
        state.phase = "Scan failed.";
      }
      broadcastProgress();
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  async function runFollowerCountFetch(options = {}) {
    if (state.nonFollowers.length === 0) {
      return;
    }
    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    const { signal } = controller;

    const excludeVerified = Boolean(options.excludeVerified);
    state.status = "scanning";
    state.error = null;
    state.countsChecked = 0;
    state.countsSucceeded = 0;
    state.countsFailed = 0;
    state.countsDiagnostic = null;
    state.phase = "Checking follower counts...";
    broadcastProgress();

    try {
      const dsUserId = readCookieByExactName("ds_user_id");
      const csrfToken = readCookieByExactName("csrftoken");
      if (!dsUserId || !/^[0-9]+$/.test(dsUserId)) {
        throw new AuthRequiredError(
          "Not logged in to Instagram (ds_user_id cookie missing). Please log in on www.instagram.com and try again."
        );
      }
      const guard = new ScopeGuard({
        ownUsername: state.ownUsername,
        ownUserId: dsUserId,
        allowFollowerCountLookup: true,
      });

      await enrichFollowerCounts(
        guard,
        state.nonFollowers,
        { excludeVerified },
        csrfToken,
        signal
      );

      state.status = "completed";
      if (state.countsChecked > 0 && state.countsSucceeded === 0) {
        state.phase =
          "Instagram blocked follower count lookups right now; try again later.";
      } else {
        state.phase = `Done — loaded counts for ${state.countsSucceeded}/${state.countsTotal} accounts`;
      }
      state.error = null;
      broadcastProgress();
    } catch (err) {
      if (err && err.name === "AbortError") {
        state.status = "completed";
        state.phase = "Follower count lookup stopped.";
        state.error = null;
      } else {
        state.status = "error";
        state.error =
          err && err.message
            ? err.message
            : "Unexpected error checking follower counts.";
        state.phase = "Follower count lookup failed.";
      }
      broadcastProgress();
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  extApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    if (message.type === "PING") {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "GET_STATE") {
      sendResponse({ ok: true, state: getPublicState() });
      return false;
    }

    if (message.type === "START_SCAN") {
      if (state.status !== "scanning") {
        void runScan(message.options || {});
      }
      sendResponse({ ok: true, state: getPublicState() });
      return false;
    }

    if (message.type === "FETCH_FOLLOWER_COUNTS") {
      if (state.status !== "scanning") {
        void runFollowerCountFetch(message.options || {});
      }
      sendResponse({ ok: true, state: getPublicState() });
      return false;
    }

    if (message.type === "ABORT_SCAN") {
      if (activeAbortController) {
        activeAbortController.abort();
      }
      if (state.status === "scanning") {
        state.status = "aborted";
        state.phase = "Scan stopped by user.";
      }
      sendResponse({ ok: true, state: getPublicState() });
      return false;
    }

    return false;
  });
})();
