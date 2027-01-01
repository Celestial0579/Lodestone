import * as Path from 'path'
import { createHash, randomBytes } from 'crypto'
import { createWriteStream } from 'fs'
import { mkdir, readdir, rm, stat, writeFile } from 'fs/promises'
import { app, autoUpdater, net } from 'electron'
import { valid } from 'semver'
import { getTrustedRoot } from '@sigstore/tuf'
import { pathExists } from '../lib/path-exists'
import {
  findUpdateAssets,
  formatReleasesEntry,
  IReleaseAsset,
  isAllowedUpdateURL,
  MaxPackageSize,
  MaxSumsFileSize,
  parseSha256Sums,
} from '../lib/forges/update-assets'
import {
  getGitHubReleaseURL,
  IForgeUpdateFailure,
  IForgeUpdateRequest,
  IPausable,
  isNewerThanRunning,
  parseUpdateRequest,
  readGitHubRelease,
  UpdateGate,
  writeWithBackpressure,
} from '../lib/forges/update-guard'
import {
  getAttestationsURL,
  getGitHubRepository,
  MaxAttestationsSize,
  verifyProvenance,
} from '../lib/forges/update-provenance'
import { rootAppDir, updateDotExe } from './squirrel-updater'

/** The release description of a forge is a few kilobytes. */
const MaxReleaseSize = 4 * 1024 * 1024

export type ForgeUpdateResult =
  /** The package checked out, and Squirrel was handed a feed of it. */
  | { readonly kind: 'started' }
  /** This installation cannot update itself, such as a development build. */
  | { readonly kind: 'unsupported' }
  /** An earlier update is still being applied. */
  | { readonly kind: 'busy' }
  /** The release is nothing this app can update itself to. */
  | { readonly kind: 'unusable'; readonly reason: string }
  /** Nothing was handed to Squirrel. */
  | ({ readonly kind: 'failed' } & IForgeUpdateFailure)

/** Where the downloads go: a folder only the user can write to. */
const updatesDirectory = Path.join(rootAppDir, 'updates')

const gate = new UpdateGate<ForgeUpdateResult>()

/** The release is not to be installed, and trying again does not change that. */
class UpdateRefusedError extends Error {}

/** The release could not be checked now. A later attempt may find it is fine. */
class UpdateNotCheckedError extends Error {}

class HTTPStatusError extends Error {
  public constructor(url: string, public readonly status: number) {
    super(`${url} answered ${status}.`)
  }
}

/** What to tell the user about an error. `otherwise` is for the unexpected. */
const failure = (e: unknown, otherwise: string): ForgeUpdateResult => ({
  kind: 'failed',
  reason:
    e instanceof UpdateRefusedError || e instanceof UpdateNotCheckedError
      ? e.message
      : otherwise,
  retry: !(e instanceof UpdateRefusedError),
})

/**
 * Download a file of the update, following redirects only to addresses the
 * update may come from, and never more than `maxSize` bytes. Feeds every chunk
 * to the given hashes and, with a path, to the file.
 */
function download(
  url: string,
  isAllowed: (url: string) => boolean,
  maxSize: number,
  hashes: ReadonlyArray<ReturnType<typeof createHash>>,
  path?: string
): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    if (!isAllowed(url)) {
      reject(
        new UpdateRefusedError(
          `${url} is not an address on the host of the update source.`
        )
      )
      return
    }

    const request = net.request({
      url,
      redirect: 'manual',
      // Downloads never carry the credentials of the user's accounts.
      credentials: 'omit',
      useSessionCookies: false,
    })

    const file =
      path === undefined ? null : createWriteStream(path, { flags: 'wx' })
    const chunks = new Array<Buffer>()
    let received = 0

    const fail = (e: Error) => {
      request.abort()
      file?.destroy()
      reject(e)
    }

    request.on('redirect', (_status, _method, redirectURL) => {
      if (isAllowed(redirectURL)) {
        request.followRedirect()
      } else {
        fail(
          new UpdateRefusedError(
            `The download was redirected to ${
              new URL(redirectURL).host
            }, which is not where the update may come from.`
          )
        )
      }
    })

    request.on('response', response => {
      if (response.statusCode !== 200) {
        fail(new HTTPStatusError(url, response.statusCode))
        return
      }

      response.on('data', (chunk: Buffer) => {
        received += chunk.length

        if (received > maxSize) {
          fail(new UpdateRefusedError(`${url} is larger than expected.`))
          return
        }

        hashes.forEach(h => h.update(chunk))

        if (file === null) {
          chunks.push(chunk)
        } else {
          // Electron's IncomingMessage is a Readable stream, which its typings
          // do not say.
          writeWithBackpressure(response as unknown as IPausable, file, chunk)
        }
      })

      response.on('error', fail)
      response.on('end', () => {
        if (file === null) {
          resolve(Buffer.concat(chunks))
        } else {
          file.end(() => resolve(null))
        }
      })
    })

    request.on('error', fail)
    file?.on('error', fail)
    request.end()
  })
}

