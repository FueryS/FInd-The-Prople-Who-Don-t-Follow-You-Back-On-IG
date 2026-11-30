/**
 * Popup controller for InstaScraper Chrome/Firefox MV3 extension.
 */
(function () {
  "use strict";

  const extApi = typeof browser !== "undefined" ? browser : chrome;
  const analyzer = globalThis.InstaScraperAnalyzer;
  const tooltipApi = globalThis.InstaScraperTooltip;

  const elements = {
    accountBadge: document.getElementById("accountBadge"),
    scanBtn: document.getElementById("scanBtn"),
    stopBtn: document.getElementById("stopBtn"),
    statusBox: document.getElementById("statusBox"),
    statusText: document.getElementById("statusText"),
    followingCount: document.getElementById("followingCount"),
    followersCount: document.getElementById("followersCount"),
    nonFollowersCount: document.getElementById("nonFollowersCount"),
    mutualsFansCount: document.getElementById("mutualsFansCount"),
    maxFollowersInput: document.getElementById("maxFollowersInput"),
    fetchCountsBtn: document.getElementById("fetchCountsBtn"),
    excludeVerifiedToggle: document.getElementById("excludeVerifiedToggle"),
    searchInput: document.getElementById("searchInput"),
    filterCount: document.getElementById("filterCount"),
    emptyState: document.getElementById("emptyState"),
    userList: document.getElementById("userList"),
    copyBtn: document.getElementById("copyBtn"),
    exportJsonBtn: document.getElementById("exportJsonBtn"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    exportTxtBtn: document.getElementById("exportTxtBtn"),
    appTooltip: document.getElementById("appTooltip"),
    firstLaunchModal: document.getElementById("firstLaunchModal"),
    understandBtn: document.getElementById("understandBtn"),
  };

  let activeTabId = null;
  let isInstagramTab = false;
  let latestState = {
    status: "idle",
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

  function loadSavedPreferences() {
    try {
      const savedMax = localStorage.getItem("instaScraper_maxFollowers");
      if (savedMax !== null) {
        elements.maxFollowersInput.value = savedMax;
      }
      const savedVerified = localStorage.getItem("instaScraper_excludeVerified");
      if (savedVerified !== null) {
        elements.excludeVerifiedToggle.checked = savedVerified === "true";
      }
    } catch {
      // Ignore storage failures.
    }
  }

  function savePreferences() {
    try {
      localStorage.setItem(
        "instaScraper_maxFollowers",
        (elements.maxFollowersInput.value || "").trim()
      );
      localStorage.setItem(
        "instaScraper_excludeVerified",
        String(Boolean(elements.excludeVerifiedToggle.checked))
      );
    } catch {
      // Ignore storage failures.
    }
  }

  function isAllowedInstagramTabUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) {
      return false;
    }
    try {
      const parsed = new URL(rawUrl);
      return (
        parsed.protocol === "https:" &&
        parsed.hostname.toLowerCase() === "www.instagram.com"
      );
    } catch {
      return false;
    }
  }

  function sendTabMessage(tabId, message) {
    if (typeof browser !== "undefined" && browser.tabs && browser.tabs.sendMessage) {
      return browser.tabs.sendMessage(tabId, message);
    }
    return new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        const lastErr = chrome.runtime && chrome.runtime.lastError;
        if (lastErr) {
          reject(new Error(lastErr.message));
          return;
        }
        resolve(response);
      });
    });
  }

  async function ensureContentInjected(tabId) {
    try {
      const ping = await sendTabMessage(tabId, { type: "PING" });
      if (ping && ping.ok) {
        return;
      }
    } catch {
      // Not injected yet; inject on-demand now.
    }

    await extApi.scripting.executeScript({
      target: { tabId },
      files: [
        "lib/privacy.js",
        "lib/extractor.js",
        "lib/analyzer.js",
        "content.js",
      ],
    });
  }

  function getMaxFollowersLimit() {
    const raw = (elements.maxFollowersInput.value || "").trim();
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return null;
    }
    return Math.floor(parsed);
  }

  function getScanOptions() {
    return {
      maxFollowers: getMaxFollowersLimit(),
      excludeVerified: Boolean(elements.excludeVerifiedToggle.checked),
    };
  }

  function getCountStatusSummary() {
    const { maxFollowers, excludeVerified } = getScanOptions();
    return analyzer.summarizeFollowerCountStatus(
      latestState.nonFollowers || [],
      latestState.userMeta || {},
      {
        maxFollowers,
        excludeVerified,
        countsChecked: latestState.countsChecked,
        countsSucceeded: latestState.countsSucceeded,
        countsFailed: latestState.countsFailed,
      }
    );
  }

  function formatCompactCount(count) {
    if (typeof count !== "number" || !Number.isFinite(count)) {
      return "";
    }
    if (count >= 1000000) {
      return `${(count / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
    }
    if (count >= 1000) {
      return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}K`;
    }
    return String(count);
  }

  function getFilteredNonFollowers() {
    return analyzer.filterNonFollowers(
      latestState.nonFollowers || [],
      latestState.userMeta || {},
      {
        searchQuery: elements.searchInput.value || "",
        maxFollowers: getMaxFollowersLimit(),
        excludeVerified: Boolean(elements.excludeVerifiedToggle.checked),
      }
    );
  }

  function renderStatus() {
    const box = elements.statusBox;
    box.classList.remove("is-scanning", "is-success", "is-error", "is-aborted");

    if (!isInstagramTab) {
      box.classList.add("is-error");
      elements.statusText.textContent =
        "Open https://www.instagram.com in this tab and log in to scan.";
      return;
    }

    if (latestState.status === "scanning") {
      box.classList.add("is-scanning");
      elements.statusText.textContent =
        latestState.phase || "Scanning your followers & following...";
    } else if (
      latestState.status === "completed" ||
      (latestState.status === "aborted" &&
        (latestState.nonFollowers || []).length > 0)
    ) {
      const all = latestState.nonFollowers || [];
      const summary = getCountStatusSummary();
      const filtered = getFilteredNonFollowers();
      const suffix = latestState.usedFallback ? " (via dialog fallback)" : "";

      if (latestState.status === "completed" && all.length === 0) {
        box.classList.add("is-success");
        elements.statusText.textContent =
          (latestState.phase || "Scan complete.") + suffix;
      } else if (summary.stateKind === "not_loaded") {
        box.classList.add("is-aborted");
        elements.statusText.textContent = `Follower counts not loaded yet (${summary.missingCount} unchecked). Click "Load counts" to apply Followers < ${summary.maxLimit.toLocaleString()}.`;
      } else if (summary.stateKind === "incomplete") {
        box.classList.add("is-aborted");
        elements.statusText.textContent = `Loaded ${summary.loadedCount}/${summary.relevantCount} counts (${summary.missingCount} remaining). Click "Load counts" to finish.`;
      } else if (summary.stateKind === "lookup_failed") {
        const diag = latestState.countsDiagnostic
          ? ` (${latestState.countsDiagnostic})`
          : "";
        if (summary.allFailed) {
          box.classList.add("is-error");
          elements.statusText.textContent = `Follower count lookup failed (${summary.missingCount} failed${diag}). Unverified accounts remain hidden while Followers < ${summary.maxLimit.toLocaleString()} is active.`;
        } else {
          box.classList.add("is-aborted");
          elements.statusText.textContent = `Loaded ${summary.loadedCount}/${summary.relevantCount} counts (${summary.missingCount} lookup failed${diag} & hidden). Showing ${filtered.length} < ${summary.maxLimit.toLocaleString()}.`;
        }
      } else if (summary.stateKind === "loaded_and_filtered") {
        box.classList.add("is-success");
        elements.statusText.textContent = `Loaded all ${summary.loadedCount} counts — ${filtered.length} of ${summary.totalCount} match Followers < ${summary.maxLimit.toLocaleString()}${suffix}.`;
      } else if (latestState.status === "aborted") {
        box.classList.add("is-aborted");
        elements.statusText.textContent =
          latestState.phase || "Scan stopped by user.";
      } else {
        box.classList.add("is-success");
        elements.statusText.textContent =
          (latestState.phase || "Scan complete.") + suffix;
      }
    } else if (latestState.status === "aborted") {
      box.classList.add("is-aborted");
      elements.statusText.textContent =
        latestState.phase || "Scan stopped by user.";
    } else if (latestState.status === "error") {
      box.classList.add("is-error");
      elements.statusText.textContent =
        latestState.error || "Scan failed.";
    } else {
      elements.statusText.textContent =
        "Ready on www.instagram.com. Click Scan to start.";
    }
  }

  function renderList() {
    const all = latestState.nonFollowers || [];
    const filtered = getFilteredNonFollowers();
    const { maxFollowers, excludeVerified } = getScanOptions();
    const summary = getCountStatusSummary();
    const anyFilterActive =
      Boolean(elements.searchInput.value.trim()) ||
      maxFollowers !== null ||
      excludeVerified;
    const canLoadCounts =
      (latestState.status === "completed" ||
        latestState.status === "aborted" ||
        latestState.status === "error") &&
      all.length > 0 &&
      maxFollowers !== null &&
      summary.missingCount > 0;

    elements.fetchCountsBtn.classList.toggle("hidden", !canLoadCounts);
    elements.fetchCountsBtn.textContent =
      summary.stateKind === "lookup_failed" ? "Retry counts" : "Load counts";
    elements.fetchCountsBtn.disabled =
      !isInstagramTab || latestState.status === "scanning";

    const isScanning = latestState.status === "scanning";

    elements.filterCount.textContent = isScanning
      ? `${filtered.length}…`
      : anyFilterActive && all.length > 0
      ? `${filtered.length}/${all.length}`
      : String(filtered.length);

    elements.userList.textContent = "";

    if (filtered.length === 0 && !isScanning) {
      elements.emptyState.classList.remove("hidden");
      if (latestState.status === "completed" && all.length === 0) {
        elements.emptyState.textContent =
          "Everyone you follow follows you back!";
      } else if (summary.stateKind === "not_loaded") {
        elements.emptyState.textContent = `Follower counts are not loaded yet (${summary.missingCount} unchecked). Unverified accounts stay hidden while Followers < ${summary.maxLimit.toLocaleString()} is set. Click "Load counts" or clear the limit.`;
      } else if (summary.stateKind === "incomplete") {
        elements.emptyState.textContent =
          summary.loadedCount === 0
            ? `0 of ${summary.relevantCount} counts loaded yet (${summary.missingCount} remaining). Click "Load counts" or clear the limit.`
            : `Loaded ${summary.loadedCount}/${summary.relevantCount} counts (${summary.missingCount} remaining; none under ${summary.maxLimit.toLocaleString()} so far). Click "Load counts" or clear the limit.`;
      } else if (summary.stateKind === "lookup_failed") {
        const diag = latestState.countsDiagnostic
          ? ` [${latestState.countsDiagnostic}]`
          : "";
        elements.emptyState.textContent = summary.allFailed
          ? `Follower count lookup failed (${summary.missingCount} failed${diag}). Unverified accounts remain hidden while Followers < ${summary.maxLimit.toLocaleString()} is set. Click "Retry counts" or clear the limit.`
          : `Loaded ${summary.loadedCount}/${summary.relevantCount} counts (none under ${summary.maxLimit.toLocaleString()}); ${summary.missingCount} lookup failed${diag} and stay hidden. Click "Retry counts" or clear the limit.`;
      } else if (summary.stateKind === "loaded_and_filtered") {
        elements.emptyState.textContent = elements.searchInput.value.trim()
          ? `No matching usernames have fewer than ${summary.maxLimit.toLocaleString()} followers.`
          : `All ${summary.relevantCount} accounts checked have ${summary.maxLimit.toLocaleString()}+ followers (or are excluded).`;
      } else if (all.length > 0) {
        elements.emptyState.textContent =
          "No usernames match your active filters.";
      } else {
        elements.emptyState.textContent =
          "Click Scan on instagram.com to find accounts that don't follow you back.";
      }
      return;
    }

    elements.emptyState.classList.add("hidden");
    const metaMap = latestState.userMeta || {};
    const frag = document.createDocumentFragment();
    for (const uname of filtered) {
      const meta = metaMap[uname] || null;
      const li = document.createElement("li");
      li.className = "user-item";

      const handleGroup = document.createElement("div");
      handleGroup.className = "user-handle-group";

      const span = document.createElement("span");
      span.className = "user-handle";
      span.textContent = `@${uname}`;
      handleGroup.appendChild(span);

      if (meta && meta.isVerified === true) {
        const badge = document.createElement("span");
        badge.className = "verified-badge";
        badge.title = "Verified account";
        badge.setAttribute("aria-label", "Verified");

        const svgNs = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNs, "svg");
        svg.setAttribute("viewBox", "0 0 16 16");
        svg.setAttribute("width", "14");
        svg.setAttribute("height", "14");
        svg.setAttribute("aria-hidden", "true");

        const circle = document.createElementNS(svgNs, "circle");
        circle.setAttribute("cx", "8");
        circle.setAttribute("cy", "8");
        circle.setAttribute("r", "7");
        circle.setAttribute("fill", "currentColor");

        const check = document.createElementNS(svgNs, "path");
        check.setAttribute("d", "M5.2 8.2L7.1 10.1L11.1 6.1");
        check.setAttribute("fill", "none");
        check.setAttribute("stroke", "#ffffff");
        check.setAttribute("stroke-width", "1.7");
        check.setAttribute("stroke-linecap", "round");
        check.setAttribute("stroke-linejoin", "round");

        svg.appendChild(circle);
        svg.appendChild(check);
        badge.appendChild(svg);
        handleGroup.appendChild(badge);
      }

      const actions = document.createElement("div");
      actions.className = "user-actions";

      if (meta && typeof meta.followerCount === "number") {
        const countPill = document.createElement("span");
        countPill.className = "follower-pill";
        countPill.title = `${meta.followerCount.toLocaleString()} followers`;
        countPill.textContent = formatCompactCount(meta.followerCount);
        actions.appendChild(countPill);
      }

      const link = document.createElement("a");
      link.className = "user-link";
      link.href = `https://www.instagram.com/${encodeURIComponent(uname)}/`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Profile ↗";
      actions.appendChild(link);

      li.appendChild(handleGroup);
      li.appendChild(actions);
      frag.appendChild(li);
    }

    if (isScanning) {
      const handleVariants = [
        "skeleton-handle",
        "skeleton-handle-wide",
        "skeleton-handle-short",
      ];
      for (let i = 0; i < 3; i += 1) {
        const skelLi = document.createElement("li");
        skelLi.className = "user-item skeleton-item";
        skelLi.setAttribute("aria-hidden", "true");

        const skelGroup = document.createElement("div");
        skelGroup.className = "user-handle-group";
        const skelHandle = document.createElement("span");
        skelHandle.className = `skeleton-bar ${handleVariants[i % handleVariants.length]}`;
        skelGroup.appendChild(skelHandle);

        const skelActions = document.createElement("div");
        skelActions.className = "user-actions";
        if (maxFollowers !== null) {
          const skelPill = document.createElement("span");
          skelPill.className = "skeleton-bar skeleton-pill";
          skelActions.appendChild(skelPill);
        }
        const skelLink = document.createElement("span");
        skelLink.className = "skeleton-bar skeleton-link";
        skelActions.appendChild(skelLink);

        skelLi.appendChild(skelGroup);
        skelLi.appendChild(skelActions);
        frag.appendChild(skelLi);
      }
    }

    elements.userList.appendChild(frag);
  }

  function render() {
    const isScanning = latestState.status === "scanning";
    elements.scanBtn.disabled = !isInstagramTab || isScanning;
    elements.stopBtn.disabled = !isInstagramTab || !isScanning;

    if (latestState.ownUsername) {
      elements.accountBadge.textContent = `@${latestState.ownUsername}`;
      elements.accountBadge.classList.remove("hidden");
    } else {
      elements.accountBadge.classList.add("hidden");
    }

    const following =
      latestState.counts?.following ?? latestState.followingCount ?? 0;
    const followers =
      latestState.counts?.followers ?? latestState.followersCount ?? 0;
    const nonFollowers =
      latestState.counts?.nonFollowers ?? (latestState.nonFollowers || []).length;
    const mutuals = latestState.counts?.mutuals ?? (latestState.mutuals || []).length;
    const fans = latestState.counts?.fans ?? (latestState.fans || []).length;

    elements.followingCount.textContent = String(following);
    elements.followersCount.textContent = String(followers);
    elements.nonFollowersCount.textContent = String(nonFollowers);
    elements.mutualsFansCount.textContent = `${mutuals} / ${fans}`;

    const hasResults = getFilteredNonFollowers().length > 0;
    elements.copyBtn.disabled = !hasResults;
    elements.exportJsonBtn.disabled = latestState.status !== "completed";
    elements.exportCsvBtn.disabled = latestState.status !== "completed";
    elements.exportTxtBtn.disabled = latestState.status !== "completed";

    renderStatus();
    renderList();
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function init() {
    try {
      const tabs = await extApi.tabs.query({
        active: true,
        currentWindow: true,
      });
      const tab = tabs && tabs[0];
      if (tab && typeof tab.id === "number") {
        activeTabId = tab.id;
        isInstagramTab = isAllowedInstagramTabUrl(tab.url);
      }
    } catch {
      isInstagramTab = false;
    }

    if (isInstagramTab && activeTabId !== null) {
      try {
        const res = await sendTabMessage(activeTabId, { type: "GET_STATE" });
        if (res && res.ok && res.state) {
          latestState = res.state;
        }
      } catch {
        // Content script is not injected until Scan is clicked.
      }
    }

    render();
  }

  elements.scanBtn.addEventListener("click", async () => {
    if (!isInstagramTab || activeTabId === null) {
      return;
    }
    latestState = {
      ...latestState,
      status: "scanning",
      phase: "Injecting privacy-guarded scanner...",
      error: null,
    };
    render();

    try {
      await ensureContentInjected(activeTabId);
      const res = await sendTabMessage(activeTabId, {
        type: "START_SCAN",
        options: getScanOptions(),
      });
      if (res && res.ok && res.state) {
        latestState = res.state;
      }
    } catch (err) {
      latestState = {
        ...latestState,
        status: "error",
        error:
          err && err.message
            ? err.message
            : "Failed to start scan on active tab.",
      };
    }
    render();
  });

  elements.stopBtn.addEventListener("click", async () => {
    if (activeTabId === null) {
      return;
    }
    try {
      const res = await sendTabMessage(activeTabId, { type: "ABORT_SCAN" });
      if (res && res.ok && res.state) {
        latestState = res.state;
      }
    } catch {
      latestState = {
        ...latestState,
        status: "aborted",
        phase: "Scan stopped.",
      };
    }
    render();
  });

  elements.searchInput.addEventListener("input", () => {
    render();
  });

  elements.maxFollowersInput.addEventListener("input", () => {
    savePreferences();
    render();
  });

  elements.excludeVerifiedToggle.addEventListener("change", () => {
    savePreferences();
    render();
  });

  elements.fetchCountsBtn.addEventListener("click", async () => {
    if (!isInstagramTab || activeTabId === null) {
      return;
    }
    latestState = {
      ...latestState,
      status: "scanning",
      phase: "Checking follower counts...",
      error: null,
    };
    render();

    try {
      await ensureContentInjected(activeTabId);
      const res = await sendTabMessage(activeTabId, {
        type: "FETCH_FOLLOWER_COUNTS",
        options: getScanOptions(),
      });
      if (res && res.ok && res.state) {
        latestState = res.state;
      }
    } catch (err) {
      latestState = {
        ...latestState,
        status: "error",
        error:
          err && err.message
            ? err.message
            : "Failed to load follower counts.",
      };
    }
    render();
  });

  elements.copyBtn.addEventListener("click", async () => {
    const items = getFilteredNonFollowers();
    if (items.length === 0) {
      return;
    }
    try {
      await navigator.clipboard.writeText(items.join("\n"));
      const orig = elements.copyBtn.textContent;
      elements.copyBtn.textContent = `Copied ${items.length}!`;
      setTimeout(() => {
        elements.copyBtn.textContent = orig;
      }, 1500);
    } catch {
      elements.statusText.textContent = "Clipboard write failed.";
    }
  });

  elements.exportJsonBtn.addEventListener("click", () => {
    const content = analyzer.formatExportJson(latestState, {
      usernames: getFilteredNonFollowers(),
    });
    downloadFile("non_followers.json", content, "application/json;charset=utf-8");
  });

  elements.exportCsvBtn.addEventListener("click", () => {
    const content = analyzer.formatExportCsv(latestState, {
      usernames: getFilteredNonFollowers(),
    });
    downloadFile("non_followers.csv", content, "text/csv;charset=utf-8");
  });

  elements.exportTxtBtn.addEventListener("click", () => {
    const content = analyzer.formatExportTxt(latestState, {
      usernames: getFilteredNonFollowers(),
    });
    downloadFile("non_followers.txt", content, "text/plain;charset=utf-8");
  });

  extApi.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== "SCAN_PROGRESS" || !message.state) {
      return false;
    }
    if (sender && sender.tab && sender.tab.id !== activeTabId) {
      return false;
    }
    latestState = message.state;
    render();
    return false;
  });

  function setupTooltips() {
    if (!tooltipApi || !elements.appTooltip) {
      return;
    }
    const tipEl = elements.appTooltip;

    function positionTooltip(target) {
      const text = target.getAttribute("data-tooltip") || "";
      if (!text) {
        tipEl.classList.add("hidden");
        return;
      }
      tipEl.textContent = text;
      tipEl.classList.remove("hidden");

      const rect = target.getBoundingClientRect();
      const tipRect = tipEl.getBoundingClientRect();
      const margin = 8;
      const gap = 7;

      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(
        margin,
        Math.min(left, window.innerWidth - tipRect.width - margin)
      );

      let top = rect.top - tipRect.height - gap;
      if (top < margin) {
        top = Math.min(
          rect.bottom + gap,
          window.innerHeight - tipRect.height - margin
        );
      }

      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    }

    const controller = tooltipApi.createTooltipController({
      openDelayMs: 800,
      resetDelayMs: 1000,
      onShow: positionTooltip,
      onHide: () => {
        tipEl.classList.add("hidden");
      },
    });

    const targets = document.querySelectorAll("[data-tooltip]");
    for (const target of targets) {
      target.addEventListener("mouseenter", () => {
        controller.enter(target);
      });
      target.addEventListener("mouseleave", (event) => {
        const next =
          event.relatedTarget && event.relatedTarget.closest
            ? event.relatedTarget.closest("[data-tooltip]")
            : null;
        if (next && next !== target) {
          controller.enter(next);
        } else if (!next) {
          controller.leave(target);
        }
      });
    }

    document.addEventListener("mouseleave", () => {
      controller.leave();
    });
  }

  function setupFirstLaunchNotice() {
    const modal = elements.firstLaunchModal;
    const btn = elements.understandBtn;
    if (!modal || !btn) {
      return;
    }
    const NOTICE_KEY = "instaScraper_noticeAccepted_v1";
    let accepted = false;
    try {
      accepted = localStorage.getItem(NOTICE_KEY) === "true";
    } catch {
      accepted = false;
    }

    if (!accepted) {
      modal.classList.remove("hidden");
    }

    btn.addEventListener("click", () => {
      try {
        localStorage.setItem(NOTICE_KEY, "true");
      } catch {
        // Ignore storage failures.
      }
      modal.classList.add("hidden");
    });
  }

  loadSavedPreferences();
  setupFirstLaunchNotice();
  setupTooltips();
  void init();
})();
