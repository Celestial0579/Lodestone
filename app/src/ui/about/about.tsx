import * as React from 'react'

import { Row } from '../lib/row'
import { Button } from '../lib/button'
import {
  Dialog,
  DialogError,
  DialogContent,
  DefaultDialogFooter,
} from '../dialog'
import { LinkButton } from '../lib/link-button'
import { IUpdateState, UpdateStatus } from '../lib/update-store'
import { Loading } from '../lib/loading'
import { RelativeTime } from '../relative-time'
import { assertNever } from '../../lib/fatal-error'
import { ReleaseNotesUri } from '../lib/releases'
import { encodePathAsUrl } from '../../lib/path'
import { isOSNoLongerSupportedByElectron } from '../../lib/get-os'
import { AriaLiveContainer } from '../accessibility/aria-live-container'
import { formatDate } from '../../lib/format-date'
import { getSettingsDialogName } from '../../lib/settings-dialog-name'

const logoPath = __DARWIN__
  ? 'static/logo-64x64@2x.png'
  : 'static/windows-logo-64x64@2x.png'
const DesktopLogo = encodePathAsUrl(__dirname, logoPath)

interface IAboutProps {
  /**
   * Event triggered when the dialog is dismissed by the user in the
   * ways described in the Dialog component's dismissible prop.
   */
  readonly onDismissed: () => void

  /**
   * The name of the currently installed (and running) application
   */
  readonly applicationName: string

  /**
   * The currently installed (and running) version of the app.
   */
  readonly applicationVersion: string

  /**
   * The currently installed (and running) architecture of the app.
   */
  readonly applicationArchitecture: string

  /** A function to call to kick off a non-staggered update check. */
  readonly onCheckForNonStaggeredUpdates: () => void

  readonly onShowAcknowledgements: () => void

  /** A function to call when the user wants to see Terms and Conditions. */
  readonly onShowTermsAndConditions: () => void
  readonly onQuitAndInstall: () => void

  readonly updateState: IUpdateState

  /**
   * A flag to indicate whether the About dialog should ignore that
   * it's running in development mode. Used exclusively by the AboutTestDialog
   */
  readonly allowDevelopment?: boolean
}

interface IUpdateInfoProps {
  readonly message: string
  readonly richMessage?: JSX.Element
  readonly loading?: boolean
}

class UpdateInfo extends React.Component<IUpdateInfoProps> {
  public render() {
    return (
      <div className="update-status">
        <AriaLiveContainer message={this.props.message} />

        {this.props.loading && <Loading />}
        {this.props.richMessage ?? this.props.message}
      </div>
    )
  }
}

/**
 * A dialog that presents information about the
 * running application such as name and version.
 */
export class About extends React.Component<IAboutProps> {
  private get canCheckForUpdates() {
    return (
      __RELEASE_CHANNEL__ !== 'development' ||
      this.props.allowDevelopment === true
    )
  }

  private renderUpdateButton() {
    if (!this.canCheckForUpdates) {
      return null
    }

    const updateStatus = this.props.updateState.status

    switch (updateStatus) {
      case UpdateStatus.UpdateReady:
        return (
          <Row>
            <Button onClick={this.props.onQuitAndInstall}>
              Quit and Install Update
            </Button>
          </Row>
        )
      case UpdateStatus.UpdateNotAvailable:
      case UpdateStatus.CheckingForUpdates:
      case UpdateStatus.UpdateAvailable:
      case UpdateStatus.UpdateNotChecked:
        // A release found on a forge is not being downloaded: the check is
        // over, and another one must be possible, for example after the
        // repository to check was changed. Only the Squirrel updater is busy
        // in this state.
        const foundOnForge =
          updateStatus === UpdateStatus.UpdateAvailable &&
          this.props.updateState.forgeRelease !== null

        const disabled =
          (!foundOnForge &&
            ![
              UpdateStatus.UpdateNotChecked,
              UpdateStatus.UpdateNotAvailable,
            ].includes(updateStatus)) ||
          isOSNoLongerSupportedByElectron()

        const buttonTitle = 'Check for Updates'

        return (
          <Row>
            <Button
              disabled={disabled}
              onClick={this.props.onCheckForNonStaggeredUpdates}
            >
              {buttonTitle}
            </Button>
          </Row>
        )
      default:
        return assertNever(
          updateStatus,
          `Unknown update status ${updateStatus}`
        )
    }
  }

