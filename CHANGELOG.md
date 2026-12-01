# Changelog

## 0.1.5 - 2026-12-01

### Added

- Support configuring, saving and clearing a global screenshot shortcut on Windows and macOS. No shortcut is bound by default; conflicts or save failures preserve the previous setting, and disabling the plugin or quitting Harness releases the registration.

### Changed

- Move screenshot settings above Restore Defaults and replace Start Screenshot with Set Shortcut. Restoring defaults also clears this computer's screenshot shortcut without revoking system permissions.
- Group macOS permission guidance below Restore Defaults with consistent typography, spacing and status indicators. Hide request buttons for granted permissions, retain the existing system authorization flow for missing permissions, and use Check Again consistently.
- Migrate the macOS screenshot component to the vendor 1.3.0 baseline (helper 1.3.0 with a multilingual capture UI) and replace the shipped macOS archive with a Developer ID rebuild; the Windows screenshot helper moves to the same 1.3.0 source baseline, sharing the macOS cloud-action patch and the Spanish/French/German translation catalog, with all other Windows build inputs and artifacts unchanged.
- The screenshot UI now follows the host language (previously fixed to Chinese): delivered when the worker starts and hot-switched on change, with the effective language reported back through language events; Spanish, French and German are covered by a bundled external translation catalog for languages the helper does not ship built-in.

### Fixed

- Fix text not appearing in macOS screenshot annotations: the toolbar popups (font size, pen width, zoom) and the pin-edit toolbar no longer steal keyboard focus.
- Fix the Dock showing through the macOS capture overlay and Chinese input-method candidates not appearing: the overlay now uses native full screen so the system hides the Dock and candidates and system panels stay visible.
- Fix macOS scrolling screenshots producing a black stitched result with a region that could not scroll: scrolling capture now leaves native full screen, waits for the Space switch to finish, and then starts the original scrolling session.
- Fix macOS pinned screenshots hiding when clicking another app or the desktop with no way to bring them back: pin windows no longer hide when the app loses focus, and the always-on-top toggle switches natively in place.
- Fix the macOS screenshot shortcut worker being registered as an activatable app: it no longer disturbs the host window (the renderer was being killed) and no longer creates a second Dock icon.

## 0.1.4 - 2026-11-26

### Added

- Automatically follow the Harness language in the plugin UI, feedback and desktop voice overlay for Chinese, English, Japanese, Spanish, French, German, Russian and Portuguese, preserving drafts and voice sessions; the separate screenshot UI is excluded.
- Localize the plugin name and use the Chinese README for Chinese descriptions and the English README for all other languages.

### Fixed

- Update the CI package allowlist to accept and require all eight language metadata files and dictionaries, fixing packaging failures caused by treating locale resources as non-release files.
- Prevent credential scanning from mistaking translation keys such as `panel.password` for password settings while retaining checks for actual credentials.
- Restore horizontal labels and controls at normal settings-dialog widths by removing premature stacked layout rules, while preserving long-text wrapping.
- Extend npm publication verification, reconcile the original package after upload timeouts or connection failures, and retry temporary registry and download errors to avoid false failures after publication; integrity mismatches still fail.
- Read CI release notes from the latest non-empty changelog section on every branch, whether Unreleased or a numbered version, independently of the branch or package version.

## 0.1.3 - 2026-11-20

### Added

- Check macOS typing and screenshot permissions on initial activation and reconnection, with separate Sonicloud Voice and screenhelper authorization and recheck guidance in Sonicloud Devices; system permission confirmation remains manual.
- Integrate standalone screenshot processes for Windows x64 and macOS ARM64, triggered by the mouse capture button or Start Screenshot in Sonicloud Devices, with region selection, annotation, copying, saving, pinning, and scrolling capture; report repeated triggers and startup failures, and close capture and pinned windows when the plugin is disabled.

### Changed

- Sign macOS Sonicloud Voice with a Developer ID; existing Accessibility grants from older versions may need to be confirmed again as prompted by the system.
- Move the screenshot controls to the bottom of the Sonicloud Devices page.

### Fixed

- Check macOS Screen Recording permission in both the host and native screenshot process before showing the overlay, preventing it from covering system permission prompts; missing Accessibility permission does not block regular screenshots or manual scrolling.
- Restore macOS voice helper execution permissions lost during cross-platform packaging so packages built on Windows can start Sonicloud Voice.
- Hide unsupported image translation and scrolling OCR/Word export actions in both Windows and macOS screenshot processes while keeping scrolling capture available; retain the original Developer ID identity for the macOS package.
- Parse Windows tar line endings correctly during package checks so complete packages are not reported as missing files.

## 0.1.2 - 2026-11-12

