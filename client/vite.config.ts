import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Relative asset paths, so the build works at any URL: locally, and on GitHub
  // Pages under /DuctDesign/.
  base: './',
})
