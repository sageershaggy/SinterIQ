# Chrome capture QA · 13 December 2026

**Local result after the fix — 15 of 15 checks passed.** These include extension identity, sign-in, one-time access and the browser error check. A walkthrough on the deployed Sandbox build remains pending.

## What went wrong

The review page opened in **Save as Lead**. Switching directly to **Save as Signal** put the page title into **Post URL** and the company homepage into **Title**. Chrome refused to submit the invalid URL. The captured text was correct. React had reused the input elements from the previous form. The application now creates a separate form for each capture mode. The unpacked extension itself is unchanged.

## How to repeat the check

1. Build the app and set `INNOVISTA_ORIGIN` to the exact loopback origin of a disposable instance before running `npm run build:extension`. Load the unpacked package in a fresh Chrome profile. Use a test AI response for signal extraction and block external traffic.
2. Sign in as a test Manager. Create a fictional project and a fictional company with a website. Serve a local fixture intercepted at that website’s careers URL, with a distinct page title, visible text, hidden text and a URL fragment.
3. Invoke the Chrome toolbar action and click **Send to IMT**. Select the test project in the new tab. Choose **Save to company DNA** and confirm the company match before saving. Verify nothing was written before confirming.
4. Capture the same page again. Switch directly from **Save as Lead** to **Save as Signal**. Check all fields before clicking **Save post**. Repeat once more to check duplicates.
5. Inspect only the disposable project. Confirm one captured DNA source for the selected company and one signal. Close the isolated browser and discard the test database.

## Observed results

| Check | Outcome |
|---|---|
| Chrome 159 and unpacked Send to IMT 2.0.1 | Chrome loaded the expected extension ID in a temporary profile. Automation triggered its real toolbar action and popup button. |
| Review fields on three captures | Each form showed the original page URL without its fragment, the exact page title and the visible text. Hidden text was absent. No manual correction was needed. |
| One-time access | A second claim returned no post on all three review tabs. |
| Company DNA | No company source existed before explicit save. The request returned 201 and one captured source persisted. |
| Signals | The first save returned 201. Repeating it returned 200 and showed “This post is already in FictionalQA.” Only one signal persisted. |
| Regression suite | The new form identity check failed before the change and passed afterwards. The extension build and project capture tests also passed. The production frontend build succeeded. |

The exercise used a disposable database and a local fixture. The browser never visited a real company page. No external AI service, customer data or live Sandbox account was used. Lead creation, contact creation, individual social profiles and Chrome Web Store installation were outside this exercise.
