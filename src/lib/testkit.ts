// Helpers for tests: in-memory DID signers and a browser key paired with a mistl root DID.
import { createDidIdentity, didSignerFromIdentity, signDelegation } from '@tik-choco/mistseed/identity/core'
import type { DelegationV1 } from '@tik-choco/mistseed/identity/core'
import type { DidSigner } from '@tik-choco/mistsign/agreement'

export const makeSigner = async (): Promise<DidSigner> => didSignerFromIdentity(await createDidIdentity())

/** `leaf` is the browser key, `root` the consumer's mistl, and `delegation` what mistl issued to the browser. */
export async function pairedSigner(): Promise<{ leaf: DidSigner; root: DidSigner; delegation: DelegationV1 }> {
  const [leaf, root] = await Promise.all([makeSigner(), makeSigner()])
  return { leaf, root, delegation: await signDelegation(root, leaf.did) }
}
