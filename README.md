# InstaScraper

Find Instagram accounts you follow that do not follow you back — locally inside your logged-in **Google Chrome** or **Mozilla Firefox** browser, with strict privacy and scope guards.

Repository: https://github.com/FueryS/FInd-The-Prople-Who-Don-t-Follow-You-Back-On-IG

## Installing the Project

Clone the repository (or click **Code → Download ZIP** on GitHub and extract it):

```bash
git clone https://github.com/FueryS/FInd-The-Prople-Who-Don-t-Follow-You-Back-On-IG.git
cd FInd-The-Prople-Who-Don-t-Follow-You-Back-On-IG
```

## Adding the Extension

### Google Chrome (`chrome://extensions`)

1. Open Chrome and go to `chrome://extensions`.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `extension/` folder inside this project.

### Mozilla Firefox (`about:debugging`)

1. Open Firefox and go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select `extension-firefox/manifest.json` inside this project.

## How to Use

1. Open [https://www.instagram.com/](https://www.instagram.com/) and sign in to your account.
2. Click the **InstaScraper** icon in your browser toolbar.
3. *(Optional)* Set filters before or after scanning:
   - **Followers `<`**: Show only non-followers whose follower count is strictly less than the number you enter (if added after a scan, click **Load counts**).
   - **Exclude verified**: Hide verified accounts from the list and exports.
4. Click **Scan account**.
5. Filter by `@username`, **Copy list**, or export as **JSON**, **CSV**, or **TXT**.

## Privacy & Scope Guarantees

- **Minimal permissions**: `activeTab`, `scripting`, and `host_permissions: ["https://www.instagram.com/*"]`.
- **On-demand execution**: `content.js` runs only when you click **Scan account** on `instagram.com`.
- **Strict scope (`extension/lib/privacy.js`)**: Reads only `ds_user_id` and `csrftoken` cookies; never accesses `/direct/` (chats/DMs), `/explore/`, `/reels/`, `/stories/`, `/p/`, bios, posts, or messages.
- **Usernames only**: Extracts and exports only normalized usernames and counts.

## Project Structure

- `extension/` — Chrome Manifest V3 extension
- `extension-firefox/` — Firefox Manifest V3 extension (`browser_specific_settings.gecko`)
- `tests/` — Node.js unit tests

## Running Tests

Requires Node.js 18+:

```bash
node --test tests/*.test.js
```
