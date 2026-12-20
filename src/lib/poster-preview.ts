import type { PosterBox } from './poster'

// Positions stay in unrotated document coordinates. Rotate in screen space
// after scaling, since the selected export aspect may differ from the document.
export function layerPlacement(frame: { width: number; height: number }, box: PosterBox, rotation: number) {
  const centerX = (box.x + box.width / 2) / frame.width * 100
  const centerY = (box.y + box.height / 2) / frame.height * 100
  return `translate3d(${centerX}%, ${centerY}%, 0) rotate(${rotation}deg) scale(${box.width / frame.width}, ${box.height / frame.height}) translate(-50%, -50%)`
}

// A restored part of a mask may protrude outside the original selection.
// Position the entire layer relative to that anchor, without clipping it.
export function layerSourcePlacement(anchor: PosterBox) {
  return {
    left: `${-100 * anchor.x / anchor.width}%`, top: `${-100 * anchor.y / anchor.height}%`,
    width: `${100 / anchor.width}%`, height: `${100 / anchor.height}%`
  }
}
