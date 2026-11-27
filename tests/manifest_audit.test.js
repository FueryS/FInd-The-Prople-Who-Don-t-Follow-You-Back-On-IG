"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const CHROME_DIR = path.join(ROOT_DIR, "extension");
const FIREFOX_DIR = path.join(ROOT_DIR, "extension-firefox");

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(buf.subarray(0, 8).equals(pngSig), true, `Invalid PNG signature: ${filePath}`);
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", `Missing IHDR: ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

describe("manifests, icons, and Chrome/Firefox parity", () => {
  it("validates minimal MV3 manifests in extension/ and extension-firefox/", () => {
    const chromeManifest = JSON.parse(
      fs.readFileSync(path.join(CHROME_DIR, "manifest.json"), "utf8")
    );
    const firefoxManifest = JSON.parse(
      fs.readFileSync(path.join(FIREFOX_DIR, "manifest.json"), "utf8")
    );

    for (const [label, manifest] of [
      ["chrome", chromeManifest],
      ["firefox", firefoxManifest],
    ]) {
      assert.equal(manifest.manifest_version, 3, `${label} manifest_version`);
      assert.deepEqual(manifest.permissions, ["activeTab", "scripting"], `${label} permissions`);
      assert.deepEqual(
        manifest.host_permissions,
        ["https://www.instagram.com/*"],
        `${label} host_permissions`
      );
      assert.equal(manifest.content_scripts, undefined, `${label} must not auto-inject content_scripts`);
      assert.equal(manifest.action?.default_popup, "popup.html");
      for (const size of ["16", "48", "128"]) {
        assert.equal(manifest.icons?.[size], `icons/icon${size}.png`);
        assert.equal(manifest.action?.default_icon?.[size], `icons/icon${size}.png`);
      }
    }

    assert.ok(firefoxManifest.browser_specific_settings?.gecko?.id);
    assert.ok(firefoxManifest.browser_specific_settings?.gecko?.strict_min_version);
  });

  it("validates PNG icons (16/48/128) and byte-for-byte mirror parity", () => {
    for (const dir of [CHROME_DIR, FIREFOX_DIR]) {
      for (const size of [16, 48, 128]) {
        const iconPath = path.join(dir, "icons", `icon${size}.png`);
        const dims = readPngDimensions(iconPath);
        assert.deepEqual(dims, { width: size, height: size }, iconPath);
      }
    }

    const mirroredFiles = [
      "content.js",
      "popup.js",
      "popup.html",
      "popup.css",
      path.join("lib", "privacy.js"),
      path.join("lib", "extractor.js"),
      path.join("lib", "analyzer.js"),
      path.join("lib", "tooltip.js"),
      path.join("icons", "icon16.png"),
      path.join("icons", "icon48.png"),
      path.join("icons", "icon128.png"),
    ];
    for (const rel of mirroredFiles) {
      assert.equal(
        sha256(path.join(CHROME_DIR, rel)),
        sha256(path.join(FIREFOX_DIR, rel)),
        `Chrome/Firefox mirror mismatch for ${rel}`
      );
    }
  });

  it("verifies runtime extension code never accesses sessionid, direct messages, or personal profile fields", () => {
    const runtimeFiles = [
      path.join(CHROME_DIR, "content.js"),
      path.join(CHROME_DIR, "popup.js"),
      path.join(CHROME_DIR, "lib", "extractor.js"),
      path.join(CHROME_DIR, "lib", "analyzer.js"),
    ];

    const forbiddenPatterns = [
      /sessionid/i,
      /\.full_name\b/,
      /\.profile_pic_url\b/,
      /\.biography\b/,
      /\.email\b/,
      /direct_v2/,
    ];

    for (const filePath of runtimeFiles) {
      const source = fs.readFileSync(filePath, "utf8");
      // Strip comments before checking for forbidden property/endpoint usage.
      const codeOnly = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      for (const re of forbiddenPatterns) {
        assert.equal(
          re.test(codeOnly),
          false,
          `Forbidden pattern ${re} found in ${filePath}`
        );
      }
    }
  });
});
