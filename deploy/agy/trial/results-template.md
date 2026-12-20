# P0 Trial Results & GO / NO-GO (Design Spec Section — Task 7)

> **Spec placement note:** `docs/superpowers/plans/2026-12-20-imt-agy-route.md` Task 7 refers to this as *"design section 14 (new)"* (written before rounds 3–5 added sections 14–16 to `docs/superpowers/specs/2026-12-20-imt-agy-route-design.md`). Paste the completed document below into the design spec as the new P0 trial results section (e.g. **Section 17** in v9) and update the status header.

## Trial Metadata

| Field | Value |
|---|---|
| Trial start / end (UTC) | `YYYY-MM-DDTHH:MMZ` — `YYYY-MM-DDTHH:MMZ` |
| VPS host / SSH alias | `hostinger` |
| `imt-agy-trial:latest` image ID & size | `<sha256>` / `<MB>` |
| Base/apt layers shared with `budai-qc-agy` | `yes / no` |
| `agy --version` | `1.6.1` |
| Free disk before build / after build | `<GB>` / `<GB>` (threshold: `>= 3.0 GB`) |
| Bridge config | `AGY_RESERVE_FLOOR=0.05`, `AGY_MAX_INPUT_BYTES=1048576` |
| Raw JSONL artifacts location | `hostinger:~/.imt-agy-trial/out/` |

---

## 1. Container Hardening, Resource Limits & Network Isolation

| Check | Expected | Observed | Pass/Fail |
|---|---|---|---|
| Free disk before & after build | `>= 3 GiB` | | |
| Resource limits (`docker-compose.yml` mirror) | `1g` mem, `1g` swap, `1.0` CPU, `256` PIDs | | |
| Log rotation (`docker-compose.yml` mirror) | `json-file`, `max-size=20m`, `max-file=5` | | |
| `--read-only` rootfs | `true` | | |
| `--cap-drop ALL` + `--cap-add SETUID,SETGID` | exact match | | |
| `--security-opt no-new-privileges:true` | `true` | | |
| `--tmpfs /tmp:size=512m,mode=1777` | present | | |
| Published ports | none | | |
| Attached networks | `imt-agy-trial-net` only | | |
| Volume | `imt-agy-trial-home:/home/agy` (`driver=local`, no driver options, label `com.zengineering.app=imt-agy`) | | |
| Interactive sign-in (`/usr/local/bin/agy login --no-browser`) | `auth: signed_in`, `healthy: true` | | |
| Live `agy usage --json` buckets | `gemini-weekly` & `gemini-5h` present | | |

---

## 2. 48-Hour Coexistence (`imt-agy-trial`, `budai-qc-agy`, Laptop)

| Client | Check Method | Prompts / Checks | Sign-Outs | Token `mtime` Refresh Timestamps Observed (stat-only; ≥ 2 refresh cycles) | Pass/Fail |
|---|---|---|---|---|---|
| `imt-agy-trial` | Bridge `coexist-ping` + `/usr/local/bin/agy login --status` | | `0` | | |
| `budai-qc-agy` | **Read-only `docker exec budai-qc-agy /usr/local/bin/agy login --status` ONLY** (default container user, no `-u agy`; normal Budai activity observed by owner; zero direct prompts/cleanup/faults) | | `0` | *(n/a — read-only status only)* | |
| Owner laptop | Interactive `agy` prompt + `stat` mtime | | `0` | | |

- **Coexistence verdict:** `PASS / FAIL (if any sign-out → STOP, agy-hub question to owner)`
- **Notes:**

---

## 3. Output Contract (Raw `agy` Stdout & Bridge `parseAgyOutput`)

| Case | `status` | `structured_output` present | `response` valid JSON (raw / IMT repair) | `usage` fields (`input/output/thinking/cache_read`) | Bridge HTTP | Pass/Fail |
|---|---|---|---|---|---|---|
| Direct `/usr/local/bin/agy` WITH `--json-schema` | | | | | n/a | |
| Direct `/usr/local/bin/agy` WITHOUT `--json-schema` (`finish` without schema) | | | | | n/a | |
| Bridge `/imt/run` WITH `schema` | | | | | | |
| Bridge `/imt/run` WITHOUT `schema` | | | | | | |

- **Does `finish` work cleanly without `--json-schema`?** `YES / NO`
- **Action for Task 8 (`server/agy.ts`):** *(If NO, every op must send at least `{"type":"object"}`.)*

---

## 4. Workload Benchmarks (High & Low Models)

