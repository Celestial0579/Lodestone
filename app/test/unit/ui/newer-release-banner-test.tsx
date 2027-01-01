import assert from 'node:assert'
import { describe, it } from 'node:test'
import * as React from 'react'
import { SemVer } from 'semver'

import { NewerReleaseBanner } from '../../../src/ui/banners/newer-release-banner'
import { fireEvent, render, screen } from '../../helpers/ui/render'

const release = {
  version: new SemVer('99.0.0'),
  name: 'Lodestone v99.0.0',
  htmlURL: 'https://github.com/team/lodestone/releases/tag/v99.0.0',
  assets: [],
}

describe('NewerReleaseBanner', () => {
  it('names the release and links to where it can be downloaded', () => {
    const view = render(
      <NewerReleaseBanner
        release={release}
        failure={null}
        onDismissed={() => {}}
      />
    )

    assert.match(
      view.container.textContent ?? '',
      /Lodestone v99\.0\.0 is available for download\./
    )
    assert.equal(
      screen
        .getByRole('link', { name: 'Lodestone v99.0.0' })
        .getAttribute('href'),
      'https://github.com/team/lodestone/releases/tag/v99.0.0'
    )
  })

  it('says why an update could not be installed yet, and that it is tried again', () => {
    const view = render(
      <NewerReleaseBanner
        release={release}
        failure={{ reason: 'api.github.com did not answer.', retry: true }}
        onDismissed={() => {}}
      />
    )

    assert.match(
      view.container.textContent ?? '',
      /Lodestone v99\.0\.0 is available, but could not be installed yet\. api\.github\.com did not answer\. Lodestone tries again later\./
    )
  })

  it('does not offer a release that was refused for download', () => {
    const view = render(
      <NewerReleaseBanner
        release={release}
        failure={{ reason: 'It has no build attestation.', retry: false }}
        onDismissed={() => {}}
      />
    )

    const text = view.container.textContent ?? ''
    assert.match(
      text,
      /did not install Lodestone v99\.0\.0\. It has no build attestation\. Do not install it by hand unless you know why\./
    )
    assert.doesNotMatch(text, /available for download/)
  })

  it('can be dismissed', () => {
    let dismissed = 0
    render(
      <NewerReleaseBanner
        release={release}
        failure={null}
        onDismissed={() => dismissed++}
      />
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss this message' })
    )

    assert.equal(dismissed, 1)
  })

  it('does not go away by itself', () => {
    // Banners that report a finished action leave when they lose focus. This
    // one says something that stays true until the user has acted on it.
    let dismissed = 0
    const view = render(
      <NewerReleaseBanner
        release={release}
        failure={null}
        onDismissed={() => dismissed++}
      />
    )

    const link = screen.getByRole('link', { name: 'Lodestone v99.0.0' })
    fireEvent.focusIn(link)
    fireEvent.focusOut(link)

    assert.equal(dismissed, 0)
    assert.notEqual(view.container.querySelector('#newer-release-banner'), null)
  })
})