/** Remove what earlier attempts left in the updates folder. */
async function clearUpdatesDirectory() {
  const entries = await readdir(updatesDirectory).catch(() => [])
  for (const entry of entries) {
    await rm(Path.join(updatesDirectory, entry), {
      recursive: true,
      force: true,
    }).catch(e =>
      log.warn(
        `[updates] could not remove ${entry} from ${updatesDirectory}`,
        e
      )
    )
  }
}

/**
 * The files of the release. For a repository on github.com, the main process
 * asks the API itself, so a renderer that was talked into sending other files
 * gets no say; for any other forge the list of the request stands.
 */
async function getReleaseAssets(
  request: IForgeUpdateRequest
): Promise<ReadonlyArray<IReleaseAsset>> {
  const url = getGitHubReleaseURL(request.sourceURL, request.version)

  if (url === null) {
    return request.assets
  }

  const body = await download(
    url,
    u => u.startsWith('https://api.github.com/repos/'),
    MaxReleaseSize,
    []
  )

  let release: unknown
  try {
    release = JSON.parse(body?.toString('utf8') ?? '')
  } catch {
    throw new UpdateRefusedError('The update source did not answer with JSON.')
  }

  const assets = readGitHubRelease(release, request.version)
  if (typeof assets === 'string') {
    throw new UpdateRefusedError(assets)
  }

  return assets
}

/** The attestations GitHub has for a file, or null if it has none. */
async function getAttestations(repository: string, sha256: string) {
  try {
    const body = await download(
      getAttestationsURL(repository, sha256),
      u => u.startsWith('https://api.github.com/'),
      MaxAttestationsSize,
      []
    )
    return JSON.parse(body?.toString('utf8') ?? '') as unknown
  } catch (e) {
    // Its way of saying that nobody attested the file.
    if (e instanceof HTTPStatusError && e.status === 404) {
      return null
    }
    throw e
  }
}

/**
 * For a repository on github.com, refuse a package that its release workflow did
 * not build. Other forges have no attestations; there the sum file is all there
 * is. If the check cannot be made, nothing is installed either, but the reason
 * says so, since that is no sign of a bad release.
 */
async function checkProvenance(
  sourceURL: string,
  name: string,
  sha256: string
) {
  const repository = getGitHubRepository(sourceURL)

  if (repository === null) {
    return
  }

  const notChecked = (host: string, e: Error) => {
    log.warn(`[updates] could not check the build attestation of ${name}`, e)
    return new UpdateNotCheckedError(
      `Whether ${name} was built by ${repository} could not be checked, because ${host} did not answer as expected. Nothing was installed.`
    )
  }

  const attestations = await getAttestations(repository, sha256).catch(e =>
    Promise.reject(
      e instanceof UpdateRefusedError ? e : notChecked('api.github.com', e)
    )
  )

  // Sigstore's keys change now and then. They come from its own signed
  // repository, starting from the root that ships with the app. Without an
  // attestation there is nothing to check with them.
  const trustedRoot =
    attestations === null
      ? null
      : await getTrustedRoot({
          cachePath: Path.join(app.getPath('userData'), 'sigstore'),
        }).catch(e =>
          Promise.reject(notChecked('tuf-repo-cdn.sigstore.dev', e))
        )

  const reason = verifyProvenance(
    attestations,
    { name, sha256 },
    repository,
    trustedRoot
  )

  if (reason !== null) {
    throw new UpdateRefusedError(`${reason} Nothing was installed.`)
  }
}

