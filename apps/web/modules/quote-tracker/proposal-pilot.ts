import { createHash } from 'node:crypto'

export const PROPOSAL_PILOT_JOB_NUMBER = 'R260208'
export const PROPOSAL_PILOT_SHA256 = '4dfcc13db74c97192b086e1fba7abc10e1f1949183c1fdaed392870cbc67b2ef'
export const PROPOSAL_PILOT_SOURCE_KEY = `proposal-pilots/${PROPOSAL_PILOT_JOB_NUMBER}/${PROPOSAL_PILOT_SHA256}.html`
export const PROPOSAL_PILOT_TOTAL = '11226.30'

export function configuredProposalPilotJobUuid(): string | null {
  const uuid = process.env.RGTOOLS_PROPOSAL_PILOT_JOB_UUID?.trim().toLowerCase()
  return uuid && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uuid) ? uuid : null
}

export function isProposalPilotJob(jobUuid: string): boolean {
  return jobUuid.toLowerCase() === configuredProposalPilotJobUuid()
}

export function proposalPilotStorageKey(shortCode: string): string {
  if (!/^[A-Za-z0-9]{4,16}$/.test(shortCode)) throw new Error('Invalid proposal tracking code.')
  return `quotes/${shortCode}/proposal/r260208/${PROPOSAL_PILOT_SHA256}.html`
}

export function isProposalStorageKey(key: string | null): boolean {
  return key?.includes('/proposal/') ?? false
}

// Keep the type after archival clears the object key. Regular quote codes are eight characters.
export const PROPOSAL_PILOT_CODE_PREFIX = 'P208'
export function isProposalPilotCode(code: string | null): boolean {
  return code != null && /^P208[A-Za-z0-9]{8}$/.test(code)
}

export function matchesProposalPilotArtifact(bytes: Buffer): boolean {
  return createHash('sha256').update(bytes).digest('hex') === PROPOSAL_PILOT_SHA256
}