  private renderUpdateDetails() {
    if (__LINUX__) {
      return null
    }

    if (!this.canCheckForUpdates) {
      return (
        <p>
          The application is currently running in development and will not
          receive any updates.
        </p>
      )
    }

    const {
      status,
      lastSuccessfulCheck,
      forgeRelease,
      forgeCheck,
      forgeUpdateFailure,
    } = this.props.updateState

    switch (status) {
      case UpdateStatus.CheckingForUpdates:
        return <UpdateInfo message="Checking for updates…" loading={true} />
      case UpdateStatus.UpdateAvailable:
        // A release found on a forge is a file to download, not a
        // Squirrel package we can install, so send the user to the release.
        if (forgeRelease !== null) {
          return (
            <p>
              <LinkButton uri={forgeRelease.htmlURL}>
                {forgeRelease.name}
              </LinkButton>{' '}
              {forgeUpdateFailure === null
                ? 'is available for download.'
                : 'is available, but was not installed.'}
            </p>
          )
        }

        return <UpdateInfo message="Downloading update…" loading={true} />
      case UpdateStatus.UpdateNotAvailable:
        // A check that failed has found out nothing, least of all that this
        // is the latest version, and the time of an earlier check that worked
        // would only dress the failure up as one. renderUpdateErrors says what
        // went wrong.
        if (forgeCheck?.kind === 'failed' || !lastSuccessfulCheck) {
          return null
        }

        // A repository with nothing published is not the same as being up to
        // date: it is also what a project looks like whose only releases are
        // prereleases, and then a newer one is never going to be announced.
        const finding =
          forgeCheck?.kind === 'no-published-release'
            ? 'The repository checked for updates has no published release'
            : 'You have the latest version'

        const richMessage = (
          <p>
            {finding} (last checked <RelativeTime date={lastSuccessfulCheck} />)
          </p>
        )

        const absoluteDate = formatDate(lastSuccessfulCheck, {
          dateStyle: 'full',
          timeStyle: 'short',
        })

        return (
          <UpdateInfo
            message={`${finding} (last checked ${absoluteDate})`}
            richMessage={richMessage}
          />
        )
      case UpdateStatus.UpdateReady:
        return (
          <UpdateInfo message="An update has been downloaded and is ready to be installed." />
        )
      case UpdateStatus.UpdateNotChecked:
        return null
      default:
        return assertNever(status, `Unknown update status ${status}`)
    }
  }

  private renderUpdateErrors() {
    if (__LINUX__) {
      return null
    }

    if (!this.canCheckForUpdates) {
      return null
    }

    if (isOSNoLongerSupportedByElectron()) {
      return (
        <DialogError>
          This operating system is no longer supported by Electron, so software
          updates have been disabled.
        </DialogError>
      )
    }

    const { forgeCheck, forgeUpdateFailure } = this.props.updateState

    // Send the user to the dialog by the name its menu item and its title
    // give it. Neither says "Preferences": it is Options on Windows, the one
    // platform releases are built for, and Settings on macOS.
    const settingsName = getSettingsDialogName()

    if (forgeCheck?.kind === 'failed') {
      return (
        <DialogError>
          The last update check failed. {forgeCheck.reason} The repository to
          check is set under {settingsName}, Advanced, Updates.
        </DialogError>
      )
    }

    if (forgeUpdateFailure !== null) {
      return (
        <DialogError>
          {forgeUpdateFailure.reason}{' '}
          {forgeUpdateFailure.retry
            ? 'Lodestone tries again by itself later, or when you check for updates.'
            : 'Do not install it by hand unless you know why.'}
        </DialogError>
      )
    }

    // Upstream treats "never checked" as an error worth a red banner. Here it
    // is simply the state after a fresh install, so say nothing until a check
    // has actually been attempted.
    if (
      !this.props.updateState.lastSuccessfulCheck &&
      this.props.updateState.status !== UpdateStatus.UpdateNotChecked
    ) {
      return (
        <DialogError>
          The last update check did not complete. Check your connection to the
          instance configured under {settingsName}, Advanced, Updates.
        </DialogError>
      )
    }

    return null
  }

  public render() {
    const name = this.props.applicationName
    const version = this.props.applicationVersion
    const releaseNotesLink = (
      <LinkButton uri={ReleaseNotesUri}>release notes</LinkButton>
    )

    const versionText = __DEV__ ? `Build ${version}` : `Version ${version}`
    const titleId = 'Dialog_about'

    return (
      <Dialog
        id="about"
        titleId={titleId}
        onSubmit={this.props.onDismissed}
        onDismissed={this.props.onDismissed}
      >
        {this.renderUpdateErrors()}
        <DialogContent>
          <Row className="logo">
            <img src={DesktopLogo} alt="Lodestone" width="64" height="64" />
          </Row>
          <h1 id={titleId}>About {name}</h1>
          <p className="no-padding">
            <span className="selectable-text">
              {versionText} ({this.props.applicationArchitecture})
            </span>{' '}
            ({releaseNotesLink})
          </p>
          {this.renderUpdateDetails()}
          {this.renderUpdateButton()}
          <div className="terms-and-license-container">
            <p className="no-padding terms-and-license">
              <LinkButton onClick={this.props.onShowTermsAndConditions}>
                Terms and Conditions
              </LinkButton>
            </p>
            <p className="no-padding terms-and-license">
              <LinkButton onClick={this.props.onShowAcknowledgements}>
                License and Open Source Notices
              </LinkButton>
            </p>
          </div>
        </DialogContent>
        <DefaultDialogFooter />
      </Dialog>
    )
  }
}
