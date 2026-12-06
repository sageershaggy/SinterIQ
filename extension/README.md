# Send to Innovista for Chrome

Build `dist-extension/` and `dist-extension.zip` with `npm run build:extension`.
Use `npm run build:extension -- <outDir>` to write both artifacts elsewhere.

The default package opens the Innovista production origin. For local testing,
set `INNOVISTA_ORIGIN` to the exact address you use to open Innovista, such as
`http://localhost:3000`, before building. Open `chrome://extensions`, enable
**Developer mode**, choose **Load unpacked**, and select `dist-extension/`.

Open a public job post. In the Chrome toolbar, choose **Send to Innovista**.
The extension opens the app's **Review captured post** screen. Sign in if
prompted, select a project, review the URL and text, and choose **Save post**.
Use **Open Signals** to view the result. Repeat to confirm that a duplicate is
reported and does not create a second signal.

The package uses the public key in `key.pub.txt` to pin the unpacked extension
ID. See [Chrome Web Store preparation](../docs/chrome-web-store.md) before
releasing a store build.