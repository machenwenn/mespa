import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Les tests d'intégration partagent la même base PostgreSQL : exécution
    // séquentielle des fichiers pour éviter les interférences de nettoyage.
    fileParallelism: false,
  },
})
