/**
 * Whether the package of an update was built by the release workflow of its own
 * repository. GitHub keeps a signed build provenance for every file that
 * workflow made, and signs it through Sigstore with a certificate that names
 * the workflow and the branch. Whoever can publish a release, but cannot change
 * the default branch, cannot make such an attestation for a package of their
 * own, which the sum file of the release does not protect against.
 *
 * Kept free of Electron and of the network, so that every rule here is covered
 * by unit tests. Only repositories on github.com have these attestations.
 */

import { bundleFromJSON } from '@sigstore/bundle'
import {
  toSignedEntity,
  toTrustMaterial,
  VerificationPolicy,
  Verifier,
} from '@sigstore/verify'

type TrustedRoot = Parameters<typeof toTrustMaterial>[0]

/** A few attestations of a few kilobytes each. */
export const MaxAttestationsSize = 4 * 1024 * 1024

/** The workflow that builds and attests releases, see docs/releasing.md. */
const ReleaseWorkflow = '.github/workflows/release-windows.yml'
const ReleaseRef = 'refs/heads/main'

const ActionsIssuer = 'https://token.actions.githubusercontent.com'
const InTotoPayloadType = 'application/vnd.in-toto+json'
const ProvenancePredicateType = 'https://slsa.dev/provenance/v1'

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const escapeForRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The owner and name of a repository on github.com, or null for any other. */
export function getGitHubRepository(sourceURL: string) {
  let source: URL

  try {
    source = new URL(sourceURL)
  } catch {
    return null
  }

  const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
    source.pathname
  )

  return source.protocol === 'https:' &&
    source.host.toLowerCase() === 'github.com' &&
    match !== null
    ? `${match[1]}/${match[2]}`
    : null
}

/** Where the API of github.com lists the attestations of a file. */
export const getAttestationsURL = (repository: string, sha256: string) =>
  `https://api.github.com/repos/${repository}/attestations/sha256:${sha256}`

/** The certificate has to name the release workflow on the default branch. */
const getPolicy = (repository: string): VerificationPolicy => ({
  // GitHub does not tell upper and lower case apart in a repository's name, and
  // the user may have typed it either way.
  subjectAlternativeName: new RegExp(
    `^${escapeForRegExp(
      `https://github.com/${repository}/${ReleaseWorkflow}@${ReleaseRef}`
    )}$`,
    'i'
  ),
  extensions: { issuer: ActionsIssuer },
})

/** Whether the signed statement is build provenance of exactly this file. */
function isProvenanceOf(payload: Buffer, name: string, sha256: string) {
  const statement: unknown = JSON.parse(payload.toString('utf8'))

  return (
    isRecord(statement) &&
    statement.predicateType === ProvenancePredicateType &&
    Array.isArray(statement.subject) &&
    statement.subject.some(
      s =>
        isRecord(s) &&
        s.name === name &&
        isRecord(s.digest) &&
        s.digest.sha256 === sha256
    )
  )
}

/**
 * Check the attestations GitHub listed for a file, null if it has none. One that
 * holds is enough.
 * Returns null if there is one, or the reason why the update is refused.
 */
export function verifyProvenance(
  body: unknown,
  file: { readonly name: string; readonly sha256: string },
  repository: string,
  trustedRoot: TrustedRoot | null
): string | null {
  const attestations = isRecord(body) ? body.attestations : undefined

  if (
    !Array.isArray(attestations) ||
    attestations.length === 0 ||
    trustedRoot === null
  ) {
    return `GitHub has no build attestation for ${file.name}.`
  }

  const verifier = new Verifier(toTrustMaterial(trustedRoot))
  const policy = getPolicy(repository)

  for (const attestation of attestations) {
    try {
      const bundle = bundleFromJSON(attestation.bundle)

      if (
        bundle.content.$case !== 'dsseEnvelope' ||
        bundle.content.dsseEnvelope.payloadType !== InTotoPayloadType
      ) {
        continue
      }

      verifier.verify(toSignedEntity(bundle), policy)

      const { payload } = bundle.content.dsseEnvelope
      if (isProvenanceOf(payload, file.name, file.sha256)) {
        return null
      }
    } catch {
      // Not a valid attestation of this repository's release workflow. Another
      // one in the list may be.
    }
  }

  return `The build attestation of ${file.name} is not from the release workflow of ${repository}.`
}
