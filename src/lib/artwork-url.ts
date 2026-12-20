// Immutable revision IDs keep old cached pixels from surviving a new save.
const prefix = 'chutu-image://local/'
export type ThumbnailEdge = 0 | 96 | 384 | 768

export function artworkUrl(artworkId: string, versionId: string, edge: ThumbnailEdge = 384) {
  return `${prefix}v/${encodeURIComponent(artworkId)}/${encodeURIComponent(versionId)}?edge=${edge}`
}

export function artworkThumbnail(src: string, edge: ThumbnailEdge) {
  return src.startsWith(prefix) ? src.replace(/\?edge=\d+$/, '?edge=' + edge) : src
}

export function parseArtworkUrl(src: string) {
  if (!src.startsWith(prefix)) return
  const match = /^v\/([^/?#]+)\/([^/?#]+)\?edge=(0|96|384|768)$/.exec(src.slice(prefix.length))
  if (!match) return
  try {
    return { artworkId: decodeURIComponent(match[1]), versionId: decodeURIComponent(match[2]), edge: Number(match[3]) as ThumbnailEdge }
  } catch { return }
}
