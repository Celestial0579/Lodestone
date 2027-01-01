import { describe, it } from 'node:test'
import assert from 'node:assert'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TrustedRoot } from '@sigstore/protobuf-specs'
import {
  getAttestationsURL,
  getGitHubRepository,
  verifyProvenance,
} from '../../../src/lib/forges/update-provenance'

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      join(__dirname, '../../fixtures/update-provenance', name),
      'utf8'
    )
  )

// What GitHub listed for the package of release 1.0.9, and Sigstore's keys.
const attestations = () => fixture('attestations-1.0.9.json')
const root = TrustedRoot.fromJSON(fixture('trusted-root.json'))
const repository = 'Celestial0579/Lodestone'
const file = {
  name: 'Lodestone-1.0.9-full.nupkg',
  sha256: '2a998db3fde84c0248310d73560f3b7326389af62bf44e72bbaee66d2be28e06',
}

describe('getGitHubRepository', () => {
  it('names a repository on github.com', () => {
    for (const url of [
      'https://github.com/Celestial0579/Lodestone',
      'https://GitHub.com/Celestial0579/Lodestone.git',
      'https://github.com/Celestial0579/Lodestone/',
    ]) {
      assert.equal(getGitHubRepository(url), repository)
    }
  })

  it('knows no other host', () => {
    for (const url of [
      'https://git.example.com/team/lodestone',
      'http://github.com/Celestial0579/Lodestone',
      'https://github.com.example.com/Celestial0579/Lodestone',
      'https://github.com/Celestial0579',
      'lodestone',
    ]) {
      assert.equal(getGitHubRepository(url), null)
    }
  })
})

describe('getAttestationsURL', () => {
  it('asks for the file by its SHA-256', () => {
    assert.equal(
      getAttestationsURL(repository, file.sha256),
      `https://api.github.com/repos/Celestial0579/Lodestone/attestations/sha256:${file.sha256}`
    )
  })
})

describe('verifyProvenance', () => {
  it('accepts the attestation of a real release', () => {
    assert.equal(verifyProvenance(attestations(), file, repository, root), null)
  })

  it('does not mind the case of the repository', () => {
    assert.equal(
      verifyProvenance(attestations(), file, repository.toLowerCase(), root),
      null
    )
  })

  it('accepts one that holds next to others that do not', () => {
    const body = attestations()
    body.attestations.unshift(null, {}, { bundle: { mediaType: 'x' } })
    assert.equal(verifyProvenance(body, file, repository, root), null)
  })

  it('refuses a package without an attestation', () => {
    for (const body of [null, {}, [], { attestations: [] }]) {
      assert.match(
        verifyProvenance(body, file, repository, root) ?? '',
        /no build attestation/
      )
    }
  })

  const refused = (
    body: unknown,
    f = file,
    repo = repository,
    trustedRoot = root
  ) =>
    assert.match(
      verifyProvenance(body, f, repo, trustedRoot) ?? '',
      /not from the release workflow/
    )

  it('says so where GitHub has none, without needing the keys', () => {
    assert.equal(
      verifyProvenance(null, file, repository, null),
      `GitHub has no build attestation for ${file.name}.`
    )
    assert.notEqual(
      verifyProvenance(attestations(), file, repository, null),
      null
    )
  })

  it('refuses the attestation of another file', () => {
    refused(attestations(), { ...file, sha256: 'a'.repeat(64) })
  })

  it('refuses an attested package under the name of another version', () => {
    refused(attestations(), { ...file, name: 'Lodestone-9.9.9-full.nupkg' })
  })

  it('refuses the attestation of another repository', () => {
    refused(attestations(), file, 'someone/Lodestone')
    refused(attestations(), file, 'Celestial0579/Lodeston.')
  })

  it('refuses a statement that was changed after it was signed', () => {
    const body = attestations()
    const envelope = body.attestations[0].bundle.dsseEnvelope
    const statement = JSON.parse(
      Buffer.from(envelope.payload, 'base64').toString('utf8')
    )
    const sha256 = 'b'.repeat(64)
    statement.subject[0].digest.sha256 = sha256
    envelope.payload = Buffer.from(JSON.stringify(statement)).toString('base64')
    refused(body, { ...file, sha256 })
  })

  it('refuses a signature that does not lead to a trusted root', () => {
    refused(
      attestations(),
      file,
      repository,
      TrustedRoot.fromJSON({
        ...fixture('trusted-root.json'),
        certificateAuthorities: [],
      })
    )
  })

  it('refuses an attestation without an entry in the transparency log', () => {
    const body = attestations()
    body.attestations[0].bundle.verificationMaterial.tlogEntries = []
    refused(body)
  })
})
