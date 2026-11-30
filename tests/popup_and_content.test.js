"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const privacy = require("../extension/lib/privacy.js");
const extractor = require("../extension/lib/extractor.js");
const analyzer = require("../extension/lib/analyzer.js");
const tooltip = require("../extension/lib/tooltip.js");

const EXT_DIR = path.resolve(__dirname, "..", "extension");

function createFakeElement(id = "") {
  const classes = new Set();
  const listeners = new Map();
  const attrs = {};
  let _textContent = "";
  const el = {
    id,
    value: "",
    checked: false,
    disabled: false,
    get textContent() {
      return _textContent;
    },
    set textContent(val) {
      _textContent = String(val ?? "");
      if (_textContent === "") {
        el.children = [];
      }
    },
    href: "",
    target: "",
    rel: "",
    download: "",
    title: "",
    style: {},
    children: [],
    className: "",
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        const shouldAdd = force === undefined ? !classes.has(name) : Boolean(force);
        if (shouldAdd) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
    appendChild(child) {
      if (child && child._isFragment) {
        this.children.push(...child.children);
      } else {
        this.children.push(child);
      }
      return child;
    },
    remove() {},
    click() {
      const handlers = listeners.get("click") || [];
      for (const h of handlers) h({ target: this });
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 10, width: 50, height: 10 }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const handlers = listeners.get(event.type) || [];
      for (const h of handlers) h(event);
    },
  };
  return el;
}

function loadPopupHarness({
  initialMaxFollowers = "",
  noticeAccepted = true,
  tabState = null,
} = {}) {
  const ids = [
    "accountBadge",
    "scanBtn",
    "stopBtn",
    "statusBox",
    "statusText",
    "followingCount",
    "followersCount",
    "nonFollowersCount",
    "mutualsFansCount",
    "maxFollowersInput",
    "fetchCountsBtn",
    "excludeVerifiedToggle",
    "searchInput",
    "filterCount",
    "emptyState",
    "userList",
    "copyBtn",
    "exportJsonBtn",
    "exportCsvBtn",
    "exportTxtBtn",
    "appTooltip",
    "firstLaunchModal",
    "understandBtn",
  ];

  const byId = new Map();
  for (const id of ids) {
    const el = createFakeElement(id);
    if (id === "firstLaunchModal") {
      el.classList.add("hidden");
    }
    byId.set(id, el);
  }

  const storage = new Map();
  if (initialMaxFollowers !== "") {
    storage.set("instaScraper_maxFollowers", String(initialMaxFollowers));
  }
  if (noticeAccepted) {
    storage.set("instaScraper_noticeAccepted_v1", "true");
  }

  let copiedText = null;
  const downloads = [];
  const runtimeListeners = [];

  const documentMock = {
    body: createFakeElement("body"),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: () => [],
    createElement: (tag) => createFakeElement(tag),
    createElementNS: (_ns, tag) => createFakeElement(tag),
    createDocumentFragment: () => ({
      _isFragment: true,
      children: [],
      appendChild(child) {
        this.children.push(child);
      },
    }),
    addEventListener: () => {},
  };

  const chromeMock = {
    runtime: {
      lastError: null,
      onMessage: {
        addListener(fn) {
          runtimeListeners.push(fn);
        },
      },
    },
    tabs: {
      query: (_q, cb) => {
        const tabs = [{ id: 42, url: "https://www.instagram.com/my_user/" }];
        if (cb) cb(tabs);
        return Promise.resolve(tabs);
      },
      sendMessage: (_tabId, msg, cb) => {
        let resp = { ok: true };
        if (msg.type === "GET_STATE") {
          resp = tabState ? { ok: true, state: tabState } : { ok: false };
        }
        if (cb) cb(resp);
        return Promise.resolve(resp);
      },
    },
    scripting: {
      executeScript: () => Promise.resolve(),
    },
  };

  const context = {
    console,
    setTimeout,
    clearTimeout,
    URL: {
      ...URL,
      createObjectURL: (blob) => {
        downloads.push(blob);
        return "blob:mock";
      },
      revokeObjectURL: () => {},
    },
    Blob: class MockBlob {
      constructor(parts, opts) {
        this.text = parts.join("");
        this.type = opts && opts.type;
      }
    },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    navigator: {
      clipboard: {
        writeText: async (txt) => {
          copiedText = txt;
        },
      },
    },
    window: { innerWidth: 400, innerHeight: 600 },
    document: documentMock,
    chrome: chromeMock,
    InstaScraperAnalyzer: analyzer,
    InstaScraperTooltip: tooltip,
  };
  context.globalThis = context;
  context.URL = URL;
  context.URL.createObjectURL = (blob) => {
    downloads.push(blob);
    return "blob:mock";
  };
  context.URL.revokeObjectURL = () => {};

  const popupSrc = fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf8");
  vm.runInNewContext(popupSrc, context, { filename: "popup.js" });

  return {
    byId,
    storage,
    downloads,
    getCopiedText: () => copiedText,
    pushState(state) {
      for (const fn of runtimeListeners) {
        fn({ type: "SCAN_PROGRESS", state }, { tab: { id: 42 } });
      }
    },
    renderedUsernames() {
      return byId
        .get("userList")
        .children.filter((li) => !li.className.includes("skeleton-item"))
        .map((li) => li.children[0].children[0].textContent);
    },
  };
}

