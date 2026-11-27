"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  PrivacyViolationError,
  ScopeGuard,
  isValidUsername,
  normalizeUsername,
  normalizePosixPath,
  validateCookieName,
  assertNoExtraFields,
  sanitizeUserRecord,
  sanitizeUserMetadata,
} = require("../extension/lib/privacy.js");

describe("username validation and normalization", () => {
  it("accepts and normalizes valid Instagram handles", () => {
    assert.equal(isValidUsername("@Alice_99"), true);
    assert.equal(normalizeUsername("  @Alice.Dev_1 "), "alice.dev_1");
    assert.equal(normalizeUsername("a"), "a");
    assert.equal(normalizeUsername("a".repeat(30)), "a".repeat(30));
  });

  it("rejects invalid handles, path tricks, and reserved Instagram paths", () => {
    for (const bad of [
      "",
      "   ",
      ".",
      "..",
      "alice..bob",
      "a".repeat(31),
      "alice/bob",
      "alice?x=1",
      "direct",
      "explore",
      "reels",
      "reel",
      "stories",
      "p",
      "accounts",
      "api",
      "graphql",
      "settings",
    ]) {
      assert.equal(isValidUsername(bad), false, `expected invalid: ${bad}`);
      assert.throws(() => normalizeUsername(bad));
    }
    assert.throws(() => normalizeUsername(123), TypeError);
  });

  it("normalizes POSIX paths safely", () => {
    assert.equal(normalizePosixPath("/alice/followers/"), "/alice/followers");
    assert.equal(normalizePosixPath("/alice/../direct/inbox/"), "/direct/inbox");
    assert.equal(normalizePosixPath(""), "/");
  });
});

describe("ScopeGuard navigation URL enforcement", () => {
  const guard = new ScopeGuard({ ownUsername: "My_User", ownUserId: "123456789" });

  it("allows ONLY own profile and followers/following pages", () => {
    const allowed = [
      "https://www.instagram.com/my_user/",
      "https://www.instagram.com/My_User",
      "https://www.instagram.com/my_user/followers/",
      "https://www.instagram.com/my_user/following/",
      "https://instagram.com/my_user/followers",
      "https://www.instagram.com/my_user/followers/../following/",
    ];
    for (const url of allowed) {
      assert.equal(guard.isAllowedNavigationUrl(url), true, `should allow: ${url}`);
      assert.equal(guard.validateNavigationUrl(url), url);
    }
  });

  it("blocks /direct/, chats, other profiles, /explore/, /reels/, /stories/, /p/", () => {
    const blocked = [
      "https://www.instagram.com/direct/",
      "https://www.instagram.com/direct/inbox/",
      "https://www.instagram.com/direct/t/987654321/",
      "https://www.instagram.com/explore/",
      "https://www.instagram.com/explore/tags/travel/",
      "https://www.instagram.com/reels/",
      "https://www.instagram.com/reels/audio/123/",
      "https://www.instagram.com/reel/Cx12345/",
      "https://www.instagram.com/stories/my_user/123456/",
      "https://www.instagram.com/stories/other_user/",
      "https://www.instagram.com/p/Cx98765/",
      "https://www.instagram.com/tv/Cx98765/",
      "https://www.instagram.com/accounts/login/",
      "https://www.instagram.com/accounts/edit/",
      "https://www.instagram.com/settings/",
      "https://www.instagram.com/notifications/",
      "https://www.instagram.com/other_user/",
      "https://www.instagram.com/other_user/followers/",
      "https://www.instagram.com/other_user/following/",
      "https://www.instagram.com/my_user/saved/",
      "https://www.instagram.com/my_user/tagged/",
      "https://www.instagram.com/my_user/../direct/inbox/",
      "https://www.instagram.com/my_user/../other_user/",
      "https://www.instagram.com/",
      "http://www.instagram.com/my_user/",
      "https://evil.example.com/my_user/",
      "javascript:alert(1)",
      "",
    ];

    for (const url of blocked) {
      assert.equal(guard.isAllowedNavigationUrl(url), false, `should block: ${url}`);
      assert.throws(
        () => guard.validateNavigationUrl(url),
        PrivacyViolationError,
        `expected PrivacyViolationError for: ${url}`
      );
    }
  });

  it("allows home discovery ONLY before ownUsername is set and when explicitly enabled", () => {
    const unauthGuard = new ScopeGuard();
    assert.equal(
      unauthGuard.isAllowedNavigationUrl("https://www.instagram.com/", {
        allowHomeDiscovery: false,
      }),
      false
    );
    assert.equal(
      unauthGuard.isAllowedNavigationUrl("https://www.instagram.com/", {
        allowHomeDiscovery: true,
      }),
      true
    );
    assert.equal(
      unauthGuard.isAllowedNavigationUrl("https://www.instagram.com/someone/"),
      false
    );

    unauthGuard.setIdentity("alice", "111");
    assert.equal(
      unauthGuard.isAllowedNavigationUrl("https://www.instagram.com/", {
        allowHomeDiscovery: true,
      }),
      false
    );
  });

  it("locks ownUsername and ownUserId against switching", () => {
    const locked = new ScopeGuard("alice", "1001");
    assert.equal(locked.ownUsername, "alice");
    assert.equal(locked.ownUserId, "1001");

    // Re-setting same identity is idempotent
    assert.equal(locked.setIdentity("@ALICE", "1001"), "alice");

    assert.throws(() => locked.setIdentity("bob"), PrivacyViolationError);
    assert.throws(() => locked.setUserId("2002"), PrivacyViolationError);
    assert.throws(() => locked.setUserId("not-numeric"));
  });
});