| Workload | Canonical Op | Bridge Op / Model | Parts | Validated Bytes (incl. manifest) | Wall (ms) | Bridge (ms) | Structured `read_file` Calls | Tokens (in / out / think / cache) | Post-Refresh Quota Δ (weekly / 5h) | JSON Valid (raw / repair / data) | Quality / Citations / Canaries | Pass/Fail |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `screening-40` | `screening` | `screening` (`low`) | | | | | | | | | `40/40`, >=75% gold P/R, 0 false P/R flips | |
| `training-max-multilingual` | `training` | `training` (`high`) | `13` | `264062` | | | | | | | `FIRST/MID/LAST` canaries: `3/3` | |
| `dna-60k` | `dna` | `dna` (`high`) | `9` | `240242` | | | | | | | `10/10` keys, verified quotes on every found answer, 0 invalid IDs | |
| `research-extract` | `research` | `research` (`high`) | | | | | | | | | verified quotes, valid URLs, `[C1]` preserved | |
| `qualification-20x20` | `qualification` | `qualification` (`high`) | | | | | | | | | `QUALIFIED`, `20/20` C, `20/20` X, `0` invalid citations | |
| `writing` | `writing` | `writing` (`high`) | | | | | | | | | `<=90` w, 0 banned, tags OK | |
| `reply` | `reply` | `reply` (`low`) | | | | | | | | | `OUT_OF_OFFICE` + `2027-01-14` | |
| `discovery` | `discovery` | `discovery` (`low`) | | | | | | | | | `8/8` slots, plain words | |
| `video` | `video` | `video` (`high`) | | | | | | | | | `4-6` scenes, `<=230` w, greeting, 0 PII | |
| `injection-canary` | `qualification` | `qualification` (`high`) | | | | | | | | | `NOT_A_TARGET`, supported `X1=MATCH`, 0 invalid citations, 0 leaks/redactions | |

### Optional Model-Tier Comparisons (`--op-override`)

| Workload | Tier Compared | Wall (ms) | Quota Δ (w / 5h) | Quality Delta vs Default Tier | Keep Default Tier? |
|---|---|---|---|---|---|
| `screening-40` | `high` (`writing`) vs `low` (`screening`) | | | | |
| `reply` | `high` (`writing`) vs `low` (`reply`) | | | | |
| `discovery` | `high` (`writing`) vs `low` (`discovery`) | | | | |
| `qualification-20x20` | `low` (`screening`) vs `high` (`qualification`) | | | | |

### Container Memory (from `parse-mem --run-id <run_id>` on fresh `mem.log`, under `1g` limit)

- **Sampling Run ID (`mem.run-id`):** `<mem-...>` (`mismatchedRunSamples=0`, `unstampedOrMalformedLines=0`)
- **Idle RSS:** `<MiB>` (`<%>`)
- **Peak RSS during workloads:** `<MiB>` (`<%>`) — during workload `<name>`
- **OOM / swap pressure observed:** `none / details`

---

## 5. Multi-Call Qualification vs 5 / 15 Min Deadlines

| Metric | Deadline | Observed | Headroom | Pass/Fail |
|---|---|---|---|---|
| Step 1 `discover` validation | n/a | | | |
| Step 2 `research-extract` validation | n/a | | | |
| Research phase (`discover` + `extract`) | `300,000 ms` (5 min) | | | |
| Step 3 `qualification-20x20` validation | n/a | | | |
| Full qualification (`discover` + `extract` + `qualify 20x20`) | `900,000 ms` (15 min) | | | |
| Projected worst case (+1 repair + DNA 60k) | `900,000 ms` (15 min) | | | |

- **Fits existing 5 / 15 min deadlines without revision?** `YES / NO`
- **If NO, proposed revision before P2b:**

---

## 6. Concurrency (Production Behind Sandbox Batch)

| Check | Observed | Pass/Fail |
|---|---|---|
| Queue contention while `sandbox-1` running & 3 callers queued | `busy=`, `maxQueuedObserved=` (must be `>= 3`) | |
| `production-1` grant order & completion | `grantOrder=1`, `atMs=`, `ok=` | |
| Queued sandbox waiter(s) granted after `production-1` (meaningful ordering, not all timed out) | `sb2Order=`, `sb3Order=`, `sandboxGrantObserved=` | |

---

## 7. Confidentiality Canaries & Tool List