### Added

- Add a Sonicloud Devices panel to the left navigation bar with the same device management UI as the settings page; shown by default, with a settings-page switch to hide or restore it without affecting the settings page.
- Switch Windows voice typing and translation to the typer injection library: text is typed live into the focused window character by character while speaking, with automatic backspace corrections, and finalized on release; translation types only the final translated text. Character injection never reads from or writes to the clipboard; password fields, a missing library, or rejected injection (for example, elevated windows) keep the result available to copy.
- Restore the Harness window for the AI button on Windows: activation now restores minimized windows directly, and for tray-hidden windows launches a second instance of the running app (stripping node-mode Electron environment overrides) handled by its single-instance handler; an activation failure alone no longer blocks filling the conversation draft.
- Offer one-click submit on Windows when the AI conversation cannot be filled: the overlay keeps the recognized text, prompts to open a target input, and types it into the focused window through the typer library when clicked.

### Changed

- Sign macOS Sonicloud Voice with a Developer ID; existing Accessibility grants from older versions may need to be confirmed again as prompted by the system.
- Move the screenshot controls to the bottom of the Sonicloud Devices page.
- Provide an English-default user guide with a Chinese version, UI installation, update, and removal instructions, and screenshots.
- Refactor device and speech handling and share retry logic, preserving functionality and UI.
- Streamline specifications and development docs, consolidating CI/CD configuration and release verification records.
- Standardize on npm and remove outdated pnpm lockfile and configuration.
- Relax release-notes rules: publishing falls back to the Unreleased section when the changelog has no section for the current version, so merging dev directly can ship.
- Accept fully folded changelogs in release checks: an Unreleased section must stay at the top when present, and a fully folded changelog (version sections only) publishes from the current version section.

### Fixed

- Check macOS Screen Recording permission in both the host and native screenshot process before showing the overlay, preventing it from covering system permission prompts; missing Accessibility permission does not block regular screenshots or manual scrolling.
- Restore macOS voice helper execution permissions lost during cross-platform packaging so packages built on Windows can start Sonicloud Voice.
- Hide unsupported image translation and scrolling OCR/Word export actions in both Windows and macOS screenshot processes while keeping scrolling capture available; retain the original Developer ID identity for the macOS package.
- Parse Windows tar line endings correctly during package checks so complete packages are not reported as missing files.

## 0.1.1 - 2026-11-09

### Added

- Enable GitHub Actions: dev pushes build test packages and main pushes publish releases through npm Trusted Publisher, with bilingual changelog and package checks, run summaries, and release recovery.

### Fixed

- Wait for npm processing before checking the version and download, avoiding premature failures after a successful upload.

## 0.1.0 - 2026-11-09

Initial release of the Sonicloud smart mouse plugin for DeepSeek Harness 0.2.1-rc.5 and later.

### Added

- Integrate Sonicloud smart mice connected through Bluetooth or a 2.4G USB receiver, with bundled native SDKs for macOS ARM64 and Windows x64.
- Add Sonicloud Devices settings showing device names, SNs, connection types, and battery levels, with device switching, per-device preferences, automatic saving, restored defaults, and preference restoration on reconnection.
- Support 800, 1200, 1600, and 2400 DPI settings; synchronize physical DPI-button changes to the originating device's displayed and saved values, with separately configurable report and command mappings.
- Support hold-to-talk voice typing and translation using the mouse, with recognition language, punctuation, and translation source and target language settings.
- Configure the M key for Enter, Backspace, voice typing, voice translation, voice search, or opening a link; offer Baidu, Bing, and Google search, and save links on confirmation with optional HTTP/HTTPS schemes.
- Use the AI key to activate Harness, reuse the current conversation or create one, and append recognized text to the conversation draft; provide a per-device Auto-send switch enabled by default.
- Add a standalone desktop voice panel with recognition previews, processing status, errors, cancellation, and result copying; continue voice processing while the main window is minimized or hidden, with one voice session at a time.
- Insert text into desktop application inputs after checking the target and input state, retaining results for copying when safe insertion is unavailable; use compatibility paste on macOS while protecting and restoring clipboard contents.
- Obtain voice and translation service credentials automatically using the originating device SN, refreshing and retrying once on authentication failure without manual credential setup; handle device disconnections, reconnect event streams, and report macOS USB interface contention.
- Provide local development and automatic reload commands, development and feature specifications, and tests for device isolation, settings UI, voice flows, and host Gateway integration.

### Changed

- **Breaking change:** Compared with the old local package, rename the npm package to `@sonicloud/dsh-sonicloud-device`; preserve the plugin instance ID and device configuration storage keys.
- License project code under MIT; bundled native components retain their own licenses.
