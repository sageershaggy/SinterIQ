# Publishing Send to Innovista

1. Assign a team owner with access to the Chrome Web Store Developer Dashboard.
2. Build the ZIP for the exact production app origin. GitHub Actions publishes
   `dist-extension.zip` in the `innovista-extension` artifact, and Jenkins
   archives `dist-extension.zip`. For a custom deployment origin, set
   `INNOVISTA_ORIGIN` before running `npm run build:extension`.
3. Create the store item and choose unlisted visibility. Before publishing,
   compare the dashboard Item ID to the ID shown at `chrome://extensions` for
   the unpacked build. If Chrome issues a different signing key for the store
   item, use the dashboard public key for `extension/key.pub.txt` and
   `extension/manifest.json` and update the ID in
   `shared/extension-capture.ts` in the same release. Rebuild and verify that the
   store item and the unpacked extension use the same ID.
   [Chrome's extension identity instructions](https://developer.chrome.com/docs/extensions/reference/manifest/key)
4. Save the approved listing URL as `INNOVISTA_EXTENSION_STORE_URL` for
   **Settings → Chrome extension**. The packaged app can serve the unpacked
   download from `/dist-extension.zip` before publication.

Keep the private key for the current unpacked identity in the team's approved
secret storage. The source repository and upload ZIP carry only public keys.

## Privacy and permissions

- Purpose: save a chosen public job post to an Innovista research project.
- **activeTab** and **scripting** read the active tab only after a toolbar
  click. The captured fields are the URL, title and up to 20,000 characters of
  visible text. The extension does no background collection.
- **storage** holds a pending capture in Chrome's in-memory extension session
  storage. Only the Innovista tab opened for that capture can claim it, once,
  within 15 minutes. The pending data is dropped when claimed or when the tab
  closes.
- The toolbar sends the capture to the signed-in Innovista page. The page
  submits it only when the user chooses **Save post** and it uses the account's
  existing session and project permissions. The extension receives and stores
  no Innovista credentials or session data. The capture has no data in its
  Innovista URL.
- The workspace's Chrome capture usage totals use account, project and result
  metadata. Usage records contain no URL or page text. Captured data is used
  for the user's research workflow and is not sold.