import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { ImmerStateCreator } from 'zustand-lib/immerStateCreator'
import type model from './zod.ts'

type Model = z.infer<typeof model>
type Create = Omit<Model, 'id'>

const category: ImmerStateCreator<{
  category: Record<string, Model>
  categoryActions: { create(data: Create): Model }
}> = set => ({
  category: {},
  categoryActions: {
    create(data) {
      const item = { ...data, id: randomUUID() }
      set(s => { s.category[item.id] = item })
      return item
    },
  },
})

export default category
