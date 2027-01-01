const lastSuccessfulCheckKey = 'last-successful-update-check'

/** The version of the release whose notice in the main window was dismissed. */
const dismissedForgeReleaseKey = 'dismissed-forge-release-version'

import { Emitter, Disposable } from 'event-kit'

import {
  checkForUpdates,
  isRunningUnderARM64Translation,
  onAutoUpdaterCheckingForUpdate,
  onAutoUpdaterError,
  onAutoUpdaterUpdateAvailable,
  onAutoUpdaterUpdateDownloaded,
  onAutoUpdaterUpdateNotAvailable,
  prepareForgeUpdate,
  quitAndInstallUpdate,
  sendWillQuitSync,
} from '../main-process-proxy'
import { ErrorWithMetadata } from '../../lib/error-with-metadata'
import { parseError } from '../../lib/squirrel-error-parser'

import { ReleaseSummary } from '../../models/release-notes'
import { generateReleaseSummary } from '../../lib/release-notes'
import { setNumber, getNumber } from '../../lib/local-storage'
import { enableUpdateFromEmulatedX64ToARM64 } from '../../lib/feature-flag'
import { offsetFromNow } from '../../lib/offset-from'
import { gte, SemVer } from 'semver'
import { getVersion } from './app-proxy'
import { getUserAgent } from '../../lib/http'
import { Account } from '../../models/account'
import {
  fetchLatestRelease,
  getUpdateSourceURL,
  IForgeRelease,
  isNewerRelease,
  parseUpdateSource,
} from '../../lib/forges/update-source'
import { IForgeUpdateFailure } from '../../lib/forges/update-guard'
import { assertNever } from '../../lib/fatal-error'

/** The last version a showcase was seen. */
export const lastShowCaseVersionSeen = 'version-of-last-showcase'

/** The states the auto updater can be in. */
export enum UpdateStatus {
  /** The auto updater is checking for updates. */
  CheckingForUpdates,

  /** An update is available and will begin downloading. */
  UpdateAvailable,

  /** No update is available. */
  UpdateNotAvailable,

  /** An update has been downloaded and is ready to be installed. */
  UpdateReady,

  /** We have not checked for an update yet. */
  UpdateNotChecked,
}

/**
 * How the most recent check of the forge repository ended.
 *
 * Kept apart from `UpdateStatus`, which says what the updater is doing right
 * now: "no update is available" is the status after all three of these, and
 * only the first of them means the user is current.
 */
export type ForgeCheckOutcome =
  | {
      /** A published release was found and compared with this version. */
      readonly kind: 'compared'
    }
  | {
      /** The repository was reached and has no published release. */
      readonly kind: 'no-published-release'
    }
  | {
      /** The check could not find out. `reason` is fit to show the user. */
      readonly kind: 'failed'
      readonly reason: string
    }

export interface IUpdateState {
  status: UpdateStatus
  lastSuccessfulCheck: Date | null
  isX64ToARM64ImmediateAutoUpdate: boolean
  newReleases: ReadonlyArray<ReleaseSummary> | null
  prioritizeUpdate: boolean
  prioritizeUpdateInfoUrl: string | undefined

  /**
   * A release found on the configured Gitea instance that is newer than the
   * running version. Gitea publishes releases as file attachments rather than
   * as a Squirrel feed, so there is nothing to install automatically; the user
   * is pointed at the release page instead.
   */
  forgeRelease: IForgeRelease | null

  /**
   * Whether the user has dismissed the notice about `forgeRelease`. That is
   * remembered for the version it was about, so the notice stays away for
   * this release, across restarts, and returns for the next one.
   */
  isForgeReleaseDismissed: boolean

  /**
   * Why the app did not update itself to `forgeRelease`, or null while it is at
   * it, and where it cannot update itself in the first place.
   */
  forgeUpdateFailure: IForgeUpdateFailure | null