function loadContentHarness({ cookies = "ds_user_id=1001; csrftoken=csrf123", fetchImpl }) {
  const messageListeners = [];
  const emittedStates = [];
  const sessionData = new Map();

  const context = {
    console,
    URL,
    URLSearchParams,
    DOMException,
    AbortController,
    KeyboardEvent: class KeyboardEvent {},
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout: () => {},
    document: {
      cookie: cookies,
      querySelector: () => null,
      querySelectorAll: () => [],
      dispatchEvent: () => {},
    },
    window: {
      location: { pathname: "/my_user/" },
      sessionStorage: {
        getItem: (k) => (sessionData.has(k) ? sessionData.get(k) : null),
        setItem: (k, v) => sessionData.set(k, String(v)),
      },
      getComputedStyle: () => ({ overflowY: "visible" }),
    },
    fetch: fetchImpl,
    chrome: {
      runtime: {
        sendMessage: (msg) => {
          if (msg && msg.type === "SCAN_PROGRESS" && msg.state) {
            emittedStates.push(msg.state);
          }
          return Promise.resolve();
        },
        onMessage: {
          addListener: (fn) => {
            messageListeners.push(fn);
          },
        },
      },
    },
    InstaScraperPrivacy: privacy,
    InstaScraperExtractor: extractor,
    InstaScraperAnalyzer: analyzer,
  };
  context.globalThis = context;

  const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  vm.runInNewContext(contentSrc, context, { filename: "content.js" });

  function sendMessage(msg) {
    let response = null;
    for (const fn of messageListeners) {
      fn(msg, {}, (res) => {
        response = res;
      });
    }
    return response;
  }

  return { sendMessage, emittedStates, sessionData };
}

describe("popup.js first-launch notice", () => {
  it("shows first-launch notice until I understand is clicked, then persists acceptance", () => {
    const first = loadPopupHarness({ noticeAccepted: false });
    assert.equal(
      first.byId.get("firstLaunchModal").classList.contains("hidden"),
      false
    );

    first.byId.get("understandBtn").click();
    assert.equal(
      first.byId.get("firstLaunchModal").classList.contains("hidden"),
      true
    );
    assert.equal(first.storage.get("instaScraper_noticeAccepted_v1"), "true");

    const second = loadPopupHarness({ noticeAccepted: true });
    assert.equal(
      second.byId.get("firstLaunchModal").classList.contains("hidden"),
      true
    );
  });
});

