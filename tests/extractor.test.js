"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  extractUsernameFromHref,
  dedupeUsernames,
  extractUsernamesFromHtml,
  extractUsernamesFromDialogElement,
  extractUsernamesFromDomEntries,
  extractUserMetaFromApiPayload,
  extractUsernamesFromApiPayload,
  extractUserIdsFromApiPayload,
  extractProfileCountsFromWebInfoPayload,
  extractOwnUsernameFromNavElement,
  extractOwnUsernameFromNavHtml,
} = require("../extension/lib/extractor.js");

describe("extractUsernameFromHref", () => {
  it("extracts normalized usernames from relative and Instagram URLs", () => {
    assert.equal(extractUsernameFromHref("/Alice_99/"), "alice_99");
    assert.equal(extractUsernameFromHref("/bob.smith?hl=en"), "bob.smith");
    assert.equal(
      extractUsernameFromHref("https://www.instagram.com/Charlie/"),
      "charlie"
    );
    assert.equal(extractUsernameFromHref("https://instagram.com/dana"), "dana");
  });

  it("rejects reserved, multi-segment, off-domain, and non-HTTP hrefs", () => {
    for (const bad of [
      "",
      "#",
      "#top",
      "javascript:void(0)",
      "mailto:user@example.com",
      "/direct/inbox/",
      "/explore/",
      "/reels/",
      "/stories/alice/123/",
      "/p/Cx123/",
      "/alice/followers/",
      "https://evil.com/alice/",
      "//evil.com/alice/",
    ]) {
      assert.equal(extractUsernameFromHref(bad), null, `expected null for: ${bad}`);
    }
  });
});

describe("extractUsernamesFromApiPayload", () => {
  it("extracts ONLY username strings and nextMaxId from friendships API payloads", () => {
    const payload = {
      users: [
        {
          pk: "101",
          username: "Alice_One",
          full_name: "Alice Secret Name",
          profile_pic_url: "https://scontent.cdninstagram.com/alice.jpg",
          is_private: true,
          biography: "Should never appear",
        },
        {
          pk: "102",
          username: "bob.two",
          full_name: "Bob Secret",
          profile_pic_url: "https://scontent.cdninstagram.com/bob.jpg",
        },
        {
          pk: "103",
          username: "alice_one", // duplicate differing by case
        },
        {
          pk: "104",
          username: "my_own_handle",
        },
        {
          pk: "105",
          username: "direct", // reserved word should be ignored
        },
      ],
      next_max_id: "QVFD_NEXT_CURSOR_1",
      big_list: true,
    };

    const res = extractUsernamesFromApiPayload(payload, {
      ownUsername: "My_Own_Handle",
    });

    assert.deepEqual(res, {
      usernames: ["alice_one", "bob.two"],
      nextMaxId: "QVFD_NEXT_CURSOR_1",
    });
    for (const item of res.usernames) {
      assert.equal(typeof item, "string");
    }
  });

  it("extracts usernames and cursor from GraphQL edge payloads", () => {
    const payload = {
      data: {
        user: {
          edge_followed_by: {
            edges: [
              {
                node: {
                  id: "1",
                  username: "User_A",
                  full_name: "User A",
                  profile_pic_url: "https://cdn.example.com/a.jpg",
                },
              },
              {
                node: {
                  id: "2",
                  username: "user_b",
                },
              },
            ],
            page_info: {
              has_next_page: true,
              end_cursor: "CURSOR_XYZ",
            },
          },
        },
      },
    };

    const res = extractUsernamesFromApiPayload(payload);
    assert.deepEqual(res, {
      usernames: ["user_a", "user_b"],
      nextMaxId: "CURSOR_XYZ",
    });
  });

  it("handles invalid or empty payloads gracefully", () => {
    assert.deepEqual(extractUsernamesFromApiPayload(null), {
      usernames: [],
      nextMaxId: null,
    });
    assert.deepEqual(extractUsernamesFromApiPayload([]), {
      usernames: [],
      nextMaxId: null,
    });
    assert.deepEqual(extractUsernamesFromApiPayload({ users: [] }), {
      usernames: [],
      nextMaxId: null,
    });
  });

  it("extracts isVerified and followerCount metadata without retaining private fields", () => {
    const restPayload = {
      users: [
        {
          username: "Verified_User",
          is_verified: true,
          follower_count: 15000,
          full_name: "Private Name",
          biography: "Private Bio",
        },
        {
          username: "small_user",
          is_verified: false,
        },
      ],
      next_max_id: "CURSOR_2",
    };

    const metaRes = extractUserMetaFromApiPayload(restPayload);
    assert.deepEqual(metaRes, {
      usernames: ["verified_user", "small_user"],
      nextMaxId: "CURSOR_2",
      userMeta: {
        verified_user: { isVerified: true, followerCount: 15000 },
        small_user: { isVerified: false, followerCount: null },
      },
    });

    const webInfo = {
      data: {
        user: {
          username: "Small_User",
          is_verified: false,
          edge_followed_by: { count: 412 },
          biography: "Do not retain",
          full_name: "Do not retain",
        },
      },
    };
    assert.deepEqual(
      extractProfileCountsFromWebInfoPayload(webInfo, "small_user"),
      {
        username: "small_user",
        followerCount: 412,
        isVerified: false,
      }
    );
    assert.equal(
      extractProfileCountsFromWebInfoPayload(webInfo, "someone_else"),
      null
    );

    assert.deepEqual(
      extractProfileCountsFromWebInfoPayload(
        {
          user: {
            username: "Small_User",
            is_verified: true,
            follower_count: 950,
          },
        },
        "small_user"
      ),
      {
        username: "small_user",
        followerCount: 950,
        isVerified: true,
      }
    );

    assert.deepEqual(
      extractUserIdsFromApiPayload({
        users: [
          { pk: "12345", username: "Alice_One" },
          { id: 67890, username: "bob.two" },
          { pk: "bad", username: "invalid_pk" },
        ],
      }),
      {
        alice_one: "12345",
        "bob.two": "67890",
      }
    );
  });
});

