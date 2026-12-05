import { configureNode } from '@tik-choco/mistseed/node'

export const appName = 'tc-guild'

export function configureGuildNode() {
  configureNode({ app: appName })
}
