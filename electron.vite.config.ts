import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      // Shipped code, parsed on every launch: minify so startup pays
      // for the least bytes possible.
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/main.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/preload.ts')
        }
      }
    }
  },
  renderer: {
    root: '.',
    build: {
      // The renderer bundle was 7.5MB unminified (292k lines) and is
      // parsed before first paint; minification is pure startup win.
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html'),
          quickadd: resolve(__dirname, 'quickadd.html')
        }
      }
    },
    plugins: [react()]
  }
})
