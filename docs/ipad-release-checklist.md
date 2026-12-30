# iPad release checklist

For the first release that supports iPad. Until then the store package stays iPhone only: the
"Target iPhone only" step in the `ipa` job of `.github/workflows/ios.yml` sees to that, while the
simulator jobs already build for both.

**Removing that step is the release decision.** The next tag then uploads an iPad build to
TestFlight and submits it for App Store review on its own (`scripts/asc/release.mjs`), released
as soon as Apple approves it. Nothing in the repository uploads iPad screenshots, so they have to
be in App Store Connect first.

## 1. Before the switch

- [ ] `pnpm test` and `pnpm build` pass
- [ ] iPhone simulator, default e2e run (`device=iphone`): the phone layout has not changed
- [ ] iPad simulator, layout pass (`device=ipad`, sets `TABS=1`): the log shows `direction=row`,
      `listColumn/detailColumn` and `mode=dialog`, and `row` in portrait and landscape
- [ ] Rotation with a session open (`ROTATE=1`): the session id stays, the terminal refits

## 2. Screenshots

- [ ] iPad 13-inch portrait set: run `ios-e2e` with `store` and `device=ipad`, artifact
      `voltius-ios-store-screenshots-ipad`
- [ ] iPhone set: `store` with `device=iphone`, as before
- [ ] They show the rail, the list beside the terminal, sheets as centered dialogs and no bottom bar
- [ ] Uploaded to App Store Connect by hand, before the tag

## 3. On a real iPad

- [ ] All four orientations, upside down included
- [ ] Split View and Stage Manager, resized several times: the open page and typed text stay,
      terminals do not reconnect, nothing is drawn twice
- [ ] Magic Keyboard: a key press hides the extra-keys row and shows the drawer button; the soft
      keyboard works again after detaching
- [ ] Floating keyboard: check whether the extra-keys row stays. It leaves no inset, so its keys
      may be taken for a hardware keyboard
- [ ] Connecting from the host list keeps the list and shows the terminal on the right
- [ ] The editor and SFTP open on the right, the list stays, Back returns to it
- [ ] The extra-keys row sits above the keyboard and is not covered
- [ ] The share sheet is a popover (the anchor in `ios_native.rs`)

## 4. Known gaps

- The simulator (Xcode 26, iOS 26.3) shows about 52 pt of white at the bottom, on the unchanged
  iPhone layout too, so it looks like the simulator. Check on a real device; if it is there, set
  the window's `backgroundColor` or the native view's background.
- Then set the README and the App Store listing to "iPhone and iPad".