describe("extractUsernamesFromHtml and extractUsernamesFromDialogElement", () => {
  it("extracts dialog usernames only and stops before Suggested for you", () => {
    const html = `
      <nav>
        <a href="/my_handle/">My Profile</a>
        <a href="/outside_nav_user/">Should be ignored when dialog exists</a>
      </nav>
      <div role="dialog" aria-label="Following">
        <div>
          <a href="/Alice_1/"><img alt="Alice's profile picture" src="https://cdn/a.jpg"/></a>
          <a href="/Alice_1/"><span>Alice_1</span></a>
          <span>Alice Full Name Bio</span>
        </div>
        <div>
          <a href="/bob.dev/">bob.dev</a>
          <a href="/direct/inbox/">Messages</a>
          <a href="/p/ABC123/">Post</a>
          <a href="/my_handle/">my_handle</a>
        </div>
        <div><span>Suggested for you</span></div>
        <div>
          <a href="/suggested_person_1/">suggested_person_1</a>
          <a href="/suggested_person_2/">suggested_person_2</a>
        </div>
      </div>
    `;

    const result = extractUsernamesFromHtml(html, {
      ownUsername: "my_handle",
      stopAtSuggested: true,
    });
    assert.deepEqual(result, ["alice_1", "bob.dev"]);
  });

  it("extracts usernames from a mock dialog DOM element stopping before Suggested for you", () => {
    const createMockAnchor = (href, top, positionRelationToSuggested) => ({
      getAttribute: (name) => (name === "href" ? href : null),
      getBoundingClientRect: () => ({ top, height: 24 }),
      compareDocumentPosition: () => positionRelationToSuggested,
    });

    const suggestedHeading = {
      childElementCount: 0,
      textContent: "Suggested for you",
      getBoundingClientRect: () => ({ top: 300, height: 20 }),
    };

    // Node.DOCUMENT_POSITION_PRECEDING === 2: when anchor precedes suggested,
    // anchor.compareDocumentPosition(suggestedEl) returns 4 (FOLLOWING),
    // and when anchor is after suggested, it returns 2 (PRECEDING).
    globalThis.Node = globalThis.Node || { DOCUMENT_POSITION_PRECEDING: 2 };

    const anchors = [
      createMockAnchor("/first_user/", 100, 4),
      createMockAnchor("/Second.User/", 150, 4),
      createMockAnchor("/my_handle/", 200, 4),
      createMockAnchor("/explore/", 220, 4),
      createMockAnchor("/suggested_after/", 350, 2),
    ];

    const mockDialog = {
      querySelectorAll(selector) {
        if (selector === "span, h1, h2, h3, h4, div") {
          return [suggestedHeading];
        }
        if (selector === "a[href]") {
          return anchors;
        }
        return [];
      },
    };

    const result = extractUsernamesFromDialogElement(mockDialog, {
      ownUsername: "my_handle",
      stopAtSuggested: true,
    });
    assert.deepEqual(result, ["first_user", "second.user"]);
  });

  it("extracts from DOM entries and dedupes cleanly", () => {
    const entries = [
      { href: "/User_One/", text: "User One Full Name" },
      { href: "/user_one/" },
      { text: "@User_Two" },
      "/user_three/",
      "my_handle",
      "/direct/inbox/",
    ];
    assert.deepEqual(
      extractUsernamesFromDomEntries(entries, { ownUsername: "my_handle" }),
      ["user_one", "user_two", "user_three"]
    );
    assert.deepEqual(
      dedupeUsernames(["@A_1", "a_1", "b_2", "explore"], { ownUsername: "b_2" }),
      ["a_1"]
    );
  });
});

describe("extractOwnUsernameFromNav", () => {
  it("extracts own handle from nav HTML without exposing image URLs", () => {
    const navHtml = `
      <nav>
        <a href="/explore/">Explore</a>
        <a href="/direct/inbox/">Messages</a>
        <a href="/My_Handle/">
          <img alt="my_handle's profile picture" src="https://cdn.example.com/pic.jpg" />
          <span>Profile</span>
        </a>
      </nav>
    `;
    assert.equal(extractOwnUsernameFromNavHtml(navHtml), "my_handle");
  });

  it("extracts own handle from mock nav element", () => {
    const profileAnchor = {
      getAttribute: (k) => (k === "href" ? "/Own_Account/" : ""),
      textContent: "Profile",
    };
    const navEl = {
      querySelector: () => ({
        closest: () => profileAnchor,
      }),
      querySelectorAll: () => [profileAnchor],
    };
    assert.equal(extractOwnUsernameFromNavElement(navEl), "own_account");
  });
});
