import * as React from 'react'
import { Octicon } from '../octicons'
import * as octicons from '../octicons/octicons.generated'
import { Banner } from './banner'
import { LinkButton } from '../lib/link-button'
import { IForgeRelease } from '../../lib/forges/update-source'
import { IForgeUpdateFailure } from '../../lib/forges/update-guard'

interface INewerReleaseBannerProps {
  /** The release the update check found. */
  readonly release: IForgeRelease
  /** Why the app did not update itself to it, if it tried. */
  readonly failure: IForgeUpdateFailure | null
  readonly onDismissed: () => void
}

/**
 * Says in the main window that the update check found a newer release.
 *
 * A release on a forge is a file to download, not something the app can
 * install, so the updater's own banner, which offers a restart, does not fit.
 * Before this the About dialog was the only place that named the release, and
 * someone who never opened it never heard of an update.
 *
 * Where the app did try to update itself and failed, it says so here. A release
 * that was refused is not called available for download: that would send the user
 * to the very file the app would not install.
 */
export class NewerReleaseBanner extends React.Component<INewerReleaseBannerProps> {
  public render() {
    const { release, failure } = this.props
    const link = <LinkButton uri={release.htmlURL}>{release.name}</LinkButton>

    return (
      <Banner
        id="newer-release-banner"
        dismissable={true}
        onDismissed={this.props.onDismissed}
      >
        <Octicon className="download-icon" symbol={octicons.desktopDownload} />
        {failure === null ? (
          <span>{link} is available for download.</span>
        ) : failure.retry ? (
          <span>
            {link} is available, but could not be installed yet.{' '}
            {failure.reason} Lodestone tries again later.
          </span>
        ) : (
          <span>
            Lodestone did not install {link}. {failure.reason} Do not install it
            by hand unless you know why.
          </span>
        )}
      </Banner>
    )
  }
}
