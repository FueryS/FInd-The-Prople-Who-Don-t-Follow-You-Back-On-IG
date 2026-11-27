"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeUsernameSet,
  compareFollowersAndFollowing,
  filterNonFollowers,
  summarizeFollowerCountStatus,
  formatExportJson,
  formatExportCsv,
  formatExportTxt,
} = require("../extension/lib/analyzer.js");

describe("normalizeUsernameSet", () => {
  it("normalizes case, whitespace, leading @, and deduplicates", () => {
    const set = normalizeUsernameSet(
      ["  @Alice ", "ALICE", "bob.1", "explore", "", null, "charlie_2"],
      "charlie_2"
    );
    assert.deepEqual(Array.from(set).sort(), ["alice", "bob.1"]);
  });
});

describe("compareFollowersAndFollowing", () => {
  it("computes nonFollowers = following - followers, mutuals, and fans", () => {
    const followers = [
      "@Alice",
      "alice",
      "BOB_1",
      "  fan_only ",
      "my_account",
      "direct", // reserved invalid handle ignored
    ];
    const following = [
      "alice",
      "@bob_1",
      "Non_Follower_B",
      "non_follower_a",
      "NON_FOLLOWER_A",
      "@My_Account",
    ];

    const result = compareFollowersAndFollowing(followers, following, {
      ownUsername: "My_Account",
    });

    assert.equal(result.ownUsername, "my_account");
    assert.deepEqual(result.followers, ["alice", "bob_1", "fan_only"]);
    assert.deepEqual(result.following, [
      "alice",
      "bob_1",
      "non_follower_a",
      "non_follower_b",
    ]);
    assert.deepEqual(result.nonFollowers, ["non_follower_a", "non_follower_b"]);
    assert.deepEqual(result.mutuals, ["alice", "bob_1"]);
    assert.deepEqual(result.fans, ["fan_only"]);
    assert.deepEqual(result.counts, {
      following: 4,
      followers: 3,
      nonFollowers: 2,
      mutuals: 2,
      fans: 1,
    });
  });

  it("handles empty sets and 100% mutuals cleanly", () => {
    const empty = compareFollowersAndFollowing([], []);
    assert.deepEqual(empty.nonFollowers, []);
    assert.deepEqual(empty.mutuals, []);
    assert.deepEqual(empty.fans, []);
    assert.deepEqual(empty.counts, {
      following: 0,
      followers: 0,
      nonFollowers: 0,
      mutuals: 0,
      fans: 0,
    });

    const allMutual = compareFollowersAndFollowing(["a", "b"], ["B", "A"]);
    assert.deepEqual(allMutual.nonFollowers, []);
    assert.deepEqual(allMutual.mutuals, ["a", "b"]);
    assert.deepEqual(allMutual.fans, []);
  });
});

describe("username-only export formatters", () => {
  const sample = compareFollowersAndFollowing(
    ["mutual_user"],
    ["mutual_user", "zoe_user", "alex_user"],
    { ownUsername: "me_user" }
  );

  it("formats JSON with counts and usernames only", () => {
    const jsonText = formatExportJson(sample);
    const parsed = JSON.parse(jsonText);
    assert.deepEqual(Object.keys(parsed).sort(), [
      "counts",
      "non_followers",
      "username",
    ]);
    assert.equal(parsed.username, "me_user");
    assert.deepEqual(parsed.non_followers, ["alex_user", "zoe_user"]);
    assert.deepEqual(parsed.counts, {
      following: 3,
      followers: 1,
      non_followers: 2,
      mutuals: 1,
      fans: 0,
    });
  });

  it("formats CSV and TXT with usernames only", () => {
    assert.equal(formatExportCsv(sample), "username\nalex_user\nzoe_user\n");
    assert.equal(formatExportTxt(sample), "alex_user\nzoe_user\n");

    const empty = compareFollowersAndFollowing(["a"], ["a"]);
    assert.equal(formatExportCsv(empty), "username\n");
    assert.equal(formatExportTxt(empty), "");
  });
});

