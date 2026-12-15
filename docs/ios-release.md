# iOS release (TestFlight, then App Store)

iPhones can't install an app from a download link the way Android installs the
APK from "Get the App". The iOS app goes out through Apple: every build is
signed with the Econet Telecom Lesotho Apple Developer (organisation) account,
uploaded to App Store Connect, and installed by staff from **TestFlight**,
later from the **App Store**.

Builds run on EAS (Expo's cloud Macs, project
`econet-telecom-lesotho/flowdesk-mobile`), because the GitLab runner is Linux.
Only the PROD app (`APP_ENV=prod`, "FlowDesk", `ls.co.etl.flowdesk`) goes to
iOS.

## One-time setup

Do this from a Mac, signed in as someone with the **Admin** or **App Manager**
role on the Apple Developer account. It asks for the Apple ID password and a
two-factor code.

1. **Expo:** `npx eas-cli@latest login` with an account in the
   `econet-telecom-lesotho` organisation.
2. **App Store Connect app record:** at https://appstoreconnect.apple.com go to
   Apps > + > New App:
   - Platform: iOS
   - Name: FlowDesk
   - Bundle ID: `ls.co.etl.flowdesk`. If the bundle ID isn't in the list,
     step 3 registers it; come back afterwards.
   - SKU: `flowdesk`

   Copy the app's **Apple ID**, a number shown under App Information, into
   `eas.json` as `submit.production.ios.ascAppId`, then commit it. (Done:
   ETL FlowDesk is `6847589430`.)
3. **First build, done by hand.** EAS creates the distribution certificate,
   provisioning profile and push-notification key, and stores them:

   ```bash
   npx eas-cli@latest build --platform ios --profile production
   ```

   Say yes when it offers to log in to Apple and to generate each credential.
   The push key is what makes notifications reach iPhones; Expo push tokens
   need no other setup.
4. **Let CI submit without an Apple login:**
   `npx eas-cli@latest credentials --platform ios`, choose production, then
   App Store Connect API Key > set up a new key.
5. **GitLab:** add the CI/CD variable `EXPO_TOKEN` (masked and protected). Get
   the token from expo.dev > Account settings > Access tokens.
6. **TestFlight testers:** in App Store Connect > TestFlight, create an
   external group, add the build, and turn on the **public link**. External
   testing needs a short beta review by Apple the first time. Staff install
   TestFlight from the App Store, then open the link.

## Every release

Tag as usual (`git tag v1.2.3 && git push origin v1.2.3`). In the tag's
pipeline, press **release_ios**. It sets the version and build number from
the tag, builds on EAS, and submits to App Store Connect. The build appears in
TestFlight after Apple has processed it, usually 10 to 30 minutes.

To release by hand instead:

```bash
node scripts/set-version.mjs 1.2.3
npx eas-cli@latest build --platform ios --profile production --auto-submit
git checkout app.json
```

## Over-the-air (JS-only) updates

Publish once per platform. Each platform has its own native fingerprint:

```bash
APP_ENV=prod node scripts/publish-update.mjs --platform ios --message "..."
```

## Moving from TestFlight to the App Store

In App Store Connect, fill in the listing (screenshots, privacy details,
description), pick a TestFlight build, and submit it for review. FlowDesk is
login-only, so give the reviewers a working **demo account** in App Review
Information, or the review will be rejected. `ios.supportsTablet` is on, so
Apple also asks for iPad screenshots. Turn it off in `app.json` if FlowDesk
should be iPhone-only.

To keep the app off the public store, distribute it as an unlisted app or as a
custom app through Apple Business Manager. Both use the same builds.
