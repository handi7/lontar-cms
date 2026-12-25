import { reactRouter } from '@react-router/dev/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [reactRouter()],
  ssr: {
    // Only needed in this repository. Vite bundles packages that are linked from the workspace;
    // installed from npm, they stay external by themselves.
    external: [
      '@lontar/admin',
      '@lontar/core',
      '@lontar/db-mysql',
      '@lontar/react-router',
      '@lontar/storage-local',
    ],
  },
})
