import type { DesignSummary } from './design'
import type { PosterImage } from './poster'

export type DesignCandidate = {
  candidateId: string
  designId: string
  baseRevision: number
  revision: number
  layerIds: string[]
  label: string
  createdAt: number
}

export type ResolveDesignCandidate = {
  designId: string
  candidateId: string
  revision: number
  action: 'apply' | 'duplicate' | 'discard'
  name?: string
}

export type DesignCandidateManagement = {
  listDesignCandidates(designId: string): Promise<DesignCandidate[]>
  previewDesignCandidate(designId: string, candidateId: string, revision: number): Promise<PosterImage & { applyBlocked?: string }>
  resolveDesignCandidate(input: ResolveDesignCandidate): Promise<DesignSummary | undefined>
}