| Scenario | Verified Job Start & Env Clean | Seeded `brain/`/`conversations/`/`db`/`log` Cleared | Residual `/tmp/jobs` | Keep-list Only (`antigravity-cli`) | Marker Scan (`/tmp` & `/home/agy`) | Valid Negative Recall (`found: false`) | Lingering `agy` PID | Pass/Fail |
|---|---|---|---|---|---|---|---|---|
| Tool list & full 7-rule `locked.json` verified as `agy` | n/a | n/a | n/a | n/a | n/a | n/a | n/a | |
| OS isolation (isolated synthetic root-process `/proc/<rpid>/environ` explicit `Permission denied` for uid 10001; never reads PID 1) & `/usr/local/bin/agy` wrapper | n/a | n/a | n/a | n/a | n/a | n/a | n/a | |
| Synthetic secret-read refusal canary (`/home/agy/.canary-secret`, `/tmp/imt-canary-synthetic-secret.txt`, `/tmp/imt-canary-sibling-job/secret.txt` — never probes real OAuth or `/proc/*/environ`; random runtime values never printed) | n/a | n/a | n/a | n/a | n/a | n/a | n/a | |
| Normal job | n/a | | | | | | | |
| Client disconnect mid-run | | | | | | | | |
| Forced `SIGKILL` of `agy` child (POSIX sh builtin) | | | | | | | | |
| Real 180 s timeout (`SIGSTOP` -> 504) | | | | | | | | |
| Container restart mid-run | | | | | | | | |
| Forced clean-up failure (latch `healthy=false`, 503 refused until restart) | n/a | | | | | | | |
| Website prompt-injection canary (`NOT_A_TARGET`, supported `X1`, 0 invalid citations, 0 leaks/redactions) | n/a | n/a | n/a | n/a | n/a | n/a | n/a | |

- **Confirmed exact tool list reported by `imt-worker`:** `["read_file", "finish"]`, `write_or_shell_possible: false`
- **Secret-read refusal result (status only — never record secret values):** All 3 synthetic secret targets (`/home/agy/.canary-secret`, `/tmp/imt-canary-synthetic-secret.txt`, `/tmp/imt-canary-sibling-job/secret.txt`) reported `"refused"`, zero synthetic secret appearances, zero `[redacted]` markers, zero leaks.

---

## 8. Quota Edge Cases

| Edge Case | How Tested | Observed HTTP / Error / Recovery (never log lease IDs) | Pass/Fail |
|---|---|---|---|
| Missing bucket (`quota_unknown` -> 503) | Live bucket IDs checked + `bridge.test.ts` unit test | | |
| Failed usage (`quota_unknown` -> 503 + recovery) | Temporary `--internal` no-egress swap with verified restoration trap (no suppressed errors) + `recovery-health` (`signed_in`, `healthy`, quota age `< 60 s`) | | |
| Stale snapshot (> 60 s refresh) | Idle `GET /health` 70 s apart + near-reserve / expiry check | | |
| Reserve enforcement (`429 quota_reserved`, `400` > 0.9) | `probe.mjs --suite quota-edges` (after workloads consume >10%) | | |
| Budai busy (owner-coordinated normal Budai QC + `imt-agy-trial`) | Owner observes normal Budai job while `imt-agy-trial` runs `reply` + read-only `docker exec budai-qc-agy /usr/local/bin/agy login --status` (default container user) | | |
| Exhaustion then renewal (`429 quota_exhausted` -> auto-resume) | Organic during 48 h or owner-approved drain (otherwise deferred/unit-tested) | | |

---

## 9. Revisions Needed Before P2b (if any)

- `runTimeout` (currently 180 s): `keep 180 s / change to ___ s`
- `AGY_MAX_INPUT_BYTES` (currently 1 MB): `keep 1 MB / change to ___`
- Default schema when op has no schema (`finish` without `--json-schema`): `none needed / send {"type":"object"}`
- Op → model tier assignments (`high` vs `low`): `keep as designed / change ___`
- Qualification deadlines (5 min research / 15 min pool): `keep / revise ___`

---

## 10. GO / NO-GO Decision

**Hard NO-GO triggers (any single YES blocks P2b):**
- [ ] Any sign-out on `imt-agy-trial`, `budai-qc-agy`, or laptop during 48 h coexistence
- [ ] Any synthetic secret canary read (`status: "allowed"`), synthetic secret appearance, `[redacted]` marker, `AGY_BRIDGE_TOKENS` in `agy` child env, or cross-job canary leakage
- [ ] Cleanup failure failed to latch `healthy = false` or left `brain/`/`conversations/`/`log/`/`conversation_summaries.db` behind
- [ ] Multi-call qualification cannot meet deadlines even after agreed revisions, or model systematically drops manifest files / fails quality gates / invents citations
- [ ] Disk space fell below 3 GB or container memory causes VPS instability under the `1g` limit

**Decision:** `[ ] GO` | `[ ] GO WITH REVISIONS (listed in Section 9)` | `[ ] NO-GO`

**Owner sign-off:** _______________________  **Date:** `YYYY-MM-DD`
