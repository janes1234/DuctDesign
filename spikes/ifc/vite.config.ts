import { defineConfig } from 'vite'
// Allow importing the real Trace types/helpers from ../../client.
export default defineConfig({ server: { fs: { allow: ['../..'] } } })
