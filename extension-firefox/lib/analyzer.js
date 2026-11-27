/**
 * Follower vs. following comparison, normalization, and username-only exports.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./privacy.js"));
  } else {
    root.InstaScraperAnalyzer = factory(root.InstaScraperPrivacy);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (privacy) {
  "use strict";

  const { isValidUsername, normalizeUsername } = privacy;

  function normalizeUsernameSet(usernames, ownNorm = null) {
    const result = new Set();
    for (const raw of usernames || []) {
      if (typeof raw !== "string") {
        continue;
      }
      const cleaned = raw.trim().replace(/^@+/, "").trim().toLowerCase();
      if (!cleaned || !isValidUsername(cleaned)) {
        continue;
      }
      const norm = normalizeUsername(cleaned);
      if (ownNorm && norm === ownNorm) {
        continue;
      }
      result.add(norm);
    }
    return result;
  }

  function compareFollowersAndFollowing(followers, following, options = {}) {
    const { ownUsername = null } = options || {};
    const ownNorm =
      ownUsername && isValidUsername(ownUsername)
        ? normalizeUsername(ownUsername)
        : null;

    const followerSet = normalizeUsernameSet(followers, ownNorm);
    const followingSet = normalizeUsernameSet(following, ownNorm);

    const nonFollowers = [];
    const mutuals = [];
    const fans = [];

    for (const user of followingSet) {
      if (followerSet.has(user)) {
        mutuals.push(user);
      } else {
        nonFollowers.push(user);
      }
    }
    for (const user of followerSet) {
      if (!followingSet.has(user)) {
        fans.push(user);
      }
    }

    const sortedFollowers = Array.from(followerSet).sort();
    const sortedFollowing = Array.from(followingSet).sort();
    nonFollowers.sort();
    mutuals.sort();
    fans.sort();

    return {
      ownUsername: ownNorm,
      followers: sortedFollowers,
      following: sortedFollowing,
      nonFollowers,
      mutuals,
      fans,
      counts: {
        following: sortedFollowing.length,
        followers: sortedFollowers.length,
        nonFollowers: nonFollowers.length,
        mutuals: mutuals.length,
        fans: fans.length,
      },
    };
  }

  function filterNonFollowers(nonFollowers, userMeta = {}, filters = {}) {
    const {
      searchQuery = "",
      maxFollowers = null,
      excludeVerified = false,
    } = filters || {};

    const query = String(searchQuery || "")
      .trim()
      .replace(/^@+/, "")
      .toLowerCase();

    let maxLimit = null;
    if (
      maxFollowers !== null &&
      maxFollowers !== undefined &&
      String(maxFollowers).trim() !== ""
    ) {
      const parsed = Number(maxFollowers);
      if (Number.isFinite(parsed) && parsed >= 0) {
        maxLimit = parsed;
      }
    }

    const metaMap = userMeta && typeof userMeta === "object" ? userMeta : {};
    const filtered = [];

    for (const uname of nonFollowers || []) {
      if (typeof uname !== "string" || !uname) {
        continue;
      }
      if (query && !uname.includes(query)) {
        continue;
      }
      const meta = metaMap[uname] || null;
      if (excludeVerified && meta && meta.isVerified === true) {
        continue;
      }
      if (maxLimit !== null) {
        if (
          !meta ||
          typeof meta.followerCount !== "number" ||
          !Number.isFinite(meta.followerCount) ||
          meta.followerCount >= maxLimit
        ) {
          continue;
        }
      }
      filtered.push(uname);
    }

    return filtered;
  }

  function summarizeFollowerCountStatus(
    nonFollowers,
    userMeta = {},
    options = {}
  ) {
    const {
      maxFollowers = null,
      excludeVerified = false,
      countsChecked = 0,
      countsSucceeded = 0,
      countsFailed = 0,
    } = options || {};

    let maxLimit = null;
    if (
      maxFollowers !== null &&
      maxFollowers !== undefined &&
      String(maxFollowers).trim() !== ""
    ) {
      const parsed = Number(maxFollowers);
      if (Number.isFinite(parsed) && parsed >= 0) {
        maxLimit = Math.floor(parsed);
      }
    }

    const list = Array.isArray(nonFollowers) ? nonFollowers : [];
    const metaMap = userMeta && typeof userMeta === "object" ? userMeta : {};

    let relevantCount = 0;
    let loadedCount = 0;
    for (const uname of list) {
      if (typeof uname !== "string" || !uname) {
        continue;
      }
      const meta = metaMap[uname] || null;
      if (excludeVerified && meta && meta.isVerified === true) {
        continue;
      }
      relevantCount += 1;
      if (
        meta &&
        typeof meta.followerCount === "number" &&
        Number.isFinite(meta.followerCount)
      ) {
        loadedCount += 1;
      }
    }

    const missingCount = Math.max(0, relevantCount - loadedCount);
    const checked = Number.isFinite(Number(countsChecked))
      ? Math.max(0, Number(countsChecked))
      : 0;
    const succeeded = Number.isFinite(Number(countsSucceeded))
      ? Math.max(0, Number(countsSucceeded))
      : 0;
    const failed = Number.isFinite(Number(countsFailed))
      ? Math.max(0, Number(countsFailed))
      : 0;

    let stateKind = "none";
    if (maxLimit !== null && list.length > 0) {
      if (missingCount === 0) {
        stateKind = "loaded_and_filtered";
      } else if (failed > 0) {
        stateKind = "lookup_failed";
      } else if (checked === 0 && succeeded === 0) {
        stateKind = "not_loaded";
      } else {
        stateKind = "incomplete";
      }
    }

    return {
      maxLimit,
      totalCount: list.length,
      relevantCount,
      loadedCount,
      missingCount,
      allFailed: stateKind === "lookup_failed" && loadedCount === 0,
      stateKind,
    };
  }

  function escapeCsvCell(value) {
    const str = String(value ?? "");
    const safe = /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
    if (/[",\r\n]/.test(safe)) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  }

  function resolveExportList(result, options = {}) {
    if (options && Array.isArray(options.usernames)) {
      return options.usernames;
    }
    return result.nonFollowers || [];
  }

  function formatExportJson(result, options = {}) {
    const list = resolveExportList(result, options);
    const payload = {
      username: result.ownUsername ?? null,
      counts: {
        following: result.counts?.following ?? (result.following || []).length,
        followers: result.counts?.followers ?? (result.followers || []).length,
        non_followers: list.length,
        mutuals: result.counts?.mutuals ?? (result.mutuals || []).length,
        fans: result.counts?.fans ?? (result.fans || []).length,
      },
      non_followers: [...list],
    };
    return JSON.stringify(payload, null, 2) + "\n";
  }

  function formatExportCsv(result, options = {}) {
    const list = resolveExportList(result, options);
    const lines = ["username"];
    for (const uname of list) {
      lines.push(escapeCsvCell(uname));
    }
    return lines.join("\n") + "\n";
  }

  function formatExportTxt(result, options = {}) {
    const list = resolveExportList(result, options);
    return list.length > 0 ? list.join("\n") + "\n" : "";
  }

  return {
    normalizeUsernameSet,
    compareFollowersAndFollowing,
    filterNonFollowers,
    summarizeFollowerCountStatus,
    formatExportJson,
    formatExportCsv,
    formatExportTxt,
  };
});