  /**
   * How the most recent check of the forge repository ended, or null while
   * one is running and before the first. Whether the user is told "you have
   * the latest version" has to depend on this, because a check that failed has
   * not found that out.
   */
  forgeCheck: ForgeCheckOutcome | null
}

/** A store which contains the current state of the auto updater. */
class UpdateStore {
  private emitter = new Emitter()
  private status = UpdateStatus.UpdateNotChecked
  private lastSuccessfulCheck: Date | null = null
  private newReleases: ReadonlyArray<ReleaseSummary> | null = null
  private isX64ToARM64ImmediateAutoUpdate: boolean = false
  private forgeRelease: IForgeRelease | null = null
  private forgeCheck: ForgeCheckOutcome | null = null
  private forgeUpdateFailure: IForgeUpdateFailure | null = null

  /** Is the most recent update check user initiated? */
  private userInitiatedUpdate = true
  private _prioritizeUpdate = false
  private _prioritizeUpdateInfoUrl: string | undefined = undefined

  public get prioritizeUpdate() {
    return this._prioritizeUpdate
  }

  public get prioritizeUpdateInfoUrl() {
    return this._prioritizeUpdateInfoUrl
  }

  public constructor() {
    const lastSuccessfulCheckTime = getNumber(lastSuccessfulCheckKey, 0)

    if (lastSuccessfulCheckTime > 0) {
      this.lastSuccessfulCheck = new Date(lastSuccessfulCheckTime)
    }

    onAutoUpdaterError(this.onAutoUpdaterError)
    onAutoUpdaterCheckingForUpdate(this.onCheckingForUpdate)
    onAutoUpdaterUpdateAvailable(this.onUpdateAvailable)
    onAutoUpdaterUpdateNotAvailable(this.onUpdateNotAvailable)
    onAutoUpdaterUpdateDownloaded(this.onUpdateDownloaded)
  }

  private touchLastChecked() {
    const now = new Date()
    this.lastSuccessfulCheck = now
    setNumber(lastSuccessfulCheckKey, now.getTime())
  }

  private onAutoUpdaterError = (e: Electron.IpcRendererEvent, error: Error) => {
    this.status = UpdateStatus.UpdateNotAvailable

    if (__WIN32__) {
      const parsedError = parseError(error)
      this.emitError(parsedError || error)
    } else {
      this.emitError(error)
    }
  }

  private onCheckingForUpdate = () => {
    this.status = UpdateStatus.CheckingForUpdates
    this.emitDidChange()
  }

  private onUpdateAvailable = () => {
    this.touchLastChecked()
    this.status = UpdateStatus.UpdateAvailable
    this.emitDidChange()
  }

  private onUpdateNotAvailable = async () => {
    // This is so we can check for pretext changelog for showcasing a recent update
    this.newReleases = await generateReleaseSummary()
    this.touchLastChecked()
    this.status = UpdateStatus.UpdateNotAvailable
    this.emitDidChange()
  }

  private onUpdateDownloaded = async () => {
    this.newReleases = await generateReleaseSummary()
    // We know it's an "immediate" auto-update from x64 to arm64 if the app is
    // running on arm64 under x64 emulation and there is only one new release
    // and it's the same version we have right now (which means we spoofed
    // Central with an old version of the app).
    this.isX64ToARM64ImmediateAutoUpdate =
      this.supportsImmediateUpdateFromEmulatedX64ToARM64() &&
      this.newReleases !== null &&
      this.newReleases.length === 1 &&
      this.newReleases[0].latestVersion === getVersion() &&
      (await isRunningUnderARM64Translation())
    this.status = UpdateStatus.UpdateReady
    this.emitDidChange()

    this.updatePriorityUpdateStatus()
  }

  /**
   * Whether or not the app supports auto-updating x64 apps running under ARM
   * translation to ARM64 builds IMMEDIATELY instead of waiting for the next
   * release.
   */
  private supportsImmediateUpdateFromEmulatedX64ToARM64(): boolean {
    // Because of how Squirrel.Windows works, this is only available for macOS.
    // See: https://github.com/desktop/desktop/pull/14998
    return __DARWIN__
  }

