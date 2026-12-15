import { describe, expect, it } from 'vitest'
import { titlesOf } from './checkTitles'

describe('titlesOf', () => {
  it('keys every titled check by its id and skips the ones without a title', () => {
    expect(
      titlesOf({ 'qr-code': { title: 'QR codes' }, thumbnail: { title: 'Thumbnail' }, bare: {}, gone: undefined })
    ).toEqual({
      'qr-code': 'QR codes',
      thumbnail: 'Thumbnail'
    })
  })
})