describe("popup.js follower limit enforcement and count states", () => {
  it("never shows, copies, or exports 0x_riq when Followers < 9000 and counts are not loaded yet", async () => {
    const harness = loadPopupHarness({
      initialMaxFollowers: "9000",
      tabState: {
        status: "completed",
        phase: "Done — 2 not following back",
        ownUsername: "my_user",
        followersCount: 100,
        followingCount: 102,
        nonFollowers: ["0x_riq", "small_friend"],
        mutuals: [],
        fans: [],
        userMeta: {},
        counts: { following: 102, followers: 100, nonFollowers: 2, mutuals: 0, fans: 0 },
        countsChecked: 0,
        countsTotal: 0,
        countsSucceeded: 0,
        countsFailed: 0,
        usedFallback: false,
        error: null,
      },
    });
    await new Promise((r) => setImmediate(r));

    assert.deepEqual(harness.renderedUsernames(), []);
    assert.equal(harness.byId.get("filterCount").textContent, "0/2");
    assert.equal(harness.byId.get("copyBtn").disabled, true);
    assert.equal(harness.byId.get("fetchCountsBtn").classList.contains("hidden"), false);
    assert.equal(harness.byId.get("fetchCountsBtn").textContent, "Load counts");
    assert.match(harness.byId.get("statusText").textContent, /not loaded yet/i);
    assert.match(harness.byId.get("emptyState").textContent, /not loaded yet/i);

    harness.byId.get("exportJsonBtn").click();
    assert.deepEqual(JSON.parse(harness.downloads[0].text).non_followers, []);
  });

  it("distinguishes lookup failure and still hides 0x_riq when counts fail or partial-fail", async () => {
    const harness = loadPopupHarness({ initialMaxFollowers: "9000" });
    await new Promise((r) => setImmediate(r));

    // Total lookup failure: 0x_riq must remain hidden
    harness.pushState({
      status: "completed",
      phase: "Failed",
      ownUsername: "my_user",
      nonFollowers: ["0x_riq", "small_friend"],
      mutuals: [],
      fans: [],
      userMeta: {},
      counts: { following: 2, followers: 0, nonFollowers: 2, mutuals: 0, fans: 0 },
      countsChecked: 2,
      countsTotal: 2,
      countsSucceeded: 0,
      countsFailed: 2,
      usedFallback: false,
      error: null,
    });

    assert.deepEqual(harness.renderedUsernames(), []);
    assert.equal(harness.byId.get("statusBox").classList.contains("is-error"), true);
    assert.match(harness.byId.get("statusText").textContent, /lookup failed/i);
    assert.equal(harness.byId.get("fetchCountsBtn").textContent, "Retry counts");

    // Partial lookup failure: small_friend (400) appears, failed 0x_riq stays hidden
    harness.pushState({
      status: "completed",
      phase: "Partial",
      ownUsername: "my_user",
      nonFollowers: ["0x_riq", "small_friend"],
      mutuals: [],
      fans: [],
      userMeta: { small_friend: { isVerified: false, followerCount: 400 } },
      counts: { following: 2, followers: 0, nonFollowers: 2, mutuals: 0, fans: 0 },
      countsChecked: 2,
      countsTotal: 2,
      countsSucceeded: 1,
      countsFailed: 1,
      usedFallback: false,
      error: null,
    });

    assert.deepEqual(harness.renderedUsernames(), ["@small_friend"]);
    assert.equal(harness.byId.get("statusBox").classList.contains("is-aborted"), true);
    assert.match(harness.byId.get("statusText").textContent, /lookup failed & hidden/i);
    assert.equal(harness.byId.get("fetchCountsBtn").classList.contains("hidden"), false);
  });

  it("hides 54K account 0x_riq and shows loaded_and_filtered state once all counts load", async () => {
    const harness = loadPopupHarness({ initialMaxFollowers: "9000" });
    await new Promise((r) => setImmediate(r));

    harness.pushState({
      status: "completed",
      phase: "Done",
      ownUsername: "my_user",
      nonFollowers: ["0x_riq", "small_friend"],
      mutuals: [],
      fans: [],
      userMeta: {
        "0x_riq": { isVerified: false, followerCount: 54000 },
        small_friend: { isVerified: false, followerCount: 400 },
      },
      counts: { following: 2, followers: 0, nonFollowers: 2, mutuals: 0, fans: 0 },
      countsChecked: 2,
      countsTotal: 2,
      countsSucceeded: 2,
      countsFailed: 0,
      usedFallback: false,
      error: null,
    });

    assert.deepEqual(harness.renderedUsernames(), ["@small_friend"]);
    assert.equal(harness.byId.get("filterCount").textContent, "1/2");
    assert.equal(harness.byId.get("fetchCountsBtn").classList.contains("hidden"), true);
    assert.equal(harness.byId.get("statusBox").classList.contains("is-success"), true);
    assert.match(harness.byId.get("statusText").textContent, /Loaded all 2 counts/i);

    harness.byId.get("copyBtn").click();
    assert.equal(harness.getCopiedText(), "small_friend");
    harness.byId.get("exportTxtBtn").click();
    assert.equal(harness.downloads[0].text, "small_friend\n");
  });

  it("never flashes 0x_riq during scanning or error states when Followers < 9000 is set", async () => {
    const harness = loadPopupHarness({ initialMaxFollowers: "9000" });
    await new Promise((r) => setImmediate(r));

    harness.pushState({
      status: "scanning",
      phase: "Checking follower counts (0/2)...",
      ownUsername: "my_user",
      nonFollowers: ["0x_riq", "small_friend"],
      mutuals: [],
      fans: [],
      userMeta: {},
      counts: { following: 2, followers: 0, nonFollowers: 2, mutuals: 0, fans: 0 },
      countsChecked: 0,
      countsTotal: 2,
      countsSucceeded: 0,
      countsFailed: 0,
      usedFallback: false,
      error: null,
    });
    assert.deepEqual(harness.renderedUsernames(), []);
    assert.equal(
      harness.byId.get("emptyState").classList.contains("hidden"),
      true
    );
    assert.equal(harness.byId.get("userList").children.length, 3);
    assert.equal(
      harness.byId
        .get("userList")
        .children.every((li) => li.className.includes("skeleton-item")),
      true
    );

    // Mid-scan progressive streaming: small_friend appears immediately alongside 3 skeleton rows
    harness.pushState({
      status: "scanning",
      phase: "Checking follower counts (1/2)...",
      ownUsername: "my_user",
      nonFollowers: ["0x_riq", "small_friend"],
      mutuals: [],
      fans: [],
      userMeta: { small_friend: { isVerified: false, followerCount: 400 } },
      counts: { following: 2, followers: 0, nonFollowers: 2, mutuals: 0, fans: 0 },
      countsChecked: 1,
      countsTotal: 2,
      countsSucceeded: 1,
      countsFailed: 0,
      usedFallback: false,
      error: null,
    });
    assert.equal(harness.byId.get("userList").children.length, 4);
    assert.equal(
      harness.byId.get("userList").children[0].children[0].children[0].textContent,
      "@small_friend"
    );
    assert.equal(
      harness.byId.get("userList").children[1].className.includes("skeleton-item"),
      true
    );

    harness.pushState({
      status: "error",
      phase: "Scan failed.",
      ownUsername: "my_user",
      nonFollowers: ["0x_riq", "small_friend"],
      mutuals: [],
      fans: [],
      userMeta: {},
      counts: { following: 2, followers: 0, nonFollowers: 2, mutuals: 0, fans: 0 },
      countsChecked: 0,
      countsTotal: 2,
      countsSucceeded: 0,
      countsFailed: 0,
      usedFallback: false,
      error: "Unexpected error.",
    });
    assert.deepEqual(harness.renderedUsernames(), []);
    assert.equal(harness.byId.get("fetchCountsBtn").classList.contains("hidden"), false);
  });
});