describe("ScopeGuard friendships API enforcement", () => {
  const guard = new ScopeGuard({ ownUsername: "alice", ownUserId: "555000111" });

  it("allows ONLY own friendships followers/following API URLs with safe query params", () => {
    const allowed = [
      "https://www.instagram.com/api/v1/friendships/555000111/followers/",
      "https://www.instagram.com/api/v1/friendships/555000111/following/",
      "https://www.instagram.com/api/v1/friendships/555000111/followers/?count=50&search_surface=follow_list_page",
      "https://www.instagram.com/api/v1/friendships/555000111/following/?count=50&max_id=QVFD123&search_surface=follow_list_page",
    ];
    for (const url of allowed) {
      assert.equal(guard.isAllowedApiUrl(url), true, `should allow API: ${url}`);
      assert.equal(guard.isAllowedFriendshipsResponse(url), true);
      assert.equal(guard.isAllowedUrl(url), true);
    }
  });

  it("blocks other user IDs, non-friendships APIs, chats, and extra query params", () => {
    const blocked = [
      "https://www.instagram.com/api/v1/friendships/999999999/followers/",
      "https://www.instagram.com/api/v1/friendships/999999999/following/",
      "https://www.instagram.com/api/v1/friendships/show/555000111/",
      "https://www.instagram.com/api/v1/friendships/555000111/mutual/",
      "https://www.instagram.com/api/v1/friendships/555000111/followers/?count=50&extra=1",
      "https://www.instagram.com/api/v1/direct_v2/inbox/",
      "https://www.instagram.com/api/v1/users/555000111/info/",
      "https://www.instagram.com/api/v1/feed/timeline/",
      "https://www.instagram.com/api/v1/clips/home/",
      "https://www.instagram.com/api/v1/stories/reels_tray/",
      "https://www.instagram.com/graphql/query/?query_hash=123",
      "http://www.instagram.com/api/v1/friendships/555000111/followers/",
      "https://evil.com/api/v1/friendships/555000111/followers/",
    ];
    for (const url of blocked) {
      assert.equal(guard.isAllowedApiUrl(url), false, `should block API: ${url}`);
      assert.equal(guard.isAllowedFriendshipsResponse(url), false);
      assert.throws(() => guard.validateApiUrl(url), PrivacyViolationError);
    }

    const noIdGuard = new ScopeGuard({ ownUsername: "alice" });
    assert.throws(
      () =>
        noIdGuard.validateApiUrl(
          "https://www.instagram.com/api/v1/friendships/555000111/followers/"
        ),
      PrivacyViolationError
    );
  });
});