  /** Register a function to call when the auto updater state changes. */
  public onDidChange(fn: (state: IUpdateState) => void): Disposable {
    return this.emitter.on('did-change', fn)
  }

  private emitDidChange() {
    this.emitter.emit('did-change', this.state)
  }

  /** Register a function to call when the auto updater encounters an error. */
  public onError(fn: (error: Error) => void): Disposable {
    return this.emitter.on('error', fn)
  }

  private emitError(error: Error) {
    const updatedError = new ErrorWithMetadata(error, {
      backgroundTask: !this.userInitiatedUpdate,
    })
    this.emitter.emit('error', updatedError)
  }

  /** The current auto updater state. */
  public get state(): IUpdateState {
    return {
      status: this.status,
      lastSuccessfulCheck: this.lastSuccessfulCheck,
      newReleases: this.newReleases,
      isX64ToARM64ImmediateAutoUpdate: this.isX64ToARM64ImmediateAutoUpdate,
      prioritizeUpdate: this.prioritizeUpdate,
      prioritizeUpdateInfoUrl: this.prioritizeUpdateInfoUrl,
      forgeRelease: this.forgeRelease,
      isForgeReleaseDismissed:
        this.forgeRelease !== null &&
        localStorage.getItem(dismissedForgeReleaseKey) ===
          this.forgeRelease.version.version,
      forgeCheck: this.forgeCheck,
      forgeUpdateFailure: this.forgeUpdateFailure,
    }
  }

  /**
   * Remember that the user has seen the notice about the release that was
   * found and does not want it in the main window any more. The About dialog
   * goes on naming the release.
   */
  public dismissForgeRelease() {
    if (this.forgeRelease === null) {
      return
    }

    localStorage.setItem(
      dismissedForgeReleaseKey,
      this.forgeRelease.version.version
    )
    this.emitDidChange()
  }

  /**
   * Check for updates.
   *
   * @param inBackground  - Are we checking for updates in the background, or was
   *                       this check user-initiated?
   * @param skipGuidCheck - If true, don't check the GUID. If true, this will
   *                       effectively disable the staggered releases system and
   *                       attempt to retrieve the latest available deployment.
   */
  public async checkForUpdates(
    inBackground: boolean,
    skipGuidCheck: boolean,
    accounts: ReadonlyArray<Account> = []
  ) {
    // An update has been downloaded and the app is waiting to be restarted.
    // Checking for updates again may result in the running app being nuked
    // when it finds a subsequent update on Windows, or the "Quit and Update"
    // button to crash the app if in the subsequent check, there is no update
    // available anymore due to a disabled update.
    if (this.status === UpdateStatus.UpdateReady) {
      this.updatePriorityUpdateStatus()
      return
    }

    this.userInitiatedUpdate = !inBackground

    // A Gitea instance the user pointed us at takes precedence: it is the only
    // update source Lodestone has unless someone stood up a Squirrel feed
    // of their own at build time.
    if (await this.checkForgeForUpdates(accounts)) {
      return
    }

    const updatesUrl = await this.getUpdatesUrl(skipGuidCheck)

    if (updatesUrl === null) {
      // Nothing to check against. Leave the status alone so the UI can tell the
      // user that updates aren't configured rather than claiming to be current.
      return
    }

    const error = await checkForUpdates(updatesUrl)

    if (error !== undefined) {
      this.emitError(error)
    }
  }

