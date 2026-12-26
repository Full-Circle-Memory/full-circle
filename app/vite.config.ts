import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const symbol = () => fs.readFileSync(path.resolve(__dirname, 'src/one-context/brand/symbol.svg'), 'utf8')

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), { name: 'boot-logo', transformIndexHtml: (html) => html.replace('<!--symbol-->', symbol) }],
  server: { fs: { allow: ['..'] }, proxy: { '/api': 'http://127.0.0.1:47615', '/mcp': 'http://127.0.0.1:47615' } },
  resolve: { alias: { '@': path.resolve(__dirname, 'src'), '@shared': path.resolve(__dirname, '../shared') } },
})
