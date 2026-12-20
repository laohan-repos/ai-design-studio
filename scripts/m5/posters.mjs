// The same operations are usable by any MCP client. No rasterized titles or prices.
export const price = '¥1,699'
export const newPrice = '¥1,499'
export const names = ['A · 日光画报', 'B · 晴空漫游', 'C · 蓝调时刻', 'D · 晴空漫游竖版']
export const backdrop = { op: 'set_background', background: { type: 'gradient', top: '#DFEFFF', bottom: '#8EBBFA' } }
const ink = '#171827'
const blue = '#143ae2'
const cream = '#FFF4DC'
const type = (id, text, x, y, width, fontSize, color = ink, align = 'left', weight = 'bold') =>
  ({ op: 'upsert_text', layer: { id, text, x, y, width, fontSize, color, align, weight, visible: true } })
const logo = (x, y, width) => ({ op: 'set_image', layerId: 'logo', layer: { x, y, width, height: Math.round(width * 793 / 1983) } })
const camera = (x, y, width, rotation) => ({ op: 'set_subject', subject: { x, y, width, height: Math.round(width * 1323 / 1965), rotation } })
const gradient = (top, bottom) => ({ op: 'set_background', background: { type: 'gradient', top, bottom } })
const shadow = opacity => ({ op: 'set_shadow', shadow: { opacity, color: '#101938', visible: true } })
export function square(index, mark) {
  const details = [
    [
      gradient('#FFF2D8', '#F1BD83'), logo(39, 35, 166), camera(113, 244, 877, -8), shadow(0.23),
      type('series', 'CAMERA    /    01', 582, 56, 433, 26, '#783B24', 'right'),
      type('title', '日常值得拍', 62, 126, 956, 112, '#482421'),
      type('price', price, 60, 872, 495, 97, '#A53715'),
      type('model', 'SONY   α5000', 65, 992, 460, 29, '#482421'),
      type('kit', '16–50 mm     /     白色套机', 512, 986, 500, 27, '#482421', 'right')
    ], [
      gradient('#F3EAFD', '#CCC2FF'), logo(42, 33, 153), camera(124, 296, 791, 0), shadow(0.36),
      type('series', 'PHOTO   WALK      /      02', 566, 55, 450, 24, blue, 'right'),
      type('title', '带上好天气', 36, 146, 1008, 124, blue, 'center'),
      type('model', 'SONY  α5000', 62, 890, 505, 54),
      type('kit', '轻巧微单     /     16–50 mm 套机', 64, 971, 562, 29, ink, 'left', 'regular'),
      type('price', price, 550, 890, 468, 106, blue, 'right')
    ], [
      gradient('#7497FF', '#071250'), logo(36, 27, 162), camera(94, 266, 887, 12), shadow(0.42),
      type('series', '03     /     BLUE HOUR', 565, 51, 452, 25, cream, 'right'),
      type('model', 'α5000', 0, 77, 1080, 303, '#C2D4FF', 'center'),
      type('title', '蓝调时刻', 60, 876, 546, 84, cream),
      type('kit', 'SONY     /     16–50 mm 套机', 65, 996, 615, 26, '#C2D4FF'),
      type('price', price, 561, 907, 453, 86, '#D8FF54', 'right'),
      { op: 'reorder_layers', order: ['text:model', 'subject', 'image:logo', 'text:series', 'text:title', 'text:kit', 'text:price'] }
    ]
  ]
  return [
    { op: 'set_size', width: 1080, height: 1080 },
    { op: 'add_image', layerId: 'logo', artworkId: mark.artworkId, versionId: mark.currentVersionId },
    ...details[index]
  ]
}

// Derive the portrait from the approved document, including the live price,
// subject transform and title offset. Only override layout fields.
export function portrait(document) {
  const positions = {
    series: { y: 91 }, title: { y: document.textLayers.find(t => t.id === 'title').y + 100, fontSize: 158 },
    model: { y: 1197, x: 68, fontSize: 64, width: 845 },
    kit: { y: 1308, x: 70, fontSize: 36, width: 846 },
    price: { y: 1396, x: 65, width: 933, align: 'left', fontSize: 128 }
  }
  const { x, y, rotation } = document.subject
  return [
    { op: 'set_canvas_size', anchor: 'top-left', width: 1080, height: 1620 },
    ...(document.background.type === 'gradient' && !document.layerMasks?.background && !document.pixelLayers?.background
      ? [{ op: 'set_background', background: document.background }] : []),
    logo(42, 62, 195), camera(x - 55, y + 170, 907, rotation),
    ...document.textLayers.map(t => ({ op: 'upsert_text', layer: { ...t, ...positions[t.id] } }))
  ]
}
