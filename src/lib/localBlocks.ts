// Reads and deletes files that mistlib stored on this origin, without asking peers. mistlib has no such call.
// Ported from mistseed's local-blocks, except that a block that exists but cannot be read is an error.
const blockDirectory = 'mistlib-blocks'
const cidPattern = /^baf[a-z2-7]{20,80}$/
/** A CIDv1 of raw bytes with SHA-256, as a manifest lists its chunks. */
const chunkPattern = /bafkrei[a-z2-7]{52}/g

/** Undefined only when the browser says that the entry does not exist. */
async function ifFound<T>(entry: Promise<T>): Promise<T | undefined> {
  try { return await entry }
  catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined
    throw error
  }
}

const openBlocks = async () => ifFound((await navigator.storage.getDirectory()).getDirectoryHandle(blockDirectory))

async function readBlock(directory: FileSystemDirectoryHandle, cid: string) {
  const handle = await ifFound(directory.getFileHandle(cid))
  return handle && new Uint8Array(await (await handle.getFile()).arrayBuffer())
}

/** Only for small files: the only chunk that the manifest `cid` lists. */
async function findChunk(directory: FileSystemDirectoryHandle, cid: string) {
  if (!cidPattern.test(cid)) throw new Error('Not a CID')
  const manifest = await readBlock(directory, cid)
  if (!manifest) return
  const chunks = new TextDecoder('latin1').decode(manifest).match(chunkPattern)
  if (chunks?.length !== 1) throw new Error('Not a file of one chunk')
  return chunks[0]
}

/** The content of a stored file of one chunk. Undefined when a block of it is not on this device. */
export async function readLocalFile(cid: string) {
  const directory = await openBlocks()
  const chunk = directory && await findChunk(directory, cid)
  return chunk ? readBlock(directory, chunk) : undefined
}

/** Can be repeated after a failure. */
export async function deleteLocalFile(cid: string) {
  const directory = await openBlocks()
  const chunk = directory && await findChunk(directory, cid)
  if (!chunk) return
  // The chunk first: it holds the content, and the manifest is needed to find it again.
  for (const name of [chunk, cid]) await ifFound(directory.removeEntry(name))
}
