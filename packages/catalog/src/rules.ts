/**
 * Safety rules that hold for every preset and every custom selection.
 *
 * These lists are deliberately hard-coded and public. The profile engine checks
 * them again at compile time, so even a tampered catalog file cannot push one of
 * these keys to a phone.
 */

/**
 * Restriction keys Phone Shade never sends, for any preset or custom toggle.
 * Each one would break a promise in the product brief:
 * lock a Settings page the user needs, block Phone, Messages, emergency
 * features or the Phone Shade app, stop iOS updates, block the user's own VPN,
 * or weaken a protection the phone already has.
 */
export const FORBIDDEN_RESTRICTION_KEYS: ReadonlySet<string> = new Set([
  // Locks a Settings page or account the user needs to manage their own phone.
  "allowAccountModification",
  "allowAppCellularDataModification",
  "allowBluetoothModification",
  "allowCellularPlanModification",
  "allowDefaultBrowserModification",
  "allowDefaultCallingAppModification",
  "allowDefaultMessagingAppModification",
  "allowDeviceNameModification",
  "allowDiagnosticSubmissionModification",
  "allowEnablingRestrictions",
  "allowESIMModification",
  "allowFindMyFriendsModification",
  "allowFingerprintModification",
  "allowNotificationsModification",
  "allowPasscodeModification",
  "allowPersonalHotspotModification",
  "allowWallpaperModification",
  "allowEraseContentAndSettings",
  "allowUIConfigurationProfileInstallation",
  "allowHostPairing",
  // Blocks or hides apps, which could block Phone, Messages, or Phone Shade itself.
  "allowAppInstallation",
  "allowUIAppInstallation",
  "allowAppRemoval",
  "allowSystemAppRemoval",
  "allowListedAppBundleIDs",
  "whitelistedAppBundleIDs",
  "blacklistedAppBundleIDs",
  "blockedAppBundleIDs",
  "autonomousSingleAppModePermittedAppIDs",
  "allowedCameraRestrictionBundleIDs",
  // Phone, Messages, FaceTime, and emergency features.
  "allowChat",
  "allowRCSMessaging",
  "allowVideoConferencing",
  "allowVoiceDialing",
  "allowSatelliteConnection",
  "deniedICCIDsForiMessageFaceTime",
  "deniedICCIDsForRCS",
  // Software updates must never be delayed or blocked.
  "forceDelayedSoftwareUpdates",
  "enforcedSoftwareUpdateDelay",
  "allowRapidSecurityResponseInstallation",
  "allowRapidSecurityResponseRemoval",
  "allowOTAPKIUpdates",
  // The user's own VPN must keep working, and connectivity must not be cut off.
  "allowVPNCreation",
  "forceWiFiToAllowedNetworksOnly",
  "forceWiFiWhitelisting",
  "forceWiFiPowerOn",
  // Turning these off would weaken a protection the phone already has.
  "allowCloudPrivateRelay",
  "allowMailPrivacyProtection",
  "allowFindMyDevice",
  "allowFingerprintForUnlock",
  "allowUSBRestrictedMode",
  "allowUnpairedExternalBootToRecovery",
  "allowPasswordAutoFill",
  "allowPairedWatch",
  // Could hide the Phone Shade app or the browser the user needs to manage their subscription.
  "ratingApps",
  "ratingAppsExemptedBundleIDs",
  "allowInAppPurchases",
  "allowSafari",
  // Grants a third party control or observation of the phone.
  "forceClassroomAutomaticallyJoinClasses",
  "forceClassroomRequestPermissionToLeaveClasses",
  "forceClassroomUnpromptedAppAndDeviceLock",
  "forceClassroomUnpromptedScreenObservation",
]);

/**
 * Restriction keys that take a number rather than true/false, and the only values allowed.
 * Numeric keys are mostly content ratings that can hide apps, so the profile engine refuses
 * any numeric key not listed here, whatever the catalog says.
 */
export const ALLOWED_NUMERIC_RESTRICTIONS: ReadonlyMap<string, readonly number[]> = new Map([
  // 1.5 = keep cookies from websites you visit; 1 = current website only.
  ["safariAcceptCookies", [1, 1.5]],
]);

