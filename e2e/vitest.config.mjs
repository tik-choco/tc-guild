// Separate from `npm test`: these suites start real processes and need a local mistl.
export default {
  test: {
    include: ['e2e/**/*.e2e.mjs'],
    // The suites share this machine's ports and P2P bandwidth.
    fileParallelism: false,
    testTimeout: 200_000,
    hookTimeout: 200_000,
    reporters: ['verbose'],
  },
}
