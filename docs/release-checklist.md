# Lymage v1 public release checklist

This checklist is a release gate. A checked item should have reproducible evidence, not only an assumption.

## Ownership and repository hygiene

- [ ] Replace `Copyright 2026 Lymage` in `LICENSE` and installer metadata with the copyright owner's real legal name or registered entity.
- [ ] Confirm every committed source file and design asset was created by the owner or has a compatible documented license.
- [ ] Remove tracked local state and internal records from the public branch: `.claude/settings.local.json`, `.history/`, and `docs/codex会话记录.md`.
- [ ] Ensure `QQ截图*.png`, real gallery screenshots, personal media, databases, caches, logs, local paths, credentials, and cookies are absent from the branch and its Git history.
- [ ] Do not publish the current `design/albumvault-dark-*.png` images until the portrait-image provenance is documented; use the original abstract README artwork instead.
- [ ] Scan the complete Git history, not only the working tree, for secrets and private media before the first push.
- [ ] Verify the new GitHub repository has no unintended Actions secrets, deploy keys, webhooks, or collaborators.

## Licensing and compliance

- [ ] Keep the unmodified PolyForm Noncommercial 1.0.0 text and required notice in the root `LICENSE`.
- [ ] Confirm README and repository description say “source-available / 源码可见” rather than “open source / 开源”.
- [ ] Generate a production dependency license report and resolve all unknown, GPL, AGPL, SSPL, nonfree, or incompatible entries.
- [ ] Confirm the packaged FFmpeg `-version` output contains neither `--enable-gpl` nor `--enable-nonfree`.
- [ ] Preserve FFmpeg shared DLLs, full license texts, build configuration, exact source reference, and replacement instructions in the installer.
- [ ] Preserve the YuNet model's MIT license and all Node/native-module notices.
- [ ] Test that source and binary distributions both include `LICENSE`, `TRADEMARKS.md`, and `THIRD_PARTY_NOTICES.md`.
- [ ] Have a qualified lawyer review the final licensing and privacy posture before material commercial reliance or enforcement.

## Product, privacy, and content

- [ ] Use only synthetic, licensed, or owner-created media in README, issues, release notes, tests, and demo screenshots.
- [ ] Enable GitHub private vulnerability reporting and configure `SECURITY.md`.
- [ ] Publish a privacy statement explaining local processing, LAN authentication, data location, deletion behavior, logs, and lack of direct cloud-provider API access.
- [ ] Verify no telemetry or external network request occurs except documented build-time downloads and user-requested mounted storage access.
- [ ] Add a first-run warning that LAN HTTP must not be exposed directly to the public internet.
- [ ] Confirm deletion warnings distinguish Windows Recycle Bin from provider-side/direct deletion.

## Version and installer

- [ ] Set every application/package version and API version to `1.0.0`.
- [ ] Run `pnpm install --frozen-lockfile`, typecheck, lint, tests, OpenAPI check, and production build from a clean checkout.
- [ ] Build `Lymage-Setup-1.0.0-win-x64.exe` on a controlled Windows machine.
- [ ] Test install, upgrade, uninstall, tray single-instance behavior, browser opening, dynamic port selection, LAN login, scan, smart covers, image/video preview, and shutdown on clean Windows 10/11 x64 VMs.
- [ ] Confirm uninstall does not silently delete `%USERPROFILE%\.albumvault` user data.
- [ ] Malware-scan the installer and publish its SHA-256 in signed release notes.
- [ ] Prefer Authenticode signing before broad distribution; if unsigned, disclose that prominently.

## GitHub and intellectual-property protection

- [ ] Search the CNIPA trademark database for “Lymage” and confusingly similar marks before launch; consider filing in relevant software/service classes.
- [ ] Preserve dated source history, design drafts, build artifacts, and authorship records in a private archive.
- [ ] Consider China software copyright registration through the Copyright Protection Center of China.
- [ ] Disable unsolicited pull requests or require a separately reviewed contributor agreement before accepting code, so future commercial dual licensing remains possible.
- [ ] Add repository topics and a short description that do not imply affiliation with cloud-storage providers.
- [ ] Create the GitHub release as a draft first; inspect every uploaded asset before publishing.
