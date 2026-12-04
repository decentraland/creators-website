import { type BodyShape } from '@dcl/schemas'
import { isImageFile } from '../itemFiles'
import { type Item, type ItemRepresentation } from '../items'
import { type ModelFile, type ValidationContext } from './types'

// The audio check (E-08) flags any of these; other content files (thumbnail, preview video) are never read.
export const AUDIO_LIKE = /\.(mp3|ogg|wav|aac|m4a|flac|opus|wma)$/i

/** A model's own hide lists, as its representation stores them. */
export type ModelLists = { hides: string[]; replaces: string[] }

/**
 * A model to check: its main file, the body shapes that wear it, the audio files it ships with and, for a saved
 * item, its representation's own hide lists (the engine reads a version's overrides over the item's lists).
 */
export type DistinctModel = ModelFile & { audio: string[]; lists?: ModelLists }

type ModelRepresentation = Pick<ItemRepresentation, 'mainFile' | 'bodyShapes' | 'contents'> &
  Partial<Pick<ItemRepresentation, 'overrideHides' | 'overrideReplaces'>>

/**
 * One entry per distinct main file, merging the body shapes of representations that share it (a unisex item
 * stores the same file under each body-shape folder). `identify` maps a representation to what makes it the same
 * model to check. Texture-only representations have no geometry to inspect and are left out.
 */
export function distinctModels(
  representations: ModelRepresentation[],
  identify: (representation: ModelRepresentation) => unknown = ({ mainFile }) => mainFile
): DistinctModel[] {
  const models = new Map<unknown, DistinctModel>()
  for (const representation of representations) {
    const { mainFile, bodyShapes, contents } = representation
    if (isImageFile(mainFile)) continue
    const id = identify(representation) ?? mainFile
    const known = models.get(id)
    if (known) {
      for (const shape of bodyShapes)
        if (!known.bodyShapes.includes(shape as BodyShape)) known.bodyShapes.push(shape as BodyShape)
      continue
    }
    const { overrideHides, overrideReplaces } = representation
    models.set(id, {
      mainFile,
      bodyShapes: [...bodyShapes] as BodyShape[],
      audio: (contents ?? []).filter(path => path !== mainFile && AUDIO_LIKE.test(path)),
      ...(overrideHides || overrideReplaces
        ? { lists: { hides: overrideHides ?? [], replaces: overrideReplaces ?? [] } }
        : {})
    })
  }
  return [...models.values()]
}

const sorted = (list: string[] | undefined) => [...(list ?? [])].sort()

/**
 * A saved item's distinct models, told apart by content hash and by their own hide lists: the checks judge each
 * body shape's version with its overrides, so a shared file with different overrides is checked once per set.
 */
export function itemModels(item: Item): DistinctModel[] {
  return distinctModels(item.data.representations, ({ mainFile, overrideHides, overrideReplaces }) =>
    JSON.stringify([item.contents[mainFile] ?? mainFile, sorted(overrideHides), sorted(overrideReplaces)])
  )
}

/** What the checks read from an item besides its files. */
export function itemValidationContext(item: Pick<Item, 'type' | 'data'>): ValidationContext {
  return {
    type: item.type,
    category: item.data.category,
    hides: item.data.hides,
    replaces: item.data.replaces,
    // stored without it, the engine applies its defaults: nothing is turned off
    removesDefaultHiding: item.data.removesDefaultHiding ?? [],
    loop: item.data.loop
  }
}
