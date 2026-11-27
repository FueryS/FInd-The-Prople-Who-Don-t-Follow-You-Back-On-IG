# InstaScraper

Find Instagram accounts you follow that do not follow you back — locally inside your logged-in **Google Chrome** or **Mozilla Firefox** browser, with strict privacy and scope guards.

## Privacy & Scope Guarantees

- **Minimal permissions**: Uses only `activeTab`, `scripting`, and `host_permissions: ["https://www.instagram.com/*"]`.
- **On-demand execution**: `content.js` is injected only when you click **Scan** on `https://www.instagram.com`.
- **Strict scope (`extension/lib/privacy.js`)**: Reads only `ds_user_id` and `csrftoken` cookies (plus optional `<nav>` handle) and validates every request via `ScopeGuard` so only your own `/api/v1/friendships/<own_user_id>/{followers,following}/` endpoints (or your own profile's followers/following dialogs) are accessed.
- **No access to chats or other profiles**: Explicitly blocks `/direct/` (chats/DMs), `/explore/`, `/reels/`, `/stories/`, `/p/`, `/accounts/`, and other users' profiles.
- **Usernames only**: Extracts, compares, displays, and exports **only normalized usernames** (`following - followers`), with optional filters for **Followers &lt; N** (follower count strictly below a threshold) and **Exclude verified** accounts. Bios, full names, profile pictures, posts, stories, and messages are never collected or stored.

## Installation

### Google Chrome (`chrome://extensions`)

1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `extension/` folder.
4. Open `https://www.instagram.com/` (signed in), click the **InstaScraper** toolbar icon, and run **Scan**.

### Mozilla Firefox (`about:debugging`)

1. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select `extension-firefox/manifest.json`.
4. Open `https://www.instagram.com/` (signed in), click the **InstaScraper** toolbar icon, and run **Scan**.

## Project Structure

- `extension/` — Chrome Manifest V3 extension (`manifest.json`, `popup.{html,css,js}`, `content.js`, `lib/{privacy,extractor,analyzer}.js`, `icons/`)
- `extension-firefox/` — Firefox Manifest V3 build (`browser_specific_settings.gecko` in `manifest.json`)
- `tests/` — Node.js unit tests (`privacy.test.js`, `extractor.test.js`, `analyzer.test.js`, `manifest_audit.test.js`)

## Running Tests

Requires Node.js 18+:

```bash
node --test tests/*.test.js
```
