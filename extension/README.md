# Send to Innovista for Chrome

Run `npm run build:extension` from the repository root. The unpacked extension is in
`dist-extension/` and the generic upload archive is `dist-extension.zip`. Use
`npm run build:extension -- <outDir>` to write both artifacts elsewhere.

The default build connects to `https://innovista-research-ai.zengineeringapp.com`.
For local testing, set `INNOVISTA_ORIGIN` to `http://localhost:3000` before building.
Open `chrome://extensions`, enable **Developer mode**, and use **Load unpacked** to
select `dist-extension/`.

In Innovista, sign in and choose **Settings → Chrome extension → Connect**.
To connect manually, paste the token from Innovista into the extension's options
page. Open a job page, pick a project in the extension, and choose **Send to
Innovista**. Check that the signal appears in that project's inbox. Repeat on a
LinkedIn job page. After disconnecting in Innovista, the next authenticated request
should ask you to connect again.

The pinned public key in `key.pub.txt` determines the unpacked ID. Use its matching
key identity for store distribution and keep the private key outside the repository
and the distributable archive.
