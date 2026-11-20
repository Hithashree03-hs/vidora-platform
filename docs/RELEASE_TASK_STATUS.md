# Release task status - 20 November 2026

| Priority | Task | Status | Evidence / remaining work |
|---:|---|---|---|
| 1 | Set Node 22.22.0+ as the normal development runtime | **Version installed and pinned; default-shell PATH still needs adjustment** | `.nvmrc` and `.node-version` specify 22.23.5; that portable runtime is installed at `C:\Users\hitha\AppData\Local\Programs\node-v22.23.5-win-x64`. The current shell still resolves bare `node` to 22.20.0 from `C:\Program Files\nodejs`, so checks were run by prepending the 22.23.5 directory to PATH. Configure the usual development terminal/Node manager to select the pinned runtime by default.
| 2 | Complete manual browser checks | **Blocked by browser availability** | CUA exposed no apps or browsers; Edge and the in-app browser could not be opened. No account-specific browser, responsive, player, download, or two-account checks were performed.
| 3 | Configure a controlled QA inbox and verify OTP delivery | **Blocked** | SMTP credentials are present, but no independent QA recipient is configured (`QA_EMAIL_TO` is absent). No OTP or receipt email was sent.
| 4 | Configure Razorpay test credentials and a public webhook | **Partially configured** | Test key ID and key secret are present. Webhook secret is absent; `API_PUBLIC_URL` resolves to local HTTP rather than a public HTTPS host. No provider payment or webhook was completed.
| 5 | Configure LiveKit and TURN, then test with two devices | **Blocked** | LiveKit URL/key/secret and TURN URI/shared secret are absent. No second authenticated device or call test was available.
| 6 | Review and correct Python Basics subtitles with your approval | **Corrected; browser verification pending** | You approved the correction. The VTT now covers 180/180 narration words, its cue edges align to detected audio boundaries, and the local LessonSubtitle URL now points to `/subtitles/01-python-basics.vtt`. The original is preserved at `frontend/.subtitle-backups/01-python-basics.original-20261120.vtt`. Browser playback/listening was not verified.
| 7 | Review the complete security requirements | **Reviewed with source limitation** | Repository controls were reviewed and the production CORS issue was fixed. The supplied security requirements stop at `SQL`; complete requirement traceability requires the missing remainder.
| 8 | Reassess performance and run final regression tests | **Automated checks passed; release checks remain** | On Node 22.23.5, frontend 45 files / 425 tests passed; backend 58 files passed, 1 skipped, with 592 passed and 3 skipped against isolated QA schema `vidora_qa_release_20261119`. Root production build passed. The deferred LiveKit chunk remains 599.01 kB; no load benchmark or production deployment target is configured.

The isolated test schema `vidora_qa_release_20261119` was created locally and
migrated; the regression suite cleaned its fixtures. No test payment or email
was sent. The UI walkthrough and external-provider checks remain launch gates.
