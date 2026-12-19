# Send to IMT for Chrome

Build `dist-extension/` and `dist-extension.zip` with `npm run build:extension`.
Use `npm run build:extension -- <outDir>` to write both artifacts elsewhere.

Set `INNOVISTA_ORIGIN` to the exact origin you use to open IMT, such as
`http://localhost:3000` for local testing. Set `INNOVISTA_EXTENSION_VARIANT=production`
for both the app and extension builds to use **IMT Production** and its separate
extension ID. The default **Send to IMT** build uses `key.pub.txt`. Production
uses `production.key.pub.txt`. Open `chrome://extensions`, enable
**Developer mode**, choose **Load unpacked**, and select `dist-extension/`.

Open a public page and click the toolbar icon. Check the title and domain,
then select **Send to IMT**. Sign in if prompted. Choose the project and
review the fields in the IMT tab before saving. Managers and BDAs can save a
buying signal, a company lead or a contact. Managers and the owning BDA can
also save a company page to its DNA. Sales can add a company only.

For optional company status, follow the Settings link in the popup. Once
connected, opening the popup sends the hostname for lookup. Page text is
read only when you select **Send to IMT**.

See [Chrome Web Store preparation](../docs/chrome-web-store.md) before
releasing a store build.