describe("Cookie and user-record privacy guards", () => {
  it("allows only ds_user_id and csrftoken cookies", () => {
    assert.equal(validateCookieName("ds_user_id"), "ds_user_id");
    assert.equal(validateCookieName("csrftoken"), "csrftoken");
    for (const badCookie of ["sessionid", "mid", "ig_did", "rur", "datr", ""]) {
      assert.throws(() => validateCookieName(badCookie), PrivacyViolationError);
    }
  });

  it("rejects extra fields and sanitizes records down to username only", () => {
    assert.deepEqual(assertNoExtraFields({ username: "alice" }), {
      username: "alice",
    });
    assert.throws(
      () =>
        assertNoExtraFields({
          username: "alice",
          full_name: "Alice Doe",
          profile_pic_url: "https://cdn.example.com/pic.jpg",
        }),
      PrivacyViolationError
    );

    const sanitized = sanitizeUserRecord({
      pk: 12345,
      username: " @Alice_99 ",
      full_name: "Alice Doe",
      profile_pic_url: "https://cdn.example.com/pic.jpg",
      biography: "Private bio",
      email: "alice@example.com",
    });
    assert.deepEqual(sanitized, { username: "alice_99" });
    assert.deepEqual(Object.keys(sanitized), ["username"]);
    assert.equal(sanitizeUserRecord({ username: "direct" }), null);
    assert.equal(sanitizeUserRecord(null), null);

    const sanitizedMeta = sanitizeUserMetadata({
      username: " @Bob_1 ",
      is_verified: true,
      follower_count: 420,
      full_name: "Bob Secret",
      biography: "Hidden",
    });
    assert.deepEqual(sanitizedMeta, {
      username: "bob_1",
      isVerified: true,
      followerCount: 420,
    });
  });

  it("allows web_profile_info ONLY when allowFollowerCountLookup is enabled", () => {
    const disabledGuard = new ScopeGuard({
      ownUsername: "alice",
      ownUserId: "555000111",
    });
    const url =
      "https://www.instagram.com/api/v1/users/web_profile_info/?username=bob_1";
    assert.equal(disabledGuard.isAllowedProfileCountApiUrl(url), false);
    assert.throws(
      () => disabledGuard.validateProfileCountApiUrl(url),
      PrivacyViolationError
    );

    const enabledGuard = new ScopeGuard({
      ownUsername: "alice",
      ownUserId: "555000111",
      allowFollowerCountLookup: true,
    });
    assert.equal(enabledGuard.isAllowedProfileCountApiUrl(url), true);
    assert.equal(enabledGuard.validateProfileCountApiUrl(url), url);

    const userInfoUrl = "https://www.instagram.com/api/v1/users/987654321/info/";
    assert.equal(disabledGuard.isAllowedProfileCountApiUrl(userInfoUrl), false);
    assert.equal(enabledGuard.isAllowedProfileCountApiUrl(userInfoUrl), true);
    assert.equal(enabledGuard.validateProfileCountApiUrl(userInfoUrl), userInfoUrl);

    for (const bad of [
      "https://www.instagram.com/api/v1/users/555000111/info/?extra=1",
      "https://www.instagram.com/api/v1/users/notnumeric/info/",
      "https://www.instagram.com/api/v1/users/web_profile_info/?username=bob_1&extra=1",
      "https://www.instagram.com/api/v1/users/web_profile_info/?username=direct",
      "https://www.instagram.com/api/v1/users/web_profile_info/",
      "https://www.instagram.com/api/v1/direct_v2/inbox/",
    ]) {
      assert.equal(enabledGuard.isAllowedProfileCountApiUrl(bad), false);
      assert.throws(
        () => enabledGuard.validateProfileCountApiUrl(bad),
        PrivacyViolationError
      );
    }
  });

  it("allows single-segment profile count HTML lookup ONLY when allowFollowerCountLookup is enabled", () => {
    const disabledGuard = new ScopeGuard({
      ownUsername: "alice",
      ownUserId: "555000111",
    });
    const pageUrl = "https://www.instagram.com/0x_riq/";
    assert.equal(disabledGuard.isAllowedProfileCountPageUrl(pageUrl), false);
    assert.throws(
      () => disabledGuard.validateProfileCountPageUrl(pageUrl),
      PrivacyViolationError
    );

    const enabledGuard = new ScopeGuard({
      ownUsername: "alice",
      ownUserId: "555000111",
      allowFollowerCountLookup: true,
    });
    assert.equal(enabledGuard.isAllowedProfileCountPageUrl(pageUrl), true);
    assert.equal(enabledGuard.validateProfileCountPageUrl(pageUrl), pageUrl);
    assert.equal(
      enabledGuard.isAllowedProfileCountPageUrl("https://instagram.com/bob.1"),
      true
    );
    // Navigation guard must STILL block other users' profiles even during count lookup.
    assert.equal(enabledGuard.isAllowedNavigationUrl(pageUrl), false);

    for (const bad of [
      "https://www.instagram.com/",
      "https://www.instagram.com/direct/",
      "https://www.instagram.com/direct/inbox/",
      "https://www.instagram.com/explore/",
      "https://www.instagram.com/reels/",
      "https://www.instagram.com/stories/0x_riq/",
      "https://www.instagram.com/p/Cx12345/",
      "https://www.instagram.com/accounts/login/",
      "https://www.instagram.com/api/v1/direct_v2/inbox/",
      "https://www.instagram.com/0x_riq/followers/",
      "https://www.instagram.com/0x_riq/following/",
      "https://www.instagram.com/0x_riq/saved/",
      "https://www.instagram.com/0x_riq/?__a=1",
      "https://www.instagram.com/0x_riq/?hl=en",
      "https://www.instagram.com/@0x_riq/",
      "https://www.instagram.com/0x_riq/../direct/inbox/",
      "http://www.instagram.com/0x_riq/",
      "https://evil.example.com/0x_riq/",
    ]) {
      assert.equal(
        enabledGuard.isAllowedProfileCountPageUrl(bad),
        false,
        `should block profile count page: ${bad}`
      );
      assert.throws(
        () => enabledGuard.validateProfileCountPageUrl(bad),
        PrivacyViolationError
      );
    }
  });
});
