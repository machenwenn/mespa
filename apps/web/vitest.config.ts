import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['lib/**/*.test.ts', 'test/**/*.test.ts', 'test/**/*.test.mjs'],
    // Les tests d'intégration partagent la même base PostgreSQL : exécution
    // séquentielle des fichiers pour éviter les interférences de nettoyage.
    fileParallelism: false,
  },
})