describe("content.js multi-tier follower count fetching & ScopeGuard", () => {
  it("falls back from web_profile_info 401 and users/<pk>/info 400 to HTML meta description for 0x_riq", async () => {
    const requests = [];
    const fetchImpl = async (url, opts) => {
      requests.push({ url, opts });

      if (url.includes("/friendships/1001/followers/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([
            ["content-type", "application/json"],
            ["x-ig-set-www-claim", "hmac.AR_TEST_CLAIM"],
          ]),
          json: async () => ({ users: [], next_max_id: null }),
        };
      }
      if (url.includes("/friendships/1001/following/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({
            users: [
              { pk: "99901", username: "0x_riq", is_verified: false },
              { pk: "99902", username: "small_friend", is_verified: false },
            ],
            next_max_id: null,
          }),
        };
      }
      if (url.includes("/api/v1/users/web_profile_info/?username=0x_riq")) {
        // Simulate Instagram returning 401 on web_profile_info despite valid session
        return {
          ok: false,
          status: 401,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
        };
      }
      if (url.includes("/api/v1/users/99901/info/")) {
        return {
          ok: false,
          status: 400,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
        };
      }
      if (url === "https://www.instagram.com/0x_riq/") {
        if (opts.credentials === "include") {
          // Authed SPA shell without meta follower count
          return {
            ok: true,
            status: 200,
            type: "basic",
            headers: new Map([["content-type", "text/html"]]),
            text: async () => "<html><head><title>Instagram</title></head><body></body></html>",
          };
        }
        // Public SSR HTML with meta description
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "text/html"]]),
          text: async () =>
            '<html><head><link rel="canonical" href="https://www.instagram.com/0x_riq/"><meta name="description" content="54.2K Followers, 310 Following, 12 Posts - See Instagram photos and videos from Riq (@0x_riq)"></head></html>',
        };
      }
      if (url === "https://www.instagram.com/small_friend/") {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "text/html"]]),
          text: async () => "<html><head><title>Instagram</title></head><body></body></html>",
        };
      }
      if (url.includes("/api/v1/users/web_profile_info/?username=small_friend")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({
            data: {
              xdt_api__v1__users__web_profile_info: {
                user: {
                  username: "small_friend",
                  is_verified: false,
                  edge_followed_by: { count: 350 },
                },
              },
            },
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const harness = loadContentHarness({ fetchImpl });
    harness.sendMessage({
      type: "START_SCAN",
      options: { maxFollowers: 9000, excludeVerified: false },
    });

    await new Promise((r) => setTimeout(r, 20));

    const finalState = harness.sendMessage({ type: "GET_STATE" }).state;
    assert.equal(finalState.status, "completed");
    assert.equal(finalState.countsSucceeded, 2);
    assert.equal(finalState.countsFailed, 0);
    assert.equal(finalState.userMeta["0x_riq"].followerCount, 54200);
    assert.equal(finalState.userMeta.small_friend.followerCount, 350);
    assert.equal(harness.sessionData.get("www-claim-v2"), "hmac.AR_TEST_CLAIM");

    const apiReq = requests.find((r) => r.url.includes("web_profile_info"));
    assert.equal(apiReq.opts.referrer, "https://www.instagram.com/");
    assert.equal(apiReq.opts.redirect, "manual");
    assert.equal(apiReq.opts.headers["X-ASBD-ID"], "129477");
    assert.equal(apiReq.opts.headers["X-IG-WWW-Claim"], "hmac.AR_TEST_CLAIM");
  });

  it("handles total lookup failure gracefully without crashing scan and keeps followerCount null", async () => {
    const fetchImpl = async (url) => {
      if (url.includes("/friendships/1001/followers/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({ users: [], next_max_id: null }),
        };
      }
      if (url.includes("/friendships/1001/following/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({
            users: [{ pk: "99901", username: "0x_riq", is_verified: false }],
            next_max_id: null,
          }),
        };
      }
      return {
        ok: false,
        status: 0,
        type: "opaqueredirect",
        headers: new Map(),
      };
    };

    const harness = loadContentHarness({ fetchImpl });
    harness.sendMessage({
      type: "START_SCAN",
      options: { maxFollowers: 9000, excludeVerified: false },
    });

    await new Promise((r) => setTimeout(r, 20));

    const finalState = harness.sendMessage({ type: "GET_STATE" }).state;
    assert.equal(finalState.status, "completed");
    assert.equal(finalState.countsSucceeded, 0);
    assert.equal(finalState.countsFailed, 1);
    assert.equal(finalState.userMeta["0x_riq"].followerCount, null);
  });

  it("supports FETCH_FOLLOWER_COUNTS after scan and skips persistently failing web_profile_info", async () => {
    let webInfoCalls = 0;
    const fetchImpl = async (url) => {
      if (url.includes("/friendships/1001/followers/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({ users: [], next_max_id: null }),
        };
      }
      if (url.includes("/friendships/1001/following/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({
            users: [
              { pk: "1", username: "u1" },
              { pk: "2", username: "u2" },
              { pk: "3", username: "u3" },
              { pk: "4", username: "0x_riq" },
            ],
            next_max_id: null,
          }),
        };
      }
      if (url.includes("/api/v1/users/web_profile_info/")) {
        webInfoCalls += 1;
        return { ok: false, status: 403, type: "basic", headers: new Map() };
      }
      if (/\/api\/v1\/users\/\d+\/info\//.test(url)) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({
            user: {
              username: "u" + url.match(/users\/(\d+)\/info/)[1],
              is_verified: false,
              follower_count: 500,
            },
          }),
        };
      }
      const match = /^https:\/\/www\.instagram\.com\/([a-z0-9._]+)\/$/.exec(url);
      if (match) {
        const uname = match[1];
        if (uname === "0x_riq") {
          return {
            ok: true,
            status: 200,
            type: "basic",
            headers: new Map([["content-type", "text/html"]]),
            text: async () =>
              `<html><head><link rel="canonical" href="https://www.instagram.com/0x_riq/"><meta name="description" content="54K Followers, 10 Following, 1 Posts - (@0x_riq)"></head></html>`,
          };
        }
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "text/html"]]),
          text: async () => "<html><head><title>Instagram</title></head><body></body></html>",
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const harness = loadContentHarness({ fetchImpl });
    // First scan without follower limit: zero profile lookups made
    harness.sendMessage({
      type: "START_SCAN",
      options: { maxFollowers: null, excludeVerified: false },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(webInfoCalls, 0);

    // Now user sets limit and clicks "Load counts"
    harness.sendMessage({
      type: "FETCH_FOLLOWER_COUNTS",
      options: { maxFollowers: 9000, excludeVerified: false },
    });
    await new Promise((r) => setTimeout(r, 30));

    const finalState = harness.sendMessage({ type: "GET_STATE" }).state;
    assert.equal(finalState.status, "completed");
    assert.equal(finalState.countsSucceeded, 4);
    assert.equal(finalState.userMeta["0x_riq"].followerCount, 54000);
    assert.equal(finalState.userMeta.u1.followerCount, 500);
    // After 2 consecutive web_profile_info failures with 0 successes, remaining accounts skip web_profile_info
    assert.equal(webInfoCalls, 2);
  });

  it("retries transient empty-shell HTML responses so low-follower accounts are not missed on first 10K scan", async () => {
    const htmlAttempts = new Map();
    const fetchImpl = async (url, opts) => {
      if (url.includes("/friendships/1001/followers/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({ users: [], next_max_id: null }),
        };
      }
      if (url.includes("/friendships/1001/following/")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({
            users: [
              { pk: "10", username: "acc_9k", is_verified: false },
              { pk: "11", username: "acc_1k", is_verified: false },
            ],
            next_max_id: null,
          }),
        };
      }
      if (url.includes("/api/v1/users/")) {
        return { ok: false, status: 404, type: "basic", headers: new Map() };
      }
      const match = /^https:\/\/www\.instagram\.com\/([a-z0-9._]+)\/$/.exec(url);
      if (match) {
        const uname = match[1];
        const key = `${uname}:${opts.credentials}`;
        const attempt = (htmlAttempts.get(key) || 0) + 1;
        htmlAttempts.set(key, attempt);

        if (uname === "acc_1k" && opts.credentials === "omit" && attempt === 1) {
          // Transient empty SPA shell on first omit attempt
          return {
            ok: true,
            status: 200,
            type: "basic",
            headers: new Map([["content-type", "text/html"]]),
            text: async () => "<html><head><title>Instagram</title></head></html>",
          };
        }
        if (opts.credentials === "include") {
          return {
            ok: true,
            status: 200,
            type: "basic",
            headers: new Map([["content-type", "text/html"]]),
            text: async () => "<html><head><title>Instagram</title></head></html>",
          };
        }
        const countStr = uname === "acc_9k" ? "9.1K" : "1.1K";
        return {
          ok: true,
          status: 200,
          type: "basic",
          headers: new Map([["content-type", "text/html"]]),
          text: async () =>
            `<html><head><link rel="canonical" href="https://www.instagram.com/${uname}/"><meta name="description" content="${countStr} Followers, 10 Following, 1 Posts - (@${uname})"></head></html>`,
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const harness = loadContentHarness({ fetchImpl });
    harness.sendMessage({
      type: "START_SCAN",
      options: { maxFollowers: 10000, excludeVerified: false },
    });
    await new Promise((r) => setTimeout(r, 30));

    const finalState = harness.sendMessage({ type: "GET_STATE" }).state;
    assert.equal(finalState.status, "completed");
    assert.equal(finalState.countsSucceeded, 2);
    assert.equal(finalState.countsFailed, 0);
    assert.equal(finalState.userMeta.acc_9k.followerCount, 9100);
    assert.equal(finalState.userMeta.acc_1k.followerCount, 1100);
  });
});