async function prepare(
  request: IForgeUpdateRequest
): Promise<ForgeUpdateResult> {
  if (!__WIN32__ || __DEV__ || !(await pathExists(updateDotExe))) {
    return { kind: 'unsupported' }
  }

  // The version goes into a file and a folder name, so it has to be exactly a
  // version number and nothing that could name a path.
  if (valid(request.version) !== request.version) {
    return {
      kind: 'unusable',
      reason: `"${request.version}" is not a version number.`,
    }
  }

  // Squirrel.Windows compares versions as well, but whether this is an update
  // at all is not left to it.
  if (!isNewerThanRunning(request.version, app.getVersion())) {
    return {
      kind: 'unusable',
      reason: `${
        request.version
      } is not newer than the running version, ${app.getVersion()}.`,
    }
  }

  const isAllowed = (url: string) => isAllowedUpdateURL(url, request.sourceURL)

  let releaseAssets: ReadonlyArray<IReleaseAsset>
  try {
    releaseAssets = await getReleaseAssets(request)
  } catch (e) {
    log.warn(`[updates] could not read the release ${request.version}`, e)
    return failure(
      e,
      `The release ${request.version} could not be read from its source.`
    )
  }

  const assets = findUpdateAssets(releaseAssets, __APP_NAME__, request.version)
  if (typeof assets === 'string') {
    return { kind: 'unusable', reason: assets }
  }

  await clearUpdatesDirectory()
  await mkdir(updatesDirectory, { recursive: true })
  // A fresh folder with a name nobody can guess beforehand, inside the
  // installation, which lives in the user's own %LOCALAPPDATA%.
  const directory = Path.join(
    updatesDirectory,
    `${request.version}-${randomBytes(8).toString('hex')}`
  )
  await mkdir(directory)

  try {
    const sumsText = await download(
      assets.sums.url,
      isAllowed,
      MaxSumsFileSize,
      []
    )
    const sums = parseSha256Sums(sumsText?.toString('utf8') ?? '')
    const expected = sums?.get(assets.package.name)

    if (expected === undefined) {
      throw new UpdateRefusedError(
        `${assets.sums.name} of the release lists no sum for ${assets.package.name}.`
      )
    }

    // Before the download, which is large and would be for nothing if this
    // fails. It is the sum below that ties the package to what was attested.
    await checkProvenance(request.sourceURL, assets.package.name, expected)

    const sha256 = createHash('sha256')
    const sha1 = createHash('sha1')
    const packagePath = Path.join(directory, assets.package.name)
    await download(
      assets.package.url,
      isAllowed,
      MaxPackageSize,
      [sha256, sha1],
      packagePath
    )

    const actual = sha256.digest('hex')
    if (actual !== expected) {
      throw new UpdateRefusedError(
        `${assets.package.name} does not match its SHA-256 in ${assets.sums.name}. The download was discarded and nothing was installed.`
      )
    }

    // The RELEASES file is ours, not the release's: it names the one package
    // that was checked, by the SHA-1 Squirrel checks it against once more.
    const { size } = await stat(packagePath)
    await writeFile(
      Path.join(directory, 'RELEASES'),
      formatReleasesEntry(sha1.digest('hex'), assets.package.name, size),
      'ascii'
    )
  } catch (e) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})

    if (e instanceof UpdateRefusedError) {
      log.warn(
        `[updates] refused the update to ${request.version}: ${e.message}`
      )
    } else {
      log.warn(
        `[updates] could not download the update to ${request.version}`,
        e
      )
    }

    return failure(
      e,
      `The update to ${request.version} could not be downloaded.`
    )
  }

  log.info(
    `[updates] ${request.version} passed its checks, handing it to Squirrel`
  )
  gate.holdFeed(directory)
  autoUpdater.setFeedURL({ url: directory })
  autoUpdater.checkForUpdates()
  return { kind: 'started' }
}

/**
 * Download the full package of a newer release, check it against the sum
 * file of the same release and, on github.com, against its build attestation,
 * and hand Squirrel.Windows a feed of it. Squirrel then reports through the
 * usual auto updater events. Only one at a time, and none while Squirrel still
 * reads the feed of the last one.
 */
export function prepareForgeUpdate(
  untrusted: unknown
): Promise<ForgeUpdateResult> {
  const request = parseUpdateRequest(untrusted)

  if (typeof request === 'string') {
    log.warn(`[updates] refused an update request: ${request}`)
    return Promise.resolve({ kind: 'unusable', reason: request })
  }

  return gate.request(
    () => prepare(request),
    () => ({ kind: 'busy' })
  )
}

/**
 * Once Squirrel has applied the update or given up, the feed is no longer
 * needed: Squirrel keeps its own copy of the package.
 */
export function removeForgeUpdateFeed(applied: boolean) {
  const directory = gate.releaseFeed()

  if (directory === null) {
    return
  }

  log.info(
    applied
      ? '[updates] Squirrel applied the update, restart to finish it'
      : '[updates] Squirrel is done with the feed without an update'
  )
  rm(directory, { recursive: true, force: true }).catch(e =>
    log.warn(`[updates] could not remove ${directory}`, e)
  )
}
