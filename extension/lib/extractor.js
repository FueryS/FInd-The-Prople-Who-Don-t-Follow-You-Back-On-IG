/**
 * Pure username extraction helpers for Instagram API JSON, dialog DOM, and HTML.
 *
 * Strictly extracts ONLY Instagram username strings (plus pagination cursors
 * for API payloads). Never reads or retains full_name, profile_pic_url, bios,
 * emails, posts, stories, or direct messages.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./privacy.js"));
  } else {
    root.InstaScraperExtractor = factory(root.InstaScraperPrivacy);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (privacy) {
  "use strict";

  const { ALLOWED_INSTAGRAM_HOSTS, isValidUsername, normalizeUsername } =
    privacy;

  const SUGGESTED_RE = /^\s*suggested for you\s*$/i;
  const PROFILE_ALT_RE = /profile picture/i;
  const VOID_TAGS = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
  ]);

  function extractUsernameFromHref(href) {
    if (typeof href !== "string") {
      return null;
    }
    const raw = href.trim();
    if (
      !raw ||
      raw.startsWith("#") ||
      /^javascript:/i.test(raw) ||
      /^mailto:/i.test(raw)
    ) {
      return null;
    }

    let parsed;
    try {
      // Support both relative paths (/alice/) and absolute URLs.
      const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
      if (hasScheme) {
        parsed = new URL(raw);
        const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
        if (scheme !== "http" && scheme !== "https") {
          return null;
        }
        if (!ALLOWED_INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase())) {
          return null;
        }
      } else if (raw.startsWith("//")) {
        parsed = new URL("https:" + raw);
        if (!ALLOWED_INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase())) {
          return null;
        }
      } else {
        parsed = new URL(raw, "https://www.instagram.com");
      }
    } catch {
      return null;
    }

    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) {
      return null;
    }

    const candidate = segments[0];
    if (!isValidUsername(candidate)) {
      return null;
    }
    return normalizeUsername(candidate);
  }

  function dedupeUsernames(candidates, options = {}) {
    const { ownUsername = null } = options || {};
    const ownNorm =
      ownUsername && isValidUsername(ownUsername)
        ? normalizeUsername(ownUsername)
        : null;
    const seen = new Set();
    const result = [];

    for (const item of candidates || []) {
      if (typeof item !== "string" || !item) {
        continue;
      }
      if (!isValidUsername(item)) {
        continue;
      }
      const norm = normalizeUsername(item);
      if (ownNorm && norm === ownNorm) {
        continue;
      }
      if (!seen.has(norm)) {
        seen.add(norm);
        result.push(norm);
      }
    }
    return result;
  }

  function decodeHtmlEntities(str) {
    return str
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">");
  }

  function getAttributeValue(attrText, attrName) {
    const re = new RegExp(
      `(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
      "i"
    );
    const match = re.exec(attrText);
    if (!match) {
      return "";
    }
    return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? "");
  }

  function extractUsernamesFromHtml(html, options = {}) {
    const { ownUsername = null, stopAtSuggested = true } = options || {};
    if (typeof html !== "string" || !html.trim()) {
      return [];
    }

    let hasDialog = false;
    const dialogHrefs = [];
    const allHrefs = [];
    let dialogDepth = 0;
    const tagStack = [];
    let stoppedDialog = false;
    let stoppedAll = false;
    let textBuf = "";

    const flushText = () => {
      if (!textBuf) {
        return;
      }
      const text = decodeHtmlEntities(textBuf);
      textBuf = "";
      if (stopAtSuggested && SUGGESTED_RE.test(text)) {
        if (dialogDepth > 0) {
          stoppedDialog = true;
        } else {
          stoppedAll = true;
        }
      }
    };

    const tokenRe = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g;
    let match;
    while ((match = tokenRe.exec(html)) !== null) {
      const token = match[0];
      if (token.startsWith("<!--")) {
        continue;
      }
      if (!token.startsWith("<")) {
        textBuf += token;
        if (stopAtSuggested && SUGGESTED_RE.test(decodeHtmlEntities(token))) {
          if (dialogDepth > 0) {
            stoppedDialog = true;
          } else {
            stoppedAll = true;
          }
        }
        continue;
      }

      flushText();

      if (token.startsWith("</")) {
        const endMatch = /^<\/([a-zA-Z0-9:-]+)/.exec(token);
        if (!endMatch) {
          continue;
        }
        const tagL = endMatch[1].toLowerCase();
        for (let i = tagStack.length - 1; i >= 0; i--) {
          const entry = tagStack[i];
          if (entry.tag === tagL) {
            for (let j = tagStack.length - 1; j >= i; j--) {
              if (tagStack[j].isDialog && dialogDepth > 0) {
                dialogDepth -= 1;
              }
            }
            tagStack.length = i;
            break;
          }
        }
        continue;
      }

      const startMatch = /^<([a-zA-Z0-9:-]+)([\s\S]*?)(\/?)>$/.exec(token);
      if (!startMatch) {
        continue;
      }
      const tagL = startMatch[1].toLowerCase();
      const attrText = startMatch[2] || "";
      const selfClosing = Boolean(startMatch[3]) || VOID_TAGS.has(tagL);

      const role = getAttributeValue(attrText, "role").trim().toLowerCase();
      const isDialog = role === "dialog";
      if (isDialog) {
        hasDialog = true;
        dialogDepth += 1;
      }

      if (!selfClosing) {
        tagStack.push({ tag: tagL, isDialog });
      } else if (isDialog && dialogDepth > 0) {
        dialogDepth -= 1;
      }

      if (tagL === "a") {
        const href = getAttributeValue(attrText, "href");
        if (href) {
          if (!stoppedAll) {
            allHrefs.push(href);
          }
          if (dialogDepth > 0 && !stoppedDialog) {
            dialogHrefs.push(href);
          }
        }
      }
    }
    flushText();

    const hrefs = hasDialog ? dialogHrefs : allHrefs;
    const candidates = hrefs.map((href) => extractUsernameFromHref(href));
    return dedupeUsernames(candidates, { ownUsername });
  }

  function extractUsernamesFromDialogElement(dialogEl, options = {}) {
    const { ownUsername = null, stopAtSuggested = true } = options || {};
    if (!dialogEl || typeof dialogEl.querySelectorAll !== "function") {
      return [];
    }

    let suggestedEl = null;
    if (stopAtSuggested) {
      const headings = dialogEl.querySelectorAll("span, h1, h2, h3, h4, div");
      for (const el of headings) {
        if (
          el.childElementCount === 0 &&
          SUGGESTED_RE.test(el.textContent || "")
        ) {
          suggestedEl = el;
          break;
        }
      }
    }

    let suggestedY = null;
    if (suggestedEl && typeof suggestedEl.getBoundingClientRect === "function") {
      const rect = suggestedEl.getBoundingClientRect();
      if (rect && rect.height > 0) {
        suggestedY = rect.top;
      }
    }

    const anchors = dialogEl.querySelectorAll("a[href]");
    const candidates = [];
    for (const anchor of anchors) {
      if (suggestedEl) {
        if (
          typeof anchor.compareDocumentPosition === "function" &&
          typeof Node !== "undefined" &&
          (anchor.compareDocumentPosition(suggestedEl) &
            Node.DOCUMENT_POSITION_PRECEDING) !==
            0
        ) {
          break;
        }
        if (
          suggestedY !== null &&
          typeof anchor.getBoundingClientRect === "function" &&
          anchor.getBoundingClientRect().top >= suggestedY
        ) {
          break;
        }
      }
      const href = anchor.getAttribute("href") || "";
      const username = extractUsernameFromHref(href);
      if (username) {
        candidates.push(username);
      }
    }

    return dedupeUsernames(candidates, { ownUsername });
  }

  function extractUsernamesFromDomEntries(entries, options = {}) {
    const { ownUsername = null } = options || {};
    const candidates = [];

    for (const entry of entries || []) {
      if (typeof entry === "string") {
        const val = entry.trim();
        if (val.includes("/")) {
          candidates.push(extractUsernameFromHref(val));
        } else if (isValidUsername(val)) {
          candidates.push(normalizeUsername(val));
        }
        continue;
      }
      if (entry && typeof entry === "object") {
        if (typeof entry.href === "string" && entry.href.trim()) {
          candidates.push(extractUsernameFromHref(entry.href));
          continue;
        }
        if (
          typeof entry.text === "string" &&
          isValidUsername(entry.text)
        ) {
          candidates.push(normalizeUsername(entry.text));
        }
      }
    }

    return dedupeUsernames(candidates, { ownUsername });
  }

  function extractUserMetaFromApiPayload(payload, options = {}) {
    const { ownUsername = null } = options || {};
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { usernames: [], nextMaxId: null, userMeta: {} };
    }

    const ownNorm =
      ownUsername && isValidUsername(ownUsername)
        ? normalizeUsername(ownUsername)
        : null;
    const rawUsernames = [];
    const userMeta = {};
    let nextMaxId = null;

    const recordUser = (uname, isVerifiedRaw, followerCountRaw) => {
      if (typeof uname !== "string" || !isValidUsername(uname)) {
        return;
      }
      const norm = normalizeUsername(uname);
      if (ownNorm && norm === ownNorm) {
        return;
      }
      rawUsernames.push(norm);
      const prev = userMeta[norm] || { isVerified: null, followerCount: null };
      const isVerified =
        typeof isVerifiedRaw === "boolean" ? isVerifiedRaw : prev.isVerified;
      const followerCount =
        typeof followerCountRaw === "number" &&
        Number.isFinite(followerCountRaw) &&
        followerCountRaw >= 0
          ? Math.floor(followerCountRaw)
          : prev.followerCount;
      userMeta[norm] = { isVerified, followerCount };
    };

    if (Array.isArray(payload.users)) {
      for (const user of payload.users) {
        if (user && typeof user === "object") {
          recordUser(user.username, user.is_verified, user.follower_count);
        }
      }
      if (
        payload.next_max_id !== undefined &&
        payload.next_max_id !== null &&
        String(payload.next_max_id).trim() !== ""
      ) {
        nextMaxId = String(payload.next_max_id).trim();
      }
      return {
        usernames: dedupeUsernames(rawUsernames, { ownUsername }),
        nextMaxId,
        userMeta,
      };
    }

    const userObj = payload.data && payload.data.user;
    if (userObj && typeof userObj === "object") {
      for (const edgeKey of ["edge_followed_by", "edge_follow"]) {
        const edgeContainer = userObj[edgeKey];
        if (!edgeContainer || typeof edgeContainer !== "object") {
          continue;
        }
        if (Array.isArray(edgeContainer.edges)) {
          for (const edge of edgeContainer.edges) {
            const node = edge && edge.node;
            if (node && typeof node === "object") {
              const count =
                node.edge_followed_by &&
                typeof node.edge_followed_by.count === "number"
                  ? node.edge_followed_by.count
                  : node.follower_count;
              recordUser(node.username, node.is_verified, count);
            }
          }
        }
        const pageInfo = edgeContainer.page_info;
        if (
          pageInfo &&
          pageInfo.has_next_page &&
          typeof pageInfo.end_cursor === "string" &&
          pageInfo.end_cursor.trim()
        ) {
          nextMaxId = pageInfo.end_cursor.trim();
        }
        break;
      }
    }

    return {
      usernames: dedupeUsernames(rawUsernames, { ownUsername }),
      nextMaxId,
      userMeta,
    };
  }

  function extractUsernamesFromApiPayload(payload, options = {}) {
    const { usernames, nextMaxId } = extractUserMetaFromApiPayload(
      payload,
      options
    );
    return { usernames, nextMaxId };
  }

  function extractUserIdsFromApiPayload(payload) {
    const ids = {};
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return ids;
    }

    const recordId = (uname, pk) => {
      if (
        typeof uname === "string" &&
        isValidUsername(uname) &&
        pk !== undefined &&
        pk !== null &&
        /^[0-9]+$/.test(String(pk).trim())
      ) {
        ids[normalizeUsername(uname)] = String(pk).trim();
      }
    };

    if (Array.isArray(payload.users)) {
      for (const user of payload.users) {
        if (!user || typeof user !== "object") {
          continue;
        }
        recordId(user.username, user.pk ?? user.pk_id ?? user.id);
      }
    }

    const userObj = payload.data && payload.data.user;
    if (userObj && typeof userObj === "object") {
      for (const edgeKey of ["edge_followed_by", "edge_follow"]) {
        const edgeContainer = userObj[edgeKey];
        if (!edgeContainer || !Array.isArray(edgeContainer.edges)) {
          continue;
        }
        for (const edge of edgeContainer.edges) {
          const node = edge && edge.node;
          if (node && typeof node === "object") {
            recordId(node.username, node.pk ?? node.pk_id ?? node.id);
          }
        }
      }
    }
    return ids;
  }

  function extractProfileCountsFromWebInfoPayload(
    payload,
    expectedUsername = null
  ) {
    const userObj =
      (payload &&
        payload.data &&
        payload.data.xdt_api__v1__users__web_profile_info &&
        payload.data.xdt_api__v1__users__web_profile_info.user) ||
      (payload && payload.data && payload.data.user) ||
      (payload && payload.graphql && payload.graphql.user) ||
      (payload && payload.user) ||
      null;
    if (!userObj || typeof userObj !== "object") {
      return null;
    }
    const uname =
      typeof userObj.username === "string" && isValidUsername(userObj.username)
        ? normalizeUsername(userObj.username)
        : null;
    if (expectedUsername && isValidUsername(expectedUsername)) {
      if (!uname || uname !== normalizeUsername(expectedUsername)) {
        return null;
      }
    }

    const rawCount =
      userObj.edge_followed_by &&
      typeof userObj.edge_followed_by.count === "number"
        ? userObj.edge_followed_by.count
        : typeof userObj.follower_count === "number"
        ? userObj.follower_count
        : null;
    const followerCount =
      typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 0
        ? Math.floor(rawCount)
        : null;
    const isVerified =
      typeof userObj.is_verified === "boolean" ? userObj.is_verified : null;

    return {
      username: uname,
      followerCount,
      isVerified,
    };
  }

  function parseCompactFollowerCount(raw) {
    if (typeof raw === "number") {
      return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    }
    if (typeof raw !== "string") {
      return null;
    }
    const compact = raw.trim().replace(/[\s\u00a0\u202f]+/g, "");
    if (!compact) {
      return null;
    }
    const match = /^([0-9][0-9.,]*)([kmb])?$/i.exec(compact);
    if (!match) {
      return null;
    }

    const numStr = match[1];
    const suffix = (match[2] || "").toUpperCase();
    const multipliers = { "": 1, K: 1e3, M: 1e6, B: 1e9 };
    const mult = multipliers[suffix];
    if (!mult) {
      return null;
    }

    let normalized = null;
    if (suffix) {
      const hasComma = numStr.includes(",");
      const hasDot = numStr.includes(".");
      if (hasComma && hasDot) {
        const lastComma = numStr.lastIndexOf(",");
        const lastDot = numStr.lastIndexOf(".");
        if (lastComma > lastDot) {
          normalized = numStr.replace(/\./g, "").replace(",", ".");
        } else {
          normalized = numStr.replace(/,/g, "");
        }
      } else if (hasComma) {
        if (/^\d{1,3}(,\d{3})+$/.test(numStr)) {
          normalized = numStr.replace(/,/g, "");
        } else if (/^\d+,\d{1,2}$/.test(numStr)) {
          normalized = numStr.replace(",", ".");
        } else {
          return null;
        }
      } else if (hasDot) {
        if (/^\d+(\.\d{1,3})?$/.test(numStr)) {
          normalized = numStr;
        } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(numStr)) {
          normalized = numStr.replace(/\./g, "");
        } else {
          return null;
        }
      } else {
        normalized = numStr;
      }
    } else if (/^\d+$/.test(numStr)) {
      normalized = numStr;
    } else if (/^\d{1,3}(,\d{3})+$/.test(numStr)) {
      normalized = numStr.replace(/,/g, "");
    } else if (/^\d{1,3}(\.\d{3})+$/.test(numStr)) {
      normalized = numStr.replace(/\./g, "");
    } else {
      return null;
    }

    const value = Number(normalized) * mult;
    if (!Number.isFinite(value) || value < 0) {
      return null;
    }
    return Math.round(value);
  }

  function findUserCountsInJsonNode(rootNode, expectedNorm) {
    if (!rootNode || typeof rootNode !== "object") {
      return null;
    }
    const stack = [{ node: rootNode, depth: 0 }];
    let visited = 0;
    const maxNodes = 40000;

    while (stack.length > 0 && visited < maxNodes) {
      const { node, depth } = stack.pop();
      visited += 1;
      if (!node || typeof node !== "object" || depth > 30) {
        continue;
      }
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i -= 1) {
          const item = node[i];
          if (item && typeof item === "object") {
            stack.push({ node: item, depth: depth + 1 });
          }
        }
        continue;
      }

      if (typeof node.username === "string" && isValidUsername(node.username)) {
        const uname = normalizeUsername(node.username);
        const rawCount =
          node.edge_followed_by &&
          typeof node.edge_followed_by.count === "number"
            ? node.edge_followed_by.count
            : typeof node.follower_count === "number"
            ? node.follower_count
            : null;
        if (
          typeof rawCount === "number" &&
          Number.isFinite(rawCount) &&
          rawCount >= 0 &&
          (!expectedNorm || uname === expectedNorm)
        ) {
          return {
            username: uname,
            followerCount: Math.floor(rawCount),
            isVerified:
              typeof node.is_verified === "boolean" ? node.is_verified : null,
          };
        }
      }

      const keys = Object.keys(node);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const child = node[keys[i]];
        if (child && typeof child === "object") {
          stack.push({ node: child, depth: depth + 1 });
        }
      }
    }
    return null;
  }

  function extractProfileCountsFromHtml(html, expectedUsername = null) {
    if (typeof html !== "string" || !html.trim()) {
      return null;
    }
    const expectedNorm =
      expectedUsername && isValidUsername(expectedUsername)
        ? normalizeUsername(expectedUsername)
        : null;

    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let scriptMatch;
    while ((scriptMatch = scriptRe.exec(html)) !== null) {
      const attrs = scriptMatch[1] || "";
      const scriptType = getAttributeValue(attrs, "type").trim().toLowerCase();
      if (scriptType !== "application/json") {
        continue;
      }
      const body = scriptMatch[2] || "";
      if (
        !body.includes("edge_followed_by") &&
        !body.includes("follower_count")
      ) {
        continue;
      }
      try {
        const parsed = JSON.parse(body);
        const direct = extractProfileCountsFromWebInfoPayload(
          parsed,
          expectedNorm
        );
        if (direct && typeof direct.followerCount === "number") {
          return direct;
        }
        const nested = findUserCountsInJsonNode(parsed, expectedNorm);
        if (nested && typeof nested.followerCount === "number") {
          return nested;
        }
      } catch {
        // Ignore malformed JSON script tags.
      }
    }

    const metaDescriptions = [];
    const identityTexts = [];
    const canonicalUsernames = [];

    const metaRe = /<meta\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
    let metaMatch;
    while ((metaMatch = metaRe.exec(html)) !== null) {
      const attrs = metaMatch[1] || "";
      const name = getAttributeValue(attrs, "name").trim().toLowerCase();
      const prop = getAttributeValue(attrs, "property").trim().toLowerCase();
      const content = getAttributeValue(attrs, "content");
      if (!content) {
        continue;
      }
      if (name === "description" || prop === "og:description") {
        metaDescriptions.push(content);
        identityTexts.push(content);
      } else if (prop === "og:title" || name === "twitter:title") {
        identityTexts.push(content);
      } else if (prop === "og:url") {
        const uname = extractUsernameFromHref(content);
        if (uname) {
          canonicalUsernames.push(uname);
        }
      }
    }

    const linkRe = /<link\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
    let linkMatch;
    while ((linkMatch = linkRe.exec(html)) !== null) {
      const attrs = linkMatch[1] || "";
      const rel = getAttributeValue(attrs, "rel").trim().toLowerCase();
      if (rel === "canonical") {
        const href = getAttributeValue(attrs, "href");
        const uname = extractUsernameFromHref(href);
        if (uname) {
          canonicalUsernames.push(uname);
        }
      }
    }

    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    if (titleMatch && titleMatch[1]) {
      identityTexts.push(decodeHtmlEntities(titleMatch[1]));
    }

    let resolvedUsername = expectedNorm;
    if (expectedNorm) {
      let confirmed = canonicalUsernames.includes(expectedNorm);
      let sawConflictingCanonical =
        canonicalUsernames.length > 0 && !confirmed;
      if (sawConflictingCanonical) {
        return null;
      }

      const mentionedHandles = [];
      const handleRe = /\(@([a-z0-9._]{1,30})\)/gi;
      for (const txt of identityTexts) {
        let hm;
        handleRe.lastIndex = 0;
        while ((hm = handleRe.exec(txt)) !== null) {
          if (isValidUsername(hm[1])) {
            mentionedHandles.push(normalizeUsername(hm[1]));
          }
        }
      }
      if (mentionedHandles.includes(expectedNorm)) {
        confirmed = true;
      } else if (mentionedHandles.length > 0) {
        return null;
      }

      if (!confirmed) {
        return null;
      }
    } else if (canonicalUsernames.length > 0) {
      resolvedUsername = canonicalUsernames[0];
    }

    const metaFollowerRe =
      /(?:^|[\s,(])([0-9][0-9.,\u00a0\u202f]*(?:\s*[KMBkmb])?)\s+(?:Followers?|Seguidores|Abonn[eé]s|Abonnenten|Seguaci|Volgers|Takip[çc]i|Obserwuj[aą]cych)\b/i;

    for (const desc of metaDescriptions) {
      const m = metaFollowerRe.exec(desc);
      if (!m) {
        continue;
      }
      const parsedCount = parseCompactFollowerCount(m[1]);
      if (typeof parsedCount === "number") {
        return {
          username: resolvedUsername,
          followerCount: parsedCount,
          isVerified: null,
        };
      }
    }

    return null;
  }

  function extractOwnUsernameFromNavElement(navEl) {
    if (!navEl || typeof navEl.querySelectorAll !== "function") {
      return null;
    }
    const profileImg = navEl.querySelector(
      'a[href^="/"] img[alt*="profile picture" i]'
    );
    if (profileImg && typeof profileImg.closest === "function") {
      const anchor = profileImg.closest("a[href]");
      if (anchor) {
        const found = extractUsernameFromHref(anchor.getAttribute("href") || "");
        if (found) {
          return found;
        }
      }
    }

    const links = navEl.querySelectorAll('a[href^="/"]');
    for (const anchor of links) {
      const aria = (anchor.getAttribute("aria-label") || "")
        .trim()
        .toLowerCase();
      const txt = (anchor.textContent || "").trim().toLowerCase();
      if (aria === "profile" || txt === "profile") {
        const found = extractUsernameFromHref(anchor.getAttribute("href") || "");
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  function extractOwnUsernameFromNavHtml(navHtml) {
    if (typeof navHtml !== "string" || !navHtml.trim()) {
      return null;
    }
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRe.exec(navHtml)) !== null) {
      const attrs = match[1] || "";
      const inner = match[2] || "";
      const href = getAttributeValue(attrs, "href");
      const aria = getAttributeValue(attrs, "aria-label").trim().toLowerCase();
      const imgMatch = /<img\b([^>]*)>/i.exec(inner);
      const imgAlt = imgMatch ? getAttributeValue(imgMatch[1], "alt") : "";
      const plainText = inner.replace(/<[^>]+>/g, " ").trim().toLowerCase();
      if (
        aria === "profile" ||
        plainText === "profile" ||
        PROFILE_ALT_RE.test(imgAlt)
      ) {
        const found = extractUsernameFromHref(href);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  return {
    extractUsernameFromHref,
    dedupeUsernames,
    extractUsernamesFromHtml,
    extractUsernamesFromDialogElement,
    extractUsernamesFromDomEntries,
    extractUserMetaFromApiPayload,
    extractUsernamesFromApiPayload,
    extractUserIdsFromApiPayload,
    extractProfileCountsFromWebInfoPayload,
    parseCompactFollowerCount,
    extractProfileCountsFromHtml,
    extractOwnUsernameFromNavElement,
    extractOwnUsernameFromNavHtml,
  };
});
