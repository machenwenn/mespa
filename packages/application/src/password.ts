// Hachage de mot de passe Argon2id via hash-wasm (WASM, licence MIT, bibliothèque maintenue).
// Aucun mot de passe en clair ne transite ni n'est journalisé.

import { argon2Verify, argon2id } from 'hash-wasm'

const ARGON2 = {
  parallelism: 1,
  iterations: 3,
  memorySize: 19456, // 19 Mio, paramètres OWASP usuels
  hashLength: 32,
  outputType: 'encoded' as const,
}

function selAleatoire(): Uint8Array {
  const sel = new Uint8Array(16)
  crypto.getRandomValues(sel)
  return sel
}

/** Hache un mot de passe en chaîne encodée Argon2id (sel aléatoire). */
export async function hashPassword(motDePasse: string): Promise<string> {
  if (motDePasse.length < 12) throw new Error('mot de passe trop court (12 caractères minimum)')
  return argon2id({ password: motDePasse, salt: selAleatoire(), ...ARGON2 })
}

/** Vérifie un mot de passe contre une empreinte Argon2id encodée. */
export async function verifyPassword(empreinte: string, motDePasse: string): Promise<boolean> {
  return argon2Verify({ password: motDePasse, hash: empreinte })
}