describe("filterNonFollowers", () => {
  const nonFollowers = [
    "big_celeb",
    "micro_creator",
    "small_friend",
    "exact_limit",
    "unknown_user",
  ];
  const userMeta = {
    big_celeb: { isVerified: true, followerCount: 500000 },
    micro_creator: { isVerified: true, followerCount: 800 },
    small_friend: { isVerified: false, followerCount: 250 },
    exact_limit: { isVerified: false, followerCount: 1000 },
    unknown_user: { isVerified: false, followerCount: null },
  };

  it("filters strictly less than maxFollowers", () => {
    assert.deepEqual(
      filterNonFollowers(nonFollowers, userMeta, { maxFollowers: 1000 }),
      ["micro_creator", "small_friend"]
    );
  });

  it("excludes verified accounts when excludeVerified is enabled", () => {
    assert.deepEqual(
      filterNonFollowers(nonFollowers, userMeta, { excludeVerified: true }),
      ["small_friend", "exact_limit", "unknown_user"]
    );
  });

  it("combines maxFollowers, excludeVerified, and searchQuery", () => {
    assert.deepEqual(
      filterNonFollowers(nonFollowers, userMeta, {
        maxFollowers: 1000,
        excludeVerified: true,
      }),
      ["small_friend"]
    );
    assert.deepEqual(
      filterNonFollowers(nonFollowers, userMeta, {
        maxFollowers: 1000,
        excludeVerified: false,
        searchQuery: "@micro",
      }),
      ["micro_creator"]
    );
  });

  it("never includes 54K or null-count accounts when maxFollowers is 9000", () => {
    const list = ["0x_riq", "null_user", "under_limit", "at_limit"];
    const meta = {
      "0x_riq": { isVerified: false, followerCount: 54000 },
      null_user: { isVerified: false, followerCount: null },
      under_limit: { isVerified: false, followerCount: 8999 },
      at_limit: { isVerified: false, followerCount: 9000 },
    };
    assert.deepEqual(filterNonFollowers(list, meta, { maxFollowers: 9000 }), [
      "under_limit",
    ]);
  });

  it("summarizes count coverage states: not_loaded, incomplete, lookup_failed, loaded_and_filtered", () => {
    const list = ["0x_riq", "small_friend", "verified_celeb"];

    assert.equal(
      summarizeFollowerCountStatus(list, {}, { maxFollowers: null }).stateKind,
      "none"
    );

    const notLoaded = summarizeFollowerCountStatus(
      list,
      {},
      { maxFollowers: 9000, countsChecked: 0, countsSucceeded: 0, countsFailed: 0 }
    );
    assert.equal(notLoaded.stateKind, "not_loaded");
    assert.equal(notLoaded.missingCount, 3);

    const allFailed = summarizeFollowerCountStatus(
      list,
      {},
      { maxFollowers: 9000, countsChecked: 3, countsSucceeded: 0, countsFailed: 3 }
    );
    assert.equal(allFailed.stateKind, "lookup_failed");
    assert.equal(allFailed.allFailed, true);

    const partialFailed = summarizeFollowerCountStatus(
      list,
      {
        small_friend: { isVerified: false, followerCount: 300 },
      },
      { maxFollowers: 9000, countsChecked: 3, countsSucceeded: 1, countsFailed: 2 }
    );
    assert.equal(partialFailed.stateKind, "lookup_failed");
    assert.equal(partialFailed.allFailed, false);
    assert.equal(partialFailed.loadedCount, 1);
    assert.equal(partialFailed.missingCount, 2);

    const incomplete = summarizeFollowerCountStatus(
      list,
      {
        small_friend: { isVerified: false, followerCount: 300 },
      },
      { maxFollowers: 9000, countsChecked: 1, countsSucceeded: 1, countsFailed: 0 }
    );
    assert.equal(incomplete.stateKind, "incomplete");

    const loadedWithVerifiedExcluded = summarizeFollowerCountStatus(
      list,
      {
        "0x_riq": { isVerified: false, followerCount: 54000 },
        small_friend: { isVerified: false, followerCount: 300 },
        verified_celeb: { isVerified: true, followerCount: null },
      },
      {
        maxFollowers: 9000,
        excludeVerified: true,
        countsChecked: 2,
        countsSucceeded: 2,
        countsFailed: 0,
      }
    );
    assert.equal(loadedWithVerifiedExcluded.stateKind, "loaded_and_filtered");
    assert.equal(loadedWithVerifiedExcluded.missingCount, 0);
  });
});