  /**
   * Have the main process download the release, check it and hand it to the
   * auto updater, which then reports as it always does: the banner offers a
   * restart once the update is in place. Where the app cannot update itself,
   * the notice with the link to the release stays. If the update failed, the
   * notice says why, and the next check tries again.
   */
  private async updateFromForgeRelease(
    sourceURL: string,
    release: IForgeRelease
  ) {
    try {
      const result = await prepareForgeUpdate({
        version: release.version.version,
        sourceURL,
        assets: release.assets,
      })

      if (result.kind === 'failed' || result.kind === 'unusable') {
        log.warn(
          `[updates] not updating to ${release.version}: ${result.reason}`
        )

        // Unless a later check has found something else by now.
        if (
          result.kind === 'failed' &&
          this.forgeRelease?.version.version === release.version.version
        ) {
          this.forgeUpdateFailure = result
          this.emitDidChange()
        }
      }
    } catch (e) {
      log.warn(`[updates] not updating to ${release.version}`, e)
    }
  }

  /**
   * Ask the configured forge repository whether a newer release exists.
   *
   * Returns true when a source is configured and was checked, in which case the
   * caller should not fall through to the Squirrel updater. Returns false when
   * no update source has been set up, which is the default.
   */
  private async checkForgeForUpdates(
    accounts: ReadonlyArray<Account>
  ): Promise<boolean> {
    const source = parseUpdateSource(getUpdateSourceURL())

    if (source === null) {
      // With update checks switched off there is no last check left to report
      // on, least of all a failure from before they were.
      if (this.forgeCheck !== null) {
        this.forgeCheck = null
        this.emitDidChange()
      }

      return false
    }

    // What the previous check came to says nothing about this one, and an old
    // failure shown next to "Checking for updates" would read as a new one.
    this.forgeCheck = null
    this.forgeUpdateFailure = null
    this.status = UpdateStatus.CheckingForUpdates
    this.emitDidChange()

    const result = await fetchLatestRelease(source, accounts)

    this.forgeRelease = null
    this.status = UpdateStatus.UpdateNotAvailable

    switch (result.kind) {
      case 'release':
        if (isNewerRelease(result.release, getVersion())) {
          this.forgeRelease = result.release
          this.status = UpdateStatus.UpdateAvailable
          this.updateFromForgeRelease(source.htmlURL, result.release)
        }

        this.forgeCheck = { kind: 'compared' }
        this.touchLastChecked()
        break
      case 'no-published-release':
        // The check itself worked - the repository answered. There is just
        // nothing on it to compare this version against.
        this.forgeCheck = { kind: 'no-published-release' }
        this.touchLastChecked()
        break
      case 'failed':
        // Nothing was learned, so the time of the last successful check stays
        // where it was, and the reason is kept for the interface to show.
        // "No update available" is only the status the button needs to become
        // usable again; `forgeCheck` is what says the user was told nothing.
        this.forgeCheck = { kind: 'failed', reason: result.reason }
        break
      default:
        assertNever(result, `Unknown update check result: ${result}`)
    }

    this.emitDidChange()
    return true
  }

  private async getUpdatesUrl(skipGuidCheck: boolean) {
    let url = null

    // Lodestone ships without an update endpoint unless one was configured
    // at build time, in which case there is nothing to check against.
    if (__UPDATES_URL__.length === 0) {
      return null
    }

    try {
      url = new URL(__UPDATES_URL__)
    } catch (e) {
      log.error('Error parsing updates url', e)
      return null
    }

    if (skipGuidCheck) {
      // This will effectively disable the staggered releases system and attempt
      // to retrieve the latest available deployment.
      url.searchParams.set('skipGuidCheck', '1')
    }

    // If the app is running under arm64 to x64 translation, we need to tweak the
    // update URL here to point at the arm64 binary.
    if (
      enableUpdateFromEmulatedX64ToARM64() &&
      (await isRunningUnderARM64Translation()) === true
    ) {
      url.pathname = url.pathname.replace(
        /\/desktop\/desktop\/(x64\/)?latest/,
        '/desktop/desktop/arm64/latest'
      )

      // If we want the app to force an auto-update from x64 to arm64 right
      // after being installed, we need to spoof a really old version to trick
      // both Central and Squirrel into thinking we need the update.
      if (this.supportsImmediateUpdateFromEmulatedX64ToARM64()) {
        url.searchParams.set('version', '0.0.64')
      }
    }

    return url.toString()
  }