/** Words the brand voice never uses in user-facing catalog text. */
export const BANNED_USER_WORDS: readonly RegExp[] = [
  /\bprofiles?\b/i,
  /\bMDM\b/,
  /\bDNS\b/,
  /\bsupervis/i,
  /\bhackers?\b/i,
  /\battackers?\b/i,
  /\bexposed\b/i,
  /\bat risk\b/i,
  /\bgreat job\b/i,
  /\byou'?re all set\b/i,
  /\brestriction/i,
  /\bpayload/i,
];

/** The six Apple protections the brief requires as explicit checklist items. */
export const REQUIRED_APPLE_PROTECTIONS = [
  "manual.protection.lockdownMode",
  "manual.protection.advancedDataProtection",
  "manual.protection.stolenDeviceProtection",
  "manual.protection.strongPasscode",
  "manual.protection.automaticUpdates",
  "manual.protection.findMy",
] as const;

/**
 * The only restriction keys Phone Shade can ever send: exactly the keys the catalog uses,
 * written out by hand. The catalog build fails if an entry uses a key missing here, and a
 * test fails if this list has a key the catalog doesn't use. The profile engine and the
 * server refuse anything else, so adding a setting takes a reviewed change to this file,
 * not just a catalog edit.
 */
export const ALLOWED_RESTRICTION_KEYS: ReadonlySet<string> = new Set([
  "allowActivityContinuation",
  "allowAddingGameCenterFriends",
  "allowAirDrop",
  "allowAirPrintCredentialsStorage",
  "allowAirPrintiBeaconDiscovery",
  "allowAppClips",
  "allowApplePersonalizedAdvertising",
  "allowAssistant",
  "allowAssistantUserGeneratedContent",
  "allowAssistantWhileLocked",
  "allowAutoUnlock",
  "allowCallRecording",
  "allowCamera",
  "allowCloudBackup",
  "allowCloudDocumentSync",
  "allowCloudKeychainSync",
  "allowCloudPhotoLibrary",
  "allowDefinitionLookup",
  "allowDiagnosticSubmission",
  "allowDictation",
  "allowESIMOutgoingTransfers",
  "allowEnterpriseAppTrust",
  "allowExternalIntelligenceIntegrations",
  "allowExternalIntelligenceIntegrationsSignIn",
  "allowFilesNetworkDriveAccess",
  "allowFilesUSBDriveAccess",
  "allowFindMyFriends",
  "allowGenmoji",
  "allowImagePlayground",
  "allowImageWand",
  "allowLockScreenControlCenter",
  "allowLockScreenNotificationsView",
  "allowLockScreenTodayView",
  "allowMailSmartReplies",
  "allowMailSummary",
  "allowMarketplaceAppInstallation",
  "allowNFC",
  "allowNotesTranscription",
  "allowNotesTranscriptionSummary",
  "allowPassbookWhileLocked",
  "allowPasswordProximityRequests",
  "allowPasswordSharing",
  "allowPersonalizedHandwritingResults",
  "allowPredictiveKeyboard",
  "allowProximitySetupToNewDevice",
  "allowRemoteScreenObservation",
  "allowSafariSummary",
  "allowSharedStream",
  "allowSiriAI",
  "allowSpotlightInternetResults",
  "allowUntrustedTLSPrompt",
  "allowVideoConferencingRemoteControl",
  "allowVisualIntelligenceSummary",
  "allowWebDistributionAppInstallation",
  "allowWritingTools",
  "allowiPhoneMirroring",
  "allowiPhoneWidgetsOnMac",
  "forceAirPlayOutgoingRequestsPairingPassword",
  "forceAirPrintTrustedTLSRequirement",
  "forceAuthenticationBeforeAutoFill",
  "forceAutomaticDateAndTime",
  "forceEncryptedBackup",
  "forceLimitAdTracking",
  "forceOnDeviceOnlyDictation",
  "forceOnDeviceOnlyTranslation",
  "forcePreserveESIMOnErase",
  "forceWatchWristDetection",
  "safariAcceptCookies",
  "safariAllowAutoFill",
  "safariAllowJavaScript",
  "safariAllowPopups",
  "safariForceFraudWarning",
]);