  /** Quit and install the update. */
  public quitAndInstallUpdate() {
    // This is synchronous so that we can ensure the app will let itself be quit
    // before we call the function to quit.
    // eslint-disable-next-line no-sync
    sendWillQuitSync()
    quitAndInstallUpdate()
  }

  private async updatePriorityUpdateStatus() {
    const updatesUrl = await this.getUpdatesUrl(false)

    // Prioritised updates are signalled through headers on the Squirrel feed.
    // Without a feed there is nothing to ask.
    if (updatesUrl === null) {
      return
    }

    try {
      const response = await fetch(updatesUrl, {
        method: 'HEAD',
        headers: { 'user-agent': getUserAgent() },
      })

      const prioritizeUpdate =
        response.headers.get('x-prioritize-update') === 'true'

      const prioritizeUpdateInfoUrl =
        response.headers.get('x-prioritize-update-info-url') ?? undefined

      if (
        this._prioritizeUpdate !== prioritizeUpdate ||
        this._prioritizeUpdateInfoUrl !== prioritizeUpdateInfoUrl
      ) {
        this._prioritizeUpdate = prioritizeUpdate
        this._prioritizeUpdateInfoUrl = prioritizeUpdateInfoUrl
        this.emitDidChange()
      }
    } catch (e) {
      log.error('Error updating priority update status', e)
    }
  }

  /**
   * Method to determine if we should show an update showcase call to action.
   *
   * @returns true if there is a pretext on the latest releases and that release
   * was published in the last 15 days.
   */
  public async isUpdateShowcase() {
    if (
      (__RELEASE_CHANNEL__ === 'development' ||
        __RELEASE_CHANNEL__ === 'test') &&
      this.newReleases === null &&
      this.status === UpdateStatus.UpdateNotChecked
    ) {
      // On prod or with test manual check for updates, we are doing this during
      // the automatic check for updates
      this.newReleases = await generateReleaseSummary()
    }

    if (this.newReleases === null) {
      return false
    }

    const lastShowCaseVersion = localStorage.getItem(lastShowCaseVersionSeen)
    if (lastShowCaseVersion !== null) {
      const lastShowCaseSemVersion = new SemVer(lastShowCaseVersion)
      const latestRelease = new SemVer(this.newReleases[0].latestVersion)
      if (gte(lastShowCaseSemVersion, latestRelease)) {
        return false
      }
    }

    return this.newReleases
      .filter(
        r => new Date(r.datePublished).getTime() > offsetFromNow(-15, 'days')
      )
      .some(r => r.pretext.length > 0)
  }

  /** This method has only been added for ease of testing the update banner in
   * this state and as such is limite to dev and test environments */
  public setIsx64ToARM64ImmediateAutoUpdate(value: boolean) {
    if (
      __RELEASE_CHANNEL__ !== 'development' &&
      __RELEASE_CHANNEL__ !== 'test'
    ) {
      return
    }

    this.isX64ToARM64ImmediateAutoUpdate = value
  }

  /** This method has only been added for ease of testing the update banner in
   * this state and as such is limite to dev and test environments */
  public setPrioritizeUpdate(value: boolean) {
    if (
      __RELEASE_CHANNEL__ !== 'development' &&
      __RELEASE_CHANNEL__ !== 'test'
    ) {
      return
    }

    this._prioritizeUpdate = value
  }

  /** This method has only been added for ease of testing the update banner in
   * this state and as such is limite to dev and test environments */
  public setPrioritizeUpdateInfoUrl(value: string | undefined) {
    if (
      __RELEASE_CHANNEL__ !== 'development' &&
      __RELEASE_CHANNEL__ !== 'test'
    ) {
      return
    }

    this._prioritizeUpdateInfoUrl = value
  }
}

/** The store which contains the current state of the auto updater. */
export const updateStore = new UpdateStore()
